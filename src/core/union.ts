// Reads across several vaults at once, as if they were one vault. Files stay where they are;
// only the views are combined:
//   - entries, to-dos and events keep their own ids (ULIDs, unique across vaults) and say which
//     vault they're from (`vault`);
//   - topics with the same slug in more than one vault are one topic here, their fields merged
//     (the primary copy wins disagreements, which are listed as `conflicts`) and their notes kept
//     per vault (`parts`), so a shared slug is what links one vault to another;
//   - tags are one registry: definitions with the same slug merge their parents and aliases.
// Writes never go through here: they go to one vault's Vault (VaultSet.writeTarget).
import { LocalVault, type TimelineItem } from "./vault.ts";
import { TagRegistry } from "./tags.ts";
import { mergeTopicMeta, type MergeConflict } from "./topic-merge.ts";
import { localIso, startKey } from "./time.ts";
import { uniq } from "./util.ts";
import type { EntryRef } from "./store.ts";
import type { Entry, TagDef, Topic } from "./types.ts";
import type { Todo } from "./todos.ts";

/** One vault's part of a merged topic. */
export interface TopicPart {
  vault: string;
  topic: Topic;
}

/** A topic as a union sees it: one per slug, with the vaults it's in. */
export type UnionTopic = Topic & { vaults: string[]; parts: TopicPart[]; conflicts: MergeConflict[] };

/**
 * What the read-only views (Explore, Converse, connections, family) need from a vault. A LocalVault is
 * one; a UnionView is several vaults read together. Lock state reads as one: `session.unlocked`
 * is true only when every vault with a private tier is unlocked.
 */
export type MaybePromise<T> = T | Promise<T>;

export interface VaultReader {
  readonly session: { readonly unlocked: boolean };
  readonly config: { readonly recipient?: string };
  readonly tags: TagRegistry;
  refresh(): Promise<void>;
  allEntries: LocalVault["allEntries"];
  allTopics(): Topic[];
  topicMap(): Map<string, Topic>;
  getTopic(slug: string): Topic | undefined;
  /** To-dos, read only (a union: every vault's). */
  readonly todos: { all(): Promise<Todo[]> };
  getEntry: LocalVault["getEntry"];
  loadEntry: LocalVault["loadEntry"];
  revealBody: LocalVault["revealBody"];
  listPrivateStubs: LocalVault["listPrivateStubs"];
  timeline(q?: Parameters<LocalVault["timeline"]>[0]): TimelineItem[];
  timelinePage: LocalVault["timelinePage"];
  listEntries(q?: Parameters<LocalVault["listEntries"]>[0]): (ReturnType<LocalVault["listEntries"]>[number] & { vault?: string })[];
  listTopics: LocalVault["listTopics"];
  listPlaces: LocalVault["listPlaces"];
  contactDates: LocalVault["contactDates"];
  derivedFacts: LocalVault["derivedFacts"];
  roleConflicts: LocalVault["roleConflicts"];
  expandTags: LocalVault["expandTags"];
  findTopic: LocalVault["findTopic"];
  findBySource(ref: string): (ReturnType<LocalVault["findBySource"]>[number] & { vault?: string })[];
  /** May be a promise: a vault on another computer searches there (await it either way). */
  search(query: string, q?: Parameters<LocalVault["search"]>[1]): MaybePromise<(ReturnType<LocalVault["search"]>[number] & { vault?: string })[]>;
  readTopic(slug: string, timelineLimit?: number): MaybePromise<ReturnType<LocalVault["readTopic"]> & { vaults?: string[]; records?: TopicRecordPart[]; conflicts?: MergeConflict[] }>;
  /** The vaults read (a UnionView; a plain LocalVault has none). */
  vaultIds?(): string[];
  /** Which vault an entry is in (a UnionView). */
  vaultOfEntry?(id: string): string | undefined;
}

export interface TopicRecordPart {
  vault: string;
  meta: Topic["meta"];
  summary: string;
  path: string;
  private?: ReturnType<LocalVault["readTopic"]>["private"];
}

/** A vault's unlock: a folder's own (with keepAlive), or one another computer keeps. */
export interface MemberSession {
  readonly unlocked: boolean;
  readonly remaining: number;
  lock(reason?: "timeout" | "manual"): void;
  readonly lockListeners: Set<(reason: "timeout" | "manual") => void>;
  /** Folders only: asked before the unlock runs out (UnlockSession.keepAlive). */
  keepAlive?: (() => boolean) | null;
}

