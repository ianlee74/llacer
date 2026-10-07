// An engine runs one conversation turn with Claude and reports what happens as JobEvents.
// ClaudeCodeEngine (claude -p, the user's subscription) is the only one so far; the API-key
// engine plugs in next to it. Both reach llacer's tools through the server's /mcp endpoint
// with the conversation's token, so they see the same tools and the same policy.
import type { Availability, EngineId, JobEvent, JobMode } from "../shared/api.ts";

/** One turn, as the worker receives it from the server. */
export interface EngineJob {
  id: string;
  conversation: string;
  mode: JobMode;
  text: string;
  /** Spoken, and the reply will be read aloud. */
  voice?: boolean;
  /** The MCP endpoint and this conversation's bearer token (which carries the mode). */
  mcp: { url: string; token: string };
}

export interface Engine {
  readonly id: EngineId;
  /** Learned from real runs and cheap local checks, never by spending a model call. */
  availability(): Promise<Availability>;
  /** One conversation turn. Resolves when the turn's result is in; rejects if the engine failed. */
  run(job: EngineJob, emit: (e: JobEvent) => void, signal: AbortSignal): Promise<void>;
  /** Drops the conversation's state (its process, its history). */
  close(conversation: string): void;
  /** Closes every conversation. */
  stop(): void;
}
