import { mkdir, readFile, readdir, rename, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { parseDoc, stringifyDoc } from "./frontmatter.ts";
import { endKey, localIso, normalizeDate, pathStamp, startKey } from "./time.ts";
import { atomicWrite, isGuideFile, normName, page, slugify, toPosix, ulid, uniq, walk } from "./util.ts";
import type { LocalVault } from "./vault.ts";

// The To Do list: questions llacer needs answered, tasks for the user, and gaps
// in the journal story. One markdown file per item under todos/YYYY/MM/, filed by
// when it was created so it never moves when its status changes.

export const TODO_TYPES = ["question", "task", "gap"] as const;
export type TodoType = (typeof TODO_TYPES)[number];
export const TODO_STATUSES = ["open", "done", "dismissed"] as const;
export type TodoStatus = (typeof TODO_STATUSES)[number];
/** P0 ("!!!", do today) comes before everything, whatever the due date; then P1 (urgent) to P3. No priority is ordinary. */
export const PRIORITIES = ["P0", "P1", "P2", "P3"] as const;
export type Priority = (typeof PRIORITIES)[number];
export const TODO_SORTS = ["urgency", "order", "priority", "due"] as const;
export type TodoSort = (typeof TODO_SORTS)[number];

/**
 * Accepts "P0".."P3" (any case), "!!!" (P0), "none"/"" to clear, and the old 1 (low) .. 5 (urgent) scale:
 * 5 and 4 were urgent (P1), 3 was the default (none), 2 and 1 were low (P3).
 */
export function normalizePriority(value: unknown): Priority | undefined {
  if (value === undefined || value === null || value === "" || value === "none") return undefined;
  if (typeof value === "number") return value >= 4 ? "P1" : value <= 2 ? "P3" : undefined;
  const v = String(value).trim().toUpperCase();
  if (v === "!!!") return "P0";
  if ((PRIORITIES as readonly string[]).includes(v)) return v as Priority;
  if (/^[1-5]$/.test(v)) return normalizePriority(Number(v));
  throw new Error(`priority must be one of ${PRIORITIES.join(", ")} ("!!!" is P0) or "none"`);
}

export interface TodoMeta {
  id: string;
  kind: "todo";
  todo_type: TodoType;
  status: TodoStatus;
  title: string;
  created: string;
  updated: string;
  due?: string;
  priority?: Priority;
  /** The user's own order (lower first), set by dragging in the Projects view. */
  order?: number;
  author: "me" | "agent";
  origin?: string; // research | journal | manual | ...
  research_run?: string;
  about_entries?: string[];
  about_events?: string[]; // <entry-id>#e1
  about_topics?: string[];
  gap_from?: string;
  gap_to?: string;
  options?: string[];
  tags?: string[];
  /** llacer's questions about it, for the user to fix by editing it (a red ⚑); each is in its notes too. */
  flags?: string[];
  answer?: string;
  resolution?: string;
  changed?: string[];
  resolved?: string;
  legacy_ref?: string; // <run>:<line> when imported from .llacer/research/questions
  repeat?: string; // e.g. "6 months": resolving it opens the next one, due one interval later
  repeat_of?: string; // the earlier occurrence this one was created from
  next?: string; // the occurrence created when this one was resolved
  [key: string]: any;
}

export interface Todo {
  meta: TodoMeta;
  body: string;
  path: string;
}

export interface TodoInput {
  todo_type: TodoType;
  title: string;
  details?: string;
  due?: string;
  priority?: Priority | "none" | number;
  author?: "me" | "agent";
  origin?: string;
  research_run?: string;
  about_entries?: string[];
  about_events?: string[];
  about_topics?: string[];
  gap_from?: string;
  gap_to?: string;
  options?: string[];
  tags?: string[];
  repeat?: string;
}

export interface TodoQuery {
  status?: TodoStatus | "all";
  todo_type?: TodoType;
  about?: string; // entry id, event id or topic slug
  research_run?: string;
  author?: "me" | "agent";
  due_before?: string;
  /** urgency (default: due, then priority, then oldest), order (the user's own), priority, or due (due day, then priority, then the user's order). */
  sort?: TodoSort;
  limit?: number;
  offset?: number;
}

export class Todos {
  private cache = new Map<string, { todo: Todo; mtime: number; size: number }>(); // by vault-relative path
  private legacyChecked = false;
  private vault: LocalVault;
  constructor(vault: LocalVault) {
    this.vault = vault;
  }

  get dir() { return this.vault.p("todos"); }

  /** Re-reads changed files, so edits made in Obsidian are picked up. */
  async all(): Promise<Todo[]> {
    if (!this.legacyChecked) {
      this.legacyChecked = true;
      try {
        await this.importLegacyQuestions();
      } catch (err: any) {
        console.error(`llacer: cannot import research questions: ${err.message}`);
      }
      try {
        await this.importFollowUps();
      } catch (err: any) {
        console.error(`llacer: cannot import follow_ups: ${err.message}`);
      }
    }
    return this.load();
  }

  private async load(): Promise<Todo[]> {
    const files = await walk(this.dir, (n) => n.endsWith(".md"));
    const live = new Set<string>();
    for (const file of files) {
      const rel = toPosix(path.relative(this.vault.root, file));
      live.add(rel);
      const s = await stat(file);
      const hit = this.cache.get(rel);
      if (hit && hit.mtime === s.mtimeMs && hit.size === s.size) continue;
      try {
        this.cache.set(rel, { todo: parseTodo(rel, await readFile(file, "utf8")), mtime: s.mtimeMs, size: s.size });
      } catch (err: any) {
        console.error(`llacer: cannot read ${rel}: ${err.message}`);
      }
    }
    for (const rel of this.cache.keys()) if (!live.has(rel)) this.cache.delete(rel);
    return [...this.cache.values()].map((c) => c.todo);
  }

  async get(id: string): Promise<Todo> {
    const t = (await this.all()).find((x) => x.meta.id === id);
    if (!t) throw new Error(`To-do ${id} not found.`);
    return t;
  }

  async add(input: TodoInput): Promise<{ id: string; path: string; created: boolean; todo: TodoMeta }> {
    if (!TODO_TYPES.includes(input.todo_type)) throw new Error(`todo_type must be one of ${TODO_TYPES.join(", ")}`);
    if (!input.title?.trim()) throw new Error("title is required");
    const about = {
      about_entries: uniq(input.about_entries ?? []),
      about_events: uniq(input.about_events ?? []),
      about_topics: uniq(input.about_topics ?? []),
    };
    // Research reruns ask the same question again; keep one open copy.
    const dupe = (await this.all()).find((t) =>
      t.meta.status === "open" && t.meta.todo_type === input.todo_type &&
      normName(t.meta.title) === normName(input.title) && sameLinks(t.meta, about));
    if (dupe) return { id: dupe.meta.id, path: dupe.path, created: false, todo: dupe.meta };

    const now = localIso();
    const meta: TodoMeta = {
      id: "",
      kind: "todo",
      todo_type: input.todo_type,
      status: "open",
      title: input.title.trim(),
      created: now,
      updated: now,
      due: input.due ? normalizeDate(input.due) : undefined,
      priority: normalizePriority(input.priority),
      author: input.author ?? "me",
      origin: input.origin,
      research_run: input.research_run,
      ...about,
      gap_from: input.gap_from ? normalizeDate(input.gap_from) : undefined,
      gap_to: input.gap_to ? normalizeDate(input.gap_to) : undefined,
      options: input.options,
      tags: input.tags,
      repeat: normalizeRepeat(input.repeat) || undefined,
    };
    if (meta.repeat && !meta.due) throw new Error("A repeating to-do needs a `due` date to repeat from.");
    const rel = await this.create(meta, input.details ?? "");
    return { id: meta.id, path: rel, created: true, todo: meta };
  }

  private async create(meta: TodoMeta, body: string): Promise<string> {
    meta.id = ulid();
    const base = `todos/${meta.created.slice(0, 4)}/${meta.created.slice(5, 7)}/${pathStamp(meta.created)}_${slugify(meta.title, 50)}`;
    let rel = `${base}.md`;
    for (let i = 2; existsSync(this.vault.p(rel)) || this.cache.has(rel); i++) rel = `${base}-${i}.md`;
    await this.write({ meta, body: body.trim(), path: rel });
    return rel;
  }

  /** Entries used to keep follow-ups in a `follow_ups` field nothing read; they become tasks. */
  async importFollowUps(): Promise<number> {
    let n = 0;
    for (const e of this.vault.allEntries(false)) {
      if (!e.meta.private && e.meta.follow_ups?.length) n += (await this.vault.migrateFollowUps(e.meta.id)).length;
    }
    return n;
  }

  /**
   * Research used to keep its questions as checklists in
   * .llacer/research/questions/<run>.md. Each "- [ ]" / "- [x]" line becomes a
   * question here (answered ones as done, with the answer), and the old file
   * moves to questions/imported/. Safe to re-run: imported lines are skipped.
   */
  async importLegacyQuestions(): Promise<number> {
    const dir = this.vault.p(".llacer", "research", "questions");
    if (!existsSync(dir)) return 0;
    const files = (await readdir(dir)).filter((n) => n.endsWith(".md") && !isGuideFile(n));
    if (!files.length) return 0;
    const done = new Set((await this.load()).map((t) => t.meta.legacy_ref).filter(Boolean));
    let n = 0;
    for (const name of files) {
      const run = name.replace(/\.md$/, "");
      const lines = (await readFile(path.join(dir, name), "utf8")).split(/\r?\n/);
      let section: string | undefined;
      for (let i = 0; i < lines.length; i++) {
        const h = /^#{2,}\s+(.+)$/.exec(lines[i]);
        if (h) { section = h[1].trim(); continue; }
        const m = /^- \[( |x|X)\] (.+)$/.exec(lines[i]);
        if (!m) continue;
        const ref = `${run}:${i + 1}`;
        if (done.has(ref)) continue;
        const sub: string[] = [];
        for (let j = i + 1; j < lines.length && /^\s+\S/.test(lines[j]); j++) sub.push(lines[j].trim().replace(/^- /, ""));
        const answerLine = sub.find((l) => /^answer:/i.test(l));
        let title = m[2].trim();
        const em = /\s*\(entries: ([^)]+)\)\s*$/.exec(title);
        if (em) title = title.slice(0, em.index).trim();
        const now = localIso();
        const answered = m[1] !== " ";
        const meta: TodoMeta = {
          id: "", kind: "todo", todo_type: "question", status: answered ? "done" : "open", title,
          created: now, updated: now, author: "agent", origin: "research", research_run: run,
          about_entries: em ? em[1].split(",").map((x) => x.trim()).filter(Boolean) : undefined,
          answer: answerLine?.replace(/^answer:\s*/i, ""), resolved: answered ? now : undefined, legacy_ref: ref,
        };
        const body = [
          `Imported from \`.llacer/research/questions/imported/${name}\`${section ? ` (${section})` : ""}.`,
          ...sub.filter((l) => l !== answerLine).map((l) => `- ${l}`),
        ].join("\n");
        await this.create(meta, body);
        n++;
      }
      await mkdir(path.join(dir, "imported"), { recursive: true });
      await rename(path.join(dir, name), path.join(dir, "imported", name));
    }
    return n;
  }

  async list(q: TodoQuery = {}) {
    return listTodos(await this.all(), q);
  }

  /** Open items linked to an entry, event or topic (shown when reading it). */
  async about(ref: string) {
    return aboutTodos(await this.all(), ref);
  }

  async counts() {
    return countTodos(await this.all());
  }

  /**
   * Changes an item. `flags` replaces its flags ([] clears them); each new one is also added to
   * its notes, under "⚑ Questions from llacer", so the user sees it where they'd fix it.
   */
  async update(id: string, patch: Partial<TodoInput> & { status?: TodoStatus; append_details?: string; flags?: string[] }) {
    const t = await this.get(id);
    const m = t.meta;
    for (const k of ["title", "options", "tags", "about_entries", "about_events", "about_topics"] as const) {
      if (patch[k] !== undefined) (m as any)[k] = patch[k];
    }
    if (patch.priority !== undefined) m.priority = normalizePriority(patch.priority);
    if (patch.todo_type) {
      if (!TODO_TYPES.includes(patch.todo_type)) throw new Error(`todo_type must be one of ${TODO_TYPES.join(", ")}`);
      m.todo_type = patch.todo_type;
    }
    if (patch.status) {
      if (!TODO_STATUSES.includes(patch.status)) throw new Error(`status must be one of ${TODO_STATUSES.join(", ")}`);
      m.status = patch.status;
      if (patch.status === "open") m.resolved = undefined;
    }
    for (const k of ["due", "gap_from", "gap_to"] as const) {
      if (patch[k] !== undefined) m[k] = patch[k] ? normalizeDate(patch[k]!) : undefined;
    }
    if (patch.repeat !== undefined) m.repeat = normalizeRepeat(patch.repeat) || undefined;
    if (m.repeat && !m.due) throw new Error("A repeating to-do needs a `due` date to repeat from.");
    if (patch.details !== undefined) t.body = patch.details.trim();
    if (patch.append_details) t.body = `${t.body.trim()}\n\n${patch.append_details.trim()}`.trim();
    if (patch.flags !== undefined) {
      const flags = uniq(patch.flags.map((f) => String(f).trim()).filter(Boolean));
      const added = flags.filter((f) => !(m.flags ?? []).includes(f));
      m.flags = flags.length ? flags : undefined;
      if (added.length) t.body = `${t.body.trim()}\n\n${FLAGS_HEADING}\n${added.map((f) => `- ${f}`).join("\n")}`.trim();
    }
    await this.write(t);
    return { id, path: t.path, todo: m };
  }

  /**
   * Closes an item, recording the answer and what was changed because of it. A repeating
   * item (done or dismissed) opens its next occurrence, due one interval after this one's
   * due date (skipping occurrences already in the past), unless `stop_repeating` is set.
   */
  async resolve(id: string, r: { status?: "done" | "dismissed"; answer?: string; resolution?: string; changed?: string[]; stop_repeating?: boolean }) {
    const t = await this.get(id);
    const m = t.meta;
    const now = localIso();
    const wasOpen = m.status === "open";
    m.status = r.status ?? "done";
    m.resolved = now;
    if (r.answer !== undefined) m.answer = r.answer;
    if (r.resolution !== undefined) m.resolution = r.resolution;
    if (r.changed?.length) m.changed = uniq([...(m.changed ?? []), ...r.changed]);
    const lines = [`## ${m.status === "done" ? "Resolved" : "Dismissed"} ${now}`];
    if (r.answer) lines.push("", `**Answer:** ${r.answer}`);
    if (r.resolution) lines.push("", r.resolution);
    if (r.changed?.length) lines.push("", `Changed: ${r.changed.join(", ")}`);
    let next: { id: string; due: string; path: string } | undefined;
    if (m.repeat && wasOpen && !r.stop_repeating && !m.next) {
      const due = nextDue(m.due!, m.repeat, now.slice(0, 10));
      const nm: TodoMeta = {
        id: "", kind: "todo", todo_type: m.todo_type, status: "open", title: m.title, created: now, updated: now, due,
        priority: m.priority, author: m.author, origin: m.origin, about_entries: m.about_entries, about_events: m.about_events,
        about_topics: m.about_topics, options: m.options, tags: m.tags, repeat: m.repeat, repeat_of: m.id,
      };
      // Carry the original details forward, not this occurrence's resolution history.
      const rel = await this.create(nm, t.body.split(/\n## (?:Resolved|Dismissed) /)[0]);
      m.next = nm.id;
      next = { id: nm.id, due, path: rel };
      lines.push("", `Repeats every ${m.repeat}: next one due ${due} (${nm.id}).`);
    } else if (m.repeat && r.stop_repeating) {
      lines.push("", "Stopped repeating.");
    }
    t.body = `${t.body.trim()}\n\n${lines.join("\n")}`.trim();
    await this.write(t);
    return { id, path: t.path, todo: m, ...(next ? { next } : {}) };
  }

  /** Deletes an item: its file moves to .llacer/trash/todos (recoverable). */
  async remove(id: string): Promise<{ removed: string; trashed: string }> {
    const t = await this.get(id);
    const trashed = await this.vault.trashFile(t.path, "todos");
    this.cache.delete(t.path);
    return { removed: id, trashed };
  }

  /** Puts these items first, in this order (the Projects view's drag to reorder). Others keep theirs, after them. */
  async reorder(ids: string[]): Promise<{ ids: string[] }> {
    const all = await this.all();
    const byId = new Map(all.map((t) => [t.meta.id, t]));
    for (const id of ids) if (!byId.has(id)) throw new Error(`To-do ${id} not found.`);
    const listed = new Set(ids);
    const rest = all.filter((t) => !listed.has(t.meta.id) && t.meta.order !== undefined).sort((a, b) => a.meta.order! - b.meta.order!);
    const seq = [...ids.map((id) => byId.get(id)!), ...rest];
    for (const [i, t] of seq.entries()) {
      if (t.meta.order === (i + 1) * 10) continue;
      t.meta.order = (i + 1) * 10;
      await this.write(t, { keepUpdated: true });
    }
    return { ids };
  }

  /**
   * Reorders these items among themselves: they swap places in the user's order and everything
   * else keeps its own (Today's drag within one due day and priority, which shouldn't move them
   * to the top of a project's list).
   */
  async place(ids: string[]): Promise<{ ids: string[] }> {
    const all = await this.all();
    const byId = new Map(all.map((t) => [t.meta.id, t]));
    for (const id of ids) if (!byId.has(id)) throw new Error(`To-do ${id} not found.`);
    const seq = all.filter((t) => t.meta.status === "open" || t.meta.order !== undefined).sort(SORTS.order);
    const slots = ids.map((id) => seq.indexOf(byId.get(id)!)).sort((a, b) => a - b);
    for (const [i, s] of slots.entries()) seq[s] = byId.get(ids[i])!;
    // Up to the last one moved, everything gets a place; after it, only the ones that had one.
    const last = slots.at(-1) ?? -1;
    for (const [i, t] of seq.entries()) {
      if ((i > last && t.meta.order === undefined) || t.meta.order === (i + 1) * 10) continue;
      t.meta.order = (i + 1) * 10;
      await this.write(t, { keepUpdated: true });
    }
    return { ids };
  }

  private async write(t: Todo, opts: { keepUpdated?: boolean } = {}): Promise<void> {
    if (!opts.keepUpdated) t.meta.updated = localIso();
    const file = this.vault.p(t.path);
    await atomicWrite(file, stringifyDoc(t.meta, t.body));
    const s = await stat(file);
    this.cache.set(t.path, { todo: t, mtime: s.mtimeMs, size: s.size });
  }
}

function parseTodo(rel: string, text: string): Todo {
  const { meta, body } = parseDoc<TodoMeta>(text);
  if (!meta.id) throw new Error("missing id");
  for (const k of ["created", "updated", "due", "gap_from", "gap_to", "resolved"] as const) {
    if (meta[k] != null) meta[k] = String(meta[k]);
  }
  meta.kind = "todo";
  meta.todo_type = TODO_TYPES.includes(meta.todo_type) ? meta.todo_type : "task";
  meta.status = TODO_STATUSES.includes(meta.status) ? meta.status : "open";
  meta.title = String(meta.title ?? path.basename(rel, ".md"));
  meta.author ??= "me";
  try {
    meta.priority = normalizePriority(meta.priority);
  } catch {
    meta.priority = undefined; // an unreadable value: treat it as no priority (rewritten on the next save)
  }
  if (meta.order !== undefined && !Number.isFinite(Number(meta.order))) meta.order = undefined;
  else if (meta.order !== undefined) meta.order = Number(meta.order);
  return { meta, body: body.trim(), path: rel };
}

/** Where an item's flags go in its notes. */
export const FLAGS_HEADING = "⚑ Questions from llacer:";

const REPEAT_RE = /^(?:every\s+)?(\d+)?\s*(day|week|month|year)s?$/i;
const REPEAT_WORDS: Record<string, string> = { daily: "1 day", weekly: "1 week", monthly: "1 month", yearly: "1 year", annually: "1 year" };

/** "6 months", "every 2 weeks", "yearly" → "6 months" / "2 weeks" / "1 year". Empty clears. */
export function normalizeRepeat(value?: string): string | undefined {
  if (value === undefined) return undefined;
  const v = value.trim().toLowerCase();
  if (!v) return "";
  const m = REPEAT_RE.exec(REPEAT_WORDS[v] ?? v);
  if (!m) throw new Error(`Invalid repeat "${value}". Use e.g. "1 week", "6 months", "1 year", "daily", "monthly".`);
  const n = Number(m[1] ?? 1);
  if (n < 1) throw new Error(`Invalid repeat "${value}".`);
  return `${n} ${m[2].toLowerCase()}${n > 1 ? "s" : ""}`;
}

/** Adds one interval to a due date (YYYY[-MM[-DD]][T...]), clamping month ends (Jan 31 + 1 month → Feb 28). */
export function addInterval(due: string, repeat: string): string {
  const [, n, unit] = /^(\d+) (day|week|month|year)s?$/.exec(repeat)!;
  const date = due.slice(0, 10), time = due.slice(10);
  const parts = date.split("-").map(Number);
  const [y, mo = 1, d = 1] = parts;
  let out: Date;
  if (unit === "day" || unit === "week") out = new Date(Date.UTC(y, mo - 1, d + Number(n) * (unit === "week" ? 7 : 1)));
  else {
    const target = new Date(Date.UTC(y, mo - 1 + Number(n) * (unit === "year" ? 12 : 1), 1));
    const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
    out = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), Math.min(d, last)));
  }
  const iso = out.toISOString().slice(0, 10);
  return (parts.length === 1 ? iso.slice(0, 4) : parts.length === 2 ? iso.slice(0, 7) : iso) + time;
}

