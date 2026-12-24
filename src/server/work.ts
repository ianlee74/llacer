// The browser API behind the Projects and Today views (/api/work/*): a day's log, drafts, templates, project
// hubs and pages, entry edits and to-dos. A thin layer over the vault; nothing here calls the
// model. Private entries come only from the vault, which leaves them out while locked.
import { momentKey, type LocalVault } from "../core/vault.ts";
import type { EntryRef } from "../core/store.ts";
import type { Entry, EntryMeta } from "../core/types.ts";
import { captureEntry, ConflictError } from "../core/work.ts";
import { addDays, aheadOfNow, endKey, localIso, normalizeDate, startKey } from "../core/time.ts";
import { TODO_SORTS, TODO_STATUSES, type TodoMeta } from "../core/todos.ts";
import { slugify } from "../core/util.ts";
import { Research } from "../core/research.ts";
import { plainParts } from "../shared/private-parts.ts";
import type {
  CaptureResponse, DayMoment, ProjectHub, ProjectPageDoc, Reminder, TemplateInfo, TodayResponse, UnsplitEntry, WorkDraft, WorkEntry, WorkProject, WorkTodo,
} from "../shared/api.ts";

export interface WorkRequest {
  method: string;
  /** The path after /api/work. */
  path: string;
  query: URLSearchParams;
  body(): Promise<any>;
}

export interface WorkReply { status: number; data: unknown }

