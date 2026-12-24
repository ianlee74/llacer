// Today's background review of an entry appended as written: a turn of its own in which llacer
// does what "Review with llacer" does to a draft (the journal skill's "Structure it": people,
// places, events, tags, topics, food and exercise, to-dos) on the saved entry, without asking:
// it links what the entry mentions, adds the people and places that are new, closes the to-dos it
// says are done, and flags it (⚑) with whatever it would have asked. One per entry at a time:
// editing the entry stops it (so llacer doesn't write to an entry that's changing under it), and
// saving the edit starts it over. Its conversation is archived from the start (it's still in
// the Assistant's history). Memory only, like the job queue. The same runs pick an older entry apart
// into its moments (for Today's "By when it happened"), changing nothing else, and look over a
// to-do just added in the web app, once: its due date, project, priority and title from what it
// says, with a red ⚑ (and the question in its notes) for whatever llacer would have asked. A change
// the user makes to the to-do stops that review, and nothing starts it again.
import { randomUUID } from "node:crypto";
import type { JobQueue } from "./jobs.ts";

/** What a background review is told: structure the saved entry the journal way, flag what it would have asked. */
export function tagMessage(entryId: string): string {
  return `Review journal entry ${entryId}: it's already saved as I wrote it. Read it with read_entry.`
    + "\n\n[From the Today page, in the background (I chose \"Append as written\" instead of \"Review with llacer\"). Do everything you'd do reviewing it with me before saving:"
    + " the journal skill's \"Structure it\" (people, places, events, moments, tags, topics, importance, food, exercise and weight, to-dos), applied to this saved entry."
    + " Nobody is reading this conversation, so don't ask anything and don't show a draft: where you'd ask, flag it instead (step 6). Don't change its title, date, type or project."
    + " Don't use the web, except to look up a food's nutrition facts."
    + "\n1. People: find_topic (type people) for everyone it names; most are already in the vault. A clear match is them."
    + " Someone named in full who isn't there: add them with upsert_topic (type people, title = the name, no guessed fields). A first name alone with no clear match: flag it, don't add anyone."
    + "\n2. Places: every place it mentions, visited or only talked about (\"cleaning up mom's house\"), with resolve_place at the entry's date; roles resolve there (\"mom's house\" is the role \"mom's\", \"my house\" is \"home\")."
    + " Every place it mentions is linked as a mention (step 3); also give it as written_at or an itinerary stop when I wrote it there or went there."
    + " Not in the vault: geocode_place, then upsert_place with the best match (or the title alone when nothing matches), using what the entry, an open to-do or a linked person's record says about where it is."
    + " A role no place has had yet: give the new place that role with set_role (no from date unless one is known). A role another place had before means a move: flag it (since when?) and link the place it resolves to."
    + "\n3. Link them in the text, the way you would in a draft: edit_entry with the same text, word for word, except that each first mention of a person, place or other topic in the vault becomes a wikilink keeping my words: \"[[andrea-estep|Andrea Estep]]\", \"[[<slug>|mom's house]]\"."
    + " Change nothing else in the text (keep private parts and their placeholders exactly as they are; don't link inside them). Then update_entry_meta with people, topics, written_at, itinerary, events, moments, tags, importance, mood, energy, intake, activity and weight, as the journal skill says."
    + "\n4. Other topics (projects, orgs, pets, hobbies, media): link the ones in the vault (find_topic); flag new ones."
    + "\n5. To-dos: list_todos (open; also about = each person and place you linked). A task this entry says is done (\"Contact Andrea Estep about cleaning mom's house\", when I write that I texted her about it):"
    + " resolve_todo, status done, a one-line resolution naming this entry, changed = [this entry's id]. Partly done: leave it open, update_todo append_details."
    + " New tasks and gaps the entry gives (\"I need to remember to…\"): add_todo as the journal skill says (author me, origin journal, about_entries [this entry])."
    + "\n6. Flags: update_entry_meta with flags, one short line each, keeping the ones already there: what you'd have asked me (unclear people or places, a match you aren't sure of, a part you'd suggest keeping private) and what you added (\"Added Andrea Estep: how do you know her?\")."
    + "\nThen reply in one short line with what you linked, added, closed and flagged.]";
}

