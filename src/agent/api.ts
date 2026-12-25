// The API engine: the fallback for when Claude Code isn't available. It calls the Claude API
// with an API key (`@anthropic-ai/sdk`), so it spends API credits, and the router only uses it
// after the user approves that for the conversation.
//
// llacer's tools are the same ones Claude Code gets: an MCP client connected to the server's
// /mcp endpoint with the conversation's token lists and calls them, so the server applies the
// same per-mode policy. Each turn is a small streaming loop (model request, tool calls, model
// request…) so text and tool lines reach the UI as they happen.
//
// History lives in this process only, append-only, and is dropped after the idle timeout or
// when the conversation closes. Nothing is written to disk.
import Anthropic from "@anthropic-ai/sdk";
import type {
  BetaContentBlock, BetaContentBlockParam, BetaMessage, BetaMessageParam, BetaMessageStreamParams,
  BetaImageBlockParam, BetaRawMessageStreamEvent, BetaTextBlockParam, BetaTool, BetaToolResultBlockParam, BetaToolUnion, BetaToolUseBlock,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { readAppConfig, type AppConfig } from "../core/app-config.ts";
import { readApiKey } from "../core/api-key.ts";
import type { Availability, JobEvent } from "../shared/api.ts";
import type { Engine, EngineJob } from "./engine.ts";
import { systemPrompt, userContent, webFor, type WebScope } from "./prompts.ts";

const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];
import { UsageTally } from "./usage.ts";

export const DEFAULT_API_MODEL = "claude-sonnet-5-5";
/** Sonnet 5.5's own default is high; medium is the recommended start for multi-step tool use. */
export const DEFAULT_API_EFFORT = "medium";
export const API_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type ApiEffort = (typeof API_EFFORTS)[number];

/** Server-side refusal fallbacks: Anthropic picks the fallback model by refusal category. */
const FALLBACK_BETA = "server-side-fallback-2026-07-01";
const MAX_TOKENS = 64_000;

/** The one SDK call the engine makes; tests pass a fake. */
export interface MessagesClient {
  beta: {
    messages: {
      stream(body: BetaMessageStreamParams, options?: { signal?: AbortSignal }):
        AsyncIterable<BetaRawMessageStreamEvent> & { finalMessage(): Promise<BetaMessage> };
    };
  };
}

export interface ApiEngineOptions {
  /** Default: $ANTHROPIC_API_KEY, else the key saved in Settings → Assistant. Without one the engine reports itself unavailable. */
  apiKey?: string;
  /** Default: $LLACER_API_MODEL, else claude-sonnet-5-5. */
  model?: string;
  /** Default: $LLACER_API_EFFORT, else medium. */
  effort?: string;
  /** Instead of a real client (tests). */
  client?: MessagesClient;
  /** Drop a conversation's history after this long without a message. */
  idleMs?: number;
  /** Model requests one turn may make before it's stopped (each tool round is one). */
  maxRequests?: number;
  onClose?: (conversation: string) => void;
  log?: (msg: string) => void;
}

interface Conversation {
  token: string;
  /** Fixed for the conversation: a change in Settings applies to the next one. */
  model: string;
  effort: ApiEffort;
  mcp: Client;
  /** The chat's tools, as the API takes them (fixed for the conversation, so the cache holds). */
  tools: BetaToolUnion[];
  /** What the chat may use the web for. Unless "none", the server's web tools are among `tools`. */
  web: WebScope;
  /** A research job's own prompt, instead of the chat's. */
  prompt?: string;
  history: BetaMessageParam[];
  idle?: NodeJS.Timeout;
}

type WebTool = "web_search" | "web_fetch";

/** What a turn remembers across its model requests. */
interface Turn {
  /** Some text has been shown. */
  text?: boolean;
  /** Something other than text came since: the next words start a new paragraph. */
  newBlock?: boolean;
  /** Web calls waiting for their result, by id. After `pause_turn` it comes in the next request. */
  web: Map<string, WebTool>;
}

/** The model and effort from the options, the environment or Settings → Assistant (config.json), checked. */
export function apiSettings(opts: { model?: string; effort?: string } = {}, env: NodeJS.ProcessEnv = process.env, config: AppConfig = env === process.env ? readAppConfig() : {}): { model: string; effort: ApiEffort } {
  const model = (opts.model ?? env.LLACER_API_MODEL ?? "").trim() || config.api_model || DEFAULT_API_MODEL;
  const effort = (opts.effort ?? env.LLACER_API_EFFORT ?? "").trim().toLowerCase() || API_EFFORTS.find((e) => e === config.api_effort) || DEFAULT_API_EFFORT;
  if (!(API_EFFORTS as readonly string[]).includes(effort)) {
    throw new Error(`LLACER_API_EFFORT must be one of ${API_EFFORTS.join(", ")} (got "${effort}").`);
  }
  return { model, effort: effort as ApiEffort };
}

