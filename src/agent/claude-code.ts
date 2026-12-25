// The Claude Code engine: each conversation runs in one `claude -p` process, so the work uses
// the user's Claude subscription rather than API credits. The process keeps running between
// messages (stream-json in and out), so follow-ups continue it. Sessions aren't persisted, so
// no transcript is written to disk. llacer's tools come from the server's /mcp endpoint,
// reached with the conversation's bearer token.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { appDataDir, readAppConfig, type AppConfig } from "../core/app-config.ts";
import type { Availability, JobEvent } from "../shared/api.ts";
import type { Engine, EngineJob } from "./engine.ts";
import { TurnTimer } from "./timing.ts";
import { systemPrompt, toolPolicy, userContent, webFor } from "./prompts.ts";
import { CONNECTORS, RESEARCH_ENV, listServers, planConnector, researchFlags, wrongTools, type ConnectorPlan, type ResearchFlags } from "./connectors.ts";

export interface ClaudeCodeOptions {
  /** The Claude Code command; a list adds leading arguments (tests use a fake). */
  claude?: string | string[];
  /** Default: $LLACER_CLAUDE_MODEL, else claude-sonnet-5-5. "default": Claude Code's own default model. */
  model?: string;
  /** Default: $LLACER_CLAUDE_EFFORT, else medium. "default": Claude Code's own. */
  effort?: string;
  /** Close a conversation's Claude process after this long without a message. */
  idleMs?: number;
  /** Where Claude runs: an empty folder, so no project CLAUDE.md or settings leak in. */
  workDir?: string;
  /** Called when a conversation's process is gone (idle, crashed or stopped). */
  onClose?: (conversation: string) => void;
  log?: (msg: string) => void;
}

interface Conversation {
  proc: ChildProcess;
  token: string;
  configFile: string;
  promptFile: string;
  settingsFile?: string;
  idle?: NodeJS.Timeout;
  /** Handles stdout lines for the turn in progress. */
  onLine?: (msg: any) => void;
  onExit?: (why: string) => void;
  stderr: string;
}

export const DEFAULT_CLAUDE_MODEL = "claude-sonnet-5-5";
export const DEFAULT_CLAUDE_EFFORT = "medium";
export const CLAUDE_EFFORTS = ["default", "low", "medium", "high", "xhigh", "max"];

/**
 * The chat's model and effort, checked: the options, else the environment, else Settings → Assistant
 * (config.json). They don't follow the user's own Claude Code settings.
 */
export function claudeSettings(opts: { model?: string; effort?: string } = {}, env: NodeJS.ProcessEnv = process.env, config: AppConfig = env === process.env ? readAppConfig() : {}): { model: string; effort: string } {
  const model = (opts.model ?? env.LLACER_CLAUDE_MODEL ?? "").trim() || config.claude_model || DEFAULT_CLAUDE_MODEL;
  const saved = CLAUDE_EFFORTS.includes(config.claude_effort ?? "") ? config.claude_effort : undefined;
  const effort = (opts.effort ?? env.LLACER_CLAUDE_EFFORT ?? "").trim().toLowerCase() || saved || DEFAULT_CLAUDE_EFFORT;
  if (!CLAUDE_EFFORTS.includes(effort)) throw new Error(`LLACER_CLAUDE_EFFORT must be one of ${CLAUDE_EFFORTS.join(", ")} (got "${effort}").`);
  return { model, effort };
}

const VERSION_TTL_MS = 60_000;
const SIGNED_OUT = "Claude Code isn't signed in. Run `claude` in a terminal and /login, then try again.";
// `claude auth status` reports a token as signed in without checking it, so a revoked one
// (a newer setup-token, a sign-out, revoked sessions on claude.ai) only shows up here.
const TOKEN_REJECTED = "Claude Code rejected CLAUDE_CODE_OAUTH_TOKEN: it was revoked or has expired. Running "
  + "`claude setup-token` again, signing out of Claude, or revoking sessions on claude.ai revokes it before its year is up. "
  + "Make a new one with `claude setup-token`, update the secret, then restart llacer "
  + "(`llacer serve`, or `schtasks /End /TN llacer` then `schtasks /Run /TN llacer` for `llacer service`). "
  + "Where you can run /login, you can unset the variable instead.";
const AUTH_ERROR = /Failed to authenticate|OAuth|\/login|\b401\b/i;