/**
 * What a union needs from each vault: a LocalVault (a folder on this computer), or a RemoteVault (a
 * vault another computer serves: its catalogue here, the rest fetched over the link).
 */
export interface MemberVault {
  readonly session: MemberSession;
  readonly config: { readonly recipient?: string; readonly unlock_ttl_minutes?: number };
  readonly tags: TagRegistry;
  readonly todos: { all(): Promise<Todo[]>; about(ref: string): Promise<unknown> };
  /** Goals' dates for the timeline (a vault on another computer has none here). */
  readonly goals?: { dates(): ReturnType<LocalVault["goals"]["dates"]> };
  /** Changes whenever what the vault holds (or its lock state) changes: the union's merge cache key. */
  changeKey(): string;
  refresh(): Promise<void>;
  allEntries: LocalVault["allEntries"];
  allTopics(): Topic[];
  getTopic(slug: string): Topic | undefined;
  getEntry: LocalVault["getEntry"];
  loadEntry: LocalVault["loadEntry"];
  revealBody: LocalVault["revealBody"];
  listPrivateStubs: LocalVault["listPrivateStubs"];
  entryHistory: LocalVault["entryHistory"];
  entryVersion: LocalVault["entryVersion"];
  findBySource: LocalVault["findBySource"];
  search(query: string, q?: Parameters<LocalVault["search"]>[1]): MaybePromise<ReturnType<LocalVault["search"]>>;
  readTopic(slug: string, timelineLimit?: number): MaybePromise<ReturnType<LocalVault["readTopic"]>>;
}

export interface Member {
  id: string;
  vault: MemberVault;
}

/**
 * Several vaults read as one. `members` are in priority order: the first copy of a topic is its
 * primary (pass the default vault first).
 */
export class UnionView implements VaultReader {
  readonly members: Member[];
  private cache: { key: string; topics: Map<string, UnionTopic>; tags: TagRegistry } | null = null;

  constructor(members: Member[]) {
    if (!members.length) throw new Error("A union needs at least one vault.");
    this.members = members;
  }

  vaultIds(): string[] {
    return this.members.map((m) => m.id);
  }

  get session() {
    const members = this.members;
    return {
      get unlocked() {
        return members.every((m) => !m.vault.config.recipient || m.vault.session.unlocked);
      },
    };
  }

  get config() {
    return { recipient: this.members.find((m) => m.vault.config.recipient)?.vault.config.recipient };
  }

  /** The vaults whose private tier is locked right now. */
  lockedVaults(): string[] {
    return this.members.filter((m) => m.vault.config.recipient && !m.vault.session.unlocked).map((m) => m.id);
  }

  async refresh(): Promise<void> {
    for (const m of this.members) await m.vault.refresh();
  }

  // --- Merged topics and tags (cached until any vault's files change) ------------------
  private merged() {
    // Every store hands out the same topic objects until a file changes, so their identity is the key.
    const key = this.members.map((m) => `${m.id}:${m.vault.changeKey()}`).join("|");
    const fresh = this.cache && this.cache.key === key && this.members.every((m) => m.vault.allTopics().every((t) => this.cache!.topics.get(t.meta.slug)?.parts.some((p) => p.topic === t)));
    if (fresh) return this.cache!;
    const topics = new Map<string, UnionTopic>();
    for (const m of this.members) {
      for (const t of m.vault.allTopics()) {
        const u = topics.get(t.meta.slug);
        if (!u) {
          topics.set(t.meta.slug, { meta: t.meta, body: t.body, path: t.path, vaults: [m.id], parts: [{ vault: m.id, topic: t }], conflicts: [] });
          continue;
        }
        if (u.parts.length === 1) u.meta = structuredClone(u.meta); // never change a store's own object
        u.conflicts.push(...mergeTopicMeta(u.meta, t.meta).map((c) => ({ ...c, field: `${m.id}:${c.field}` })));
        u.vaults.push(m.id);
        u.parts.push({ vault: m.id, topic: t });
      }
    }
    const defs: Record<string, TagDef> = {};
    for (const m of this.members) {
      for (const [slug, def] of Object.entries(m.vault.tags.tags)) {
        const d = defs[slug];
        if (!d) defs[slug] = { ...def };
        else {
          d.parents = uniq([...(d.parents ?? []), ...(def.parents ?? [])]);
          d.aliases = uniq([...(d.aliases ?? []), ...(def.aliases ?? [])]);
          for (const k of ["kind", "start", "end", "topic"] as const) if (d[k] == null && def[k] != null) (d as any)[k] = def[k];
        }
      }
    }
    this.cache = { key, topics, tags: new TagRegistry(defs) };
    return this.cache;
  }

