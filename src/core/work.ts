// What the Projects view adds to the vault: version history for edited text, drafts that become
// entries when appended, Markdown templates, and a project's own ordered pages.
//
//   .llacer/history/entries/<id>/<stamp>.md[.age]      an entry before an edit (encrypted if private)
//   .llacer/history/pages/<project>/<page>/<stamp>.md  a project page before an edit
//   .llacer/drafts/<id>.md                              a draft (public only), until appended
//   templates/<slug>.md                                 templates (the built-ins need no file)
//   topics/projects/<project>/<page>.md                 project pages (not topics: the index skips them)
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rename, rmdir, stat, unlink } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { parseDoc, stringifyDoc, wikilinks } from "./frontmatter.ts";
import { decryptText, encryptText } from "./crypto.ts";
import { endBeforeStart, localIso, normalizeDate, pathStamp, whenText } from "./time.ts";
import { atomicWrite, isGuideFile, normName, safeSlug, slugify, toPosix, ulid, uniq } from "./util.ts";
import { isPast, parseRemind, remindNote } from "./remind.ts";
import type { LocalVault } from "./vault.ts";

export const HISTORY_DIR = ".llacer/history";
export const DRAFTS_DIR = ".llacer/drafts";
export const TEMPLATES_DIR = "templates";

/** Thrown when text changed since the caller read it (another tab, or Claude). */
export class ConflictError extends Error {
  readonly current: string;
  constructor(message: string, current: string) {
    super(message);
    this.current = current;
  }
}

/**
 * A short fingerprint of a document's current content. Edits carry the one they started from
 * (`expected_rev`), so a save made elsewhere in between, even within the same second, is caught.
 */
export function revOf(meta: Record<string, any>, body: string): string {
  return createHash("sha256").update(canonical(meta)).update("\n").update(body).digest("hex").slice(0, 16);
}

