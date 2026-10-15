// Today's background review of an entry appended as written: a turn of its own in which llacer
// links the people, places and topics the entry mentions, and flags it (⚑) with whatever it would
// like to ask or suggest. One per entry at a time: editing the entry stops it (so llacer doesn't
// write to an entry that's changing under it), and saving the edit starts it over. Its conversation
// is archived from the start (it's still in Converse's history). Memory only, like the job queue.
import { randomUUID } from "node:crypto";
import type { JobQueue } from "./jobs.ts";

/** What a background review is told: read the entry, link what's known, flag the rest. */
export function tagMessage(entryId: string): string {
  return `Tag journal entry ${entryId}: it's already saved as I wrote it. Read it with read_entry.`
    + "\n\n[From the Today page, in the background: nobody is reading this conversation, so don't ask anything."
    + " Find the people (contacts), places and other topics the entry mentions that are already in the vault (find_topic, resolve_place),"
    + " and add them to the entry with update_entry_meta (people, topics, and written_at or itinerary for places it was written at or visited)."
    + " Don't change its text, title, date, type or project, and don't create new topics."
    + " If it mentions people or places that aren't in the vault yet, or you have questions or suggestions about it (something unclear, a match you aren't sure of),"
    + " flag it for me instead: update_entry_meta with flags, one short line each (\"New person: Sam, from the climbing gym?\"). I'll talk them through with you later."
    + " Then reply in one short line with what you linked and flagged.]";
}

export interface TaggingHooks {
  /** A new conversation: listed, and archived. */
  opened(conversation: string, title: string): Promise<void>;
  /** A stopped turn's conversation can't use its tools any more. */
  stopped(conversation: string): void;
}

interface Run { job: string; conversation: string }

export type TaggingStatus = { going: true; error?: undefined } | { going?: undefined; error: string };

export class BackgroundTagging {
  private runs = new Map<string, Run>();
  private jobs: JobQueue;
  private hooks: TaggingHooks;

  constructor(jobs: JobQueue, hooks: TaggingHooks) {
    this.jobs = jobs;
    this.hooks = hooks;
  }

  /** Starts (or starts over) the entry's review, reading `vaults` (the entry's vault). */
  async start(entryId: string, vaults?: string[]): Promise<{ job: string; conversation: string }> {
    this.stop(entryId);
    const conversation = randomUUID();
    const job = this.jobs.add({ conversation, text: tagMessage(entryId), vaults });
    this.runs.set(entryId, { job: job.id, conversation });
    await this.hooks.opened(conversation, `Tagging entry ${entryId}`);
    return { job: job.id, conversation };
  }

  /** Stops the entry's review, if one is going. */
  stop(entryId: string): boolean {
    const run = this.runs.get(entryId);
    if (!run) return false;
    this.runs.delete(entryId);
    const going = this.isGoing(run);
    this.jobs.cancel(run.job);
    this.hooks.stopped(run.conversation);
    return going;
  }

  /**
   * Where the entry's review is: going (queued or running), or failed (why; until it's started
   * over or stopped). Nothing once it's done, or when there was none.
   */
  status(entryId: string): TaggingStatus | undefined {
    const run = this.runs.get(entryId);
    if (!run) return undefined;
    const job = this.jobs.get(run.job);
    if (!job || job.status === "done") {
      this.runs.delete(entryId);
      return undefined;
    }
    if (job.status === "queued" && !this.jobs.workerOnline) return { error: "the worker isn't running" };
    if (job.status === "queued" || job.status === "running") return { going: true };
    if (job.events.some((e) => e.t === "approval_needed")) return { error: "llacer needs your OK to use API credits" };
    const result = job.events.find((e) => e.t === "result");
    return { error: (result?.t === "result" && result.error) || "it stopped" };
  }

  private isGoing(run: Run): boolean {
    const s = this.jobs.get(run.job)?.status;
    return s === "queued" || s === "running";
  }
}
