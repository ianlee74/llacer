import { createHash } from "node:crypto";
import { watch, mkdirSync, type FSWatcher } from "node:fs";
import { readFile, readdir, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Entry, EntryEvent, EntryMeta, Role, Stop, Topic } from "./types.ts";
import { toPosix } from "./util.ts";

// The search/metadata index persisted outside the vault (never synced by OneDrive):
//   %LOCALAPPDATA%\llacer\index-<hash of vault path>.sqlite
// Markdown files stay the source of truth; this is a cache keyed by path + mtime + size.
// Decrypted private entries are indexed only in a separate in-memory database.

const SCHEMA_VERSION = "2";
const FULL_RECONCILE_MS = 10 * 60_000; // safety net in case the watcher misses events

export type EntryRef = Omit<Entry, "body"> & { body?: string };

interface Indexed<T> { item: T; mtime: number; size: number }

export interface Parsers {
  entry(rel: string, text: string): Entry;
  topic(rel: string, text: string): Topic;
}

/**
 * Where a vault's index lives. $LLACER_INDEX names the file for a single vault; when several brains
 * are open (`shared`), each gets its own file next to it so they don't drop each other's index.
 */
export function defaultIndexPath(root: string, opts: { shared?: boolean } = {}): string {
  const hash = createHash("sha1").update(path.resolve(root).toLowerCase()).digest("hex").slice(0, 12);
  if (process.env.LLACER_INDEX) {
    return opts.shared ? process.env.LLACER_INDEX.replace(/(\.sqlite)?$/i, `-${hash}.sqlite`) : process.env.LLACER_INDEX;
  }
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), ".cache");
  return path.join(base, "llacer", `index-${hash}.sqlite`);
}

/** Text indexed for full-text search: body plus event, place and alias words. */
export function searchText(meta: any, body: string): string {
  return [
    body,
    ...(meta.events ?? []).map((e: EntryEvent) => e.summary),
    ...(meta.itinerary ?? []).map((s: Stop) => [s.as, s.activity, s.address, s.city].filter(Boolean).join(" ")),
    ...(meta.aliases ?? []),
    ...(meta.roles ?? []).map((r: Role) => r.name),
    meta.address ? Object.values(meta.address).join(" ") : "",
    // Contact records: every reachable detail is searchable.
    ...["emails", "phones", "websites", "handles", "custom"].flatMap((f) => (meta[f] ?? []).map((x: { value: string }) => x.value)),
    ...(meta.addresses ?? []).map((a: Record<string, string>) => Object.entries(a).filter(([k]) => k !== "label").map(([, v]) => v).join(" ")),
    meta.name && typeof meta.name === "object" ? Object.values(meta.name).join(" ") : "",
    [meta.job_title, meta.department].filter(Boolean).join(" "),
  ].join("\n");
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return out;
}

export class Store {
  readonly entries = new Map<string, Indexed<EntryRef>>(); // by vault-relative path (meta only)
  readonly topics = new Map<string, Indexed<Topic>>(); // by vault-relative path (with body; small)
  readonly entryById = new Map<string, string>(); // id → path
  readonly topicBySlug = new Map<string, string>(); // slug → path

  private db: DatabaseSync;
  private privDb = new DatabaseSync(":memory:");
  private privRowids = new Map<string, number>();
  private watcher: FSWatcher | null = null;
  private dirty = new Set<string>();
  private fullDirty = true;
  private lastFull = 0;
  private lastFallback = 0;
  tagsDirty = false;
  /** Called with entries (re)parsed from disk, e.g. to register hand-typed tags. */
  onParsed: ((entries: EntryRef[]) => void) | null = null;

  private readonly root: string;
  readonly indexPath: string;
  private readonly parsers: Parsers;

