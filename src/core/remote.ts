// A vault that another computer's llacer serves, seen from this one. Nothing of its documents is
// copied here. What this computer keeps is a catalogue: the index material the combined views
// need (each entry's and topic's frontmatter without bodies, ciphertexts or contact details, the
// to-dos' frontmatter, the tag definitions, and the vault's lock state), in memory and in a small
// sqlite file next to the folder vaults' indexes, so lists, merged topics, the graph and the
// timeline work at once and keep working (as of the last fetch) while the other computer is off.
// Private entries are in it only in memory, and only while that computer is unlocked: they are
// left out of the file, and dropped here as soon as the unlock runs out (asLocked).
//
// Everything else is fetched over the link (link.ts) when asked for and never stored: an entry's
// text, a topic's notes and contact details, search (which runs on that server's own index),
// history, private stubs. While the other computer is off, those say so.
//
// The catalogue is kept current with a long poll: the server answers at once when something
// changed and otherwise waits up to half a minute, so a change there shows here within seconds.
// Changes made from here go to the server (VaultSet.remote(id).forward), whose answer carries its
// new catalogue version, fetched before the answer is returned so the change reads back at once.
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { LinkClient, LinkError } from "./link.ts";
import { TagRegistry } from "./tags.ts";
import type { MemberVault } from "./union.ts";
import type { LocalVault } from "./vault.ts";
import type { EntryRef } from "./store.ts";
import type { Entry, TagDef, Topic } from "./types.ts";
import type { Todo } from "./todos.ts";
import { aboutTodos } from "./todos.ts";

export type PrivateTier = "not set up" | "locked" | "unlocked";

/** What a vault's server hands out about it: the index material, never the documents. */
export interface Catalogue {
  version: string;
  vault: { id: string; name: string };
  private_tier: PrivateTier;
  unlock_seconds_left: number;
  unlock_ttl_minutes: number;
  /** Frontmatter without bodies or private-part ciphertexts; private entries only while unlocked there. */
  entries: EntryRef[];
  /** Frontmatter without notes or contact details (emails, phones, addresses…). */
  topics: Topic[];
  todos: Todo[];
  tags: Record<string, TagDef>;
}

/** The catalogue answer: a catalogue, or "nothing changed since `since`" after a long poll. */
export type CatalogueAnswer = Catalogue | { version: string; unchanged: true };

/** Contact details stay on the vault's own computer: readTopic fetches them when asked. */
const CONTACT_FIELDS = ["emails", "phones", "websites", "handles", "custom", "addresses", "name", "job_title", "department", "organization", "birthday", "anniversary", "notes"];

/** A vault's catalogue, as its own readers see it (private entries only while it's unlocked). */
export async function catalogueOf(vault: LocalVault, ref: { id: string; name: string }): Promise<Catalogue> {
  const entries: EntryRef[] = vault.allEntries(true).map((e) => {
    const { private_parts: _p, ...meta } = e.meta as any;
    return { meta, path: e.path };
  });
  const topics: Topic[] = vault.allTopics().map((t) => {
    const meta = { ...t.meta } as any;
    for (const f of CONTACT_FIELDS) delete meta[f];
    return { meta, body: "", path: t.path };
  });
  const todos: Todo[] = (await vault.todos.all()).map((t) => ({ meta: t.meta, body: "", path: t.path }));
  const tier: PrivateTier = !vault.config.recipient ? "not set up" : vault.session.unlocked ? "unlocked" : "locked";
  const cat: Omit<Catalogue, "version"> = {
    vault: ref, private_tier: tier, unlock_seconds_left: vault.session.remaining, unlock_ttl_minutes: vault.config.unlock_ttl_minutes ?? 15,
    entries, topics, todos, tags: vault.tags.tags,
  };
  return { version: catalogueVersion(cat), ...cat };
}

