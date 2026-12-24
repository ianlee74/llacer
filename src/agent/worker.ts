// The worker: long-polls the server for chat turns and runs each with an engine. It only makes
// outbound HTTP calls, so it can run in `llacer serve`'s process or elsewhere (`llacer worker`).
// One turn at a time, so a burst of messages can't flood the user's usage limits. Idle, it
// costs nothing: polling is plain HTTP, no model calls.
import type { JobEvent } from "../shared/api.ts";
import { timingLine } from "./timing.ts";
import type { Engine, EngineJob } from "./engine.ts";

export interface WorkerOptions {
  /** The server's origin, e.g. http://127.0.0.1:4823 */
  url: string;
  /** The server's worker token. */
  token: string;
  engine: Engine;
  log?: (msg: string) => void;
  /**
   * Where the server is now, asked while it can't be reached or turns the token down: a
   * restarted server has a new token (and maybe a new port). Null: not known yet.
   */
  locate?: () => Promise<{ url: string; token: string } | null>;
}

export class Worker {
  private opts: WorkerOptions & { log: (msg: string) => void };
  private stopped = false;
  private abort = new AbortController();

  constructor(opts: WorkerOptions) {
    this.opts = { ...opts, log: opts.log ?? (() => {}) };
  }

  async run(): Promise<void> {
    this.opts.log(`Worker polling ${this.opts.url} (${this.opts.engine.id})`);
    await this.report();
    while (!this.stopped) {
      let job: EngineJob | null = null;
      try {
        const res = await fetch(`${this.opts.url}/worker/next`, { headers: this.headers(), signal: this.abort.signal });
        if (res.status === 401) throw new Error("The server rejected the worker token (was it restarted?).");
        if (res.status === 200) job = await res.json();
        else if (res.status !== 204) throw new Error(`Server answered ${res.status}`);
      } catch (err: any) {
        if (this.stopped) break;
        this.opts.log(`Can't reach the server: ${err.message}. Retrying in 5s.`);
        await new Promise((r) => setTimeout(r, 5_000));
        await this.relocate();
        continue;
      }
      if (job) {
        await this.handle(job);
        await this.report();
      }
    }
  }

  /** Follows a restarted server to its new address and token. */
  private async relocate(): Promise<void> {
    const where = await this.opts.locate?.().catch(() => null);
    if (!where || (where.url === this.opts.url && where.token === this.opts.token)) return;
    this.opts.url = where.url;
    this.opts.token = where.token;
    this.opts.log(`Found the server again at ${where.url}.`);
    await this.report();
  }

  stop(): void {
    this.stopped = true;
    this.abort.abort();
    this.opts.engine.stop();
  }

  /** Settings → AI changed: the engines read it again, and the web app hears what's ready now. */
  async reload(): Promise<void> {
    this.opts.engine.reload?.();
    await this.report();
  }

  /** Tells the server whether the engine can run (shown in the UI). */
  private async report(): Promise<void> {
    const a = await this.opts.engine.availability();
    await this.post("/worker/status", { engine: this.opts.engine.id, ok: a.ok, reason: a.reason, api: a.api });
  }

  /** The server drops the conversation's MCP token once its engine state is gone. */
  conversationClosed(conversation: string): void {
    if (!this.stopped) void this.post(`/worker/conversations/${encodeURIComponent(conversation)}/closed`, {});
  }

  private headers(): Record<string, string> {
    return { Authorization: `Bearer ${this.opts.token}`, "Content-Type": "application/json" };
  }

  /** The server's answer, when it's JSON. */
  private async post(pathname: string, data: unknown): Promise<any> {
    try {
      const res = await fetch(`${this.opts.url}${pathname}`, { method: "POST", headers: this.headers(), body: JSON.stringify(data) });
      return await res.json().catch(() => null);
    } catch (err: any) {
      this.opts.log(`Lost an update for the server: ${err.message}`);
      return null;
    }
  }

  private async handle(job: EngineJob): Promise<void> {
    this.opts.log(`Job ${job.id.slice(0, 8)}`);
    // Stopping the worker stops the turn; so does the server, when the turn was stopped there.
    const turn = new AbortController();
    const stopTurn = () => turn.abort();
    this.abort.signal.addEventListener("abort", stopTurn, { once: true });
    let buffer: JobEvent[] = [];
    let sending = Promise.resolve();
    let reported = Date.now();
    // Events go every 200ms; a quiet turn still checks in every 2s, to hear whether it was stopped.
    const flush = (checkIn = false) => {
      if (!buffer.length && !(checkIn && Date.now() - reported >= 2_000)) return sending;
      reported = Date.now();
      const events = buffer;
      buffer = [];
      sending = sending.then(async () => {
        const answer = await this.post(`/worker/jobs/${job.id}/events`, { events });
        if (answer?.stop && !turn.signal.aborted) {
          this.opts.log(`Job ${job.id.slice(0, 8)} was stopped.`);
          turn.abort();
        }
      });
      return sending;
    };
    const timer = setInterval(() => void flush(true), 200);
    let result: Extract<JobEvent, { t: "result" }> | undefined;
    const emit = (e: JobEvent) => {
      if (e.t === "result") {
        result = e;
        if (e.timing) this.opts.log(`Job ${job.id.slice(0, 8)} took ${timingLine(e.timing)}`);
      }
      buffer.push(e);
    };

    let error: string | undefined;
    try {
      await this.opts.engine.run(job, emit, turn.signal);
      if (!result) error = "The engine finished without a result.";
    } catch (err: any) {
      error = err.message;
    } finally {
      this.abort.signal.removeEventListener("abort", stopTurn);
      clearInterval(timer);
      await flush();
      // Stopping cut the turn off: it isn't a failed answer. The server starts it over (with
      // the next worker, or after a restart the web app sends it again).
      if (this.stopped && error) {
        this.opts.log(`Job ${job.id.slice(0, 8)} interrupted; it starts over once a worker is back.`);
        await this.post(`/worker/jobs/${job.id}/interrupted`, {});
      } else {
        const ok = !error && !!result?.ok;
        await this.post(`/worker/jobs/${job.id}/done`, { ok, error: error ?? result?.error });
      }
    }
  }
}
