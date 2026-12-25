// An engine runs one conversation turn with Claude and reports what happens as JobEvents.
// ClaudeCodeEngine (claude -p, the user's subscription) is preferred; ApiEngine (an API key)
// is the fallback, and EngineRouter picks between them. Both reach llacer's tools through the
// server's /mcp endpoint with the conversation's token, so they see the same tools and policy.
import type { Availability, ConnectorId, EngineId, JobEvent, Opening } from "../shared/api.ts";

/** One turn, as the worker receives it from the server. */
export interface EngineJob {
  id: string;
  conversation: string;
  text: string;
  /** Spoken, and the reply will be read aloud. */
  voice?: boolean;
  /** llacer asked first (an idea from the rail): the question, and what it's about. This message answers it. */
  opening?: Opening;
  /** Photos sent with the message: the upload's id (its [photo …] mark in the text) and its bytes, base64. */
  photos?: { id: string; type: string; data: string }[];
  /** The MCP endpoint and this conversation's bearer token. */
  mcp: { url: string; token: string };
  /** The user agreed to use API credits for this conversation. */
  api_approved?: boolean;
  /**
   * What was said before, when Claude no longer holds the conversation (it went idle, or the
   * server restarted): the turns so far, or "locked" when they're private and the vault is locked.
   */
  history?: { opening?: string; text: string; reply: string }[] | "locked";
  /**
   * `history` is only the start of the conversation, which Claude was told it couldn't have (it
   * was private and locked then). It holds every turn since.
   */
  history_earlier?: boolean;
  /**
   * A research job (src/server/research.ts), not a chat: one message with its own prompt and tools,
   * and nothing kept afterwards. `connector`: it reads Gmail or the calendar through the Claude account
   * (Claude Code only). `open`: it has emails from an account connected in llacer, and research_open.
   */
  research?: { prompt: string; connector?: ConnectorId; open?: boolean; model?: string; effort?: string };
  /** An earlier attempt at this turn was cut off mid-answer: some of its tool calls may have run. */
  interrupted?: boolean;
}

export interface Engine {
  readonly id: EngineId;
  /** Learned from real runs and cheap local checks, never by spending a model call. */
  availability(): Promise<Availability>;
  /** One conversation turn. Resolves when the turn's result is in; rejects if the engine failed. */
  run(job: EngineJob, emit: (e: JobEvent) => void, signal: AbortSignal): Promise<void>;
  /** Drops the conversation's state (its process, its history). */
  close(conversation: string): void;
  /** Settings → Assistant changed (src/server/ai-settings.ts). */
  reload?(): void;
  /** Closes every conversation. */
  stop(): void;
}