/** The version of a catalogue: a hash of everything in it but the seconds left (which tick). */
export function catalogueVersion(c: Omit<Catalogue, "version">): string {
  const { unlock_seconds_left: _s, ...rest } = c as any;
  return createHash("sha256").update(JSON.stringify(rest)).digest("base64url").slice(0, 22);
}

/**
 * A catalogue as its server sends it while locked: without private entries. Its version is that
 * catalogue's own, so asking for changes since it brings the private entries back if the vault is
 * (still) unlocked there, instead of the answer "unchanged".
 */
function asLocked(c: Catalogue): Catalogue {
  if (c.private_tier !== "unlocked" && !c.entries.some((e) => e.meta.private)) return c;
  const { version: _v, ...rest } = c;
  const cat = {
    ...rest, private_tier: c.private_tier === "unlocked" ? "locked" as const : c.private_tier, unlock_seconds_left: 0,
    entries: c.entries.filter((e) => !e.meta.private),
  };
  return { version: catalogueVersion(cat), ...cat };
}

/**
 * The saved file's format (its user_version). 1: no private entries. Before that (0) they were
 * saved while the vault was unlocked, and may linger in the file's free pages after that.
 */
const FILE_FORMAT = 1;

export interface RemoteStatus {
  /** connecting: not fetched yet this run; connected: current; offline: unreachable; refused: the server said no. */
  state: "connecting" | "connected" | "offline" | "refused";
  /** When the catalogue was last fetched from the server (ISO); absent when never. */
  as_of?: string;
  error?: string;
}

const BACKOFF_MS = [2_000, 5_000, 15_000, 30_000, 60_000];

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve) => {
  const t = setTimeout(resolve, ms);
  t.unref();
  signal?.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true });
});

/** The vault's lock state as its server reports it; locking from here locks it there. */
class RemoteSession {
  private tier: PrivateTier = "not set up";
  private expiresAt = 0;
  private timer: NodeJS.Timeout | null = null;
  readonly lockListeners = new Set<(reason: "timeout" | "manual") => void>();
  private onLock: () => Promise<void>;

  constructor(onLock: () => Promise<void>) {
    this.onLock = onLock;
  }

  /** What the server said, and when. */
  set(tier: PrivateTier, secondsLeft: number): void {
    const was = this.unlocked;
    this.tier = tier;
    this.expiresAt = tier === "unlocked" ? Date.now() + Math.max(1, secondsLeft) * 1000 : 0;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (tier === "unlocked") {
      this.timer = setTimeout(() => this.expire(), this.expiresAt - Date.now() + 500);
      this.timer.unref();
    } else if (was) {
      for (const l of this.lockListeners) l("timeout");
    }
  }

  private expire(): void {
    if (this.tier !== "unlocked" || Date.now() < this.expiresAt) return;
    this.tier = "locked";
    this.expiresAt = 0;
    for (const l of this.lockListeners) l("timeout");
  }

  get privateTier(): PrivateTier {
    this.expire();
    return this.tier;
  }

  get unlocked(): boolean {
    return this.privateTier === "unlocked";
  }

  get remaining(): number {
    return this.unlocked ? Math.round((this.expiresAt - Date.now()) / 1000) : 0;
  }

  /** Locks it there too ("manual"; a timeout is the server's own). */
  lock(reason: "timeout" | "manual" = "manual"): void {
    if (reason === "manual" && this.unlocked) void this.onLock().catch(() => {});
    const was = this.unlocked;
    this.tier = this.tier === "not set up" ? this.tier : "locked";
    this.expiresAt = 0;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (was) for (const l of this.lockListeners) l(reason);
  }
}

/**
 * A vault on another computer as a union member: its catalogue here, the rest over the link.
 * `indexPath` is the sqlite file the catalogue is kept in between runs.
 */
