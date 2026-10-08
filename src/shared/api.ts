// Types shared by the server (src/server), the engines (src/agent) and the web app (web/).
// Type-only plus a few constants, so the web app can import it without pulling in Node code.

export const JOB_MODES = ["ask", "journal", "private"] as const;
/** Ask is read-only, Journal writes, Private writes encrypted. A conversation keeps its mode. */
export type JobMode = (typeof JOB_MODES)[number];

/** Something a tool touched, as the UI links it (`llacer:entry/<id>`, `llacer:topic/<slug>`) or lists it (a to-do). */
export interface VaultRef {
  kind: "entry" | "topic" | "todo";
  id: string;
  title?: string;
  /** Topic type (people, places…) or to-do type (question, task, gap). */
  type?: string;
  private?: boolean;
}

/**
 * What happens while Claude works; the browser renders these. The engine reports text, tool
 * calls, status and the result. The server's /mcp endpoint adds what the tools did
 * (`tool_result`) and when private data was left out or an unlock was asked for (`unlock_needed`).
 */
export type JobEvent =
  | { t: "text"; text: string }
  | { t: "tool"; name: string; summary?: string }
  | { t: "tool_result"; name: string; ok: boolean; ref?: VaultRef; change?: "created" | "updated" | "resolved" }
  /** `waiting`: a tool is waiting for the unlock right now (request_unlock). Otherwise a result left private data out. */
  | { t: "unlock_needed"; tool: string; waiting?: boolean }
  | { t: "status"; text: string }
  /**
   * From the router: Claude Code isn't available, and the API key may only be used once the user
   * says so for this conversation. The turn didn't run; sending it again with `approve_api` does.
   */
  | { t: "approval_needed"; engine: "api"; reason: string; model: string }
  /** From the API engine, once per turn: what the turn used and roughly what it cost. */
  | { t: "usage"; usage: TurnUsage }
  | { t: "result"; ok: boolean; turns?: number; duration_ms?: number; error?: string };

/** Tokens one turn used through the API key, and an estimate of their price. */
export interface TurnUsage {
  /** The model that answered (a refusal fallback can differ from the configured one). */
  model: string;
  /** Model requests in the turn (one per tool round). */
  requests: number;
  /** Uncached input. */
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  /** Estimated US dollars at list prices; absent for a model without a known price. */
  cost_usd?: number;
}

export type EngineId = "claude-code" | "api";

export interface Availability {
  ok: boolean;
  reason?: string;
  /**
   * An API-key fallback is ready. It's only used while Claude Code is unavailable, and only after
   * the user approves it for the conversation.
   */
  api?: ApiFallback;
}

export interface ApiFallback {
  model: string;
  effort: string;
}

/** What the server knows about the engine: the worker's last report, and whether it's polling. */
export interface EngineStatus extends Availability {
  id: EngineId | null;
  online: boolean;
}

export interface ContextResponse {
  now: string;
  private_tier: "unlocked" | "locked" | "not set up";
  unlock_seconds_left: number;
  counts: { entries: number; topics: number; tags: number };
  todos: Record<string, number>;
  engine: EngineStatus;
  access: Access;
}

/**
 * How this browser reaches llacer: on the PC itself (launch-link cookie), or from another
 * device through the public host name, signed in with a passkey.
 */
export type Access =
  | { where: "local" }
  | {
    where: "remote";
    /** The passkey this browser signed in with. */
    passkey: string;
    /** How long a remote unlock lasts. */
    unlock_minutes: number;
    /** Seconds left in which the last passkey check still counts for unlocking (0: check again first). */
    passkey_fresh_seconds: number;
  };

/** GET /api/auth, which answers without signing in. */
export interface AuthState {
  where: "local" | "remote";
  signed_in: boolean;
  /** Remote only: enrolled passkeys (none yet: `brain passkey add` on the PC). */
  passkeys?: number;
  /** The public origin, when remote access is set up. */
  remote_origin?: string;
}

export interface JobRequest {
  conversation?: string;
  mode: JobMode;
  text: string;
  /** Spoken, and the reply will be read aloud, so Claude answers briefly, for the ear. */
  voice?: boolean;
  /**
   * The user agreed to use API credits for this conversation (asked by an `approval_needed`
   * event). Kept in the server's memory for this conversation only.
   */
  approve_api?: boolean;
}

/** A suggested prompt for Converse, from the To Do list and the interview agenda. */
export interface Suggestion {
  /** A small label, e.g. "Question · to-do". */
  label: string;
  /** What the card shows. */
  title: string;
  /** What's sent when it's tapped. */
  text: string;
  mode: JobMode;
}

/** Titles and types for `llacer:` links, so chips get their topic type's color. */
export interface RefsResponse {
  topics: Record<string, { title: string; type: string }>;
  entries: Record<string, { title: string; occurred: string; private?: boolean }>;
}

/** A quick look at what a chip points to. */
export interface Peek {
  kind: "topic" | "entry";
  id: string;
  title: string;
  type?: string;
  /** Dates, tags or aliases, on one line. */
  meta?: string;
  text?: string;
  private?: boolean;
  /** A private entry while the private tier is locked. */
  locked?: boolean;
}

export interface UnlockRequest {
  /** The vault passphrase, typed into the web app's unlock dialog. Without it, the passphrase page opens on the PC. */
  passphrase?: string;
}

export interface JobCreated {
  id: string;
  conversation: string;
  mode: JobMode;
  engine: EngineStatus;
}

/** What to do when Claude Code isn't available (the router's error, and the chat after a "no" to API credits). */
export const FIX_CLAUDE_CODE = [
  "To use your Claude subscription, install Claude Code (https://claude.com/claude-code), run `claude` in a terminal and sign in with /login, then send the message again. If it's installed somewhere else, start `brain serve --claude <path>`.",
  "Or set ANTHROPIC_API_KEY before starting `brain serve` to use API credits instead; llacer asks before using them.",
].join("\n\n");

/** State-changing API calls must carry this header (on top of the SameSite cookie). */
export const CSRF_HEADER = "x-llacer";
