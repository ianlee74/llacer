// The in-memory job queue between the web UI and the worker (src/agent/worker.ts). Nothing
// here is written to disk: a private journal conversation lives only in this process and in Claude's.
import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import { JOB_MODES, type EngineStatus, type JobEvent, type JobMode } from "../shared/api.ts";

export type { JobEvent };

export interface Job {
  id: string;
  conversation: string;
  mode: JobMode;
  text: string;
  /** Spoken; the reply will be read aloud. */
  voice?: boolean;
  status: "queued" | "running" | "done" | "error";
  created: number;
  finished?: number;
  events: JobEvent[];
}

const KEEP_FINISHED_MS = 60 * 60_000;
const POLL_WAIT_MS = 25_000;

export class JobQueue {
  private jobs = new Map<string, Job>();
  private queue: string[] = [];
  private pollers: ((job: Job | null) => void)[] = [];
  private streams = new Map<string, Set<ServerResponse>>();
  private conversations = new Map<string, JobMode>();
  workerSeen = 0;
  /** The worker's last report on its engine. */
  engineReport: Omit<EngineStatus, "online"> = { id: null, ok: false, reason: "No worker has reported yet." };

  get workerOnline(): boolean {
    return this.pollers.length > 0 || Date.now() - this.workerSeen < POLL_WAIT_MS + 10_000;
  }

  get engine(): EngineStatus {
    if (!this.workerOnline) return { ...this.engineReport, online: false, ok: false, reason: "The worker isn't running (`brain serve` starts one, or run `brain worker`)." };
    return { ...this.engineReport, online: true };
  }

  /** Queues a message. A conversation keeps the mode it started with. */
  add(input: { conversation?: string; mode: string; text: string; voice?: boolean }): Job {
    if (!JOB_MODES.includes(input.mode as JobMode)) throw new Error(`mode must be one of ${JOB_MODES.join(", ")}`);
    if (!input.text?.trim()) throw new Error("text is required");
    if (input.conversation && !/^[\w-]{1,100}$/.test(input.conversation)) throw new Error("Bad conversation id.");
    const conversation = input.conversation || randomUUID();
    const mode = this.conversations.get(conversation) ?? (input.mode as JobMode);
    this.conversations.set(conversation, mode);
    const job: Job = { id: randomUUID(), conversation, mode, text: input.text.trim(), voice: input.voice === true || undefined, status: "queued", created: Date.now(), events: [] };
    this.jobs.set(job.id, job);
    this.prune();
    const poller = this.pollers.shift();
    if (poller) this.start(job, poller);
    else this.queue.push(job.id);
    return job;
  }

  get(id: string): Job | undefined {
    return this.jobs.get(id);
  }

  /** The worker's long poll: the next queued job, or null after `waitMs`. */
  next(waitMs = POLL_WAIT_MS): Promise<Job | null> {
    this.workerSeen = Date.now();
    const id = this.queue.shift();
    if (id) {
      const job = this.jobs.get(id)!;
      job.status = "running";
      return Promise.resolve(job);
    }
    return new Promise((resolve) => {
      const done = (job: Job | null) => { clearTimeout(timer); this.workerSeen = Date.now(); resolve(job); };
      const timer = setTimeout(() => {
        this.pollers = this.pollers.filter((p) => p !== done);
        done(null);
      }, waitMs);
      timer.unref();
      this.pollers.push(done);
    });
  }

  /** Puts a job handed to a worker that hung up back at the front of the queue. */
  requeue(job: Job): void {
    job.status = "queued";
    const poller = this.pollers.shift();
    if (poller) this.start(job, poller);
    else this.queue.unshift(job.id);
  }

  private start(job: Job, poller: (job: Job) => void): void {
    job.status = "running";
    poller(job);
  }

  push(id: string, events: JobEvent[]): void {
    const job = this.mustGet(id);
    this.workerSeen = Date.now();
    for (const e of events) this.emit(job, e);
  }

  private emit(job: Job, e: JobEvent): void {
    job.events.push(e);
    for (const res of this.streams.get(job.id) ?? []) res.write(`data: ${JSON.stringify(e)}\n\n`);
  }

  /**
   * Adds an event from the server itself (what /mcp saw a tool do) to the conversation's
   * running job. Nothing happens when no job of the conversation is running.
   */
  note(conversation: string, event: JobEvent): void {
    const job = [...this.jobs.values()].find((j) => j.conversation === conversation && j.status === "running");
    if (!job) return;
    // One "private data was left out" per turn is enough; requests to unlock always go through.
    if (event.t === "unlock_needed" && !event.waiting && job.events.some((e) => e.t === "unlock_needed" && !e.waiting)) return;
    this.emit(job, event);
  }

  finish(id: string, ok: boolean, error?: string): void {
    const job = this.mustGet(id);
    if (!job.events.some((e) => e.t === "result")) this.push(id, [{ t: "result", ok, error }]);
    job.status = ok ? "done" : "error";
    job.finished = Date.now();
    for (const res of this.streams.get(id) ?? []) res.end("event: end\ndata: {}\n\n");
    this.streams.delete(id);
  }

  /** Server-sent events: everything so far, then live until the job finishes. */
  stream(id: string, res: ServerResponse): void {
    const job = this.mustGet(id);
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
    for (const e of job.events) res.write(`data: ${JSON.stringify(e)}\n\n`);
    if (job.status === "done" || job.status === "error") {
      res.end("event: end\ndata: {}\n\n");
      return;
    }
    const set = this.streams.get(id) ?? new Set();
    set.add(res);
    this.streams.set(id, set);
    res.on("close", () => set.delete(res));
  }

  /** Answers any waiting worker poll, so the server can shut down. */
  close(): void {
    for (const p of this.pollers.splice(0)) p(null);
  }

  /** Drops finished jobs after an hour so private conversations don't linger in memory. */
  private prune(): void {
    const cutoff = Date.now() - KEEP_FINISHED_MS;
    for (const [id, job] of this.jobs) if (job.finished && job.finished < cutoff) this.jobs.delete(id);
  }

  private mustGet(id: string): Job {
    const job = this.jobs.get(id);
    if (!job) throw new Error(`No job ${id}.`);
    return job;
  }
}