export class RemoteVault implements MemberVault {
  readonly id: string;
  readonly name: string;
  readonly client: LinkClient;
  readonly indexPath: string;
  readonly session: RemoteSession;
  status: RemoteStatus = { state: "connecting" };
  tags = new TagRegistry();
  /** Told after every fetch that changed the catalogue. */
  onChange: (() => void) | null = null;
  /** Read it through `current`, which drops the private entries once the unlock is over. */
  private cat: Catalogue | null = null;
  private byId = new Map<string, EntryRef>();
  private bySlug = new Map<string, Topic>();
  private running: AbortController | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  /** The last entry read, so revealBody (which takes the entry back) knows how much was hidden. */
  private lastRead: { id: string; hidden: number } | null = null;
  private log: (msg: string) => void;

  constructor(def: { id: string; name: string; url: string; token: string }, indexPath: string, opts: { log?: (msg: string) => void } = {}) {
    this.id = def.id;
    this.name = def.name;
    this.client = new LinkClient(def.url, def.token);
    this.indexPath = indexPath;
    this.log = opts.log ?? ((msg) => console.error(msg));
    // Locking from here locks it there; the answer's version brings the catalogue (its lock state) up to date.
    this.session = new RemoteSession(() => this.client.call<{ version?: string }>("lock").then((r) => this.syncIfNewer(r?.version)));
    // The unlock ran out by this computer's clock, but its server may have extended it, which
    // doesn't change the catalogue's version: ask again rather than wait for the long poll.
    this.session.lockListeners.add((reason) => {
      if (reason === "timeout" && this.running && this.cat?.private_tier === "unlocked") void this.sync().catch(() => {});
    });
  }

  /** The catalogue, without private entries unless the vault is unlocked on its computer now. */
  private get current(): Catalogue | null {
    if (this.cat?.private_tier === "unlocked" && !this.session.unlocked) this.keep(asLocked(this.cat));
    return this.cat;
  }

  get url(): string {
    return this.client.url;
  }

  /** The catalogue's version here (what the server is asked for changes since). */
  get version(): string | undefined {
    return this.current?.version;
  }

  /** Has a catalogue (fetched now, or saved from an earlier run). */
  get ready(): boolean {
    return this.cat !== null;
  }

  // --- MemberVault ---------------------------------------------------------------------------
  get config() {
    // Readers only ask whether there is a private tier; the key itself stays on its computer.
    return { recipient: this.session.privateTier === "not set up" ? undefined : "(on another computer)", unlock_ttl_minutes: this.cat?.unlock_ttl_minutes };
  }

  get todos() {
    return {
      all: async (): Promise<Todo[]> => this.current?.todos ?? [],
      about: async (ref: string) => aboutTodos(this.current?.todos ?? [], ref),
    };
  }

  changeKey(): string {
    return `${this.version ?? "-"}:${this.session.unlocked}`;
  }

  async refresh(): Promise<void> {
    // The long poll keeps the catalogue current; nothing to do per request.
  }

  allEntries(includePrivate = true): EntryRef[] {
    const all = this.current?.entries ?? [];
    return includePrivate ? all : all.filter((e) => !e.meta.private);
  }

  allTopics(): Topic[] {
    return this.current?.topics ?? [];
  }

  topicMap(): Map<string, Topic> {
    return new Map(this.bySlug);
  }

  getTopic(slug: string): Topic | undefined {
    return this.bySlug.get(slug);
  }

  getEntry(id: string): EntryRef | undefined {
    void this.current; // drops the private entries if the unlock is over
    return this.byId.get(id);
  }

  findBySource(ref: string): { id: string; title: string; path: string; occurred: string }[] {
    return this.allEntries().filter((e) => (e.meta.sources ?? []).some((s) => s.ref === ref))
      .map((e) => ({ id: e.meta.id, title: e.meta.title, path: e.path, occurred: e.meta.occurred }));
  }