export class ClaudeCodeEngine implements Engine {
  readonly id = "claude-code" as const;
  private opts: ClaudeCodeOptions & { idleMs: number; workDir: string };
  private conversations = new Map<string, Conversation>();
  private version: { result: Availability; at: number } | null = null;
  /** Set by a run that hit a 401; cleared by the next successful turn. */
  private authFailure: string | null = null;

  constructor(opts: ClaudeCodeOptions = {}) {
    this.opts = { ...opts, idleMs: opts.idleMs ?? 15 * 60_000, workDir: opts.workDir ?? path.join(appDataDir(), "worker") };
    mkdirSync(this.opts.workDir, { recursive: true });
  }

  private get command(): [string, string[]] {
    const [cmd, ...pre] = Array.isArray(this.opts.claude) ? this.opts.claude : [this.opts.claude ?? "claude"];
    return [cmd, pre];
  }

  /**
   * `claude --version` and `claude auth status` (cached for a minute), plus what the last real
   * runs showed. Never a model call.
   */
  async availability(): Promise<Availability> {
    if (!this.version || Date.now() - this.version.at > VERSION_TTL_MS) {
      const version = await this.checkVersion();
      const signedIn = version.ok ? await this.checkSignIn() : undefined;
      if (signedIn === true) this.authFailure = null; // signed in again since the failed run
      this.version = { result: signedIn === false ? { ok: false, reason: signInHelp() } : version, at: Date.now() };
    }
    if (!this.version.result.ok) return this.version.result;
    if (this.authFailure) return { ok: false, reason: this.authFailure };
    return this.version.result;
  }

  private async checkVersion(): Promise<Availability> {
    const [cmd] = this.command;
    const r = await this.exec(["--version"]);
    if (r.error) return { ok: false, reason: r.error.code === "ENOENT" ? notFound(cmd) : r.error.message };
    if (r.code !== 0) return { ok: false, reason: `\`${cmd} --version\` failed (exit code ${r.code}).` };
    return { ok: true, reason: r.out.trim() || undefined };
  }

  /** Whether `claude auth status` says it's signed in; undefined when it can't tell (e.g. an older CLI). */
  private async checkSignIn(): Promise<boolean | undefined> {
    const r = await this.exec(["auth", "status"]);
    try {
      const loggedIn = JSON.parse(r.out).loggedIn;
      return typeof loggedIn === "boolean" ? loggedIn : undefined;
    } catch {
      return undefined;
    }
  }

  private exec(args: string[]): Promise<{ code: number | null; out: string; error?: NodeJS.ErrnoException }> {
    const [cmd, pre] = this.command;
    return new Promise((resolve) => {
      let out = "";
      const proc = spawn(cmd, [...pre, ...args], { env: childEnv(), stdio: ["ignore", "pipe", "pipe"], windowsHide: true, timeout: 15_000 });
      proc.stdout!.on("data", (d) => { out += d; });
      proc.on("error", (error) => resolve({ code: null, out, error }));
      proc.on("exit", (code) => resolve({ code, out }));
    });
  }

  async run(job: EngineJob, emit: (e: JobEvent) => void, signal: AbortSignal): Promise<void> {
    const research = job.research ? await this.researchProfile(job.research) : undefined;
    if (signal.aborted) throw new Error("Stopped.");
    const conv = this.conversation(job, emit, research);
    clearTimeout(conv.idle);
    try {
      await new Promise<void>((resolve, reject) => {
        const abort = () => { this.close(job.conversation); reject(new Error("Stopped.")); };
        if (signal.aborted) return abort();
        signal.addEventListener("abort", abort, { once: true });
        conv.onExit = (why) => { signal.removeEventListener("abort", abort); reject(new Error(why)); };
        const turn: TurnState = {};
        const timer = new TurnTimer();
        conv.onLine = (msg) => {
          // Before anything it does counts: a research job runs with exactly its own tools, or not at all.
          const wrong = research && msg.type === "system" && msg.subtype === "init" ? wrongTools(msg.tools, research.expected) : null;
          if (wrong) {
            signal.removeEventListener("abort", abort);
            conv.proc.kill();
            return reject(new Error(`${wrong}, so llacer stopped it.`));
          }
          if ((msg.type === "system" && msg.subtype === "api_retry" && msg.error_status === 401)
            || (msg.type === "result" && msg.is_error && AUTH_ERROR.test(String(msg.result)))) {
            this.authFailure = signInHelp();
          }
          timer.line(msg);
          for (const e of translate(msg, turn)) emit(e.t === "result" ? { ...e, timing: timer.result() } : e);
          if (msg.type === "result") {
            if (!msg.is_error) this.authFailure = null;
            signal.removeEventListener("abort", abort);
            resolve();
          }
        };
        conv.proc.stdin!.write(JSON.stringify({ type: "user", message: { role: "user", content: userContent(job) } }) + "\n");
      });
    } finally {
      conv.onLine = conv.onExit = undefined;
      if (research) this.close(job.conversation); // one message, and nothing kept
    }
    if (this.conversations.get(job.conversation) === conv) {
      conv.idle = setTimeout(() => this.close(job.conversation), this.opts.idleMs);
      conv.idle.unref();
    }
  }

