// Types shared by the server (src/server), the engines (src/agent) and the web app (web/).
// Type-only plus a few constants, so the web app can import it without pulling in Node code.

export const JOB_MODES = ["ask", "journal", "private"] as const;
/** Ask is read-only, Journal writes, Private writes encrypted. A conversation keeps its mode. */
export type JobMode = (typeof JOB_MODES)[number];

/** What an engine reports while Claude works; the browser renders these. */
export type JobEvent =
  | { t: "text"; text: string }
  | { t: "tool"; name: string; summary?: string }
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
}

export interface JobCreated {
  id: string;
  conversation: string;
  mode: JobMode;
  engine: EngineStatus;
}

/** State-changing API calls must carry this header (on top of the SameSite cookie). */
export const CSRF_HEADER = "x-llacer";