/** What a breakdown is told: pick a saved entry apart into its moments, and change nothing else. */
export function momentsMessage(entryId: string): string {
  return `Pick journal entry ${entryId} apart into its moments: read it with read_entry.`
    + "\n\n[From the Today page, in the background, for its \"By when it happened\" view. Nobody is reading this conversation, so don't ask anything. Don't use the web."
    + " Follow the journal skill's \"moments\": one short past-tense line per thing the entry says happened, each at its own time, resolved against the entry's occurred date and each other (\"last night\", \"then\", \"about an hour later\"), approx when worked out or \"about\"."
    + " Use the people and places the entry already links. Never put a private part's content in a moment."
    + " Then update_entry_meta with id and moments only (moments: [] when there's nothing to pick apart). Change nothing else: not the text, title, date, tags, events or anything else."
    + "\nThen reply in one short line with how many moments, on which days.]";
}

/** What a new to-do's one review is told: turn what it says into its fields, tidy the title, flag the rest. */
export function todoMessage(todoId: string): string {
  return `Look over to-do ${todoId}: I just added it in the web app, as I typed it. Read it with read_todo.`
    + "\n\n[In the background, and only this once: nothing reviews it again, so do it all now. Nobody is reading this conversation, so don't ask anything: where you'd ask, flag it instead (step 6). Don't use the web."
    + " Resolve dates against when I added it (its `created`)."
    + "\n1. Project: list_topics (type projects). When it's clearly part of one (it names it, or it's plainly that project's work: read_topic when unsure), link it in about_topics."
    + " A project it already has is the one I added it to: it stays, unless its words clearly name another. Two could fit, or one only might: flag it (which project?)."
    + "\n2. Due: a date or time it gives or clearly implies (\"Friday\", \"by the 15th\", \"tomorrow 3pm\", \"before Mom's birthday\" when the vault has the date) is its due (YYYY-MM-DD, or YYYY-MM-DDTHH:MM with a time); a deadline is the due date."
    + " No date in it: no due date. A due date it already has stays. Unclear (\"next week sometime\", a Friday that could be this one or next): flag it."
    + " A repeat (\"every 6 months\", \"monthly\") is its repeat, with due the first time."
    + "\n3. Priority, only when it signals one: \"!!!\" or \"today\" → P0, \"urgent\" or \"asap\" → P1, \"someday\" or \"eventually\" → P3. One it already has stays."
    + "\n4. People, places and orgs it names: find_topic; a clear match goes in about_topics too. Not in the vault, or not sure who: flag it, and don't add anyone."
    + " \"Write about…\" or \"fill in what happened in…\" is a gap (todo_type gap, with gap_from/gap_to when it gives a period); anything else stays a task."
    + "\n5. Title: one that stands on its own months from now, in my words where they already do (\"call dentist re referral\" → \"Call the dentist about the referral\"; a clear title stays as it is)."
    + " Take out what became a field (the date, \"!!!\", \"every month\", a project named only to say which). Fix obvious typos."
    + "\n6. Save it with one update_todo, giving only what changes (about_topics is the whole list: keep what's there), and `flags`: one short question for each thing you'd have asked me (\"Which Sam?\", \"This Friday (the 30th) or next?\")."
    + " They're added to its notes, where I'll fix them. Nothing to ask: no flags."
    + " Keep sensitive details (health, money, other people's private matters) out of the title and flags. Don't resolve, delete or duplicate it, and add no other to-dos."
    + "\nThen reply in one short line with what you changed and flagged.]";
}

const MESSAGES = { tag: tagMessage, moments: momentsMessage, todo: todoMessage };
const TITLES = { tag: "Tagging entry", moments: "Picking apart entry", todo: "Looking over to-do" };
export type TaggingKind = keyof typeof MESSAGES;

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

  /**
   * Starts (or starts over) the entry's review, or its breakdown into moments, reading `vaults`
   * (the entry's vault); `what: "todo"` looks over a new to-do (`id` is the to-do's).
   */
  async start(id: string, vaults?: string[], what: TaggingKind = "tag"): Promise<{ job: string; conversation: string }> {
    this.stop(id);
    const conversation = randomUUID();
    const job = this.jobs.add({ conversation, text: MESSAGES[what](id), vaults }, "background");
    this.runs.set(id, { job: job.id, conversation });
    await this.hooks.opened(conversation, `${TITLES[what]} ${id}`);
    return { job: job.id, conversation };
  }

  /** Stops the entry's (or to-do's) review, if one is going. */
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