  /** A research job's flags. For a connector the account is looked at first, every time; anything unexpected throws. */
  private async researchProfile(r: NonNullable<EngineJob["research"]>): Promise<ResearchFlags> {
    if (!r.connector) return researchFlags(undefined, r.open);
    const plan = await this.checkConnector(r.connector);
    if (!plan.ok) throw new Error(plan.reason);
    return researchFlags(plan);
  }

  /** Whether research can read this connector, and with what. No model call. */
  async checkConnector(id: NonNullable<NonNullable<EngineJob["research"]>["connector"]>): Promise<ConnectorPlan> {
    const [command, pre] = this.command;
    try {
      return planConnector(id, await listServers({ command, pre, cwd: this.opts.workDir, env: researchEnv() }));
    } catch (err: any) {
      return { ok: false, reason: `llacer couldn't check ${CONNECTORS[id].label}: ${err.code === "ENOENT" ? notFound(command) : err.message}` };
    }
  }

  /** The conversation's Claude process, started on its first message (or when its token changed). */
  private conversation(job: EngineJob, emit: (e: JobEvent) => void, research?: ResearchFlags): Conversation {
    if (!/^[\w-]{1,100}$/.test(job.conversation)) throw new Error("Bad conversation id.");
    const existing = this.conversations.get(job.conversation);
    if (existing && existing.token === job.mcp.token) return existing;
    if (existing) this.close(job.conversation); // the server restarted and issued a new token

    // The token goes in a file only this user can read, removed with the process.
    const configFile = path.join(this.opts.workDir, `mcp-${job.conversation}.json`);
    writeFileSync(configFile, JSON.stringify({
      mcpServers: { llacer: { type: "http", url: job.mcp.url, headers: { Authorization: `Bearer ${job.mcp.token}` } } },
    }, null, 2), { mode: 0o600 });
    // The system prompt goes in a file too: it's too long for a Windows command line (32,767 characters).
    const promptFile = path.join(this.opts.workDir, `prompt-${job.conversation}.md`);
    const scope = webFor("claude-code");
    const web = scope !== "none";
    writeFileSync(promptFile, job.research?.prompt ?? systemPrompt({ web: scope }), { mode: 0o600 });
    const settingsFile = research ? path.join(this.opts.workDir, `settings-${job.conversation}.json`) : undefined;
    if (research) writeFileSync(settingsFile!, JSON.stringify(research.settings), { mode: 0o600 });

    const flags = cliToolFlags({ web });
    const { model, effort } = { ...claudeSettings(this.opts), ...(job.research?.model ? { model: job.research.model } : {}), ...(job.research?.effort ? { effort: job.research.effort } : {}) };
    const args = research ? [
      "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
      "--no-session-persistence", "--mcp-config", configFile, "--settings", settingsFile!, ...research.args,
      ...(model !== "default" ? ["--model", model] : []),
      ...(effort !== "default" ? ["--effort", effort] : []),
      "--append-system-prompt-file", promptFile,
    ] : [
      "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
      "--no-session-persistence", "--permission-mode", "dontAsk",
      "--strict-mcp-config", "--mcp-config", configFile,
      "--tools", web ? WEB_TOOLS.join(",") : "", // no built-in tools (files, shell), except the web's
      "--allowedTools", flags.allowed.join(","),
      ...(flags.denied.length ? ["--disallowedTools", flags.denied.join(",")] : []),
      // The user's own Claude Code settings (model, effort, plugins, skills, output style) don't apply here.
      "--setting-sources", "", "--disable-slash-commands",
      ...(model !== "default" ? ["--model", model] : []),
      ...(effort !== "default" ? ["--effort", effort] : []),
      "--append-system-prompt-file", promptFile,
    ];
    const [cmd, pre] = this.command;
    emit({ t: "status", text: "Starting Claude…" });
    const proc = spawn(cmd, [...pre, ...args], { cwd: this.opts.workDir, env: research ? { ...researchEnv(), ...RESEARCH_ENV } : childEnv(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    const conv: Conversation = { proc, token: job.mcp.token, configFile, promptFile, settingsFile, stderr: "" };
    this.conversations.set(job.conversation, conv);
    proc.stdin!.on("error", () => {}); // a write after the process died surfaces through "exit"
    proc.stderr!.on("data", (d) => { conv.stderr = (conv.stderr + d).slice(-2000); });
    createInterface({ input: proc.stdout! }).on("line", (line) => {
      if (!line.trim()) return;
      let msg: any;
      try { msg = JSON.parse(line); } catch { return; }
      conv.onLine?.(msg);
    });
    let ended = false;
    const end = (why: string) => {
      if (ended) return;
      ended = true;
      this.forget(job.conversation, conv);
      conv.onExit?.(`${why}${conv.stderr.trim() ? `: ${conv.stderr.trim()}` : ""}`);
    };
    proc.on("error", (err: any) => {
      if (err.code === "ENOENT") this.version = { result: { ok: false, reason: notFound(cmd) }, at: Date.now() };
      end(err.code === "ENOENT" ? notFound(cmd) : err.message);
    });
    proc.on("exit", (code) => end(`Claude exited (code ${code})`));
    return conv;
  }

  /** Removes a conversation's bookkeeping once its process is gone or going. */
  private forget(conversation: string, conv: Conversation): void {
    clearTimeout(conv.idle);
    rmSync(conv.configFile, { force: true });
    rmSync(conv.promptFile, { force: true });
    if (conv.settingsFile) rmSync(conv.settingsFile, { force: true });
    if (this.conversations.get(conversation) !== conv) return;
    this.conversations.delete(conversation);
    this.opts.onClose?.(conversation);
  }

  close(conversation: string): void {
    const conv = this.conversations.get(conversation);
    if (!conv) return;
    this.forget(conversation, conv);
    conv.proc.stdin!.end();
    setTimeout(() => conv.proc.kill(), 5_000).unref();
  }

  stop(): void {
    for (const id of [...this.conversations.keys()]) this.close(id);
  }
}

function notFound(cmd: string): string {
  return `Claude Code (${cmd}) not found. Install it, or pass --claude <path>.`;
}

/** Claude Code's built-in web tools (LLACER_WEB); the prompt says what they may be used for. */
export const WEB_TOOLS = ["WebSearch", "WebFetch"];

/** Their names in the chat's events (the same as the API engine's), and the input that says what was looked up. */
const WEB_EVENTS = new Map([
  ["WebSearch", { name: "web_search", input: "query" }],
  ["WebFetch", { name: "web_fetch", input: "url" }],
]);

/** The chat's tool policy as Claude Code flags (the /mcp endpoint enforces it as well). */
export function cliToolFlags(opts: { web?: boolean } = {}): { allowed: string[]; denied: string[] } {
  const policy = toolPolicy();
  const prefix = (t: string) => `mcp__llacer__${t}`;
  const allowed = policy.allow ? policy.allow.map(prefix) : ["mcp__llacer"];
  return { allowed: opts.web ? [...allowed, ...WEB_TOOLS] : allowed, denied: (policy.deny ?? []).map(prefix) };
}

/**
 * The environment without a parent Claude Code session's variables. When `llacer serve` is
 * started from inside Claude Code, those would point the child at the parent's session (its
 * API proxy and tokens) instead of the CLI's own claude.ai login.
 *
 * ANTHROPIC_API_KEY (and ANTHROPIC_AUTH_TOKEN) are left out too: Claude Code would use the key
 * instead of the subscription, spending API credits without the user's per-conversation OK.
 * The key is for the API engine only.
 *
 * CLAUDE_CODE_OAUTH_TOKEN (from `claude setup-token`) is kept unless llacer was started from
 * inside Claude Code: it's the operator's own subscription sign-in, for a container or server
 * where no one can run /login.
 */
export function childEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const nested = !!env.CLAUDECODE;
  return Object.fromEntries(Object.entries(env).filter(([k]) =>
    (!nested && k === "CLAUDE_CODE_OAUTH_TOKEN")
    || !(k === "CLAUDECODE" || k.startsWith("CLAUDE_CODE_") || k.startsWith("CLAUDE_AGENT_SDK_")
      || k === "ANTHROPIC_API_KEY" || k === "ANTHROPIC_AUTH_TOKEN" || (nested && k === "ANTHROPIC_BASE_URL"))));
}

/**
 * childEnv() for research: also without llacer's own settings and keys (LLACER_*), and of Claude's
 * variables only the sign-in (as childEnv() decides) and where its settings folder is.
 */
export function researchEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(childEnv(env)).filter(([k]) =>
    !k.startsWith("LLACER_") && (!k.startsWith("CLAUDE_") || k === "CLAUDE_CODE_OAUTH_TOKEN" || k === "CLAUDE_CONFIG_DIR")));
}