  /** The entry's text, from its computer, revealed as far as that server's own unlock allows. */
  async loadEntry(id: string): Promise<Entry> {
    const r = await this.read<{ meta: Entry["meta"]; body: string; path: string; hidden: number }>("entry", { id });
    this.lastRead = { id, hidden: r.hidden };
    return { meta: r.meta, body: r.body, path: r.path };
  }

  async revealBody(entry: Entry): Promise<{ body: string; hidden: number }> {
    if (this.lastRead?.id === entry.meta.id) return { body: entry.body, hidden: this.lastRead.hidden };
    const r = await this.read<{ body: string; hidden: number }>("entry", { id: entry.meta.id });
    return { body: r.body, hidden: r.hidden };
  }

  listPrivateStubs(from?: string, to?: string): Promise<{ id: string; timestamp_key: string; path: string }[]> {
    return this.read("private_stubs", { from, to });
  }

  entryHistory(id: string): ReturnType<LocalVault["entryHistory"]> {
    return this.read("history", { id });
  }

  entryVersion(id: string, file: string): ReturnType<LocalVault["entryVersion"]> {
    return this.read("history", { id, file });
  }

  search(query: string, q: Parameters<LocalVault["search"]>[1] = {}): Promise<ReturnType<LocalVault["search"]>> {
    return this.read("search", { query, q });
  }

  readTopic(slug: string, timelineLimit = 100): Promise<ReturnType<LocalVault["readTopic"]>> {
    return this.read("topic", { slug, timelineLimit });
  }

  /** Asks the vault's server to read something (an entry's text, a search…). Offline: says so. */
  private async read<T>(what: string, args: Record<string, unknown>): Promise<T> {
    try {
      return await this.client.call<T>("read", { what, ...args }, { timeoutMs: 30_000 });
    } catch (err) {
      if (err instanceof LinkError && err.offline) {
        this.note(err);
        throw new LinkError(`"${this.name}" is on another computer that can't be reached right now (${this.url}): ${err.message}`, { offline: true, status: 503 });
      }
      throw err;
    }
  }

  // --- The catalogue -----------------------------------------------------------------------
  /**
   * Loads the catalogue saved by an earlier run, if any (so lists work before, or without, the
   * server). Private entries that an earlier version of llacer saved are removed from the file.
   */
  load(): void {
    try {
      let info: Record<string, string>, format: number;
      const db = new DatabaseSync(this.indexPath, { readOnly: true });
      try {
        info = Object.fromEntries((db.prepare("SELECT key, value FROM info").all() as any[]).map((r) => [r.key, r.value]));
        format = Number(db.prepare("PRAGMA user_version").get()?.user_version);
      } finally {
        db.close();
      }
      if (!info.catalogue) return;
      const saved = JSON.parse(info.catalogue) as Catalogue;
      const cat = asLocked(saved);
      if (format < FILE_FORMAT || cat !== saved) this.save(cat, info.fetched_at, info.source);
      if (info.source !== this.source) return;
      this.apply(cat, { fromDisk: true });
      this.status = { ...this.status, as_of: info.fetched_at };
      // Its lock state is unknown now: locked until the server says otherwise.
      this.session.set(cat.private_tier === "not set up" ? "not set up" : "locked", 0);
    } catch {
      // None yet, or unreadable: fetched anew.
    }
  }

  private get source(): string {
    return `${this.client.url}#${this.client.linkId}`;
  }