export class ApiEngine implements Engine {
  readonly id = "api" as const;
  model: string;
  effort: ApiEffort;
  private apiKey: string | undefined;
  private client: MessagesClient | undefined;
  private opts: ApiEngineOptions & { idleMs: number; maxRequests: number };
  private conversations = new Map<string, Conversation>();

  constructor(opts: ApiEngineOptions = {}) {
    const { model, effort } = apiSettings(opts);
    this.model = model;
    this.effort = effort;
    this.apiKey = opts.apiKey !== undefined ? opts.apiKey.trim() || undefined : readApiKey();
    this.client = opts.client;
    this.opts = { ...opts, idleMs: opts.idleMs ?? 15 * 60_000, maxRequests: opts.maxRequests ?? 25 };
  }

  /** Settings → Assistant changed: the model and effort for new conversations, and the key for all of them. */
  reload(): void {
    Object.assign(this, apiSettings(this.opts));
    if (this.opts.apiKey !== undefined || this.opts.client) return;
    const key = readApiKey();
    if (key === this.apiKey) return;
    this.apiKey = key;
    this.client = undefined;
    this.stop(); // nothing goes on with the old key; the server resends what was said
  }

  /** Whether a key is configured. Never a model call (that would spend credits). */
  async availability(): Promise<Availability> {
    if (!this.apiKey && !this.opts.client) return { ok: false, reason: "ANTHROPIC_API_KEY isn't set." };
    return { ok: true, reason: `${this.model}, effort ${this.effort}` };
  }

  /** Whether this engine holds the conversation's history (so its next turn should stay here). */
  has(conversation: string): boolean {
    return this.conversations.has(conversation);
  }

  private sdk(): MessagesClient {
    // maxRetries covers 429s, overloads and dropped connections before anything streamed.
    this.client ??= new Anthropic({ apiKey: this.apiKey, maxRetries: 2 });
    return this.client;
  }

  async run(job: EngineJob, emit: (e: JobEvent) => void, signal: AbortSignal): Promise<void> {
    if (job.research?.connector) throw new Error("Through your Claude account, Gmail and Google Calendar can only be read with Claude Code. Connect Google in Settings → Research to read them with an API key.");
    const started = Date.now();
    const conv = await this.conversation(job, signal);
    clearTimeout(conv.idle);
    const history = conv.history;
    /** Where history goes back to if the turn fails: never half a tool round. */
    let safe = history.length;
    const tally = new UsageTally(conv.model);
    try {
      history.push({ role: "user", content: userContent(job) });
      const turn: Turn = { web: new Map() };
      const most = this.opts.maxRequests * (job.research?.open ? 3 : 1); // 40 emails, of which it may open 20
      for (let requests = 1; ; requests++) {
        if (requests > most) throw new Error(`Stopped after ${most} model requests in one turn.`);
        const message = await this.request(conv, emit, signal, turn);
        tally.add(message.model, message.usage);
        if (message.stop_reason === "refusal") {
          const why = message.stop_details?.category ? ` (${message.stop_details.category})` : "";
          throw new Error(`Claude declined to answer this${why}. Try rephrasing it, or start a new conversation.`);
        }
        const calls = message.content.filter((b): b is BetaToolUseBlock => b.type === "tool_use");
        if (message.stop_reason === "max_tokens" && calls.length) throw new Error("The reply was cut off (max_tokens) in the middle of a tool call.");
        history.push({ role: "assistant", content: echo(message.content) });
        if (message.stop_reason === "pause_turn") continue;
        if (message.stop_reason !== "tool_use" || !calls.length) {
          safe = history.length;
          emit({ t: "usage", usage: tally.usage });
          emit({ t: "result", ok: true, turns: requests, duration_ms: Date.now() - started });
          break;
        }
        // One user message with every result, so Claude keeps making parallel calls when it can.
        const results: BetaToolResultBlockParam[] = [];
        for (const call of calls) results.push(await this.callTool(conv, call, emit, signal));
        history.push({ role: "user", content: results });
        safe = history.length;
      }
    } catch (err: any) {
      history.length = safe;
      if (tally.usage.requests) emit({ t: "usage", usage: tally.usage });
      throw signal.aborted ? new Error("Stopped.") : new Error(describe(err));
    } finally {
      if (job.research) this.close(job.conversation); // one message, and nothing kept
      else if (this.conversations.get(job.conversation) === conv) {
        conv.idle = setTimeout(() => this.close(job.conversation), this.opts.idleMs);
        conv.idle.unref();
      }
    }
  }