/** The first occurrence after `due` that isn't before `today`. */
export function nextDue(due: string, repeat: string, today: string): string {
  let next = addInterval(due, repeat);
  for (let i = 0; i < 1000 && next.slice(0, 10) < today; i++) next = addInterval(next, repeat);
  return next;
}

function isAbout(m: TodoMeta, ref: string): boolean {
  const entry = ref.split("#")[0];
  return (m.about_entries ?? []).includes(entry) ||
    (m.about_events ?? []).some((e) => e === ref || e.split("#")[0] === entry) ||
    (m.about_topics ?? []).includes(ref);
}

function sameLinks(m: TodoMeta, about: Pick<TodoMeta, "about_entries" | "about_events" | "about_topics">): boolean {
  const key = (x?: string[]) => [...(x ?? [])].sort().join("|");
  return key(m.about_entries) === key(about.about_entries) &&
    key(m.about_events) === key(about.about_events) &&
    key(m.about_topics) === key(about.about_topics);
}

const rank = (p?: Priority) => (p ? PRIORITIES.indexOf(p) : PRIORITIES.length);
const byDue = (a: Todo, b: Todo) => {
  const da = a.meta.due ? startKey(a.meta.due) : null, db = b.meta.due ? startKey(b.meta.due) : null;
  return da && db ? da.localeCompare(db) : da ? -1 : db ? 1 : 0;
};
/** By due day only (a time of day doesn't split a day); undated last. */
const byDueDay = (a: Todo, b: Todo) => {
  const da = a.meta.due ? startKey(a.meta.due).slice(0, 10) : null, db = b.meta.due ? startKey(b.meta.due).slice(0, 10) : null;
  return da && db ? da.localeCompare(db) : da ? -1 : db ? 1 : 0;
};
const byOrder = (a: Todo, b: Todo) => (a.meta.order ?? Infinity) - (b.meta.order ?? Infinity) || 0;
const byPriority = (a: Todo, b: Todo) => rank(a.meta.priority) - rank(b.meta.priority);
const byAge = (a: Todo, b: Todo) => a.meta.created.localeCompare(b.meta.created);
/** "!!!" (P0) first, whatever the due date; among them, the user's order, then due, then oldest. */
const doToday = (a: Todo, b: Todo) => {
  const pa = a.meta.priority === "P0", pb = b.meta.priority === "P0";
  if (pa !== pb) return pa ? -1 : 1;
  return pa ? byOrder(a, b) || byDue(a, b) || byAge(a, b) : 0;
};

