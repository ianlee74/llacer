// Research through the connectors of the signed-in Claude account (Gmail, Google Calendar): which of
// their tools a research job may use, and the checks around that. See
// docs/decisions/design-d4-research.md.
//
// Claude Code only loads connectors without --strict-mcp-config, and then it loads every connector
// on the account, with every tool: sending mail included. Their calls don't pass through llacer's
// /mcp, so llacer can't refuse one; what follows is the guard:
//   1. before each job, the servers and tools are listed (no model call). Other servers are blocked,
//      and every tool not on the list below is denied by name, which takes it out of Claude's sight;
//   2. --permission-mode dontAsk refuses anything that isn't allowed by its exact name;
//   3. the job is stopped if the tools Claude Code says it started with aren't exactly the expected ones.
// Anything unexpected (a missing tool, a new one, no answer) means that source is skipped, with the
// reason. There is no fallback to a more open profile.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { ConnectorId } from "../shared/api.ts";

interface Connector {
  label: string;
  /** Claude Code's name for the server. */
  server: string;
  /** Read-only, and all research needs. */
  allow: readonly string[];
  /** The rest, as of December 2026. A tool on neither list means the connector changed: someone must look at it first. */
  refuse: readonly string[];
}

export const CONNECTORS: Record<ConnectorId, Connector> = {
  gmail: {
    label: "Gmail",
    server: "claude.ai Gmail",
    allow: ["search_threads", "get_thread", "get_message"],
    refuse: [
      "apply_sensitive_message_label", "apply_sensitive_thread_label", "create_draft", "create_label", "delete_draft", "delete_label",
      "download_gmail_attachment", "forward", "get_draft", "label_message", "label_thread", "list_drafts", "list_labels", "mark_message_spam",
      "mark_thread_spam", "reply", "send_message", "trash_message", "trash_thread", "unlabel_message", "unlabel_thread", "unmark_message_spam",
      "unmark_thread_spam", "untrash_message", "untrash_thread", "update_draft", "update_label", "update_message_labels",
    ],
  },
  calendar: {
    label: "Google Calendar",
    server: "claude.ai Google Calendar",
    allow: ["list_calendars", "list_events", "get_event", "search_events"],
    refuse: ["create_event", "delete_event", "respond_to_event", "suggest_time", "update_event"],
  },
};

/** A server as Claude Code's `mcp_status` reports it. */
export interface McpServerStatus {
  name: string;
  status: string;
  tools?: { name: string }[];
}

/** How Claude Code names a server's tool. */
export const toolName = (server: string, tool: string) => `mcp__${server.replace(/[^a-zA-Z0-9_-]/g, "_")}__${tool}`;

export type ConnectorPlan =
  | { ok: true; allowed: string[]; denied: string[]; deniedServers: string[] }
  | { ok: false; reason: string };

/** What a job for one connector allows and denies, given everything the account has. */
export function planConnector(id: ConnectorId, servers: McpServerStatus[]): ConnectorPlan {
  const c = CONNECTORS[id];
  const mine = servers.filter((s) => s.name === c.server);
  if (!mine.length) return { ok: false, reason: `${c.label} isn't connected to your Claude account. Connect it at claude.ai/customize/connectors.` };
  if (mine.length > 1) return { ok: false, reason: `Your Claude account has more than one connector called ${c.label}.` };
  if (mine[0].status !== "connected") return { ok: false, reason: `Claude couldn't reach ${c.label} (${mine[0].status}). Try connecting it again at claude.ai/customize/connectors.` };
  const tools = mine[0].tools?.map((t) => t.name) ?? [];
  if (!tools.length) return { ok: false, reason: `Claude didn't say what ${c.label} can do, so llacer won't use it.` };
  const missing = c.allow.filter((t) => !tools.includes(t));
  const unknown = tools.filter((t) => !c.allow.includes(t) && !c.refuse.includes(t));
  if (missing.length || unknown.length) {
    const what = [missing.length ? `gone: ${missing.join(", ")}` : "", unknown.length ? `new: ${unknown.join(", ")}` : ""].filter(Boolean).join("; ");
    return { ok: false, reason: `${c.label}'s tools changed (${what}). llacer won't use it until an update has checked them.` };
  }
  const others = servers.filter((s) => s !== mine[0]);
  return {
    ok: true,
    allowed: c.allow.map((t) => toolName(c.server, t)),
    denied: [
      ...tools.filter((t) => !c.allow.includes(t)).map((t) => toolName(c.server, t)),
      ...others.flatMap((s) => (s.tools ?? []).map((t) => toolName(s.name, t.name))),
    ],
    deniedServers: [...new Set(others.map((s) => s.name.trim()).filter(Boolean))],
  };
}

