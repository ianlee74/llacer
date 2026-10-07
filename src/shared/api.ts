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
  | { t: "result"; ok: boolean; turns?: number; duration_ms?: number; error?: string };

export type EngineId = "claude-code" | "api";

export interface Availability {
  ok: boolean;
  reason?: string;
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
}

export interface JobRequest {
  conversation?: string;
  mode: JobMode;
  text: string;
  /** Spoken, and the reply will be read aloud, so Claude answers briefly, for the ear. */
  voice?: boolean;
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

/** State-changing API calls must carry this header (on top of the SameSite cookie). */
export const CSRF_HEADER = "x-llacer";