  /** One streamed model request; text deltas and web calls go to the UI as they arrive. */
  private async request(conv: Conversation, emit: (e: JobEvent) => void, signal: AbortSignal, turn: Turn): Promise<BetaMessage> {
    // Haiku has no server-side fallback (the parameter is pointless there).
    const fallbacks = /^claude-haiku-/.test(conv.model) ? {} : { fallbacks: "default" as const, betas: [FALLBACK_BETA] };
    const system: BetaTextBlockParam[] = [{ type: "text", text: conv.prompt ?? systemPrompt({ web: conv.web }), cache_control: { type: "ephemeral" } }];
    const stream = this.sdk().beta.messages.stream({
      model: conv.model,
      max_tokens: MAX_TOKENS,
      thinking: { type: "adaptive" },
      output_config: { effort: conv.effort },
      system,
      tools: conv.tools,
      messages: conv.history,
      // Tools and system have their own breakpoints; this one caches the conversation so far.
      cache_control: { type: "ephemeral" },
      ...fallbacks,
    }, { signal });
    // An answer with citations comes as many text blocks, often several to a sentence, so text
    // right after text runs on. A new request, or anything between, starts a paragraph.
    if (turn.text) turn.newBlock = true;
    /** Web calls still streaming, by block: their input arrives as pieces of JSON. */
    const writing = new Map<number, { id: string; name: WebTool; input: unknown; json: string }>();
    for await (const event of stream) {
      if (event.type === "content_block_start") {
        const block = event.content_block;
        if (block.type !== "text" && turn.text) turn.newBlock = true;
        if (block.type === "server_tool_use") {
          // Other server tools (the code that filters search results) aren't shown.
          if (block.name === "web_search" || block.name === "web_fetch") writing.set(event.index, { id: block.id, name: block.name, input: block.input, json: "" });
        } else if (block.type === "web_search_tool_result" || block.type === "web_fetch_tool_result") {
          const name = turn.web.get(block.tool_use_id);
          turn.web.delete(block.tool_use_id);
          if (name) emit({ t: "tool_result", name, ok: Array.isArray(block.content) || !block.content.type.endsWith("_error") });
        } else if (block.type === "thinking") emit({ t: "status", text: "Thinking…" });
        else if (block.type === "fallback") emit({ t: "status", text: `Continuing with ${block.to.model}.` });
      } else if (event.type === "content_block_delta" && event.delta.type === "text_delta" && event.delta.text) {
        emit({ t: "text", text: (turn.newBlock ? "\n\n" : "") + event.delta.text });
        turn.text = true;
        turn.newBlock = false;
      } else if (event.type === "content_block_delta" && event.delta.type === "input_json_delta") {
        const call = writing.get(event.index);
        if (call) call.json += event.delta.partial_json;
      } else if (event.type === "content_block_stop") {
        const call = writing.get(event.index);
        if (!call) continue;
        writing.delete(event.index);
        turn.web.set(call.id, call.name);
        emit({ t: "tool", name: call.name, summary: lookedUp(call) });
      }
    }
    return stream.finalMessage();
  }

  private async callTool(conv: Conversation, call: BetaToolUseBlock, emit: (e: JobEvent) => void, signal: AbortSignal): Promise<BetaToolResultBlockParam> {
    emit({ t: "tool", name: call.name, summary: JSON.stringify(call.input ?? {}).slice(0, 160) });
    try {
      // The MCP server validates the input against the tool's schema and reports errors as results.
      const res = await conv.mcp.callTool({ name: call.name, arguments: (call.input ?? {}) as Record<string, unknown> }, undefined, { signal, timeout: 90_000 });
      // Text, and images (photo_view) as images Claude sees; anything else as its JSON.
      const content = (res.content as any[] ?? []).map((c): BetaTextBlockParam | BetaImageBlockParam =>
        c.type === "image" && typeof c.data === "string" && IMAGE_TYPES.includes(c.mimeType)
          ? { type: "image", source: { type: "base64", media_type: c.mimeType, data: c.data } }
          : { type: "text", text: c.type === "text" ? String(c.text) : JSON.stringify(c) });
      return { type: "tool_result", tool_use_id: call.id, content: content.length ? content : "(no output)", ...(res.isError ? { is_error: true } : {}) };
    } catch (err: any) {
      if (signal.aborted) throw err;
      return { type: "tool_result", tool_use_id: call.id, content: `Error: ${err.message}`, is_error: true };
    }
  }