/** llacer's own tools in a research job (src/server/research-mcp.ts), by source. */
export const RESEARCH_TOOLS = ["research_lookup", "research_add", "research_skip"] as const;
export const CONNECTOR_TOOLS = ["research_seen", "research_done"] as const;
/** Email from an account connected in llacer: the server found it, and this reads one of the batch in full. */
export const OPEN_TOOLS = ["research_open"] as const;

export interface ResearchFlags {
  args: string[];
  /** --settings, as a file: the deny list can be long. */
  settings: Record<string, unknown>;
  /** Exactly the tools Claude must start with. */
  expected: string[];
}

/** Claude Code's flags for a research job. `plan`: a connector's; none for sources on this PC and connected accounts, which keep --strict-mcp-config. `open`: it can read its emails. */
export function researchFlags(plan?: Extract<ConnectorPlan, { ok: true }>, open = false): ResearchFlags {
  const own = [...RESEARCH_TOOLS, ...(plan ? CONNECTOR_TOOLS : []), ...(open ? OPEN_TOOLS : [])].map((t) => toolName("llacer", t));
  const expected = [...own, ...(plan?.allowed ?? [])];
  return {
    args: [
      "--permission-mode", "dontAsk",
      ...(plan ? [] : ["--strict-mcp-config"]),
      "--tools", "", // no files, shell or web
      "--allowedTools", expected.join(","),
      "--setting-sources", "", "--disable-slash-commands",
    ],
    settings: {
      disableAllHooks: true,
      permissions: { deny: plan?.denied ?? [] },
      deniedMcpServers: (plan?.deniedServers ?? []).map((serverName) => ({ serverName })),
    },
    expected,
  };
}

/** What's wrong with the tools a job started with, or null when they're exactly the expected ones. */
export function wrongTools(started: unknown, expected: string[]): string | null {
  if (!Array.isArray(started)) return "Claude didn't say which tools it started with";
  const extra = started.filter((t) => !expected.includes(t));
  const missing = expected.filter((t) => !started.includes(t));
  if (extra.length) return `Claude started with tools research may not have (${extra.slice(0, 3).join(", ")}${extra.length > 3 ? ` and ${extra.length - 3} more` : ""})`;
  if (missing.length) return `Claude started without tools research needs (${missing.slice(0, 3).join(", ")})`;
  return null;
}

/** On top of childEnv(): wait for the servers, and list every tool at the start instead of searching for them. */
export const RESEARCH_ENV = { MCP_CONNECTION_NONBLOCKING: "0", MCP_CONNECT_TIMEOUT_MS: "30000", ENABLE_TOOL_SEARCH: "false" };

const LIST_TIMEOUT_MS = 45_000;

/**
 * The connectors on the signed-in Claude account and their tools' names. It asks the Claude Code
 * process itself; no message is sent, so no model runs and no tool can be called.
 */
export function listServers(o: { command: string; pre?: string[]; cwd: string; env: NodeJS.ProcessEnv; timeoutMs?: number }): Promise<McpServerStatus[]> {
  return new Promise((resolve, reject) => {
    const proc = spawn(o.command, [
      ...(o.pre ?? []), "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--no-session-persistence",
      "--permission-mode", "dontAsk", "--tools", "", "--setting-sources", "", "--disable-slash-commands", "--settings", JSON.stringify({ disableAllHooks: true }),
    ], { cwd: o.cwd, env: { ...o.env, ...RESEARCH_ENV }, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    let over = false;
    const finish = (done: () => void) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      clearTimeout(again);
      proc.kill();
      done();
    };
    let again: NodeJS.Timeout | undefined;
    const timer = setTimeout(() => finish(() => reject(new Error("Claude Code took too long to list your account's connectors."))), o.timeoutMs ?? LIST_TIMEOUT_MS);
    const ask = (id: string, subtype: string) => proc.stdin!.write(JSON.stringify({ type: "control_request", request_id: id, request: { subtype } }) + "\n");
    proc.stdin!.on("error", () => {});
    proc.on("error", (err) => finish(() => reject(err)));
    proc.on("exit", () => finish(() => reject(new Error("Claude Code couldn't list your account's connectors."))));
    createInterface({ input: proc.stdout! }).on("line", (line) => {
      let m: any;
      try { m = JSON.parse(line); } catch { return; }
      if (m.type !== "control_response" || m.response?.request_id !== "status") return;
      const servers = m.response.response?.mcpServers;
      if (m.response.subtype !== "success" || !Array.isArray(servers)) return finish(() => reject(new Error("This Claude Code can't list connectors. Run `claude update`.")));
      if (servers.some((s: McpServerStatus) => s.status === "pending")) { again = setTimeout(() => ask("status", "mcp_status"), 500); return; }
      finish(() => resolve(servers));
    });
    ask("init", "initialize");
    ask("status", "mcp_status");
  });
}
