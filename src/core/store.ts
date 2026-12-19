import { createHash } from "node:crypto";
import { watch, mkdirSync, renameSync, rmSync, statSync, type FSWatcher } from "node:fs";
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Entry, EntryEvent, EntryMeta, Role, Stop, Topic } from "./types.ts";
import { isGuideFile, toPosix } from "./util.ts";
import { cacheDir } from "./app-config.ts";

// The search/metadata index persisted outside the vault (never synced by OneDrive):
//   <cache folder>/index-<hash of vault path>.sqlite (~\.llacer on Windows, ~/.cache/llacer elsewhere)
// Markdown files stay the source of truth; this is a cache keyed by path + mtime + size.
// Decrypted private entries are indexed only in a separate in-memory database.
// Being a cache, a damaged index repairs itself: it's moved aside (index-….sqlite.corrupt) and
// rebuilt from the files, at open (quick_check) or whenever SQLite reports corruption.
// (If another process holds it, an in-memory index stands in until the file can be moved.)

const SCHEMA_VERSION = "2";
const FULL_RECONCILE_MS = 10 * 60_000; // safety net in case the watcher misses events
const REPAIR_RETRY_MS = 60_000; // how often an in-memory index tries again to move a damaged file aside

export type EntryRef = Omit<Entry, "body"> & { body?: string };

interface Indexed<T> { item: T; mtime: number; size: number }

export interface Parsers {
  entry(rel: string, text: string): Entry;
  topic(rel: string, text: string): Topic;
}

/**
 * Where a vault's index lives. $LLACER_INDEX names the file for a single vault; when several vaults
 * are open (`shared`), each gets its own file next to it so they don't drop each other's index.
 */
export function defaultIndexPath(root: string, opts: { shared?: boolean } = {}): string {
  const hash = createHash("sha1").update(path.resolve(root).toLowerCase()).digest("hex").slice(0, 12);
  if (process.env.LLACER_INDEX) {
    return opts.shared ? process.env.LLACER_INDEX.replace(/(\.sqlite)?$/i, `-${hash}.sqlite`) : process.env.LLACER_INDEX;
  }
  return path.join(cacheDir(), `index-${hash}.sqlite`);
}