  get tags(): TagRegistry {
    return this.merged().tags;
  }

  allTopics(): UnionTopic[] {
    return [...this.merged().topics.values()];
  }

  topicMap(): Map<string, UnionTopic> {
    return new Map(this.merged().topics);
  }

  getTopic(slug: string): UnionTopic | undefined {
    return this.merged().topics.get(slug);
  }

  // --- Entries ---------------------------------------------------------------------------
  allEntries(includePrivate = true): EntryRef[] {
    return this.members.flatMap((m) => m.vault.allEntries(includePrivate));
  }

  /** Which vault an entry (or an event, `<entry id>#eN`) is in. */
  vaultOfEntry(id: string): string | undefined {
    return this.owner(id.split("#")[0])?.id;
  }

  private owner(id: string): Member | undefined {
    return this.members.find((m) => m.vault.getEntry(id));
  }

  getEntry(id: string): EntryRef | undefined {
    return this.owner(id)?.vault.getEntry(id);
  }

  async loadEntry(id: string): Promise<Entry> {
    const m = this.owner(id);
    if (m) return m.vault.loadEntry(id);
    const locked = this.lockedVaults();
    throw new Error(locked.length ? `Entry ${id} not found. If it is a private entry, unlock first (request_unlock).` : `Entry ${id} not found.`);
  }

  async revealBody(entry: Entry): Promise<{ body: string; hidden: number }> {
    const m = this.owner(entry.meta.id);
    return m ? m.vault.revealBody(entry) : { body: entry.body, hidden: 0 };
  }

  /** The private entries the union is hiding: those of the vaults that are locked. */
  async listPrivateStubs(from?: string, to?: string) {
    const out = [];
    for (const m of this.members) {
      if (m.vault.session.unlocked || !m.vault.config.recipient) continue;
      out.push(...(await m.vault.listPrivateStubs(from, to)).map((s) => ({ ...s, vault: m.id })));
    }
    return out.sort((a, b) => b.timestamp_key.localeCompare(a.timestamp_key));
  }

  // --- Timeline, lists and search --------------------------------------------------------
  // LocalVault's own read methods run unchanged over the union (see the bottom of this file): they only
  // use allEntries, allTopics/topicMap, contactDates and the tag registry. These wrappers add
  // which vault each result is from.
  /** More than one vault: results say which vault they're from. */
  private get tagged(): boolean {
    return this.members.length > 1;
  }

  timeline(q: Parameters<LocalVault["timeline"]>[0] = {}): TimelineItem[] {
    const items: TimelineItem[] = (LocalVault.prototype.timeline as any).call(this, q);
    if (!this.tagged) return items;
    return items.map((i) => ({ ...i, vault: i.entry_id ? this.vaultOfEntry(i.entry_id) : i.topic ? this.getTopic(i.topic)?.vaults[0] : undefined }));
  }

  listEntries(q: Parameters<LocalVault["listEntries"]>[0] = {}): (ReturnType<LocalVault["listEntries"]>[number] & { vault?: string })[] {
    const list: ReturnType<LocalVault["listEntries"]> = (LocalVault.prototype.listEntries as any).call(this, q);
    return this.tagged ? list.map((e) => ({ ...e, vault: this.vaultOfEntry(e.id) })) : list;
  }

  /** Entries already linked to a source ref, in every vault. */
  findBySource(ref: string) {
    return this.members.flatMap((m) => m.vault.findBySource(ref).map((e) => (this.tagged ? { ...e, vault: m.id } : e)));
  }

  /** Fuzzy-finds topics by name in every vault (merged topics once). */
  declare findTopic: LocalVault["findTopic"];