/**
 * JSON with keys in a fixed order, and without the empty lists a file leaves out: the same
 * metadata gives the same fingerprint whether it was built in memory or read back from the file
 * (another process, or another computer's llacer).
 */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map((x) => (x === undefined ? "null" : canonical(x))).join(",")}]`;
  if (v && typeof v === "object") {
    const kept = Object.keys(v).filter((k) => { const x = (v as any)[k]; return x !== undefined && !(Array.isArray(x) && !x.length); });
    return `{${kept.sort().map((k) => `${JSON.stringify(k)}:${canonical((v as any)[k])}`).join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

// --- Version history -------------------------------------------------------------------------

export interface Version { at: string; file: string; encrypted?: boolean }

/**
 * Keeps earlier versions of edited text. A burst of edits (autosave while typing) keeps one
 * version: the text as it was before the burst began, so typing doesn't flood the folder.
 */
export class History {
  private vault: LocalVault;
  /** How long an editing burst lasts: no new version within this long of the last one. */
  burstMs = 5 * 60_000;
  constructor(vault: LocalVault) {
    this.vault = vault;
  }

  private dir(key: string) { return this.vault.p(HISTORY_DIR, ...key.split("/")); }

  /**
   * Saves `text` as the version before a change. Private text is encrypted to the vault's key.
   * `always`: keep it even within an editing burst (a food's corrections each count).
   */
  async keep(key: string, text: string, opts: { encrypt?: boolean; always?: boolean } = {}): Promise<Version | null> {
    const last = opts.always ? undefined : (await this.list(key))[0];
    if (last && Date.now() - new Date(last.at).getTime() < this.burstMs) return null;
    const at = localIso();
    const ext = opts.encrypt ? ".md.age" : ".md";
    const dir = this.dir(key);
    await mkdir(dir, { recursive: true });
    let file = path.join(dir, `${pathStamp(at)}${ext}`);
    for (let i = 2; existsSync(file); i++) file = path.join(dir, `${pathStamp(at)}-${i}${ext}`);
    if (opts.encrypt) {
      if (!this.vault.config.recipient) throw new Error("Private tier is not set up.");
      await atomicWrite(file, await encryptText(text, this.vault.config.recipient));
    } else await atomicWrite(file, text);
    return { at, file: toPosix(path.relative(this.vault.root, file)), encrypted: opts.encrypt || undefined };
  }

  /** Newest first. */
  async list(key: string): Promise<Version[]> {
    let names: string[];
    try {
      names = await readdir(this.dir(key));
    } catch {
      return [];
    }
    const out: (Version & { ms: number })[] = [];
    for (const name of names) {
      if (!name.endsWith(".md") && !name.endsWith(".md.age")) continue;
      const s = await stat(path.join(this.dir(key), name));
      out.push({ at: localIso(s.mtime), ms: s.mtimeMs, file: toPosix(path.relative(this.vault.root, path.join(this.dir(key), name))), encrypted: name.endsWith(".age") || undefined });
    }
    return out.sort((a, b) => b.ms - a.ms || b.file.localeCompare(a.file)).map(({ ms, ...v }) => v);
  }

  /** One version's text (an encrypted one needs the private tier unlocked). */
  async read(key: string, file: string): Promise<string> {
    const full = path.resolve(this.vault.root, file);
    if (!full.startsWith(this.dir(key) + path.sep)) throw new Error("Not a version of this item.");
    if (full.endsWith(".age")) return decryptText(new Uint8Array(await readFile(full)), this.vault.session.key());
    return readFile(full, "utf8");
  }
}

// --- Drafts -------------------------------------------------------------------------------------

export interface DraftMeta {
  id: string;
  kind: "draft";
  title: string;
  type?: string;
  project?: string;
  template?: string;
  /** When writing began: the entry's start time once appended. */
  started: string;
  saved: string;
  /** Where the Projects view shows it: in the log, the side panel, or full width. */
  view?: "inline" | "panel" | "full";
  /** The conversation reviewing it with llacer (Today): it becomes an entry when llacer saves the reviewed draft. */
  conversation?: string;
}

export interface Draft { meta: DraftMeta; body: string; rev: string }

export type DraftPatch = Partial<Pick<DraftMeta, "title" | "type" | "project" | "view" | "conversation" | "started">> & { body?: string; expected_rev?: string };

/** Drafts autosave into the vault and become an entry on Append. Public entries only. */
export class Drafts {
  private vault: LocalVault;
  constructor(vault: LocalVault) {
    this.vault = vault;
  }

  private file(id: string) {
    if (!/^[0-9A-Z]{26}$/.test(id)) throw new Error(`Draft ${id} not found.`);
    return this.vault.p(DRAFTS_DIR, `${id}.md`);
  }

  async list(): Promise<Draft[]> {
    let names: string[];
    try {
      names = await readdir(this.vault.p(DRAFTS_DIR));
    } catch {
      return [];
    }
    const out: Draft[] = [];
    for (const n of names.filter((n) => /^[0-9A-Z]{26}\.md$/.test(n))) {
      try {
        out.push(await this.get(n.slice(0, -3)));
      } catch { /* half-written or not a draft */ }
    }
    return out.sort((a, b) => a.meta.started.localeCompare(b.meta.started));
  }

  async get(id: string): Promise<Draft> {
    let text: string;
    try {
      text = await readFile(this.file(id), "utf8");
    } catch {
      throw new Error(`Draft ${id} not found.`);
    }
    const { meta, body } = parseDoc<DraftMeta>(text);
    for (const k of ["started", "saved"] as const) meta[k] = String(meta[k] ?? "");
    const m = { ...meta, id, kind: "draft" as const, title: String(meta.title ?? "") };
    const trimmed = body.trimEnd(); // files end with a newline; the text doesn't
    return { meta: m, body: trimmed, rev: revOf(m, trimmed) };
  }

  /** A new draft, from a template or blank. */
  async create(input: { title?: string; type?: string; project?: string; template?: string; body?: string; view?: DraftMeta["view"] } = {}): Promise<Draft> {
    const now = localIso();
    let { title = "", type, project, body = "", view } = input;
    if (input.template) {
      const t = await this.vault.templates.get(input.template);
      project ??= t.project;
      type ??= t.type;
      view ??= t.panel ? "panel" : undefined;
      body = body || this.vault.templates.fill(t.body, { project });
      title ||= t.name;
    }
    if (project) this.checkProject(project);
    const d: Draft = { meta: { id: ulid(), kind: "draft", title, type, project, template: input.template, started: now, saved: now, view }, body, rev: "" };
    await this.write(d);
    return this.get(d.meta.id);
  }

  /** Autosave: changes the text or details. With `expected_rev`, refuses if it changed since. */
  async save(id: string, patch: DraftPatch): Promise<Draft> {
    const d = await this.get(id);
    if (patch.expected_rev && patch.expected_rev !== d.rev) {
      throw new ConflictError(`This draft was changed somewhere else (saved ${d.meta.saved}).`, d.rev);
    }
    if (patch.project) this.checkProject(patch.project);
    if (patch.conversation && !/^[\w-]{1,100}$/.test(patch.conversation)) throw new Error("Not a conversation id.");
    let started: string | undefined;
    if (patch.started !== undefined && patch.started !== null) {
      started = normalizeDate(String(patch.started));
      if (!started.includes("T")) throw new Error("Give the start a time.");
    }
    for (const k of ["title", "type", "project", "view", "conversation"] as const) if (patch[k] !== undefined) (d.meta as any)[k] = patch[k] || undefined;
    if (started) d.meta.started = started;
    d.meta.title ??= "";
    if (patch.body !== undefined) d.body = patch.body;
    d.meta.saved = localIso();
    await this.write(d);
    return this.get(id);
  }

  async discard(id: string): Promise<void> {
    await this.get(id);
    await unlink(this.file(id));
  }

  /**
   * Appends a draft to the log: a journal entry from when writing began to now (or `end`),
   * with its project and type. Its `- [ ]` items become To Do tasks linked to the entry.
   */
  async append(id: string, opts: { end?: string } = {}) {
    const d = await this.get(id);
    if (!d.body.trim() && !d.meta.title.trim()) throw new Error("The draft is empty.");
    const title = d.meta.title.trim() || firstLine(d.body) || "Untitled";
    let end: string;
    if (opts.end) {
      end = normalizeDate(opts.end);
      if (endBeforeStart(d.meta.started, end)) throw new Error(`The end (${whenText(end)}) is before the start (${whenText(d.meta.started)}).`);
    } else {
      // Now, or the start if it was set a little ahead: the end never comes before the start.
      const now = localIso();
      end = endBeforeStart(d.meta.started, now) ? d.meta.started : now;
    }
    const res = await this.vault.createEntry({
      title, body: d.body, occurred: d.meta.started, end, type: d.meta.type, project: d.meta.project,
    });
    await unlink(this.file(id));
    // Read from the entry as stored, so nothing inside a <private> part becomes a plain to-do.
    // The entry is saved and the draft gone: a capture that fails is reported, not thrown.
    const cap = await captureEntry(this.vault, res.id, { fromDraft: true }).catch((err): CaptureResult => ({
      todos_created: [], reminders_created: [], body_changed: false, warnings: [`The entry is saved, but its to-dos and reminders couldn't be made: ${err?.message ?? err}`],
    }));
    return {
      ...res, todos_created: [...(res.todos_created ?? []), ...cap.todos_created], reminders_created: cap.reminders_created,
      // An unreadable /remind (the line was left as typed); the view shows these after appending.
      capture_warnings: cap.warnings,
    };
  }

  private checkProject(slug: string) {
    const t = this.vault.getTopic(slug);
    if (!t) throw new Error(`No project "${slug}".`);
    if (t.meta.type !== "projects") throw new Error(`"${slug}" is a ${t.meta.type} topic, not a project.`);
  }

  private async write(d: Draft) {
    const meta = Object.fromEntries(Object.entries(d.meta).filter(([, v]) => v !== undefined));
    await atomicWrite(this.file(d.meta.id), stringifyDoc(meta, d.body));
  }
}

const firstLine = (body: string) => body.split("\n").map((l) => l.replace(/^[#>*\-\s]+/, "").trim()).find(Boolean)?.slice(0, 80);

/** The text of each unchecked task-list item: "- [ ] Send the deck" → "Send the deck". */
export function openTasks(body: string): string[] {
  return uniq([...body.matchAll(/^\s*[-*+]\s+\[ \]\s+(.+?)\s*$/gm)].map((m) => m[1]).filter(Boolean));
}

// --- Capture: `- [ ]` items and /remind lines become to-dos --------------------------------------

export interface CaptureResult {
  /** Tasks made from new `- [ ]` items. */
  todos_created: string[];
  /** Tasks with a due date made from /remind lines. */
  reminders_created: string[];
  warnings: string[];
  /** A /remind line was rewritten into its note. */
  body_changed: boolean;
}

export const PRIVATE_CAPTURE_WARNING = "To-dos and reminders aren't made from private entries.";

/**
 * The lines capture may read, by index: not inside fenced code, and not holding a private part
 * (a sealed entry has `<private id="p1"/>` there; the text inside is never read).
 */
function capturable(lines: string[]): number[] {
  const out: number[] = [];
  let fence: string | null = null;
  lines.forEach((line, i) => {
    const f = /^\s*(`{3,}|~{3,})/.exec(line);
    if (f) {
      if (!fence) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
      return;
    }
    if (fence || /<\/?private\b/i.test(line)) return;
    out.push(i);
  });
  return out;
}

/** An item's key for "already captured": its normalised text. */
const itemKey = (text: string) => normName(text) || text.trim().toLowerCase();

/**
 * Turns an entry's `/remind` lines and new `- [ ]` items into To Do tasks, linked to the entry and
 * its project. Runs at an explicit finish (the editor's Done, a draft appended, Claude's
 * edit_entry or append_to_entry), never on autosave, where half-typed lines would count.
 *
 * - Reads the stored text: a public entry's private parts are sealed placeholders, so their text
 *   is never read. Private entries are skipped (a warning, when they hold anything to capture).
 * - `/remind <when> <text>` makes a task due then, and the line becomes "⏰ <when> — <text>" (the
 *   typed line is kept in history). Unreadable ones are left as typed, with a warning.
 * - A `- [ ]` item counts once: not when it's in the entry's `captured` list, nor when a to-do
 *   linked to the entry, in any status, has its text. So a to-do done, dismissed or deleted
 *   isn't made again.
 */
export async function captureEntry(vault: LocalVault, id: string, opts: { fromDraft?: boolean; now?: Date } = {}): Promise<CaptureResult> {
  const out: CaptureResult = { todos_created: [], reminders_created: [], warnings: [], body_changed: false };
  let entry = await vault.loadEntry(id);
  if (entry.meta.private) {
    const lines = entry.body.split("\n");
    const has = capturable(lines).some((i) => openTasks(lines[i]).length || parseRemind(lines[i]) !== null);
    if (has && vault.session.unlocked) out.warnings.push(PRIVATE_CAPTURE_WARNING);
    return out;
  }
  const now = opts.now ?? new Date();
  const project = entry.meta.project;
  const link = { origin: "journal", about_entries: [id], about_topics: project ? [project] : undefined };

  // /remind lines first: a to-do each, then all the rewrites in one edit.
  const lines = entry.body.split("\n");
  for (const i of capturable(lines)) {
    const r = parseRemind(lines[i], now);
    if (!r) continue;
    if ("error" in r) {
      out.warnings.push(r.error);
      continue;
    }
    if (isPast(r.due, now)) out.warnings.push(`The reminder "${r.text}" is for ${r.due.slice(0, 10)}, which has passed; it shows as overdue.`);
    // Created before the rewrite: if the rewrite fails, the next capture finds this open one (todos.add dedupes).
    const t = await vault.todos.add({ todo_type: "task", title: r.text, due: r.due, ...link });
    if (t.created) out.reminders_created.push(t.id);
    lines[i] = r.prefix + remindNote(r.due, r.text);
    out.body_changed = true;
  }
  if (out.body_changed) {
    await vault.editEntry(id, { body: lines.join("\n") }, { keep: "always", mark_edited: !opts.fromDraft });
    entry = await vault.loadEntry(id);
  }

  // Then the unchecked items.
  const text = entry.body.split("\n");
  const items = openTasks(capturable(text).map((i) => text[i]).join("\n"));
  if (!items.length) return out;
  const known = new Set((entry.meta.captured ?? []).map(String));
  for (const t of await vault.todos.all()) if (t.meta.about_entries?.includes(id)) known.add(itemKey(String(t.meta.title ?? "")));
  const keys: string[] = [];
  for (const item of items) {
    const key = itemKey(item);
    if (keys.includes(key)) continue;
    keys.push(key);
    if (known.has(key)) continue;
    const t = await vault.todos.add({ todo_type: "task", title: item, ...link });
    if (t.created) out.todos_created.push(t.id);
  }
  await vault.setCaptured(id, keys);
  return out;
}

// --- Templates ----------------------------------------------------------------------------------

export interface Template {
  slug: string;
  name: string;
  /** The entry type it sets (meeting, 1:1…). */
  type?: string;
  /** A default project. */
  project?: string;
  /** Opens straight into the side panel when a draft asks for no view (the web views always ask). */
  panel?: boolean;
  body: string;
  /** Built in, and not changed in this vault (no file yet). */
  builtin?: boolean;
}

export const BUILTIN_TEMPLATES: Template[] = [
  { slug: "meeting", name: "Meeting", type: "meeting", body: "**When:** {{date}} {{time}} · **Project:** {{project}}\n\n## Attendees\n\n## Notes\n\n## Decisions\n\n## Action items\n- [ ] \n" },
  { slug: "one-on-one", name: "1:1", type: "1:1", body: "## Their updates\n\n## My updates\n\n## Feedback\n\n## Action items\n- [ ] \n" },
  { slug: "standup", name: "Standup", type: "standup", body: "**Yesterday:** \n\n**Today:** \n\n**Blockers:** \n" },
  { slug: "decision-record", name: "Decision record", type: "decision", body: "## Context\n\n## Options\n\n## Decision\n\n## Consequences\n" },
];

/** Markdown templates in `templates/`; the built-ins apply until a file of the same name replaces them. */
export class Templates {
  private vault: LocalVault;
  constructor(vault: LocalVault) {
    this.vault = vault;
  }

  private file(slug: string) { return this.vault.p(TEMPLATES_DIR, `${slug}.md`); }

  async list(): Promise<Template[]> {
    const own = new Map<string, Template>();
    let names: string[] = [];
    try {
      names = await readdir(this.vault.p(TEMPLATES_DIR));
    } catch { /* none yet */ }
    for (const n of names.filter((n) => n.endsWith(".md") && !n.startsWith(".") && !isGuideFile(n))) {
      const t = await this.read(n.slice(0, -3));
      if (t) own.set(t.slug, t);
    }
    const builtins = BUILTIN_TEMPLATES.filter((b) => !own.has(b.slug)).map((b) => ({ ...b, builtin: true }));
    return [...builtins, ...own.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  private async read(slug: string): Promise<Template | null> {
    try {
      const { meta, body } = parseDoc<any>(await readFile(this.file(slug), "utf8"));
      return { slug, name: String(meta.name ?? slug), type: meta.type || undefined, project: meta.project || undefined, panel: meta.panel === true || undefined, body };
    } catch {
      return null;
    }
  }

  async get(slug: string): Promise<Template> {
    const t = (await this.list()).find((x) => x.slug === slug);
    if (!t) throw new Error(`No template "${slug}".`);
    return t;
  }

  /** Creates or changes a template (changing a built-in saves your own copy). */
  async save(input: { slug?: string; name: string; type?: string; project?: string; panel?: boolean; body: string }): Promise<Template> {
    if (!input.name?.trim()) throw new Error("A template needs a name.");
    const slug = safeSlug(input.slug ? slugify(input.slug, 60) : slugify(input.name, 60));
    if (!slug) throw new Error("A template needs a name with letters or digits.");
    const before = existsSync(this.file(slug)) ? parseDoc<any>(await readFile(this.file(slug), "utf8")).meta : {};
    const own = Object.fromEntries(Object.entries({ name: input.name.trim(), type: input.type || undefined, project: input.project || undefined, panel: input.panel || undefined }).filter(([, v]) => v !== undefined));
    const meta = { ...own, ...otherFields(before, TEMPLATE_KEYS) };
    await mkdir(this.vault.p(TEMPLATES_DIR), { recursive: true });
    await atomicWrite(this.file(slug), stringifyDoc(meta, input.body));
    return (await this.read(slug))!;
  }

  /** Removes a template (to the trash). A built-in you changed goes back to the original. */
  async remove(slug: string): Promise<{ removed: boolean; builtin_restored: boolean }> {
    const builtin = BUILTIN_TEMPLATES.some((b) => b.slug === slug);
    if (!existsSync(this.file(slug))) {
      if (builtin) throw new Error(`"${slug}" is built in; change it instead (that saves your own copy).`);
      throw new Error(`No template "${slug}".`);
    }
    await this.vault.trashFile(toPosix(path.relative(this.vault.root, this.file(slug))), "templates");
    return { removed: true, builtin_restored: builtin };
  }

  /** {{date}}, {{time}} and {{project}} (the project's title). */
  fill(body: string, opts: { project?: string; now?: string } = {}): string {
    const now = opts.now ?? localIso();
    const project = opts.project ? this.vault.getTopic(opts.project)?.meta.title ?? opts.project : "";
    return body.replace(/\{\{\s*(date|time|project)\s*\}\}/g, (_, k: string) => (k === "date" ? now.slice(0, 10) : k === "time" ? now.slice(11, 16) : project));
  }
}

// --- Project pages -------------------------------------------------------------------------------

export interface PageMeta { slug: string; title: string; order: number; created: string; updated: string }
export interface ProjectPage extends PageMeta { body: string; rev: string }

/** A project's own pages (Goals, a diagram, a decision log…), in the user's order. */
export class ProjectPages {
  private vault: LocalVault;
  constructor(vault: LocalVault) {
    this.vault = vault;
  }

  private dir(project: string) {
    const t = this.vault.getTopic(project);
    if (!t) throw new Error(`No project "${project}".`);
    if (t.meta.type !== "projects") throw new Error(`"${project}" is a ${t.meta.type} topic, not a project.`);
    return this.vault.p("topics", "projects", project);
  }

  private file(project: string, page: string) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(page)) throw new Error(`No page "${page}".`);
    return path.join(this.dir(project), `${page}.md`);
  }

  async list(project: string): Promise<PageMeta[]> {
    let names: string[];
    try {
      names = await readdir(this.dir(project));
    } catch (err: any) {
      if (err.code === "ENOENT") return [];
      throw err;
    }
    const pages: PageMeta[] = [];
    for (const n of names.filter((n) => n.endsWith(".md") && !n.startsWith(".") && !isGuideFile(n))) {
      const p = await this.read(project, n.slice(0, -3)).catch(() => null);
      if (p) pages.push({ slug: p.slug, title: p.title, order: p.order, created: p.created, updated: p.updated });
    }
    return pages.sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
  }

  private async read(project: string, page: string): Promise<ProjectPage> {
    return this.readAt(this.dir(project), project, page);
  }

  private async readAt(dir: string, project: string, page: string): Promise<ProjectPage> {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(page)) throw new Error(`No page "${page}".`);
    let text: string;
    try {
      text = await readFile(path.join(dir, `${page}.md`), "utf8");
    } catch {
      throw new Error(`No page "${page}" in ${project}.`);
    }
    const { meta, body: raw } = parseDoc<any>(text);
    const body = raw.trimEnd(); // files end with a newline; the text doesn't
    const p = {
      slug: page, title: String(meta.title ?? page), order: Number.isFinite(Number(meta.order)) ? Number(meta.order) : 0,
      created: String(meta.created ?? ""), updated: String(meta.updated ?? ""), body, rev: "",
    };
    p.rev = revOf(pageMeta(p), body);
    pageExtras.set(p, otherFields(meta, PAGE_KEYS));
    return p;
  }

  async get(project: string, page: string): Promise<ProjectPage> {
    return this.read(project, page);
  }

  async create(project: string, input: { title: string; body?: string }): Promise<ProjectPage> {
    if (!input.title?.trim()) throw new Error("A page needs a title.");
    const pages = await this.list(project);
    const base = safeSlug(slugify(input.title, 60) || "page");
    let slug = base;
    for (let i = 2; pages.some((p) => p.slug === slug); i++) slug = `${base}-${i}`;
    const now = localIso();
    const page: ProjectPage = { slug, title: input.title.trim(), order: (pages.at(-1)?.order ?? 0) + 10, created: now, updated: now, body: input.body ?? "", rev: "" };
    await this.write(project, page);
    return this.read(project, slug);
  }

  /** Renames or rewrites a page. The text before an edit is kept in history. */
  async save(project: string, page: string, patch: { title?: string; body?: string; expected_rev?: string }): Promise<ProjectPage> {
    const p = await this.read(project, page);
    if (patch.expected_rev && patch.expected_rev !== p.rev) {
      throw new ConflictError(`This page was changed somewhere else (saved ${p.updated}).`, p.rev);
    }
    if (patch.body !== undefined && patch.body !== p.body) {
      await this.vault.history.keep(`pages/${project}/${page}`, stringifyDoc({ ...pageMeta(p), ...pageExtras.get(p) }, p.body));
      p.body = patch.body;
    }
    if (patch.title !== undefined) {
      if (!patch.title.trim()) throw new Error("A page needs a title.");
      p.title = patch.title.trim();
    }
    p.updated = localIso();
    await this.write(project, p);
    return this.read(project, page);
  }

  /** Sets the pages' order (the given slugs first, in that order). */
  async reorder(project: string, slugs: string[]): Promise<PageMeta[]> {
    const pages = await this.list(project);
    for (const s of slugs) if (!pages.some((p) => p.slug === s)) throw new Error(`No page "${s}" in ${project}.`);
    const seq = [...slugs, ...pages.map((p) => p.slug).filter((s) => !slugs.includes(s))];
    for (const [i, slug] of seq.entries()) {
      const p = await this.read(project, slug);
      if (p.order === (i + 1) * 10) continue;
      p.order = (i + 1) * 10;
      await this.write(project, p);
    }
    return this.list(project);
  }

  /** Moves a page to the trash (recoverable). */
  async remove(project: string, page: string): Promise<{ trashed: string }> {
    await this.read(project, page);
    const rel = toPosix(path.relative(this.vault.root, this.file(project, page)));
    return { trashed: await this.vault.trashFile(rel, `pages/${project}`) };
  }

  history(project: string, page: string) {
    this.file(project, page);
    return this.vault.history.list(`pages/${project}/${page}`);
  }

  /** Topics a page links to ([[wikilinks]]). */
  links(page: ProjectPage): string[] {
    return wikilinks(page.body);
  }

  private async write(project: string, p: ProjectPage) {
    await this.writeAt(this.dir(project), p);
  }

  private async writeAt(dir: string, p: ProjectPage) {
    await mkdir(dir, { recursive: true });
    await atomicWrite(path.join(dir, `${p.slug}.md`), stringifyDoc({ ...pageMeta(p), ...pageExtras.get(p) }, p.body));
  }

  // --- A topic's pages when it's merged or deleted ---------------------------------------------
  // Read straight from topics/projects/<slug>/, whatever the topic's type: it may be mid-merge.

  private rawDir(slug: string) {
    // Any topic's slug (a file another app wrote may not be slugify's), but never a path.
    if (!slug || /[\\/\0]|^\.\.?$/.test(slug)) throw new Error(`Not a topic slug: "${slug}".`);
    return this.vault.p("topics", "projects", slug);
  }

  private async names(dir: string): Promise<string[]> {
    try {
      return await readdir(dir);
    } catch (err: any) {
      if (err.code === "ENOENT" || err.code === "ENOTDIR") return [];
      throw err;
    }
  }

  /** A topic's pages (the *.md files in topics/projects/<slug>/), in page order. */
  async pagesIn(slug: string): Promise<ProjectPage[]> {
    const dir = this.rawDir(slug);
    const pages: ProjectPage[] = [];
    for (const n of (await this.names(dir)).filter((n) => n.endsWith(".md") && !n.startsWith(".") && !isGuideFile(n))) {
      const p = await this.readAt(dir, slug, n.slice(0, -3)).catch(() => null);
      if (p) pages.push(p);
    }
    return pages.sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
  }

  /**
   * Moves topic `from`'s pages, with their history, to `into` (merging topics): after `into`'s own
   * pages, in their order. A slug `into` already has gets -2, -3… Other files in the folder come
   * along, a clashing name getting a unique suffix (a clashing folder guide goes to the trash).
   * With `dry_run`, only says what would happen.
   */
  async adopt(from: string, into: string, opts: { dry_run?: boolean } = {}): Promise<{ pages: { from: string; to: string; renamed: boolean }[]; warnings: string[] }> {
    const src = this.rawDir(from), dst = this.rawDir(into);
    const names = await this.names(src);
    const incoming = await this.pagesIn(from);
    const own = await this.pagesIn(into);
    const there = new Set(await this.names(dst));
    const taken = new Set(own.map((p) => p.slug));
    const last = own.at(-1)?.order ?? 0;
    const plan = incoming.map((p, i) => {
      let slug = p.slug;
      for (let n = 2; taken.has(slug) || there.has(`${slug}.md`); n++) slug = `${p.slug}-${n}`;
      taken.add(slug);
      return { page: p, to: slug, order: last + 10 * (i + 1) };
    });
    const pageFiles = new Set(incoming.map((p) => `${p.slug}.md`));
    const others = names.filter((n) => !pageFiles.has(n));
    const warnings: string[] = [];
    const pages = plan.map((x) => ({ from: x.page.slug, to: x.to, renamed: x.to !== x.page.slug }));
    for (const n of others) {
      if (there.has(n)) warnings.push(`"${n}" in topics/projects/${from}/ has the same name as a file in ${into}'s; ${isGuideFile(n) ? "it goes to the trash" : "it is kept under a new name"}.`);
    }
    if (opts.dry_run) return { pages, warnings };
    const hist = (project: string, page?: string) => this.vault.p(HISTORY_DIR, "pages", project, ...(page ? [page] : []));
    if (names.length) await mkdir(dst, { recursive: true });
    for (const x of plan) {
      const p = x.page, was = p.slug;
      p.slug = x.to;
      p.order = x.order;
      await this.writeAt(dst, p);
      await unlink(path.join(src, `${was}.md`));
      await moveHistory(hist(from, was), hist(into, x.to));
    }
    for (const n of others) {
      let dest = path.join(dst, n);
      if (existsSync(dest)) {
        if (isGuideFile(n)) {
          await this.vault.trashFile(toPosix(path.relative(this.vault.root, path.join(src, n))), `pages/${from}`);
          continue;
        }
        dest = path.join(dst, n.replace(/^([^.]+)/, `$1-${ulid()}`));
      }
      await rename(path.join(src, n), dest);
    }
    await rmdir(src).catch(() => {});
    await rmdir(hist(from)).catch(() => {}); // left when pages deleted earlier still have history there
    return { pages, warnings };
  }

  /** Moves a topic's pages, their folder and their history to the trash (deleting the topic). Returns what was trashed. */
  async trashAll(slug: string): Promise<string[]> {
    const dir = this.rawDir(slug);
    const trashed: string[] = [];
    for (const n of await this.names(dir)) {
      trashed.push(await this.vault.trashFile(toPosix(path.relative(this.vault.root, path.join(dir, n))), `pages/${slug}`));
    }
    const hist = `${HISTORY_DIR}/pages/${slug}`;
    if (existsSync(this.vault.p(hist))) trashed.push(await this.vault.trashFile(hist, "page-history"));
    await rmdir(dir).catch(() => {});
    return trashed;
  }
}

/** Moves a page's history folder; into an existing one, version by version (-2… on a clash). */
async function moveHistory(from: string, to: string) {
  if (!existsSync(from)) return;
  if (!existsSync(to)) {
    await mkdir(path.dirname(to), { recursive: true });
    await rename(from, to);
    return;
  }
  for (const n of await readdir(from)) {
    const m = /^(.*?)((?:\.md)?(?:\.age)?)$/.exec(n)!;
    let dest = path.join(to, n);
    for (let i = 2; existsSync(dest); i++) dest = path.join(to, `${m[1]}-${i}${m[2]}`);
    await rename(path.join(from, n), dest);
  }
  await rmdir(from).catch(() => {});
}

// Fields another app wrote on a template or page, kept when llacer saves it (docs/brain-vault-spec.md §10.1).
const TEMPLATE_KEYS = ["name", "type", "project", "panel"];
const PAGE_KEYS = ["title", "order", "created", "updated"];
const pageExtras = new WeakMap<ProjectPage, Record<string, unknown>>();
function otherFields(meta: Record<string, unknown>, own: string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(meta).filter(([k, v]) => !own.includes(k) && v !== undefined && v !== null));
}

const pageMeta = (p: ProjectPage) => ({ title: p.title, order: p.order, created: p.created, updated: p.updated });