/** How to sign Claude Code in again: a new setup-token when it runs on one, else /login. */
export function signInHelp(env: NodeJS.ProcessEnv = process.env): string {
  return childEnv(env).CLAUDE_CODE_OAUTH_TOKEN?.trim() ? TOKEN_REJECTED : SIGNED_OUT;
}

/** Adds what to do about errors with a known cause. */
export function explain(error: string): string {
  if (AUTH_ERROR.test(error)) return `${error}\n\n${signInHelp()}`;
  if (/thinking\.type\.enabled\\?" is not supported/.test(error)) {
    return `${error}\n\nYour Claude Code CLI is too old for the current model. Run \`claude update\`, then restart \`llacer serve\`.`;
  }
  return error;
}

/** What translate() remembers within one turn. */
export interface TurnState {
  /** Some text has been shown. */
  text?: boolean;
  /** A text block started after earlier text: its first words start a new paragraph. */
  newBlock?: boolean;
  /** Web calls waiting for their result: id → the name shown. (The server reports llacer's own tools.) */
  web?: Map<string, string>;
}

/**
 * Claude Code's stream-json messages → the few events the UI shows. Text blocks (a new one
 * follows each tool call) are separated by a paragraph break, so "I'll look that up." and the
 * answer after it don't run together.
 */
