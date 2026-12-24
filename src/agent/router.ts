// Picks the engine for each turn. Claude Code (the user's subscription) whenever it's
// available. Otherwise, with an API key configured, the API engine, but only once the user
// has said yes for this conversation: until then the turn doesn't run and the chat asks
// (`approval_needed`). The yes lives in the server's memory for that one conversation, never
// for the next. Without a key, the turn ends with how to get Claude Code working again.
//
// A conversation that's already running on the API stays there while its history lasts:
// moving it back to Claude Code would lose what was said.
import { FIX_CLAUDE_CODE, type Availability, type EngineId, type JobEvent } from "../shared/api.ts";
import type { ApiEngine } from "./api.ts";
import type { Engine, EngineJob } from "./engine.ts";

export interface RouterOptions {
  claudeCode: Engine;
  /** Used only while it has a key. */
  api?: ApiEngine;
}

export class EngineRouter implements Engine {
  readonly id: EngineId = "claude-code";
  private claudeCode: Engine;
  private api?: ApiEngine;

  constructor(opts: RouterOptions) {
    this.claudeCode = opts.claudeCode;
    this.api = opts.api;
  }

  /** Claude Code's availability, plus whether the API fallback is ready. */
  async availability(): Promise<Availability> {
    const cc = await this.claudeCode.availability();
    const api = this.api && (await this.api.availability()).ok ? { model: this.api.model, effort: this.api.effort } : undefined;
    return { ...cc, ...(api ? { api } : {}) };
  }

  async run(job: EngineJob, emit: (e: JobEvent) => void, signal: AbortSignal): Promise<void> {
    if (this.api?.has(job.conversation)) return this.api.run(job, emit, signal);
    const cc = await this.claudeCode.availability();
    if (cc.ok) return this.claudeCode.run(job, emit, signal);
    const reason = cc.reason ?? "Claude Code isn't available.";
    if (!this.api || !(await this.api.availability()).ok) {
      emit({ t: "result", ok: false, error: `Claude Code isn't available: ${reason}\n\n${FIX_CLAUDE_CODE}` });
      return;
    }
    if (!job.api_approved) {
      emit({ t: "approval_needed", engine: "api", reason, model: this.api.model });
      emit({ t: "result", ok: false, error: "Waiting for your OK to use API credits." });
      return;
    }
    this.claudeCode.close(job.conversation); // anything it still held of this conversation
    emit({ t: "status", text: `Using API credits (${this.api.model})…` });
    return this.api.run(job, emit, signal);
  }

  close(conversation: string): void {
    this.claudeCode.close(conversation);
    this.api?.close(conversation);
  }

  reload(): void {
    this.claudeCode.reload?.();
    this.api?.reload();
  }

  stop(): void {
    this.claudeCode.stop();
    this.api?.stop();
  }
}
