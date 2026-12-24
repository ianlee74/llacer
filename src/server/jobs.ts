// The in-memory job queue between the web UI and the worker (src/agent/worker.ts). Nothing
// here is written to disk; a finished turn goes to the conversation's history (onFinish, and
// src/server/conversations.ts), encrypted once the conversation has touched private data.
//
// Every turn belongs to a lane (Lane in src/shared/api.ts), and the worker polls for each lane
// separately, so a full lane never holds up another. Within a lane, turns start in the order they
// were sent, except that a conversation has one turn at a time: its next one waits, and turns of
// other conversations pass it.
import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import type { EngineStatus, JobEvent, Lane, Opening } from "../shared/api.ts";
import { PHOTO_ID } from "../core/photos.ts";

/** Photos with one message. */
export const MAX_PHOTOS = 4;

export type { JobEvent };

export interface Job {
  id: string;
  conversation: string;
  lane: Lane;
  text: string;
  /** Spoken; the reply will be read aloud. */
  voice?: boolean;
  /** llacer's question that opened the conversation; this is the user's answer. */
  opening?: Opening;
  /** The user agreed to use API credits for this conversation. */
  api_approved?: boolean;
  /** The vaults the turn's tools read (the web app's selection). */
  vaults?: string[];
  /** Photos sent with the message (upload ids, src/core/photos.ts). */
  photos?: string[];
  /** An earlier attempt at this turn was cut off (the worker or the server stopped mid-turn). */
  interrupted?: boolean;
  /** How many times it was cut off and started over; each new attempt streams from scratch. */
  attempt: number;
  status: "queued" | "running" | "done" | "error";
  created: number;
  finished?: number;
  /** When it last showed signs of life (queued, or an event from the worker). */
  touched?: number;
  /** While running: when the worker last reported on it, with or without events. */
  seen?: number;
  events: JobEvent[];
}

const KEEP_FINISHED_MS = 60 * 60_000;
const OPENING_MAX = 2000;

/** The opening as sent, if it's one: a question and what it's about, both short text. */
function opening(raw: unknown): Opening | undefined {
  if (raw === undefined || raw === null) return undefined;
  const o = raw as Partial<Opening>;
  const ask = typeof o?.ask === "string" ? o.ask.trim() : "";
  const context = typeof o?.context === "string" ? o.context.trim() : "";
  if (!ask) throw new Error("opening.ask is required.");
  if (ask.length > OPENING_MAX || context.length > OPENING_MAX) throw new Error("The opening is too long.");
  return { ask, context };
}
const POLL_WAIT_MS = 25_000;
/** A turn that's said nothing for this long isn't counted as "waiting for a reply" (it may be stuck). */
const STALLED_MS = 10 * 60_000;
/** The worker reports on a running turn every 2 s. Silent for this long, it's gone, and the turn no longer holds up its conversation. */
const LOST_MS = 30_000;

/** A worker waiting for a turn of its lane. */
interface Poller { lane: Lane; worker?: string; take(job: Job | null): void }

export class JobQueue {
  private jobs = new Map<string, Job>();
  private queue: string[] = [];
  private pollers: Poller[] = [];
  private streams = new Map<string, Set<ServerResponse>>();
  /** Conversations the user agreed may use API credits. Memory only, one conversation at a time. */
  private apiApproved = new Set<string>();
  private waiting = new Map<string, ((job: Job) => void)[]>();
  workerSeen = 0;
  /** Told about every finished turn (the server stores it in the conversation's history). */
  onFinish: ((job: Job) => void) | null = null;
  /** The worker's last report on its engine. */
  engineReport: Omit<EngineStatus, "online"> = { id: null, ok: false, reason: "No worker has reported yet." };

  get workerOnline(): boolean {
    return this.pollers.length > 0 || Date.now() - this.workerSeen < POLL_WAIT_MS + 10_000;
  }