class WorkError extends Error {
  status: number;
  extra: Record<string, unknown>;
  constructor(status: number, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

const excerpt = (body: string, max = 160) => {
  const line = body.split("\n").map((l) => l.replace(/^[#>*\-\s]+|\[[ x]\]\s*/g, "").trim()).find(Boolean) ?? "";
  return line.length > max ? `${line.slice(0, max).replace(/\s+\S*$/, "")}…` : line || undefined;
};

function workEntry(vault: LocalVault, e: EntryRef | Entry, body?: string): WorkEntry {
  const m = e.meta;
  return {
    id: m.id, title: m.title, occurred: m.occurred, created: m.created, end: m.end, type: m.type, project: m.project, tags: m.tags ?? [],
    body, excerpt: body === undefined && "body" in e ? excerpt((e as Entry).body) : undefined,
    private: m.private || undefined, edited: m.edited, updated: m.updated, flags: m.flags,
    rev: body !== undefined ? vault.entryRev(e as Entry) : undefined, // of the stored text, whatever the lock state
  };
}

/** An entry with its text as the reader sees it (private parts in place while unlocked). */
async function shownEntry(vault: LocalVault, e: Entry): Promise<WorkEntry> {
  const { body, hidden } = await vault.revealBody(e);
  return { ...workEntry(vault, e, body), hidden_parts: hidden || undefined };
}

function draftView(d: Awaited<ReturnType<LocalVault["drafts"]["get"]>>): WorkDraft {
  const { kind, ...meta } = d.meta;
  return { ...meta, body: d.body, rev: d.rev };
}

/** The project a to-do is about: the first projects topic it links. */
function projectOf(vault: LocalVault, m: { about_topics?: string[] }): string | undefined {
  return m.about_topics?.find((s) => vault.getTopic(s)?.meta.type === "projects");
}

function workTodo(vault: LocalVault, m: Partial<TodoMeta> & { id: string }): WorkTodo {
  return {
    id: m.id, todo_type: m.todo_type!, status: m.status!, title: m.title!, created: m.created!, due: m.due, priority: m.priority,
    order: m.order, project: projectOf(vault, m), about_entries: m.about_entries, tags: m.tags?.length ? m.tags : undefined,
    flags: m.flags?.length ? m.flags : undefined, gap_from: m.gap_from, gap_to: m.gap_to,
  };
}

/**
 * Whether a to-do belongs on the Projects view: it's about a project, tagged work (or a tag under
 * it, like acme), or about a work entry (one with a project, or tagged work).
 */
function workFilter(vault: LocalVault): (m: Pick<TodoMeta, "about_topics" | "about_entries" | "tags">) => boolean {
  const work = new Set(vault.tags.descendants("work"));
  const tagged = (tags?: string[]) => (tags ?? []).some((t) => work.has(t));
  return (m) => !!projectOf(vault, m) || tagged(m.tags) ||
    (m.about_entries ?? []).some((id) => {
      const e = vault.getEntry(id);
      return !!e && (!!e.meta.project || tagged(e.meta.tags));
    });
}

const lockedNow = (vault: LocalVault) => !!vault.config.recipient && !vault.session.unlocked;

/** A day's entries by when they happened, or for one about another day, when it was written. */
export const byDayTime = (date: string) => {
  const at = (e: { occurred: string; created?: string }) => (e.occurred.slice(0, 10) === date ? e.occurred : e.created ?? e.occurred);
  return (a: { occurred: string; created?: string }, b: { occurred: string; created?: string }) => at(a).localeCompare(at(b));
};

/** Reminders by day, then time (all day first); at the same day and time, to-dos before calendar events. */
export const byWhen = (a: Reminder, b: Reminder) => a.due.localeCompare(b.due) || (a.time ?? "").localeCompare(b.time ?? "")
  || Number(a.kind === "event") - Number(b.kind === "event");

/** Monday of the week a date falls in (YYYY-MM-DD). */
function weekOf(date: string): string {
  const d = new Date(`${date.slice(0, 10)}T12:00:00Z`);
  return addDays(date.slice(0, 10), -((d.getUTCDay() + 6) % 7));
}

/**
 * A day: its entries, drafts, reminders and the to-dos that matter. `scope` "work" (the Work
 * view) keeps to work to-dos; "all" (the Today view) takes every open to-do, though llacer's
 * questions only when they're P1 or due (the rest wait for an interview), and also the entries the
 * user wrote that day about another one: "By entry" is the journal as it was written. What research
 * wrote that day stays on the days it's about, so a run can't flood Today.
 */
async function today(vault: LocalVault, date: string, scope: "work" | "all" = "work"): Promise<TodayResponse> {
  const wrote = (m: EntryMeta) => scope === "all" && m.author !== "agent" && m.created?.slice(0, 10) === date;
  const refs = vault.allEntries().filter((e) => e.meta.occurred.slice(0, 10) === date || wrote(e.meta))
    .sort((a, b) => byDayTime(date)(a.meta, b.meta));
  const entries: WorkEntry[] = [];
  for (const r of refs) {
    const e = await vault.loadEntry(r.meta.id);
    entries.push(await shownEntry(vault, e));
  }
  const isWork = workFilter(vault);
  const open = (await vault.todos.all()).filter((t) => t.meta.status === "open");
  const soon = addDays(date, 2);
  // Work: what's due that day. Today: tasks only (not llacer's questions or gaps), overdue, due
  // that day or coming up soon.
  const remind = scope === "all"
    ? (m: TodoMeta) => m.todo_type === "task" && !!m.due && m.due.slice(0, 10) <= soon
    : (m: TodoMeta) => m.due?.slice(0, 10) === date;
  const reminders: Reminder[] = open
    .filter((t) => remind(t.meta))
    .map((t): Reminder => ({ kind: "todo", id: `todo:${t.meta.id}`, todo: t.meta.id, title: t.meta.title, due: t.meta.due!.slice(0, 10), time: t.meta.due!.length > 10 ? t.meta.due!.slice(11, 16) : undefined, project: projectOf(vault, t.meta) }))
    .sort(byWhen);
  const pressing = (m: TodoMeta) => m.priority === "P0" || m.priority === "P1" || (!!m.due && m.due.slice(0, 10) <= soon);
  const matters = (m: TodoMeta) => pressing(m) || m.todo_type === "question" || m.created.slice(0, 10) === date;
  // On Work, only work to-dos: personal ones and llacer's questions about your life stay off it.
  // On Today, everything but questions that can wait.
  const fits = scope === "all" ? (m: TodoMeta) => m.todo_type !== "question" || pressing(m) : isWork;
  const included = new Set(open.filter((t) => fits(t.meta)).map((t) => t.meta.id));
  const shown = (await vault.todos.list({ sort: "order", limit: 1000 })).items.filter((t) => matters(t as any) && included.has(t.id));
  const shownIds = new Set(shown.map((t) => t.id));
  const rest = new Map<string, number>();
  for (const t of open) {
    if (shownIds.has(t.meta.id) || !included.has(t.meta.id)) continue;
    const p = projectOf(vault, t.meta) ?? "";
    rest.set(p, (rest.get(p) ?? 0) + 1);
  }
  // The ones with no project have no project page to list them, so they come along (Today shows them on request).
  const later = (await vault.todos.list({ sort: "order", limit: 1000 })).items
    .filter((t) => !shownIds.has(t.id) && included.has(t.id) && !projectOf(vault, t as any)).slice(0, 200);
  return {
    date, entries, drafts: (await vault.drafts.list()).map(draftView), reminders,
    todos: shown.slice(0, 30).map((t) => workTodo(vault, t as any)),
    more: [...rest].map(([p, count]) => ({ project: p || undefined, title: p ? vault.getTopic(p)?.meta.title : undefined, count })).sort((a, b) => b.count - a.count),
    later: later.map((t) => workTodo(vault, t as any)),
    locked: lockedNow(vault),
    // The one thing said about private entries while locked: whether the day has any (CONTRIBUTING.md).
    has_private: lockedNow(vault) && (await vault.listPrivateStubs(date, date)).length > 0,
    ...dayMoments(vault, date),
  };
}

/**
 * What happened on `date`, from every entry that tells of it, whenever it was written: the
 * entries' moments dated that day. An entry not picked apart into moments yet stands in with its
 * events dated that day and, written that day, itself; it's in `unsplit` (with the next day's,
 * which often tell of the day before) so llacer can pick it apart.
 */
export function dayMoments(vault: LocalVault, date: string): { moments: DayMoment[]; unsplit: UnsplitEntry[] } {
  const on = (at?: string) => !!at && at.length >= 10 && at.slice(0, 10) === date;
  const next = addDays(date, 1);
  const moments: DayMoment[] = [];
  const unsplit: UnsplitEntry[] = [];
  const locked = lockedNow(vault);
  for (const { meta: m } of vault.allEntries() as { meta: EntryMeta }[]) {
    const hidden = locked && !m.private ? Object.keys(m.private_parts ?? {}).length : 0;
    const entry = { id: m.id, title: m.title, occurred: m.occurred, created: m.created, private: m.private || undefined, hidden_parts: hidden || undefined };
    if (m.moments) {
      for (const x of m.moments) if (on(x.at)) moments.push({ ...x, from: "moment", entry });
      continue;
    }
    const day = m.occurred.slice(0, 10);
    const events = (m.events ?? []).filter((e) => on(e.date) && (!e.date_range || on(e.date_range[1])));
    const tells = day === date || day === next || events.length > 0 || (m.intake ?? []).some((i) => on(i.at));
    if (!tells) continue;
    unsplit.push({ id: m.id, title: m.title, occurred: m.occurred });
    for (const e of events) {
      moments.push({ at: e.date, approx: e.estimated || e.precision === "approx" || undefined, time_of_day: e.date.length === 10 ? e.time_of_day : undefined, summary: e.summary, people: e.people, from: "event", entry });
    }
    if (day === date) moments.push({ at: m.occurred, end: m.end, summary: m.title, people: m.people, from: "entry", entry });
  }
  moments.sort(byMoment);
  unsplit.sort((a, b) => a.occurred.localeCompare(b.occurred));
  return { moments, unsplit };
}

/** Moments in time order; at the same time, in their entry's order (moments are kept in order). */
export const byMoment = (a: DayMoment, b: DayMoment) => momentKey(a).localeCompare(momentKey(b)) || a.entry.occurred.localeCompare(b.entry.occurred);

function projectEntries(vault: LocalVault, slug: string): EntryRef[] {
  return vault.allEntries().filter((e) => e.meta.project === slug).sort((a, b) => b.meta.occurred.localeCompare(a.meta.occurred));
}

async function projects(vault: LocalVault): Promise<WorkProject[]> {
  const open = (await vault.todos.all()).filter((t) => t.meta.status === "open");
  return vault.allTopics().filter((t) => t.meta.type === "projects").map((t) => {
    const list = projectEntries(vault, t.meta.slug);
    return {
      slug: t.meta.slug, title: t.meta.title, status: typeof t.meta.status === "string" ? t.meta.status : undefined,
      entries: list.length, last: list[0]?.meta.occurred, open_todos: open.filter((x) => x.meta.about_topics?.includes(t.meta.slug)).length,
    };
  }).sort((a, b) => Number(b.status === "active") - Number(a.status === "active") || (b.last ?? "").localeCompare(a.last ?? "") || a.title.localeCompare(b.title));
}

/** A new projects topic, active from today. */
async function newProject(vault: LocalVault, b: any): Promise<WorkProject> {
  const title = String(b.title ?? "").trim();
  if (!title) throw new WorkError(400, "A project needs a name.");
  const slug = slugify(title, 80);
  const taken = vault.getTopic(slug);
  if (taken) throw new WorkError(409, taken.meta.type === "projects" ? `There's already a project called "${taken.meta.title}".` : `"${slug}" is already a ${taken.meta.type} topic.`);
  const r = await vault.upsertTopic({ type: "projects", title, summary: str(b.summary), fields: { status: "active", start: localIso().slice(0, 10) } });
  return (await projects(vault)).find((p) => p.slug === r.slug)!;
}

function project(vault: LocalVault, slug: string) {
  const t = vault.getTopic(slug);
  if (!t) throw new WorkError(404, `No project "${slug}".`);
  if (t.meta.type !== "projects") throw new WorkError(400, `"${slug}" is a ${t.meta.type} topic, not a project.`);
  return t;
}

async function hub(vault: LocalVault, slug: string): Promise<ProjectHub> {
  const t = project(vault, slug);
  const list = projectEntries(vault, slug);
  const now = localIso().slice(0, 10);
  const weeks = Array.from({ length: 26 }, (_, i) => ({ week: addDays(weekOf(now), -7 * (25 - i)), count: 0 }));
  const byWeek = new Map(weeks.map((w) => [w.week, w]));
  const people = new Map<string, number>(), related = new Map<string, number>();
  for (const e of list) {
    const w = byWeek.get(weekOf(e.meta.occurred));
    if (w) w.count++;
    for (const p of e.meta.people ?? []) people.set(p, (people.get(p) ?? 0) + 1);
    for (const s of e.meta.topics ?? []) if (s !== slug && !(e.meta.people ?? []).includes(s)) related.set(s, (related.get(s) ?? 0) + 1);
  }
  const named = (m: Map<string, number>) => [...m].flatMap(([s, count]) => {
    const tt = vault.getTopic(s);
    return tt ? [{ slug: s, title: tt.meta.title, type: tt.meta.type, count }] : [];
  }).sort((a, b) => b.count - a.count).slice(0, 12);
  const brief = (e: EntryRef) => workEntry(vault, e);
  const started = typeof t.meta.start === "string" ? t.meta.start : list.at(-1)?.meta.occurred;
  const pages = await vault.pages.list(slug);
  // The To-dos tab's first five rows: open, about the project, in the user's order.
  const todos = await vault.todos.list({ about: slug, sort: "order", limit: 5 });
  const goal = await projectGoal(vault, slug, (t.meta as Record<string, unknown>).goal, pages);
  return {
    slug, title: t.meta.title, status: typeof t.meta.status === "string" ? t.meta.status : undefined, summary: t.body,
    started, last: list[0]?.meta.occurred, entries: list.length, weeks,
    recent: list.slice(0, 8).map(brief),
    decisions: list.filter((e) => e.meta.type === "decision").slice(0, 8).map(brief),
    open_todos: todos.total,
    todos: todos.items.map((x) => workTodo(vault, x as any)),
    ...(goal ? { goal } : {}),
    people: named(people).filter((p) => p.type === "people").map(({ type, ...p }) => p),
    related: named(related).filter((r) => r.type !== "people"),
    pages,
    locked: lockedNow(vault),
  };
}

const GOAL_MAX = 600;

/**
 * A project's goal: its `goal` field when set, else the opening section of its Goals page (slug
 * goals, or the first page titled Goals), capped. An untouched template counts as no goal.
 */
async function projectGoal(vault: LocalVault, slug: string, field: unknown, pages: { slug: string; title: string }[]): Promise<ProjectHub["goal"]> {
  if (typeof field === "string" && field.trim()) return { text: field.trim(), source: "field" };
  const page = pages.find((p) => p.slug === "goals") ?? pages.find((p) => p.title.trim().toLowerCase() === "goals");
  if (!page) return undefined;
  const doc = await vault.pages.get(slug, page.slug).catch(() => null);
  if (!doc) return undefined;
  const section = goalSection(doc.body);
  if (!section) return undefined;
  const { text, truncated } = capText(section, GOAL_MAX);
  return { text, source: "page", page: page.slug, ...(truncated ? { truncated: true } : {}) };
}

/**
 * The goal part of a Goals page: the lines under its opening heading up to the next heading of the
 * same or a higher level (or, with no opening heading, the lines before the first heading).
 * Undefined when only blank lines and empty list items are left.
 */
export function goalSection(body: string): string | undefined {
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  let i = 0;
  while (i < lines.length && !lines[i].trim()) i++;
  const heading = (l: string) => /^(#{1,6})\s/.exec(l)?.[1].length;
  const level = heading(lines[i] ?? "");
  const taken: string[] = [];
  for (let j = level ? i + 1 : i; j < lines.length; j++) {
    const h = heading(lines[j]);
    if (h && (!level || h <= level)) break;
    taken.push(lines[j]);
  }
  const empty = (l: string) => !l.trim() || /^\s*(?:[-*+]|\d+[.)])(?:\s+\[[ xX]?\])?\s*$/.test(l);
  if (taken.every(empty)) return undefined;
  return taken.join("\n").replace(/^\s*\n/, "").trim();
}

/** Text cut to `max` characters, at the last line break before it (else at a word). */
function capText(text: string, max: number): { text: string; truncated: boolean } {
  if (text.length <= max) return { text, truncated: false };
  let cut = text.slice(0, max);
  const nl = cut.lastIndexOf("\n");
  cut = nl > 0 ? cut.slice(0, nl) : cut.replace(/\s+\S*$/, "");
  return { text: cut.trimEnd(), truncated: true };
}

async function history(vault: LocalVault, slug: string, q: URLSearchParams) {
  project(vault, slug);
  const words = (q.get("q") ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const type = q.get("type") || undefined;
  const week = weekParam(q.get("week"));
  const all = projectEntries(vault, slug);
  // The type chips come from every entry, so they stay while a week is chosen.
  const types = [...new Set(all.map((e) => e.meta.type).filter(Boolean))].sort() as string[];
  let list = all.filter((e) => (!type || e.meta.type === type) && (!week || weekOf(e.meta.occurred) === week));
  if (words.length) {
    // Titles, tags and the text: an entry matches when every word appears somewhere in it.
    const hits: EntryRef[] = [];
    for (const e of list) {
      const full = await vault.loadEntry(e.meta.id);
      const hay = `${full.meta.title} ${(full.meta.tags ?? []).join(" ")} ${full.body}`.toLowerCase();
      if (words.every((w) => hay.includes(w))) hits.push(full);
    }
    list = hits;
  }
  const offset = Math.max(0, Number(q.get("offset")) || 0), limit = Math.min(200, Number(q.get("limit")) || 50);
  const items: WorkEntry[] = [];
  for (const e of list.slice(offset, offset + limit)) {
    const full = "body" in e ? (e as Entry) : await vault.loadEntry(e.meta.id);
    items.push({ ...workEntry(vault, full), excerpt: excerpt(plainParts(full.body)) });
  }
  return { items, total: list.length, types, ...(week ? { week } : {}), locked: lockedNow(vault) };
}

/** History's `week`: any day, as the Monday of its week; empty means every week. */
function weekParam(raw: string | null): string | undefined {
  const v = (raw ?? "").trim();
  if (!v) return undefined;
  let day = "";
  try {
    day = normalizeDate(v).slice(0, 10);
  } catch { /* not a date */ }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(`${day}T12:00:00Z`))) throw new WorkError(400, "week must be a date (YYYY-MM-DD).");
  return weekOf(day);
}

/** The work API refuses a start more than a few minutes ahead (agents may still plan ahead via MCP). */
function notFuture(start: unknown): void {
  if (start !== undefined && start !== null && start !== "" && aheadOfNow(String(start))) throw new WorkError(400, "The start can't be in the future.");
}

async function editEntry(vault: LocalVault, id: string, b: any): Promise<WorkEntry> {
  const times = (b.occurred !== undefined && b.occurred !== null) || (b.end !== undefined && b.end !== null);
  if (times) notFuture(b.occurred);
  const text = b.body !== undefined || b.title !== undefined;
  if (text) {
    await vault.editEntry(id, { body: str(b.body), title: str(b.title), expected_rev: str(b.expected_rev) });
  }
  if (times) {
    // After a text edit in the same request the rev has just changed, and the check already passed.
    await vault.updateEntryMeta(id, { occurred: str(b.occurred), end: str(b.end), expected_rev: text ? undefined : str(b.expected_rev) });
  }
  if (b.project !== undefined || b.type !== undefined) {
    await vault.updateEntryMeta(id, { ...(b.project !== undefined ? { project: String(b.project ?? "") } : {}), ...(b.type !== undefined ? { type: String(b.type ?? "") || undefined } : {}) });
  }
  const e = await vault.loadEntry(id);
  return await shownEntry(vault, e);
}

const str = (v: unknown) => (v === undefined || v === null ? undefined : String(v));

function todoView(vault: LocalVault, r: { todo: TodoMeta } | TodoMeta): WorkTodo {
  const m = "todo" in r ? r.todo : r;
  return workTodo(vault, m);
}

async function addTodo(vault: LocalVault, b: any): Promise<WorkTodo> {
  if (b.project) project(vault, String(b.project));
  const gap = b.todo_type === "gap";
  // A gap to-do's missing period (the Explore river's "Add a gap to-do"); other kinds ignore it.
  const gapDate = (v: unknown) => {
    if (!gap || v === undefined || v === null || v === "") return undefined;
    try { return normalizeDate(String(v)); } catch { throw new WorkError(400, "Bad gap date."); }
  };
  const gap_from = gapDate(b.gap_from), gap_to = gapDate(b.gap_to);
  if (gap_from && gap_to && endKey(gap_to) < startKey(gap_from)) throw new WorkError(400, "The gap ends before it starts.");
  const r = await vault.todos.add({
    todo_type: b.todo_type ?? "task", title: String(b.title ?? ""), due: str(b.due), priority: b.priority, origin: "manual", author: "me",
    about_topics: b.project ? [String(b.project)] : undefined, about_entries: Array.isArray(b.about_entries) ? b.about_entries.map(String) : undefined,
    // Added on the Projects view without a project: still a work to-do (a gap to-do isn't work).
    tags: Array.isArray(b.tags) ? b.tags.map(String) : b.project || gap ? undefined : ["work"], details: str(b.notes),
    gap_from, gap_to,
  });
  // `added`: it's new, not an identical open one already there (the server has llacer look it over).
  return { ...todoView(vault, r.todo), ...(r.created ? { added: true as const } : {}) };
}

async function getTodo(vault: LocalVault, id: string): Promise<WorkTodo> {
  const t = await vault.todos.get(id).catch(() => { throw new WorkError(404, "Not found."); });
  return { ...workTodo(vault, t.meta), notes: t.body };
}

async function patchTodo(vault: LocalVault, id: string, b: any): Promise<WorkTodo> {
  await vault.todos.get(id).catch(() => { throw new WorkError(404, "Not found."); });
  if (b.status !== undefined && !TODO_STATUSES.includes(b.status)) throw new WorkError(400, "Bad status.");
  const patch: any = {};
  for (const k of ["title", "priority"]) if (b[k] !== undefined) patch[k] = b[k];
  if (b.status === "open") patch.status = "open";
  if (b.due !== undefined) patch.due = b.due ?? "";
  if (b.notes !== undefined) patch.details = String(b.notes ?? "");
  // Saved in the editor: llacer's questions (⚑) are dealt with ([]).
  if (b.flags !== undefined) {
    if (!Array.isArray(b.flags)) throw new WorkError(400, "flags must be a list.");
    patch.flags = b.flags.map(String);
  }
  if (b.project !== undefined) {
    // Swap the project it's about, keeping any other topics it links.
    if (b.project) project(vault, String(b.project));
    const t = await vault.todos.get(id);
    const others = (t.meta.about_topics ?? []).filter((s) => vault.getTopic(s)?.meta.type !== "projects");
    patch.about_topics = b.project ? [String(b.project), ...others] : others;
    if (!b.project && !(t.meta.tags ?? []).length) patch.tags = ["work"]; // off its project, still work
  }
  if (Object.keys(patch).length) await vault.todos.update(id, patch);
  if (b.status === "done" || b.status === "dismissed") await vault.todos.resolve(id, { status: b.status });
  return getTodo(vault, id);
}

const pageDoc = (p: any): ProjectPageDoc => ({ slug: p.slug, title: p.title, order: p.order, created: p.created, updated: p.updated, body: p.body, rev: p.rev });

/** Answers one /api/work/* request. */
export async function handleWork(vault: LocalVault, req: WorkRequest): Promise<WorkReply> {
  try {
    return { status: 200, data: await route(vault, req) };
  } catch (err: any) {
    if (err instanceof WorkError) return { status: err.status, data: { error: err.message, ...err.extra } };
    if (err instanceof ConflictError) return { status: 409, data: { error: err.message, conflict: true, rev: err.current } };
    const msg = String(err?.message ?? err);
    if (/unlock/i.test(msg)) return { status: 423, data: { error: "This is private. Unlock to open it.", locked: true } };
    if (/not found|^No (project|page|template)/i.test(msg)) return { status: 404, data: { error: msg } };
    return { status: 400, data: { error: msg } };
  }
}

async function route(vault: LocalVault, req: WorkRequest): Promise<unknown> {
  const { method, path: p, query } = req;
  const GET = method === "GET", POST = method === "POST", PUT = method === "PUT", PATCH = method === "PATCH", DELETE = method === "DELETE";
  const seg = p.split("/").filter(Boolean).map((s) => decodeURIComponent(s));
  const [a, b, c, d] = seg;

  if (GET && a === "today" && !b) {
    const date = query.get("date") ? normalizeDate(query.get("date")!).slice(0, 10) : localIso().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new WorkError(400, "date must be YYYY-MM-DD.");
    const scope = query.get("scope") ?? "work";
    if (scope !== "work" && scope !== "all") throw new WorkError(400, "scope must be work or all.");
    return today(vault, date, scope);
  }

  if (a === "projects") {
    if (GET && !b) return { items: await projects(vault) };
    if (POST && !b) return newProject(vault, await req.body());
    if (GET && b && !c) return hub(vault, b);
    if (GET && b && c === "entries" && !d) return history(vault, b, query);
    if (b && c === "pages") {
      project(vault, b);
      if (GET && !d) return { pages: await vault.pages.list(b) };
      if (POST && !d) return pageDoc(await vault.pages.create(b, await req.body()));
      if (POST && d === "order") return { pages: await vault.pages.reorder(b, ((await req.body()).slugs ?? []).map(String)) };
      if (GET && d && seg[4] === "history") return { versions: await vault.pages.history(b, d) };
      if (GET && d && !seg[4]) return pageDoc(await vault.pages.get(b, d));
      if (PUT && d) {
        const body = await req.body();
        return pageDoc(await vault.pages.save(b, d, { title: str(body.title), body: str(body.body), expected_rev: str(body.expected_rev) }));
      }
      if (DELETE && d) return vault.pages.remove(b, d);
    }
  }

  if (a === "entries" && b) {
    // Undo of a delete ("Don't journal" in the chat), or with a version's `file`, of an addendum taken out.
    if (POST && c === "restore" && !d) {
      const { file, expected_rev } = (await req.body()) ?? {};
      if (!file) {
        const restored = await vault.restoreEntry(b);
        const back = vault.getEntry(b)?.meta;
        await new Research(vault).unrejected(b, back?.private ? undefined : back?.title);
        return { restored };
      }
      return await shownEntry(vault, await vault.restoreVersion(b, String(file), str(expected_rev)));
    }
    // "Don't journal" on a private entry saved while locked: it goes to the trash unread.
    if (DELETE && !c && lockedNow(vault) && !vault.getEntry(b) && (await vault.listPrivateStubs()).some((x) => x.id === b)) {
      return { trashed: await vault.trashEntry(b) };
    }
    if (!vault.getEntry(b)) {
      const priv = lockedNow(vault) && (await vault.listPrivateStubs()).some((x) => x.id === b);
      throw priv ? new WorkError(423, "This is private. Unlock to open it.", { locked: true }) : new WorkError(404, "Not found.");
    }
    if (GET && !c) {
      const e = await vault.loadEntry(b);
      return await shownEntry(vault, e);
    }
    // Autosave (PATCH) never captures: half-typed "- [ ] Sen" lines would become to-dos. The editor's Done does.
    if (PATCH && !c) return editEntry(vault, b, await req.body());
    if (POST && c === "capture" && !d) {
      const r = await captureEntry(vault, b);
      return { entry: await shownEntry(vault, await vault.loadEntry(b)), todos_created: r.todos_created, reminders_created: r.reminders_created, warnings: r.warnings } satisfies CaptureResponse;
    }
    // Deleted: moved to .llacer/trash, where it can be recovered.
    // One research made: it learns from that.
    if (DELETE && !c) {
      const { meta } = vault.getEntry(b)!;
      const trashed = await vault.trashEntry(b);
      await new Research(vault).answered(meta, "reject");
      return { trashed };
    }
    // "Don't journal" on what the chat added to an entry: only that goes.
    if (DELETE && c === "addenda" && d) {
      const r = await vault.removeAddendum(b, d);
      return { entry: await shownEntry(vault, r.entry), undo: r.undo };
    }
    if (GET && c === "history") {
      const file = query.get("file");
      return file ? vault.entryVersion(b, file) : { versions: await vault.entryHistory(b) };
    }
  }

  if (a === "drafts") {
    if (GET && !b) return { items: (await vault.drafts.list()).map(draftView) };
    if (POST && !b) return draftView(await vault.drafts.create(await req.body()));
    if (GET && b && !c) return draftView(await vault.drafts.get(b));
    if (PUT && b && !c) {
      const body = await req.body();
      notFuture(body.started);
      return draftView(await vault.drafts.save(b, body));
    }
    if (DELETE && b && !c) {
      await vault.drafts.discard(b);
      return { discarded: b };
    }
    if (POST && b && c === "append") {
      const r = await vault.drafts.append(b, { end: str((await req.body()).end) });
      const e = await vault.loadEntry(r.id);
      return { entry: await shownEntry(vault, e), todos_created: r.todos_created ?? [], reminders_created: r.reminders_created ?? [], warnings: r.warnings, capture_warnings: r.capture_warnings ?? [] };
    }
  }

  if (a === "templates") {
    if (GET && !b) return { items: (await vault.templates.list()) as TemplateInfo[] };
    if ((POST && !b) || (PUT && b)) {
      const body = await req.body();
      return vault.templates.save({ ...body, slug: b ?? body.slug });
    }
    if (DELETE && b) return vault.templates.remove(b);
  }

  if (a === "todos") {
    if (GET && !b) {
      const sort = query.get("sort") ?? "order";
      if (!(TODO_SORTS as readonly string[]).includes(sort)) throw new WorkError(400, "Bad sort.");
      const pr = query.get("project") || undefined;
      if (pr) project(vault, pr);
      const status = (query.get("status") ?? "open") as any;
      const limit = Math.min(500, Number(query.get("limit")) || 200), offset = Math.max(0, Number(query.get("offset")) || 0);
      const scope = query.get("scope") ?? "";
      if (scope && scope !== "today") throw new WorkError(400, "scope must be today.");
      if (scope === "today") {
        // Today's list: every open to-do but llacer's questions that can wait (for an interview).
        const soon = addDays(localIso().slice(0, 10), 2);
        const r = await vault.todos.list({ about: pr, sort: sort as any, status, limit: 100_000 });
        const items = r.items.filter((t) => t.todo_type !== "question" || t.priority === "P0" || t.priority === "P1" || (!!t.due && t.due.slice(0, 10) <= soon));
        return { items: items.slice(offset, offset + limit).map((t) => workTodo(vault, t as any)), total: items.length };
      }
      const r = await vault.todos.list({ about: pr, sort: sort as any, status, limit, offset });
      return { items: r.items.map((t) => workTodo(vault, t as any)), total: r.total };
    }
    if (POST && !b) return addTodo(vault, await req.body());
    if (POST && b === "order") {
      const body = await req.body();
      const ids = (body.ids ?? []).map(String);
      return body.in_place ? vault.todos.place(ids) : vault.todos.reorder(ids);
    }
    if (GET && b && !c) return getTodo(vault, b);
    if (PATCH && b && !c) return patchTodo(vault, b, await req.body());
    if (DELETE && b && !c) return vault.todos.remove(b).catch((err) => { throw /not found/i.test(err.message) ? new WorkError(404, "Not found.") : err; });
  }

  throw new WorkError(404, "Not found.");
}