  /** Keeps the catalogue in the file, without private entries. */
  private save(full: Catalogue, fetchedAt: string, source = this.source): void {
    const cat = asLocked(full);
    try {
      mkdirSync(path.dirname(this.indexPath), { recursive: true });
      const db = new DatabaseSync(this.indexPath);
      try {
        db.exec("PRAGMA secure_delete = ON"); // what's replaced is overwritten, not left in free pages
        db.exec("CREATE TABLE IF NOT EXISTS info (key TEXT PRIMARY KEY, value TEXT)");
        const put = db.prepare("INSERT OR REPLACE INTO info VALUES (?, ?)");
        db.exec("BEGIN");
        put.run("source", source);
        put.run("version", cat.version);
        put.run("fetched_at", fetchedAt);
        put.run("catalogue", JSON.stringify(cat));
        db.exec("COMMIT");
        if (Number(db.prepare("PRAGMA user_version").get()?.user_version) < FILE_FORMAT) {
          db.exec("VACUUM"); // rids an earlier version's file of what it left in free pages
          db.exec(`PRAGMA user_version = ${FILE_FORMAT}`);
        }
      } finally {
        db.close();
      }
    } catch (err: any) {
      this.log(`llacer: couldn't save the catalogue of "${this.name}" (${this.indexPath}): ${err.message}`);
    }
  }

  private apply(cat: Catalogue, opts: { fromDisk?: boolean } = {}): void {
    // Its server may lock while it puts the catalogue together: "locked" means no private entries.
    this.keep(cat.private_tier === "unlocked" ? cat : asLocked(cat));
    if (!opts.fromDisk) this.session.set(cat.private_tier, cat.unlock_seconds_left);
  }

  private keep(cat: Catalogue): void {
    this.cat = cat;
    this.byId = new Map(cat.entries.map((e) => [e.meta.id, e]));
    this.bySlug = new Map(cat.topics.map((t) => [t.meta.slug, t]));
    this.tags = new TagRegistry(cat.tags);
  }

  /**
   * Fetches the catalogue now (unless the server says it's unchanged since `since`). Throws when
   * the server can't be reached; the catalogue from before stays.
   */
  async sync(opts: { since?: string; wait?: number; signal?: AbortSignal } = {}): Promise<boolean> {
    let a: CatalogueAnswer;
    try {
      a = await this.client.call<CatalogueAnswer>("catalogue", { since: opts.since, wait: opts.wait }, { timeoutMs: (opts.wait ?? 0) * 1000 + 30_000, signal: opts.signal });
    } catch (err) {
      if (!opts.signal?.aborted) this.note(err);
      throw err;
    }
    // Applying is serialized: a long poll and a fetch for a change's answer may land together.
    return this.serial(async () => {
      const now = new Date().toISOString();
      this.status = { state: "connected", as_of: now };
      if ("unchanged" in a) return false;
      const changed = a.version !== this.version;
      if (changed) {
        this.apply(a);
        this.save(a, now);
        this.onChange?.();
      } else {
        this.session.set(a.private_tier, a.unlock_seconds_left);
      }
      return changed;
    });
  }

  /** Fetches the catalogue if the server's version is newer than `version` (a change's answer). */
  async syncIfNewer(version: string | undefined): Promise<void> {
    if (!version || version === this.version) return;
    await this.sync().catch(() => {});
  }

  /** Keeps the catalogue current until stop(): a long poll, retried with backoff while the server is away. */
  start(): void {
    if (this.running) return;
    const ctl = (this.running = new AbortController());
    void (async () => {
      let tries = 0;
      while (!ctl.signal.aborted) {
        try {
          await this.sync({ since: this.version, wait: 25, signal: ctl.signal });
          tries = 0;
        } catch {
          if (ctl.signal.aborted) break;
          await sleep(BACKOFF_MS[Math.min(tries++, BACKOFF_MS.length - 1)], ctl.signal);
        }
      }
    })();
  }

  stop(): void {
    this.running?.abort();
    this.running = null;
  }

  private note(err: unknown): void {
    const offline = err instanceof LinkError && err.offline;
    const was = this.status.state;
    this.status = { ...this.status, state: offline ? "offline" : "refused", error: (err as Error).message };
    if (was !== this.status.state) this.log(`llacer: ${this.name} (${this.url}): ${(err as Error).message}`);
  }

  private serial<T>(f: () => Promise<T>): Promise<T> {
    const next = this.chain.then(f, f);
    this.chain = next.catch(() => {});
    return next;
  }
}
