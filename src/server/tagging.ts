// Today's background review of an entry appended as written: a turn of its own in which llacer
// links the people, places and topics the entry mentions (adding the people and places that are
// new), closes the open to-dos the entry says are done, and flags it (⚑) with whatever it would
// like to ask or suggest. One per entry at a time: editing the entry stops it (so llacer doesn't
// write to an entry that's changing under it), and saving the edit starts it over. Its conversation
// is archived from the start (it's still in Converse's history). Memory only, like the job queue.
import { randomUUID } from "node:crypto";
import type { JobQueue } from "./jobs.ts";

/** What a background review is told: read the entry, link (or add) what it mentions, close done to-dos, flag the rest. */
export function tagMessage(entryId: string): string {
  return `Tag journal entry ${entryId}: it's already saved as I wrote it. Read it with read_entry.`
    + "\n\n[From the Today page, in the background: nobody is reading this conversation, so don't ask anything; flag questions on the entry instead (below)."
    + " Don't change the entry's text, title, date, type or project. Save links with update_entry_meta (people, topics, written_at, itinerary, flags)."
    + "\n1. People: look up everyone the entry names with find_topic (type people). Link the match when it's clearly them."
    + " Someone named in full who isn't in the vault (\"Andrea Estep\"): add them with upsert_topic (type people, title = their name; fields only from what the entry or a to-do says) and link them."
    + " A first name alone with no match, or several possible matches: don't add anyone; flag it."
    + "\n2. Places: for every place the entry mentions, visited or only talked about, call resolve_place with the text at the entry's date."
    + " Roles resolve there: \"mom's house\" or \"mom's place\" is the role \"mom's\", \"my house\" is \"home\"."
    + " Link a match: written_at for where it was written, itinerary for places visited, and topics for places only mentioned."
    + " A place that isn't in the vault yet: add it with upsert_place when the entry, an open to-do or a linked person's record says where it is (at least the city; precision to match),"
    + " and for a role no place has had yet, give the new place the role with set_role (no from date unless one is known); then link it."
    + " Otherwise flag it (a role another place had before means a move: ask since when)."
    + " Other topics (projects, orgs, pets, hobbies, media) the entry mentions: link the ones already in the vault (find_topic); flag new ones, don't add them."
    + "\n3. To-dos: list_todos (open tasks, and about = each person or place you linked). A task this entry says is done (\"Contact Andrea about cleaning mom's house\" and \"I sent Andrea a text asking about cleaning mom's house\")"
    + " gets resolve_todo with status done, a one-line resolution naming this entry, and changed = [this entry's id]. A task only partly done: leave it open and add a line with update_todo append_details."
    + " Don't add new to-dos; if the entry is waiting on something (\"waiting for a reply\"), flag it as a possible follow-up."
    + "\n4. Flags: update_entry_meta with flags, one short line each, for what I should look at: everyone and every place you added (\"Added Andrea Estep: how do you know her?\"),"
    + " matches you aren't sure of, people or places you couldn't add, and anything unclear. Keep the entry's existing flags."
    + "\nThen reply in one short line with what you linked, added, closed and flagged.]";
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