  /** The conversation's state, created on its first message. A new token (server restart) reconnects. */
  private async conversation(job: EngineJob, signal: AbortSignal): Promise<Conversation> {
    if (!/^[\w-]{1,100}$/.test(job.conversation)) throw new Error("Bad conversation id.");
    const existing = this.conversations.get(job.conversation);
    if (existing && existing.token === job.mcp.token) return existing;
    const mcp = new Client({ name: "llacer-api-engine", version: "1" });
    await mcp.connect(new StreamableHTTPClientTransport(new URL(job.mcp.url), { requestInit: { headers: { Authorization: `Bearer ${job.mcp.token}` } } }), { signal });
    if (existing) {
      void existing.mcp.close();
      existing.mcp = mcp;
      existing.token = job.mcp.token;
      return existing;
    }
    const { tools } = await mcp.listTools(undefined, { signal });
    const web = job.research ? "none" : webFor("api");
    const conv: Conversation = {
      token: job.mcp.token, model: this.model, effort: this.effort, mcp, history: [], web, prompt: job.research?.prompt,
      tools: [...(web !== "none" ? webTools(this.model) : []), ...tools.map((t, i): BetaTool => ({
        name: t.name,
        description: t.description ?? "",
        input_schema: t.inputSchema as BetaTool["input_schema"],
        // The breakpoint on the last tool caches the whole (deterministic) tool list.
        ...(i === tools.length - 1 ? { cache_control: { type: "ephemeral" } } : {}),
      }))],
    };
    this.conversations.set(job.conversation, conv);
    return conv;
  }

  close(conversation: string): void {
    const conv = this.conversations.get(conversation);
    if (!conv) return;
    clearTimeout(conv.idle);
    this.conversations.delete(conversation);
    void conv.mcp.close().catch(() => {});
    this.opts.onClose?.(conversation);
  }

  stop(): void {
    for (const id of [...this.conversations.keys()]) this.close(id);
  }
}

/**
 * An assistant turn as it goes back into the history. After a mid-reply refusal fallback, the
 * declined model's thinking and tool calls before the last `fallback` marker are left out, and so
 * are those calls' results (its text stays, as the fallback model saw it). Otherwise the content
 * goes back unchanged, so thinking blocks stay valid.
 */
export function echo(content: BetaContentBlock[]): BetaContentBlockParam[] {
  const boundary = content.findLastIndex((b) => b.type === "fallback");
  if (boundary < 0) return content as BetaContentBlockParam[];
  const internal = new Set(["thinking", "redacted_thinking", "tool_use", "server_tool_use"]);
  const dropped = new Set(content.slice(0, boundary).filter((b) => b.type === "tool_use" || b.type === "server_tool_use").map((b) => b.id));
  return content.filter((b, i) => i >= boundary
    || !(internal.has(b.type) || ("tool_use_id" in b && dropped.has(b.tool_use_id)))) as BetaContentBlockParam[];
}

/** What a web call looked up: its query or URL, plain. */
function lookedUp(call: { name: WebTool; input: unknown; json: string }): string {
  let input = call.input as Record<string, unknown> | null | undefined;
  try { if (call.json) input = JSON.parse(call.json); } catch { /* cut off: the line shows without it */ }
  return String(input?.[call.name === "web_search" ? "query" : "url"] ?? "").slice(0, 160);
}

/**
 * Searches, and page reads, that one model request may make (each search is billed). A turn can
 * take several requests; the prompt asks for at most five searches in all.
 */
const WEB_MAX_USES = 5;

/**
 * The server's web search and fetch (LLACER_WEB). Models that have them use the dynamic-filtering
 * versions; older ones the basic ones.
 */
export function webTools(model: string): BetaToolUnion[] {
  const dynamic = /^claude-(fable|mythos|opus-5|opus-4-[6-9]|sonnet-5|sonnet-4-6)/.test(model);
  return dynamic
    ? [{ type: "web_search_20260209", name: "web_search", max_uses: WEB_MAX_USES }, { type: "web_fetch_20260209", name: "web_fetch", max_uses: WEB_MAX_USES }]
    : [{ type: "web_search_20250305", name: "web_search", max_uses: WEB_MAX_USES }, { type: "web_fetch_20250910", name: "web_fetch", max_uses: WEB_MAX_USES }];
}

/** The SDK's errors, said plainly. */
function describe(err: any): string {
  if (err instanceof Anthropic.AuthenticationError) return "The Claude API rejected ANTHROPIC_API_KEY (401). Check the key in Settings → Assistant, or restart llacer after changing the variable.";
  if (err instanceof Anthropic.PermissionDeniedError) return `The API key can't use this model (403): ${err.message}`;
  if (err instanceof Anthropic.NotFoundError) return `The Claude API doesn't know this model (404). Check it in Settings → Assistant (or LLACER_API_MODEL). ${err.message}`;
  if (err instanceof Anthropic.RateLimitError) return "The Claude API is rate limiting this key (429). Wait a minute and try again.";
  if (err instanceof Anthropic.APIConnectionError) return `Can't reach the Claude API: ${err.message}`;
  if (err instanceof Anthropic.APIError) return `Claude API error${err.status ? ` (${err.status})` : ""}: ${err.message}`;
  return err?.message ?? String(err);
}