  constructor(root: string, indexPath: string, parsers: Parsers) {
    this.root = root;
    this.indexPath = indexPath;
    this.parsers = parsers;
    mkdirSync(path.dirname(indexPath), { recursive: true });
    this.db = new DatabaseSync(indexPath);
    this.db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA synchronous=NORMAL;");
    this.db.exec("CREATE TABLE IF NOT EXISTS info (key TEXT PRIMARY KEY, value TEXT)");
    const version = (this.db.prepare("SELECT value FROM info WHERE key = 'schema'").get() as any)?.value;
    const indexedRoot = (this.db.prepare("SELECT value FROM info WHERE key = 'root'").get() as any)?.value;
    if (version !== SCHEMA_VERSION || indexedRoot !== root) {
      this.db.exec("DROP TABLE IF EXISTS docs; DROP TABLE IF EXISTS fts;");
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS docs (rowid INTEGER PRIMARY KEY, path TEXT UNIQUE NOT NULL, kind TEXT NOT NULL,
        id TEXT NOT NULL, mtime REAL NOT NULL, size INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE VIRTUAL TABLE IF NOT EXISTS fts USING fts5(id UNINDEXED, kind UNINDEXED, title, body, tokenize='porter unicode61');
      INSERT OR REPLACE INTO info VALUES ('schema', '${SCHEMA_VERSION}');
    `);
    this.db.prepare("INSERT OR REPLACE INTO info VALUES ('root', ?)").run(root);
    this.privDb.exec("CREATE VIRTUAL TABLE fts USING fts5(id UNINDEXED, kind UNINDEXED, title, body, tokenize='porter unicode61')");
  }

  // --- Startup & refresh ----------------------------------------------------------
  /** Hydrates from the persisted index, then re-reads only files that changed. */
  async load(): Promise<void> {
    const rows = this.db.prepare("SELECT path, kind, mtime, size, data FROM docs").all() as any[];
    for (const r of rows) {
      const data = JSON.parse(r.data);
      if (r.kind === "topic") this.setTopic({ item: data, mtime: r.mtime, size: r.size });
      else this.setEntry({ item: data, mtime: r.mtime, size: r.size });
    }
    await this.reconcileAll();
    this.startWatcher();
  }

  /** Brings memory + index up to date with the files. Cheap when nothing changed. */
  async refresh(): Promise<void> {
    if (!this.watcher) {
      // No watcher (unsupported or failed): fall back to a throttled full scan.
      if (Date.now() - this.lastFallback < 1500) return;
      this.lastFallback = Date.now();
      return this.reconcileAll();
    }
    if (this.fullDirty || Date.now() - this.lastFull > FULL_RECONCILE_MS) return this.reconcileAll();
    if (!this.dirty.size) return;
    const paths = [...this.dirty];
    this.dirty.clear();
    const stats = await mapLimit(paths, 32, async (rel) => {
      try { return { rel, s: await stat(path.join(this.root, rel)) }; } catch { return { rel, s: null }; }
    });
    const changed: { rel: string; mtime: number; size: number }[] = [];
    for (const { rel, s } of stats) {
      if (!s || !s.isFile()) { this.removePath(rel); continue; }
      const known = this.entries.get(rel) ?? this.topics.get(rel);
      if (!known || known.mtime !== s.mtimeMs || known.size !== s.size) changed.push({ rel, mtime: s.mtimeMs, size: s.size });
    }
    await this.parseAndStore(changed);
  }

  private async listMarkdown(): Promise<string[]> {
    const out: string[] = [];
    for (const dir of ["journal", "topics"]) {
      let items;
      try {
        items = await readdir(path.join(this.root, dir), { recursive: true, withFileTypes: true });
      } catch (err: any) {
        if (err.code === "ENOENT") continue;
        throw err;
      }
      for (const d of items) {
        if (!d.isFile() || !d.name.endsWith(".md")) continue;
        const rel = toPosix(path.relative(this.root, path.join(d.parentPath, d.name)));
        if (rel.split("/").some((seg) => seg.startsWith("."))) continue;
        if (!indexed(rel)) continue;
        out.push(rel);
      }
    }
    return out;
  }

  private async reconcileAll(): Promise<void> {
    this.fullDirty = false;
    this.dirty.clear();
    this.lastFull = Date.now();
    const files = await this.listMarkdown();
    const stats = await mapLimit(files, 64, async (rel) => {
      try { return { rel, s: await stat(path.join(this.root, rel)) }; } catch { return { rel, s: null }; }
    });
    const seen = new Set<string>();
    const changed: { rel: string; mtime: number; size: number }[] = [];
    for (const { rel, s } of stats) {
      if (!s) continue;
      seen.add(rel);
      const known = this.entries.get(rel) ?? this.topics.get(rel);
      if (!known || known.mtime !== s.mtimeMs || known.size !== s.size) changed.push({ rel, mtime: s.mtimeMs, size: s.size });
    }
    for (const rel of [...this.entries.keys(), ...this.topics.keys()]) if (!seen.has(rel)) this.removePath(rel);
    await this.parseAndStore(changed);
  }

  private async parseAndStore(changed: { rel: string; mtime: number; size: number }[]): Promise<void> {
    if (!changed.length) return;
    const parsed = await mapLimit(changed, 32, async (c) => {
      try {
        const text = await readFile(path.join(this.root, c.rel), "utf8");
        const item = c.rel.startsWith("topics/") ? this.parsers.topic(c.rel, text) : this.parsers.entry(c.rel, text);
        return { ...c, item };
      } catch (err: any) {
        console.error(`llacer: skipping ${c.rel}: ${err.message}`);
        return null;
      }
    });
    const entries: EntryRef[] = [];
    this.db.exec("BEGIN");
    try {
      for (const p of parsed) {
        if (!p) continue;
        if ((p.item.meta as any).kind === "topic") this.putTopic(p.item as Topic, p.mtime, p.size, false);
        else {
          this.putEntry(p.item as Entry, p.mtime, p.size, false);
          entries.push(p.item as Entry);
        }
      }
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
    if (entries.length) this.onParsed?.(entries);
  }

  // --- Watcher --------------------------------------------------------------------------
  private startWatcher(): void {
    try {
      // Not persistent: the watcher must never keep the process alive. (unref() below isn't
      // enough on Linux, where recursive watching is a set of per-folder watchers it doesn't reach.)
      this.watcher = watch(this.root, { recursive: true, persistent: false }, (_event, filename) => {
        if (!filename) { this.fullDirty = true; return; }
        const rel = toPosix(String(filename));
        if (rel === ".brain/tags.yaml") { this.tagsDirty = true; return; }
        const top = rel.split("/")[0];
        if (top !== "journal" && top !== "topics") return;
        if (path.posix.basename(rel).startsWith(".")) return; // atomic-write temp files
        if (rel.endsWith(".md")) { if (indexed(rel)) this.dirty.add(rel); }
        else this.fullDirty = true; // a folder was renamed/moved
      });
      this.watcher.on("error", () => {
        this.watcher?.close();
        this.watcher = null;
      });
      this.watcher.unref();
    } catch {
      this.watcher = null;
    }
  }

  get watching(): boolean {
    return this.watcher !== null;
  }

  close(): void {
    this.watcher?.close();
    this.watcher = null;
    try { this.db.close(); } catch {}
    try { this.privDb.close(); } catch {}
  }

  // --- Writes -------------------------------------------------------------------------------
  private setEntry(x: Indexed<EntryRef>): void {
    const prev = this.entryById.get(x.item.meta.id);
    if (prev && prev !== x.item.path) this.entries.delete(prev);
    this.entries.set(x.item.path, x);
    this.entryById.set(x.item.meta.id, x.item.path);
  }

  private setTopic(x: Indexed<Topic>): void {
    const prev = this.topicBySlug.get(x.item.meta.slug);
    if (prev && prev !== x.item.path) this.topics.delete(prev);
    this.topics.set(x.item.path, x);
    this.topicBySlug.set(x.item.meta.slug, x.item.path);
  }

  private upsertRow(rel: string, kind: string, id: string, mtime: number, size: number, data: unknown, title: string, text: string): void {
    const row = this.db
      .prepare(`INSERT INTO docs (path, kind, id, mtime, size, data) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(path) DO UPDATE SET kind=excluded.kind, id=excluded.id, mtime=excluded.mtime, size=excluded.size, data=excluded.data
        RETURNING rowid`)
      .get(rel, kind, id, mtime, size, JSON.stringify(data)) as { rowid: number };
    this.db.prepare("DELETE FROM fts WHERE rowid = ?").run(row.rowid);
    this.db.prepare("INSERT INTO fts (rowid, id, kind, title, body) VALUES (?, ?, ?, ?, ?)").run(row.rowid, id, kind, title, text);
  }

  /** Records a public entry (after llacer wrote it, or after parsing it). Body is not kept in memory. */
  putEntry(entry: Entry, mtime: number, size: number, tx = true): void {
    const meta: EntryMeta = entry.meta;
    if (tx) this.db.exec("BEGIN");
    try {
      this.upsertRow(entry.path, "journal", meta.id, mtime, size, { meta, path: entry.path }, meta.title ?? "", searchText(meta, entry.body));
      if (tx) this.db.exec("COMMIT");
    } catch (err) {
      if (tx) this.db.exec("ROLLBACK");
      throw err;
    }
    this.setEntry({ item: { meta, path: entry.path }, mtime, size });
  }

  putTopic(topic: Topic, mtime: number, size: number, tx = true): void {
    if (tx) this.db.exec("BEGIN");
    try {
      this.upsertRow(topic.path, "topic", topic.meta.id, mtime, size, topic, topic.meta.title ?? "", searchText(topic.meta, topic.body));
      if (tx) this.db.exec("COMMIT");
    } catch (err) {
      if (tx) this.db.exec("ROLLBACK");
      throw err;
    }
    this.setTopic({ item: topic, mtime, size });
  }

  removePath(rel: string): void {
    const e = this.entries.get(rel);
    if (e) {
      this.entries.delete(rel);
      if (this.entryById.get(e.item.meta.id) === rel) this.entryById.delete(e.item.meta.id);
    }
    const t = this.topics.get(rel);
    if (t) {
      this.topics.delete(rel);
      if (this.topicBySlug.get(t.item.meta.slug) === rel) this.topicBySlug.delete(t.item.meta.slug);
    }
    const row = this.db.prepare("SELECT rowid FROM docs WHERE path = ?").get(rel) as { rowid: number } | undefined;
    if (row) {
      this.db.prepare("DELETE FROM fts WHERE rowid = ?").run(row.rowid);
      this.db.prepare("DELETE FROM docs WHERE rowid = ?").run(row.rowid);
    }
  }

  // --- Private (in-memory only) ------------------------------------------------------------
  putPrivate(entry: Entry): void {
    this.removePrivate(entry.meta.id);
    const r = this.privDb
      .prepare("INSERT INTO fts (id, kind, title, body) VALUES (?, 'private', ?, ?)")
      .run(entry.meta.id, entry.meta.title ?? "", searchText(entry.meta, entry.body));
    this.privRowids.set(entry.meta.id, Number(r.lastInsertRowid));
  }

  /** Indexes another decrypted document (e.g. a contact's private notes) for private search. */
  putPrivateDoc(id: string, kind: string, title: string, text: string): void {
    this.removePrivate(id);
    const r = this.privDb.prepare("INSERT INTO fts (id, kind, title, body) VALUES (?, ?, ?, ?)").run(id, kind, title, text);
    this.privRowids.set(id, Number(r.lastInsertRowid));
  }

  removePrivate(id: string): void {
    const rowid = this.privRowids.get(id);
    if (rowid !== undefined) {
      this.privDb.prepare("DELETE FROM fts WHERE rowid = ?").run(rowid);
      this.privRowids.delete(id);
    }
  }

  clearPrivate(): void {
    this.privDb.exec("DELETE FROM fts");
    this.privRowids.clear();
  }

  // --- Search ------------------------------------------------------------------------------
  search(match: string, includePrivate: boolean, limit = 200): { id: string; kind: string; title: string; snippet: string; rank: number }[] {
    const sql = "SELECT id, kind, title, snippet(fts, 3, '«', '»', '…', 16) AS snippet, rank FROM fts WHERE fts MATCH ? ORDER BY rank LIMIT ?";
    const rows = this.db.prepare(sql).all(match, limit) as any[];
    if (includePrivate && this.privRowids.size) rows.push(...(this.privDb.prepare(sql).all(match, limit) as any[]));
    return rows.sort((a, b) => a.rank - b.rank);
  }
}

/**
 * Whether a Markdown file is an entry or topic the index holds: anything under journal/, and
 * topics/<type>/<slug>.md. Deeper files under topics/ are a project's own pages, not topics.
 */
export function indexed(rel: string): boolean {
  const parts = rel.split("/");
  return parts[0] === "journal" || (parts[0] === "topics" && parts.length === 3);
}