/** "!!!" first, then due items (soonest first), then higher priority, then oldest. */
function byUrgency(a: Todo, b: Todo): number {
  return doToday(a, b) || byDue(a, b) || byPriority(a, b) || byAge(a, b);
}

const SORTS: Record<TodoSort, (a: Todo, b: Todo) => number> = {
  urgency: byUrgency,
  // The user's order; items never placed come after, most urgent first.
  order: (a, b) => (a.meta.order ?? Infinity) - (b.meta.order ?? Infinity) || byUrgency(a, b),
  priority: (a, b) => byPriority(a, b) || byDue(a, b) || byAge(a, b),
  // "!!!" first; then due day, then priority; within those, the user's order, then time of day, then oldest.
  due: (a, b) => doToday(a, b) || byDueDay(a, b) || byPriority(a, b) || byOrder(a, b) || byDue(a, b) || byAge(a, b),
};

/** A sort's comparator on bare fields (to merge lists from several vaults in the same order). */
export function compareTodos(sort: TodoSort = "urgency"): (a: Pick<TodoMeta, "due" | "priority" | "created" | "order">, b: Pick<TodoMeta, "due" | "priority" | "created" | "order">) => number {
  const f = SORTS[sort] ?? byUrgency;
  return (a, b) => f({ meta: a } as Todo, { meta: b } as Todo);
}

