// llacer's MCP tools over Streamable HTTP at /mcp, served from the same process and the same
// LocalVault as the web UI. So unlocking in the UI unlocks the chat's tools too, and caches and
// the index exist once.
//
// Each conversation gets its own bearer token. The chat's tool policy is enforced here: tools
// outside it aren't registered at all.
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createMcpServer, type McpContext, type McpServerOptions } from "../mcp/tools.ts";
import { GUIDES, toolPolicy } from "../agent/prompts.ts";
import { researchMcpServer, type ResearchBatch } from "./research-mcp.ts";

export interface Grant {
  token: string;
  conversation: string;
  lastUsed: number;
  /** The vaults the conversation's latest turn reads (the web app's selection); absent: the enabled ones. */
  vaults?: string[];
  /** A research job's (src/server/research.ts): it gets that job's tools and none of the chat's. */
  research?: true;
}

/** Per-conversation MCP tokens. In memory only: a restart signs every conversation out. */
export class McpTokens {
  private byConversation = new Map<string, Grant>();
  /** A token unused for this long stops working (Claude Code processes idle out sooner). */
  private idleMs: number;
  constructor(idleMs = 2 * 60 * 60_000) {
    this.idleMs = idleMs;
  }

  /** The conversation's token, issued on first use; `vaults` is what its tools read from now on. */
  issue(conversation: string, vaults?: string[], research?: true): string {
    const now = Date.now();
    const existing = this.byConversation.get(conversation);
    if (existing && existing.research === research && now - existing.lastUsed < this.idleMs) {
      existing.lastUsed = now;
      existing.vaults = vaults;
      return existing.token;
    }
    const grant: Grant = { token: randomBytes(32).toString("hex"), conversation, lastUsed: now, vaults, research };
    this.byConversation.set(conversation, grant);
    return grant.token;
  }

  /** The grant for a presented token, or null. Using a token keeps it alive. */
  check(token: string | undefined): Grant | null {
    if (!token) return null;
    const now = Date.now();
    const presented = Buffer.from(token);
    for (const [conversation, grant] of this.byConversation) {
      if (now - grant.lastUsed >= this.idleMs) { this.byConversation.delete(conversation); continue; }
      const mine = Buffer.from(grant.token);
      if (mine.length === presented.length && timingSafeEqual(mine, presented)) {
        grant.lastUsed = now;
        return grant;
      }
    }
    return null;
  }

  revoke(conversation: string): void {
    this.byConversation.delete(conversation);
  }
}

/**
 * Handles one request to /mcp, statelessly: a fresh MCP server per request, on the shared context.
 * `options` adds per-conversation hooks (how to ask for an unlock, what to do with tool results).
 */
export async function handleMcp(
  req: IncomingMessage, res: ServerResponse, tokens: McpTokens, context: McpContext,
  options?: (grant: Grant) => Pick<McpServerOptions, "unlock" | "onResult">,
  batchOf?: (conversation: string) => ResearchBatch | undefined,
): Promise<void> {
  const grant = tokens.check(/^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1]);
  if (!grant) {
    res.writeHead(401, { "Content-Type": "application/json", "WWW-Authenticate": "Bearer" })
      .end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32001, message: "Missing or expired llacer MCP token." }, id: null }));
    return;
  }
  const batch = grant.research ? batchOf?.(grant.conversation) : undefined;
  if (grant.research && !batch) { // the job is over; its token never opens the chat's tools
    res.writeHead(403, { "Content-Type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32001, message: "This research job is over." }, id: null }));
    return;
  }
  const server = batch ? researchMcpServer(batch) : createMcpServer(context.vaults, { policy: toolPolicy(), guides: GUIDES, context, selection: grant.vaults, ...options?.(grant) });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on("close", () => {
    void transport.close();
    void server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res);
}