export function translate(msg: any, turn: TurnState = {}): JobEvent[] {
  if (msg.type === "stream_event" && msg.event?.type === "content_block_start" && msg.event.content_block?.type === "text") {
    if (turn.text) turn.newBlock = true;
    return [];
  }
  if (msg.type === "stream_event" && msg.event?.type === "content_block_delta" && msg.event.delta?.type === "text_delta") {
    const text = String(msg.event.delta.text ?? "");
    if (!text) return [];
    const lead = turn.newBlock ? "\n\n" : "";
    turn.text = true;
    turn.newBlock = false;
    return [{ t: "text", text: lead + text }];
  }
  if (msg.type === "assistant") {
    return (msg.message?.content ?? []).filter((c: any) => c.type === "tool_use").map((c: any) => {
      const web = WEB_EVENTS.get(c.name);
      if (web) {
        (turn.web ??= new Map()).set(c.id, web.name);
        return { t: "tool" as const, name: web.name, summary: String(c.input?.[web.input] ?? "").slice(0, 160) };
      }
      return {
        t: "tool" as const,
        name: String(c.name).replace(/^mcp__llacer__/, ""),
        summary: JSON.stringify(c.input ?? {}).slice(0, 160),
      };
    });
  }
  if (msg.type === "user" && Array.isArray(msg.message?.content)) {
    return msg.message.content.flatMap((c: any): JobEvent[] => {
      const name = c.type === "tool_result" ? turn.web?.get(c.tool_use_id) : undefined;
      if (!name) return [];
      turn.web!.delete(c.tool_use_id);
      return [{ t: "tool_result", name, ok: !c.is_error }];
    });
  }
  if (msg.type === "system" && msg.subtype === "api_retry") {
    const auth = msg.error_status === 401 ? ` ${signInHelp()}` : "";
    return [{ t: "status", text: `Claude API error (${msg.error ?? msg.error_status}), retry ${msg.attempt} of ${msg.max_retries}.${auth}` }];
  }
  if (msg.type === "result") {
    return [{ t: "result", ok: !msg.is_error, turns: msg.num_turns, duration_ms: msg.duration_ms, error: msg.is_error ? explain(String(msg.result ?? msg.subtype)) : undefined }];
  }
  return [];
}