/** Text indexed for full-text search: body plus event, place and alias words. */
export function searchText(meta: any, body: string): string {
  return [
    body.replace(/<private\b[^>]*\/>/gi, " "), // an entry's private parts are indexed only in memory, while unlocked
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

/** SQLite saying the file is damaged: SQLITE_CORRUPT (11) or SQLITE_NOTADB (26), extended codes too. */
export function isCorrupt(err: any): boolean {
  if (typeof err?.errcode === "number") return [11, 26].includes(err.errcode & 0xff);
  return /database disk image is malformed|file is not a database/i.test(String(err?.message ?? ""));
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
  /** The index file this process opened (its inode), so a repair never moves another process's fresh one. */
  private dbIno: number | bigint | undefined;
  /** Set while the index is in memory because the damaged file (this inode) was held open elsewhere. */
  private stuck: { ino: number | bigint | undefined; lastTry: number } | undefined;
  /** Times the index was found damaged and rebuilt (or replaced in memory) since this process started. */
  repairs = 0;
  /** Where repair notices go (stderr: stdout belongs to the MCP protocol). */
  log: (msg: string) => void = (msg) => console.error(msg);

  constructor(root: string, indexPath: string, parsers: Parsers) {
    this.root = root;
    this.indexPath = indexPath;
    this.parsers = parsers;
    mkdirSync(path.dirname(indexPath), { recursive: true });
    this.db = this.openIndex();
    this.privDb.exec("CREATE VIRTUAL TABLE fts USING fts5(id UNINDEXED, kind UNINDEXED, title, body, tokenize='porter unicode61')");
  }

  // --- The index file ----------------------------------------------------------------------
  /** Opens the index, checking it's sound; a damaged one is moved aside and started over. */
  private openIndex(): DatabaseSync {
    let db: DatabaseSync | undefined;
    try {
      db = new DatabaseSync(this.indexPath);
      this.dbIno = statSync(this.indexPath).ino;
      this.prepare(db);
      const check = (db.prepare("PRAGMA quick_check(1)").get() as any)?.quick_check;
      if (check !== "ok") throw Object.assign(new Error(`quick_check: ${check}`), { errcode: 11 });
      return db;
    } catch (err) {
      try { db?.close(); } catch {}
      if (!isCorrupt(err)) throw err;
      return this.replaceIndex(err);
    }
  }

  private prepare(db: DatabaseSync): void {
    db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA synchronous=NORMAL;");
    db.exec("CREATE TABLE IF NOT EXISTS info (key TEXT PRIMARY KEY, value TEXT)");
    const version = (db.prepare("SELECT value FROM info WHERE key = 'schema'").get() as any)?.value;
    const indexedRoot = (db.prepare("SELECT value FROM info WHERE key = 'root'").get() as any)?.value;
    if (version !== SCHEMA_VERSION || indexedRoot !== this.root) {
      db.exec("DROP TABLE IF EXISTS docs; DROP TABLE IF EXISTS fts;");
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS docs (rowid INTEGER PRIMARY KEY, path TEXT UNIQUE NOT NULL, kind TEXT NOT NULL,
        id TEXT NOT NULL, mtime REAL NOT NULL, size INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE VIRTUAL TABLE IF NOT EXISTS fts USING fts5(id UNINDEXED, kind UNINDEXED, title, body, tokenize='porter unicode61');
      INSERT OR REPLACE INTO info VALUES ('schema', '${SCHEMA_VERSION}');
    `);
    db.prepare("INSERT OR REPLACE INTO info VALUES ('root', ?)").run(this.root);
  }

  /**
   * Starts a damaged index over: moves the file (and its -wal/-shm) to `<index>.corrupt`, keeping
   * the latest for a look later, and opens a new one. While another llacer process still has the
   * damaged file open it can't be moved (Windows), so this process uses an in-memory index and tries
   * again every REPAIR_RETRY_MS and when it closes (retryRepair), so the file is fixed once the last
   * process holding it exits. Everything already read is marked stale, so the next refresh writes it
   * all again.
   */
  private replaceIndex(err: unknown): DatabaseSync {
    this.repairs++;
    const why = (err as Error)?.message ?? String(err);
    const aside = `${this.indexPath}.corrupt`;
    let db: DatabaseSync;
    if (this.moveAside(aside, this.dbIno)) {
      this.log(`llacer: the search index was damaged (${why}). Moved it to ${aside}; rebuilding it from the vault.`);
      db = new DatabaseSync(this.indexPath);
      this.dbIno = statSync(this.indexPath).ino;
      this.stuck = undefined;
    } else {
      this.log(`llacer: the search index was damaged (${why}), and another llacer process has it open. Using a temporary index in memory until it can be moved aside (tried again every minute).`);
      db = new DatabaseSync(":memory:");
      this.stuck = { ino: this.dbIno, lastTry: Date.now() };
      this.dbIno = undefined;
    }
    this.prepare(db);
    this.markStale();
    return db;
  }

  /** Everything known is written to the index again on the next refresh. */
  private markStale(): void {
    for (const x of [...this.entries.values(), ...this.topics.values()]) x.mtime = -1;
    this.fullDirty = true;
  }

  /**
   * With the index in memory: moves the damaged file aside if nobody holds it any more (or finds
   * another process already did) and goes back to an index on disk.
   */
  private retryRepair(): void {
    const stuck = this.stuck!;
    stuck.lastTry = Date.now();
    if (!this.moveAside(`${this.indexPath}.corrupt`, stuck.ino)) return; // still held elsewhere
    const memory = this.db;
    this.stuck = undefined;
    this.db = this.openIndex(); // a new file, or the one another process rebuilt (checked like any)
    try { memory.close(); } catch {}
    if (!this.stuck) this.log("llacer: the damaged search index was released; the index is back on disk, rebuilding it from the vault.");
    this.markStale();
  }

  /** Moves the index files aside (unless the file is no longer inode `ino`); false when they're in use elsewhere. */
  private moveAside(aside: string, ino: number | bigint | undefined): boolean {
    let current: number | bigint | undefined;
    try { current = statSync(this.indexPath).ino; } catch { return true; } // already gone: start fresh
    if (ino !== undefined && current !== ino) return true; // another process already replaced it
    for (const s of ["", "-wal", "-shm"]) rmSync(aside + s, { force: true });
    try {
      renameSync(this.indexPath, aside);
    } catch (e: any) {
      return e.code === "ENOENT";
    }
    for (const s of ["-wal", "-shm"]) {
      try { renameSync(this.indexPath + s, aside + s); } catch (e: any) { if (e.code !== "ENOENT") return false; }
    }
    return true;
  }

  /** Runs `fn` against the index; when SQLite says it's damaged, it's replaced and `fn` runs once more. */
  private guard<T>(fn: () => T): T {
    try {
      return fn();
    } catch (err) {
      if (!isCorrupt(err)) throw err;
      try { this.db.close(); } catch {}
      this.db = this.replaceIndex(err);
      return fn();
    }
  }

  /** `fn` in one transaction; a failed rollback (a damaged file) never hides the first error. */
  private transaction(fn: () => void): void {
    this.db.exec("BEGIN");
    try {
      fn();
      this.db.exec("COMMIT");
    } catch (err) {
      try { this.db.exec("ROLLBACK"); } catch {}
      throw err;
    }
  }

  // --- Startup & refresh ----------------------------------------------------------
  /** Hydrates from the persisted index, then re-reads only files that changed. */
  async load(): Promise<void> {
    const rows = this.guard(() => this.db.prepare("SELECT path, kind, mtime, size, data FROM docs").all() as any[]);
    for (const r of rows) {
      let data;
      try { data = JSON.parse(r.data); } catch { continue; } // a damaged row: the file is read again below
      if (r.kind === "topic") this.setTopic({ item: data, mtime: r.mtime, size: r.size });
      else this.setEntry({ item: data, mtime: r.mtime, size: r.size });
    }
    await this.reconcileAll();
    this.startWatcher();
  }

  /** Brings memory + index up to date with the files. Cheap when nothing changed. */
  async refresh(): Promise<void> {
    if (this.stuck && Date.now() - this.stuck.lastTry >= REPAIR_RETRY_MS) this.retryRepair();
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
    this.guard(() => {
      entries.length = 0;
      this.transaction(() => {
        for (const p of parsed) {
          if (!p) continue;
          if ((p.item.meta as any).kind === "topic") this.putTopic(p.item as Topic, p.mtime, p.size, false);
          else {
            this.putEntry(p.item as Entry, p.mtime, p.size, false);
            entries.push(p.item as Entry);
          }
        }
      });
    });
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
        if (rel === ".llacer/tags.yaml") { this.tagsDirty = true; return; }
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
    // Possibly the last process holding the damaged file: move it aside so the next one starts fresh.
    if (this.stuck) this.moveAside(`${this.indexPath}.corrupt`, this.stuck.ino);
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
    const write = () => this.upsertRow(entry.path, "journal", meta.id, mtime, size, { meta, path: entry.path }, meta.title ?? "", searchText(meta, entry.body));
    if (tx) this.guard(() => this.transaction(write));
    else write(); // inside the caller's transaction (and guard)
    this.setEntry({ item: { meta, path: entry.path }, mtime, size });
  }

  putTopic(topic: Topic, mtime: number, size: number, tx = true): void {
    const write = () => this.upsertRow(topic.path, "topic", topic.meta.id, mtime, size, topic, topic.meta.title ?? "", searchText(topic.meta, topic.body));
    if (tx) this.guard(() => this.transaction(write));
    else write();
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
    this.guard(() => {
      const row = this.db.prepare("SELECT rowid FROM docs WHERE path = ?").get(rel) as { rowid: number } | undefined;
      if (row) {
        this.db.prepare("DELETE FROM fts WHERE rowid = ?").run(row.rowid);
        this.db.prepare("DELETE FROM docs WHERE rowid = ?").run(row.rowid);
      }
    });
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
    const rows = this.guard(() => this.db.prepare(sql).all(match, limit) as any[]);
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
  if (isGuideFile(parts[parts.length - 1])) return false;
  return parts[0] === "journal" || (parts[0] === "topics" && parts.length === 3);
}