  /**
   * Each vault's hits in its own rank order, interleaved by reciprocal rank (bm25 scores from
   * different indexes can't be compared). Ties go to the vault listed first.
   */
  async search(query: string, q: Parameters<LocalVault["search"]>[1] = {}): Promise<(ReturnType<LocalVault["search"]>[number] & { vault?: string })[]> {
    const limit = q.limit ?? 20;
    if (!this.tagged) return this.members[0].vault.search(query, q);
    // A vault on another computer that can't be reached just has no hits.
    const each = await Promise.all(this.members.map(async (m) => {
      try { return await m.vault.search(query, { ...q, limit }); } catch { return []; }
    }));
    const scored = this.members.flatMap((m, b) =>
      each[b].map((hit, i) => ({ hit: { ...hit, vault: m.id }, score: 1 / (60 + i), b })));
    scored.sort((x, y) => y.score - x.score || x.b - y.b);
    const seen = new Set<string>(); // a merged topic matched in two vaults is one hit
    const out = [];
    for (const { hit } of scored) {
      const key = hit.kind === "topic" || hit.kind === "contact" ? `${hit.kind}:${(hit as any).slug ?? hit.id}` : `${hit.vault}:${hit.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(hit);
      if (out.length >= limit) break;
    }
    return out;
  }

  /** The merged topic: its fields, everything about it in every vault, and each vault's own record. */
  async readTopic(slug: string, timelineLimit = 100) {
    const t = this.getTopic(slug);
    if (!t) throw new Error(`Topic "${slug}" not found.`);
    const records: TopicRecordPart[] = [];
    for (const p of t.parts) {
      const own = await this.members.find((m) => m.id === p.vault)!.vault.readTopic(slug, 0);
      records.push({ vault: p.vault, meta: own.meta, summary: own.summary, path: own.path, private: own.private });
    }
    const primary = await this.members.find((m) => m.id === t.vaults[0])!.vault.readTopic(slug, 0);
    const all = this.timeline({ topic: slug });
    const timeline = all.slice(Math.max(0, all.length - timelineLimit));
    const nowKey = startKey(localIso());
    const last = all.filter((i) => i.item === "entry" && i.start <= nowKey).pop();
    return {
      ...primary,
      meta: t.meta,
      facts: this.derivedFacts(slug),
      last_mentioned: last ? { id: last.id, date: last.date, title: last.title } : undefined,
      timeline,
      timeline_total: all.length,
      timeline_note: all.length > timeline.length ? `Showing the latest ${timeline.length} of ${all.length}. Use timeline({topic: "${slug}", from, to}) for older items.` : undefined,
      tag: Object.entries(this.tags.tags).find(([, d]) => d.topic && d.topic.endsWith(slug))?.[0],
      vaults: t.vaults,
      records,
      conflicts: t.conflicts.length ? t.conflicts : undefined,
    };
  }

  /** Every vault's goals, for the timeline (goals are set and scored per vault, through its own vault). */
  get goals(): Pick<LocalVault["goals"], "dates"> {
    return { dates: () => this.members.flatMap((m) => m.vault.goals?.dates() ?? []) };
  }

  /** Every vault's to-dos, read only (one vault's trouble doesn't hide the rest). */
  get todos(): { all(): Promise<Todo[]> } {
    return { all: async () => (await Promise.all(this.members.map((m) => m.vault.todos.all().catch(() => [] as Todo[])))).flat() };
  }

  // Borrowed from LocalVault (below).
  declare timelinePage: LocalVault["timelinePage"];
  declare listTopics: LocalVault["listTopics"];
  declare listPlaces: LocalVault["listPlaces"];
  declare contactDates: LocalVault["contactDates"];
  declare derivedFacts: LocalVault["derivedFacts"];
  declare roleConflicts: LocalVault["roleConflicts"];
  declare expandTags: LocalVault["expandTags"];
  declare private queryRange: (from?: string, to?: string) => { start: string; end: string };
}

// LocalVault read methods that only touch allEntries, allTopics/topicMap/getTopic, contactDates, the
// tag registry and each other: on a UnionView they read every vault (with merged topics and tags).
for (const name of ["timelinePage", "listTopics", "listPlaces", "contactDates", "derivedFacts", "roleConflicts", "expandTags", "queryRange", "findTopic"]) {
  (UnionView.prototype as any)[name] = (LocalVault.prototype as any)[name];
}