  get engine(): EngineStatus {
    // The worker runs the API engine too, so without it there's no fallback either.
    if (!this.workerOnline) return { id: this.engineReport.id, online: false, ok: false, reason: "The worker isn't running (`llacer serve` starts one, or run `llacer worker`)." };
    return { ...this.engineReport, online: true };
  }

  /**
   * Queues a message. `approve_api` records the
   * user's yes to API credits for this conversation (and only this one).
   */
  add(input: { conversation?: string; text?: string; voice?: boolean; opening?: unknown; approve_api?: boolean; vaults?: unknown; interrupted?: unknown; photos?: unknown }, lane: Lane = "chat"): Job {
    const photos = input.photos === undefined || input.photos === null ? undefined : input.photos;
    if (photos !== undefined && (!Array.isArray(photos) || photos.length > MAX_PHOTOS || photos.some((p) => typeof p !== "string" || !PHOTO_ID.test(p)))) {
      throw new Error(`photos: at most ${MAX_PHOTOS} upload ids.`);
    }
    if (!input.text?.trim() && !(photos as string[] | undefined)?.length) throw new Error("text is required");
    if (input.conversation && !/^[\w-]{1,100}$/.test(input.conversation)) throw new Error("Bad conversation id.");
    const conversation = input.conversation || randomUUID();
    if (input.approve_api === true) this.apiApproved.add(conversation);
    const job: Job = {
      id: randomUUID(), conversation, lane, text: (input.text ?? "").trim(), voice: input.voice === true || undefined,
      photos: (photos as string[] | undefined)?.length ? [...new Set(photos as string[])] : undefined,
      opening: opening(input.opening),
      api_approved: this.apiApproved.has(conversation) || undefined, interrupted: input.interrupted === true || undefined,
      attempt: 0, status: "queued", created: Date.now(), events: [],
      vaults: Array.isArray(input.vaults) && input.vaults.length && input.vaults.every((b) => typeof b === "string") ? input.vaults : undefined,
    };
    this.jobs.set(job.id, job);
    this.prune();
    this.queue.push(job.id);
    this.dispatch();
    return job;
  }

  get(id: string): Job | undefined {
    return this.jobs.get(id);
  }

  /**
   * The worker's long poll: the lane's next turn that may start, or null after a while.
   * `worker`: which worker asks (see leave). `gone`: aborted when it hangs up.
   */
  next(lane: Lane = "chat", { worker, gone, waitMs = POLL_WAIT_MS }: { worker?: string; gone?: AbortSignal; waitMs?: number } = {}): Promise<Job | null> {
    this.workerSeen = Date.now();
    return new Promise((resolve) => {
      const poller: Poller = { lane, worker, take: (job) => { clearTimeout(timer); this.workerSeen = Date.now(); resolve(job); } };
      const giveUp = () => {
        this.pollers = this.pollers.filter((p) => p !== poller);
        poller.take(null);
      };
      const timer = setTimeout(giveUp, waitMs);
      timer.unref();
      gone?.addEventListener("abort", giveUp, { once: true });
      this.pollers.push(poller);
      this.dispatch();
    });
  }

  /** The worker is stopping: its polls for the other lanes are over too, even if the server hasn't heard them close yet. */
  leave(worker: string): void {
    const left = this.pollers.filter((p) => p.worker === worker);
    this.pollers = this.pollers.filter((p) => p.worker !== worker);
    for (const p of left) p.take(null);
  }

  /** Puts a job handed to a worker that hung up back at the front of the queue. */
  requeue(job: Job): void {
    job.status = "queued";
    this.queue.unshift(job.id);
    this.dispatch();
  }

  /**
   * Hands queued turns to the pollers waiting for their lane. Called whenever a turn may have become
   * free to start: one was added, a poller came, or a conversation's running turn ended.
   */
  private dispatch(): void {
    for (const id of [...this.queue]) {
      if (!this.pollers.length) return;
      const job = this.jobs.get(id)!;
      const i = this.pollers.findIndex((p) => p.lane === job.lane);
      if (i < 0 || this.held(job.conversation)) continue;
      const [poller] = this.pollers.splice(i, 1);
      this.queue = this.queue.filter((q) => q !== id);
      job.status = "running";
      job.seen = Date.now();
      poller.take(job);
    }
  }