function brief(m: TodoMeta) {
  return {
    id: m.id, todo_type: m.todo_type, status: m.status, title: m.title, created: m.created, due: m.due,
    priority: m.priority, order: m.order, author: m.author, origin: m.origin, about_entries: m.about_entries,
    about_events: m.about_events, about_topics: m.about_topics, gap_from: m.gap_from, gap_to: m.gap_to,
    options: m.options, flags: m.flags, answer: m.answer, resolved: m.resolved, repeat: m.repeat,
  };
}

// --- Queries over a set of items: one vault's, or several vaults' read together -------------

/** The To Do list's query: open by default, filtered, sorted (urgency unless `sort` says otherwise) and paged. */
export function listTodos(items: Todo[], q: TodoQuery = {}) {
  const status = q.status ?? "open";
  const dueBy = q.due_before ? endKey(normalizeDate(q.due_before)) : null;
  const all = items
    .filter((t) => status === "all" || t.meta.status === status)
    .filter((t) => !q.todo_type || t.meta.todo_type === q.todo_type)
    .filter((t) => !q.about || isAbout(t.meta, q.about))
    .filter((t) => !q.research_run || t.meta.research_run === q.research_run)
    .filter((t) => !q.author || t.meta.author === q.author)
    .filter((t) => !dueBy || (!!t.meta.due && startKey(t.meta.due) <= dueBy))
    .sort(SORTS[q.sort ?? "urgency"] ?? byUrgency)
    .map((t) => ({ ...brief(t.meta), path: t.path }));
  return page(all, q.offset ?? 0, q.limit ?? 50);
}

/** Open items linked to an entry, event or topic. */
export function aboutTodos(items: Todo[], ref: string) {
  return items.filter((t) => t.meta.status === "open" && isAbout(t.meta, ref)).sort(byUrgency).map((t) => brief(t.meta));
}

export function countTodos(items: Todo[]) {
  const open = items.filter((t) => t.meta.status === "open");
  const today = endKey(localIso().slice(0, 10));
  const by = (type: TodoType) => open.filter((t) => t.meta.todo_type === type).length;
  return {
    open: open.length,
    questions: by("question"),
    tasks: by("task"),
    gaps: by("gap"),
    due: open.filter((t) => t.meta.due && startKey(t.meta.due) <= today).length,
  };
}