  /** The conversation has a turn running, in a worker that's still there. */
  private held(conversation: string): boolean {
    return [...this.jobs.values()].some((j) => j.conversation === conversation && j.status === "running" && Date.now() - (j.seen ?? 0) < LOST_MS);
  }

  /**
   * The worker stopped in the middle of the job (it's shutting down): the job starts over, from
   * the front of the queue, for the next worker. Its followers' streams close without an end, so
   * they reconnect and follow the new attempt from scratch.
   */
  interrupt(id: string): void {
    const job = this.mustGet(id);
    if (job.status !== "running") return;
    job.events = [];
    job.interrupted = true;
    job.attempt++;
    job.touched = Date.now();
    for (const res of this.streams.get(id) ?? []) res.end();
    this.streams.delete(id);
    this.requeue(job);
  }

  /** The worker's events. False once the job is over (it was stopped): the worker should stop it too. */
  push(id: string, events: JobEvent[]): boolean {
    const job = this.mustGet(id);
    this.workerSeen = job.seen = Date.now();
    if (job.status === "done" || job.status === "error") return false;
    for (const e of events) this.emit(job, e);
    return true;
  }

  /**
   * Stops a turn: a queued one never runs; a running one ends here now, and the worker is told
   * to stop it on its next report (its later events are dropped). Nothing happens to one that's over.
   */
  cancel(id: string): void {
    const job = this.jobs.get(id);
    if (!job || job.status === "done" || job.status === "error") return;
    this.queue = this.queue.filter((q) => q !== id);
    this.finish(id, false, "Stopped.");
  }

  private emit(job: Job, e: JobEvent): void {
    job.touched = Date.now();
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
    // Only the first private read of a turn matters (read-aloud stops there).
    if (event.t === "private_read" && job.events.some((e) => e.t === "private_read")) return;
    this.emit(job, event);
  }

  finish(id: string, ok: boolean, error?: string): void {
    const job = this.mustGet(id);
    if (job.status === "done" || job.status === "error") return; // stopped already
    if (!job.events.some((e) => e.t === "result")) this.push(id, [{ t: "result", ok, error }]);
    job.status = ok ? "done" : "error";
    job.finished = Date.now();
    for (const res of this.streams.get(id) ?? []) res.end("event: end\ndata: {}\n\n");
    this.streams.delete(id);
    this.onFinish?.(job);
    for (const tell of this.waiting.get(id) ?? []) tell(job);
    this.waiting.delete(id);
    this.dispatch(); // the conversation's next turn may start
  }

  /**
   * The user is waiting for a reply: a turn is running, or queued for a worker that's online,
   * and it hasn't stalled. (Keeps an unlock open while it lasts.) Research doesn't count: nobody waits for it.
   */
  get active(): boolean {
    const now = Date.now();
    return [...this.jobs.values()].some((j) => j.lane !== "research" &&
      (j.status === "running" || (j.status === "queued" && this.workerOnline)) && now - (j.touched ?? j.created) < STALLED_MS);
  }

  /** The job, once it's over. */
  async over(id: string): Promise<Job> {
    const job = this.mustGet(id);
    if (job.status === "done" || job.status === "error") return job;
    return new Promise((resolve) => this.waiting.set(id, [...(this.waiting.get(id) ?? []), resolve]));
  }

  /** The conversation's turn that's queued or running, if any. */
  pending(conversation: string): Job | undefined {
    return [...this.jobs.values()].find((j) => j.conversation === conversation && (j.status === "queued" || j.status === "running"));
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
    for (const p of this.pollers.splice(0)) p.take(null);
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
