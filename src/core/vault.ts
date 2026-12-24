import { bandOf, validPct } from "./review-line.ts";
import { readFile, rename, stat, mkdir, unlink } from "node:fs/promises";
import { existsSync, readdirSync, renameSync } from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { parseDoc, stringifyDoc, wikilinks } from "./frontmatter.ts";
import { TagRegistry, type TagWarning } from "./tags.ts";
import { resolveRole, roleConflicts, setRole, type RoleResolution } from "./roles.ts";
import {
  PRECISIONS, endBeforeStart, interval, localIso, normalizeDate, overlaps, pathStamp, startKey, whenText, type Precision,
} from "./time.ts";
import {
  atomicWrite, distanceKm, normName, oneLine, page, safeSlug, similarity, slugify, toPosix, ulid, uniq, walk, type Coords, type Page,
} from "./util.ts";

export { page, type Page } from "./util.ts";
import { UnlockSession, decryptText, encryptText } from "./crypto.ts";
import { Store, defaultIndexPath, type EntryRef } from "./store.ts";
import { Todos } from "./todos.ts";
import { ConflictError, Drafts, History, ProjectPages, Templates, revOf, type Version } from "./work.ts";
import { readRegistry } from "./app-config.ts";
import { CONTACT_TYPES } from "./types.ts";
import type { Relation } from "./connections.ts";
import type {
  ContactId, ContactPrivate, ContactPrivatePatch, Entry, EntryEvent, EntryMeta, EntryMoment, EntryPhoto, Meal, PlaceRef, Role, Source, Stop, TagDef, Topic, TopicMeta, VaultConfig,
} from "./types.ts";
import { applyPrivatePatch, dateKind, emptyPrivate, normalizeGender, privateSearchText } from "./contact-record.ts";
import { isBlock, parseParts, placeholder, replaceParts, revealed } from "../shared/private-parts.ts";
import { Foods, parseFoodRef } from "./foods.ts";
import { Photos, PhotoStage } from "./photos.ts";
import { Goals } from "./goals.ts";
import { Plans } from "./plans.ts";
import { Water } from "./water.ts";
import { daySoFar, dayOf, healthUnits, normalizeActivity, normalizeIntake, normalizeWeight, type ActivityInput, type IntakeInput, type WeightInput } from "./health.ts";
import { entryRefs, mergeBodies, type MergeConflict, mergeTopicMeta, redirectEntry, redirectTopic, resolveRedirect } from "./topic-merge.ts";

import { DEFAULT_VAULT } from "./app-config.ts";
export { DEFAULT_VAULT };

/** $LLACER_VAULT, else the default vault's folder (the vault saved by `llacer setup`), else ~/llacer. */
export function defaultVaultPath(): string {
  if (process.env.LLACER_VAULT) return process.env.LLACER_VAULT;
  const reg = readRegistry();
  return reg.vaults.find((b) => b.id === reg.default_vault)?.path ?? DEFAULT_VAULT;
}

const DEFAULT_CONFIG: VaultConfig = {
  version: 1,
  default_location_role: "home",
  unlock_ttl_minutes: 15,
  idle_threshold_seconds: 600,
};

const GEN_START = "<!-- llacer:generated -->";
const GEN_END = "<!-- /llacer:generated -->";

export interface EntryInput {
  title: string;
  body?: string;
  occurred?: string;
  occurred_precision?: Precision;
  end?: string;
  type?: string;
  /** The project (a projects topic) a work entry belongs to: one per entry. */
  project?: string;
  tags?: string[];
  topics?: string[];
  people?: string[];
  written_at?: PlaceRef;
  itinerary?: Stop[];
  events?: Omit<EntryEvent, "id">[] | EntryEvent[];
  /** The entry picked apart into what happened when (replaces the list; [] once done with nothing to show). */
  moments?: EntryMoment[];
  sources?: Source[];
  importance?: number;
  mood?: number;
  energy?: number;
  author?: "me" | "agent";
  confidence?: "high" | "medium" | "low";
  /** 0-100, for what research writes; `confidence` follows it unless given. */
  confidence_pct?: number;
  review?: "pending" | "approved";
  review_question?: string;
  review_held?: true;
  research_run?: string;
  /** Each becomes a To Do task linked to the entry (kept encrypted on private entries). */
  follow_ups?: string[];
  /** llacer's questions or suggestions about the entry, one line each; [] clears them. */
  flags?: string[];
  /** What was eaten or drunk: foods from the food library (see Foods). */
  intake?: IntakeInput[];
  /** Exercise; calories come from METs when not given. */
  activity?: ActivityInput[];
  /** A weigh-in ("182.4 lb", {value, unit}); null clears it. */
  weight?: WeightInput | null;
  /** Photos of the meal: an upload's id (p_…), an inbox/ photo or a kept media/ one. Kept in media/; public only. */
  photos?: PhotoInput[];
}

export interface PhotoInput {
  photo: string;
  meal?: Meal;
  caption?: string;
}

export interface WriteResult {
  id: string;
  path: string;
  tags_created: string[];
  warnings: string[];
  tag_warnings: TagWarning[];
  todos_created?: string[];
  /** After logging food, exercise or weight: the day's totals so far, one line per day. */
  day_so_far?: string;
}

export interface TimelineQuery {
  from?: string;
  to?: string;
  people?: string[];
  tags?: string[];
  kinds?: string[];
  place?: string;
  city?: string;
  state?: string;
  country?: string;
  near?: { lat: number; lon: number; km: number };
  topic?: string;
  limit?: number;
  offset?: number;
  order?: "asc" | "desc";
}

export interface TimelineItem {
  item: "entry" | "event";
  id: string;
  date: string;
  start: string;
  end: string;
  precision?: string;
  title: string;
  entry_id?: string; // absent for dates kept on a contact record
  topic?: string; // the contact record a date comes from
  entry_title?: string;
  private?: boolean;
  kind?: string;
  tags?: string[];
  people?: string[];
  place?: string;
  said_by?: string;
  estimated?: boolean;
  /** Which vault it's from (when several vaults are read together). */
  vault?: string;
}

/** A contact card from before contact records (one encrypted file per address-book contact). Read only to migrate. */
export interface LegacyContactCard {
  meta: { id: string; kind: "contact"; key: string; contact_ref: string; topic?: string; title: string; updated: string; sources?: { type: string; ref: string; title?: string }[] };
  body: string;
  path: string;
}

/** Where legacy contact cards were kept. */
export const LEGACY_CONTACTS_DIR = "private/contacts";
/** Sidecar changes made while locked, encrypted, waiting for the next unlock. */
/** The folder inside a vault where llacer keeps its own state: config, keys, tags, trash, history… */
export const STATE_DIR = ".llacer";

/** A vault's config file (STATE_DIR/config.json), after moving the state folder of a vault from before the rename (migrateStateDir). */
export function vaultConfigPath(root: string): string {
  migrateStateDir(root);
  return path.join(root, STATE_DIR, "config.json");
}

/** Whether `root` is an llacer vault. */
export const isVault = (root: string) => existsSync(vaultConfigPath(root));

/**
 * Vaults were once called "brains", and kept their state in .brain/: such a folder becomes
 * STATE_DIR the first time llacer looks at the vault. A sync client or editor holding a file in
 * it can block the rename for a moment (Windows), so it's tried for a few seconds.
 */
export function migrateStateDir(root: string): void {
  const legacy = path.join(root, ".brain"), now = path.join(root, STATE_DIR);
  if (!existsSync(legacy) || existsSync(now)) return;
  for (let i = 0; ; i++) {
    try {
      renameSync(legacy, now);
      return;
    } catch (err: any) {
      if (existsSync(now)) return; // another llacer process moved it first
      if (i >= 20 || !["EPERM", "EBUSY", "EACCES"].includes(err.code)) {
        throw new Error(`Couldn't rename ${legacy} to ${now} (${err.code}). Close whatever is using a file in it (an older llacer, a sync client, an editor) and try again.`);
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
    }
  }
}

export const PENDING_PRIVATE_DIR = ".llacer/pending-private";
/** Sidecars of contacts merged while locked into a contact that has its own, waiting for the next unlock. */
export const PENDING_MERGE_DIR = ".llacer/pending-merge";
const SIDECAR_EXT = ".private.md.age";

/** The encrypted sidecar next to a contact record: topics/people/jane-doe.md → topics/people/jane-doe.private.md.age. */
export function sidecarPath(topicPath: string): string {
  return topicPath.replace(/\.md$/, SIDECAR_EXT);
}

type TopicReferences = ReturnType<typeof briefReferences>;

export interface TopicMergeResult extends TopicReferences {
  dry_run: boolean;
  merged: string;
  into: string;
  title: string;
  aliases?: string[];
  conflicts: MergeConflict[];
  warnings: string[];
  /** Where the merged topic's file went. */
  trashed?: string;
  /** What happened to the merged contact's ID numbers and private notes. */
  private?: "merged" | "moved" | "pending" | "queued";
  /** A project's pages (topics/projects/<merged>/) and where each went in `into` (renamed when the name was taken). */
  pages?: { from: string; to: string; renamed: boolean }[];
  advice?: string;
}

export interface TopicDeleteResult extends TopicReferences {
  deleted: boolean;
  slug: string;
  trashed?: string;
  /** A project's pages (their slugs): they need force, which trashes them too. */
  pages?: string[];
  /** Where its pages and their history went in the trash. */
  pages_trashed?: string[];
  advice?: string;
}

export interface VaultOptions {
  /** Where the persisted search/metadata index lives (default: the cache folder, see cacheDir). */
  indexPath?: string;
  /** Where the web app's photo uploads wait (default: the app data folder's uploads/). */
  photoStage?: string;
}

export class LocalVault {
  readonly root: string;
  config: VaultConfig = { ...DEFAULT_CONFIG };
  tags = new TagRegistry();
  readonly session = new UnlockSession();
  readonly store: Store;
  readonly todos: Todos = new Todos(this);
  /** Earlier versions of edited entries and project pages. */
  readonly history = new History(this);
  readonly drafts = new Drafts(this);
  readonly templates = new Templates(this);
  /** A project's own pages (topics/projects/<slug>/). */
  readonly pages = new ProjectPages(this);
  /** The food library (foods/). */
  readonly foods: Foods = new Foods(this);
  /** Health goals (goals/). */
  readonly goals: Goals = new Goals(this);
  /** Health plans: meals, supplements, medications and workouts on a schedule, and their check-offs (plans/). */
  readonly plans: Plans = new Plans(this);
  /** Water drunk, by day (water/). */
  readonly water: Water = new Water(this);
  /** Food photos: the inbox, kept ones in media/, and (shared) the web app's uploads. */
  readonly photos: Photos;

  private privateEntries = new Map<string, Entry>(); // by id; only while unlocked
  private contactPrivate = new Map<string, ContactPrivate>(); // by topic slug; only while unlocked
  private legacyCards = new Map<string, LegacyContactCard>(); // by contact key; only while unlocked
  private partText = new Map<string, string>(); // a private part's ciphertext → its text; only while unlocked
  private tagsMtime = -1;

  constructor(root = defaultVaultPath(), opts: VaultOptions = {}) {
    this.root = path.resolve(root);
    migrateStateDir(this.root);
    this.photos = new Photos(this, new PhotoStage(opts.photoStage));
    this.store = new Store(this.root, opts.indexPath ?? defaultIndexPath(this.root), {
      entry: (rel, text) => this.parseEntry(rel, text),
      topic: (rel, text) => this.parseTopic(rel, text),
    });
    this.store.onParsed = (entries) => this.registerUsedTags(entries);
    this.session.onLock = () => {
      this.store.clearPrivate();
      this.privateEntries.clear();
      this.contactPrivate.clear();
      this.legacyCards.clear();
      this.partText.clear();
    };
  }

  // --- Paths & setup ---------------------------------------------------------
  p(...parts: string[]): string {
    return path.join(this.root, ...parts);
  }
  get stateDir() { return this.p(STATE_DIR); }
  get configPath() { return vaultConfigPath(this.root); }
  get tagsPath() { return this.p(".llacer", "tags.yaml"); }
  get identityPath() { return this.p(".llacer", "identity.age"); }

  get initialized(): boolean {
    return existsSync(this.configPath);
  }

  async open(): Promise<this> {
    if (!this.initialized) {
      throw new Error(`No llacer vault at ${this.root}. Run "llacer init" first (or set LLACER_VAULT).`);
    }
    await this.reloadConfig();
    await this.loadTags();
    await this.store.load();
    await this.flushTags();
    return this;
  }

  /** Re-reads .llacer/config.json (it changed on disk). */
  async reloadConfig(): Promise<void> {
    this.config = { ...DEFAULT_CONFIG, ...JSON.parse(await readFile(this.configPath, "utf8")) };
  }

  close(): void {
    this.session.lock();
    this.store.close();
  }

  async saveConfig(): Promise<void> {
    await atomicWrite(this.configPath, JSON.stringify(this.config, null, 2) + "\n");
  }

  async saveTags(): Promise<void> {
    const header = "# llacer tag registry. Entries store tag slugs; the hierarchy lives here.\n" +
      "# slug: { name, parents: [..], aliases: [..], kind: category|event, start, end, topic }\n";
    const sorted = Object.fromEntries(Object.entries(this.tags.tags).sort(([a], [b]) => a.localeCompare(b)));
    await atomicWrite(this.tagsPath, header + YAML.stringify(sorted, { lineWidth: 0 }));
    this.tagsMtime = (await stat(this.tagsPath)).mtimeMs;
  }

  private async loadTags(): Promise<void> {
    try {
      const s = await stat(this.tagsPath);
      if (s.mtimeMs !== this.tagsMtime) {
        this.tags = new TagRegistry(YAML.parse(await readFile(this.tagsPath, "utf8")) ?? {});
        this.tagsMtime = s.mtimeMs;
      }
    } catch (err: any) {
      if (err.code !== "ENOENT") throw err;
    }
  }

  // --- Loading -----------------------------------------------------------------
  private tagsToSave = false;

  /** Tags typed by hand (e.g. in Obsidian) get registered automatically. */
  private registerUsedTags(entries: EntryRef[]): void {
    const unknown = uniq(entries.flatMap((e) => e.meta.tags)).filter((t) => !this.tags.has(t) && !this.tags.lookup(t));
    if (unknown.length) {
      this.tags.ensure(unknown);
      this.tagsToSave = true;
    }
  }

  private async flushTags(): Promise<void> {
    if (this.tagsToSave && existsSync(this.stateDir)) {
      this.tagsToSave = false;
      await this.saveTags();
    }
  }

  /** Picks up files changed outside llacer (Obsidian, OneDrive, other sessions). */
  async refresh(): Promise<void> {
    if (this.store.tagsDirty || !this.store.watching) {
      this.store.tagsDirty = false;
      await this.loadTags();
    }
    await this.store.refresh();
    await this.flushTags();
  }

  private parseEntry(rel: string, text: string): Entry {
    const { meta, body } = parseDoc<EntryMeta>(text);
    if (!meta.id) throw new Error("missing id");
    return { meta: this.coerceEntryMeta(meta), body: stripGenerated(body), path: rel };
  }

  private coerceEntryMeta(meta: EntryMeta): EntryMeta {
    // YAML may turn "1932" into a number; dates are always text in llacer.
    for (const k of ["created", "occurred", "updated", "end"] as const) {
      if (meta[k] != null) meta[k] = String(meta[k]);
    }
    meta.tags = (meta.tags ?? []).map(String);
    meta.topics = (meta.topics ?? []).map(String);
    for (const e of meta.events ?? []) {
      e.date = String(e.date);
      if (e.date_range) e.date_range = e.date_range.map(String) as [string, string];
    }
    return meta;
  }

  private parseTopic(rel: string, text: string): Topic {
    const { meta, body } = parseDoc<TopicMeta>(text);
    const slug = meta.slug ?? path.basename(rel, ".md");
    const type = meta.type ?? rel.split("/")[1];
    for (const r of meta.roles ?? []) {
      if (r.from != null) r.from = String(r.from);
      if (r.to != null) r.to = String(r.to);
    }
    return {
      meta: { ...meta, id: meta.id ?? `topic:${slug}`, kind: "topic", slug, type, title: meta.title ?? slug } as TopicMeta,
      body: stripGenerated(body),
      path: rel,
    };
  }

  // --- Accessors -----------------------------------------------------------
  /** Entry metadata (bodies are loaded on demand with loadEntry). */
  /** Changes whenever the vault's contents or lock state change (a union's merge cache key). */
  changeKey(): string {
    return `${this.store.topics.size}:${this.store.entries.size}:${this.session.unlocked}:${this.privateEntries.size}`;
  }

  allEntries(includePrivate = true): EntryRef[] {
    const list: EntryRef[] = [...this.store.entries.values()].map((c) => c.item);
    if (includePrivate && this.session.unlocked) list.push(...this.privateEntries.values());
    return list;
  }

  allTopics(): Topic[] {
    return [...this.store.topics.values()].map((c) => c.item);
  }

  topicMap(): Map<string, Topic> {
    return new Map(this.allTopics().map((t) => [t.meta.slug, t]));
  }

  getTopic(slug: string): Topic | undefined {
    const rel = this.store.topicBySlug.get(slug);
    return rel ? this.store.topics.get(rel)?.item : undefined;
  }

  getEntry(id: string): EntryRef | undefined {
    const rel = this.store.entryById.get(id);
    if (rel) return this.store.entries.get(rel)?.item;
    return this.session.unlocked ? this.privateEntries.get(id) : undefined;
  }

  /** Full entry including its body (read from the markdown file). */
  async loadEntry(id: string): Promise<Entry> {
    const ref = this.getEntry(id);
    if (!ref) {
      throw new Error(this.session.unlocked ? `Entry ${id} not found.` : `Entry ${id} not found. If it is a private entry, unlock first (request_unlock).`);
    }
    if (ref.body !== undefined) return ref as Entry;
    const doc = this.parseEntry(ref.path, await readFile(this.p(ref.path), "utf8"));
    return { meta: ref.meta, body: doc.body, path: ref.path };
  }

  // --- Entries ---------------------------------------------------------------
  async createEntry(input: EntryInput, opts: { private?: boolean } = {}): Promise<WriteResult> {
    await this.refresh();
    if (!input.title?.trim()) throw new Error("title is required");
    const now = localIso();
    const id = ulid();
    const occurred = input.occurred ? normalizeDate(input.occurred) : now;
    const warnings: string[] = [];
    const tagRes = this.tags.ensure(input.tags ?? []);
    const split = this.splitPeopleTags(tagRes.slugs, tagRes.created, warnings);

    const meta: EntryMeta = {
      id,
      kind: "journal",
      private: opts.private || undefined,
      created: now,
      occurred,
      occurred_precision: input.occurred_precision,
      end: input.end ? normalizeDate(input.end) : undefined,
      updated: now,
      title: input.title.trim(),
      type: input.type,
      project: input.project || undefined,
      tags: split.tags,
      topics: [],
      people: split.people.length ? uniq([...(input.people ?? []), ...split.people]) : input.people,
      written_at: input.written_at,
      itinerary: input.itinerary,
      events: undefined,
      sources: input.sources,
      importance: input.importance,
      mood: input.mood,
      energy: input.energy,
      author: input.author ?? "me",
      confidence: input.confidence ?? (validPct(input.confidence_pct) !== undefined ? bandOf(input.confidence_pct!) : undefined),
      confidence_pct: validPct(input.confidence_pct),
      review: input.review,
      review_question: input.review === "pending" ? input.review_question?.trim() || undefined : undefined,
      review_held: input.review === "pending" ? input.review_held : undefined,
      research_run: input.research_run,
      follow_ups: opts.private ? input.follow_ups : undefined, // public: tracked as to-dos instead
      flags: cleanFlags(input.flags),
    };
    meta.events = this.normalizeEvents(input.events ?? [], []);
    if (input.moments) meta.moments = normalizeMoments(input.moments);
    await this.applyHealth(meta, input);
    this.resolvePlaceRefs(meta, warnings);
    const body = opts.private ? unwrapParts((input.body ?? "").trim()) : await this.sealParts(meta, (input.body ?? "").trim(), warnings);
    meta.topics = this.linkedTopics(meta, body, input.topics ?? [], warnings);
    if (meta.occurred_precision && !PRECISIONS.includes(meta.occurred_precision)) {
      throw new Error(`occurred_precision must be one of ${PRECISIONS.join(", ")}`);
    }

    if (tagRes.created.length || split.people.length) await this.saveTags();
    const rel = opts.private ? await this.writePrivate(meta, body) : await this.writeEntry(meta, body);
    const todos = await this.followUpTodos(meta, input.follow_ups ?? []);
    return { id, path: rel, tags_created: tagRes.created, warnings, tag_warnings: tagRes.warnings, todos_created: todos.length ? todos : undefined, day_so_far: await this.healthLine(meta, input) };
  }

  /** Checks and fills in an entry's intake, activity and weight (only the fields `input` has). */
  private async applyHealth(meta: EntryMeta, input: Partial<EntryInput> & { add_intake?: IntakeInput[]; add_activity?: ActivityInput[]; add_photos?: PhotoInput[] }): Promise<void> {
    if (input.intake !== undefined || input.add_intake?.length) {
      const items = [...(input.intake ?? meta.intake ?? []), ...(input.add_intake ?? [])];
      meta.intake = items.length ? await normalizeIntake(this.foods, items) : undefined;
    }
    if (input.weight !== undefined) meta.weight = input.weight === null ? undefined : normalizeWeight(input.weight, healthUnits() === "metric" ? "kg" : "lb");
    if (input.activity !== undefined || input.add_activity?.length) {
      const items = [...(input.activity ?? meta.activity ?? []), ...(input.add_activity ?? [])];
      meta.activity = items.length ? normalizeActivity(this, items, meta.occurred, meta.weight?.kg) : undefined;
    }
    // Last, so a photo is only kept once everything else checked out.
    if (input.photos !== undefined || input.add_photos?.length) {
      const adding = [...(input.photos ?? []), ...(input.add_photos ?? [])];
      if (meta.private && adding.length) throw new Error("Photos are kept public (in media/), so a private entry can't have them. Log the meal on a public entry, or leave the photo out.");
      const kept: EntryPhoto[] = input.photos !== undefined ? [] : [...(meta.photos ?? [])];
      for (const p of adding) {
        if (!p?.photo) throw new Error("Each photo needs `photo`: an upload's id (p_…), or a path under inbox/ or media/.");
        const date = dayOf(meta.occurred);
        const rel = await this.photos.keep(p.photo, { date, name: p.meal ?? (slugify(meta.title, 30) || "meal") });
        if (!kept.some((k) => k.path === rel)) kept.push({ path: rel, meal: p.meal, caption: p.caption?.trim() || undefined });
      }
      meta.photos = kept.length ? kept : undefined;
    }
  }

  /** The "day so far" line for the days an entry logs, when it logs anything. */
  private async healthLine(meta: EntryMeta, input: Partial<EntryInput> & { add_intake?: unknown[]; add_activity?: unknown[] }): Promise<string | undefined> {
    if (input.intake === undefined && input.activity === undefined && input.weight === undefined && !input.add_intake?.length && !input.add_activity?.length) return undefined;
    const days = uniq([
      ...(meta.intake ?? []).map((i) => dayOf(i.at ?? meta.occurred)),
      ...(meta.activity ?? []).map((a) => dayOf(a.at ?? meta.occurred)),
      ...(meta.weight ? [dayOf(meta.weight.at ?? meta.occurred)] : []),
    ]).sort();
    if (!days.length) return undefined;
    try {
      return (await Promise.all(days.map(async (d) => (await daySoFar(this, d, healthUnits())).line))).join("\n");
    } catch {
      return undefined; // the totals are a courtesy; the entry is saved
    }
  }

  /** Points an entry's intake at another food (after a merge). */
  async repointIntake(id: string, from: string, to: string): Promise<void> {
    const entry = await this.loadEntry(id);
    let changed = false;
    entry.meta.intake = (entry.meta.intake ?? []).map((i) => {
      if (parseFoodRef(i.food).slug !== from) return i;
      changed = true;
      return { ...i, food: to };
    });
    if (changed) await this.saveEntry(entry);
  }

  /**
   * Follow-ups are To Do tasks linked to their entry. A private entry keeps the text
   * in its encrypted `follow_ups` and gets one generic to-do, since to-dos are plain text.
   */
  private async followUpTodos(m: EntryMeta, items: string[]): Promise<string[]> {
    items = items.map((x) => x.trim()).filter(Boolean);
    if (!items.length) return [];
    const base = { todo_type: "task" as const, author: m.author ?? "me", origin: m.research_run ? "research" : "journal", research_run: m.research_run, about_entries: [m.id] };
    if (m.private) {
      const t = await this.todos.add({ ...base, title: `Follow up on private entry from ${m.occurred.slice(0, 10)}`, details: "The follow-ups are in the encrypted entry's `follow_ups` (read_entry, after unlock)." });
      return [t.id];
    }
    const ids: string[] = [];
    for (const title of items) ids.push((await this.todos.add({ ...base, todo_type: isGapFollowUp(title) ? "gap" : "task", title })).id);
    return ids;
  }

  /** Moves a public entry's old `follow_ups` field into the To Do list. */
  async migrateFollowUps(id: string): Promise<string[]> {
    const entry = await this.loadEntry(id);
    const items = entry.meta.follow_ups ?? [];
    if (entry.meta.private || !items.length) return [];
    const ids = await this.followUpTodos(entry.meta, items); // to-dos first, so a crash loses nothing
    entry.meta.follow_ups = undefined;
    await this.saveEntry(entry);
    return ids;
  }

  /**
   * People belong in `people`, not tags. A tag that names a person topic is moved to
   * `people` (and dropped from the registry if this call just auto-created it).
   */
  private splitPeopleTags(slugs: string[], created: string[], warnings: string[]): { tags: string[]; people: string[] } {
    const people: string[] = [];
    const tags: string[] = [];
    for (const slug of slugs) {
      const person = this.getTopic(slug)?.meta.type === "people" ? slug : this.findTopic(this.tags.tags[slug]?.name ?? slug, "people").matches.find((m) => m.score === 1 && !m.via)?.slug;
      if (person) {
        people.push(person);
        if (created.includes(slug)) this.tags.remove(slug);
        warnings.push(`"${slug}" is a person, so it was added to people instead of tags.`);
      } else tags.push(slug);
    }
    return { tags, people };
  }

  private normalizeEvents(events: (Partial<EntryEvent>)[], existing: EntryEvent[]): EntryEvent[] {
    let n = existing.reduce((max, e) => Math.max(max, Number(e.id.slice(1)) || 0), 0);
    const out = [...existing];
    for (const raw of events) {
      if (!raw.date || !raw.summary) throw new Error("Each event needs at least date and summary.");
      if (raw.precision && !PRECISIONS.includes(raw.precision)) {
        throw new Error(`Event precision must be one of ${PRECISIONS.join(", ")}`);
      }
      const ev: EntryEvent = {
        ...raw,
        id: raw.id && !out.some((e) => e.id === raw.id) ? raw.id : `e${++n}`,
        date: normalizeDate(String(raw.date)),
        summary: raw.summary,
      };
      if (raw.date_range) ev.date_range = [normalizeDate(String(raw.date_range[0])), normalizeDate(String(raw.date_range[1]))];
      out.push(ev);
    }
    return out;
  }

  /** Fills `place` for refs given only as a role/alias ("home"), at the entry's date. */
  private resolvePlaceRefs(meta: EntryMeta, warnings: string[]): void {
    const refs: PlaceRef[] = [...(meta.written_at ? [meta.written_at] : []), ...(meta.itinerary ?? [])];
    for (const ref of refs) {
      if (ref.place) {
        if (!this.getTopic(ref.place)) warnings.push(`Unknown place topic "${ref.place}". Create it with upsert_place.`);
        continue;
      }
      if (!ref.as) continue;
      const r = this.resolvePlace(ref.as, meta.occurred);
      if (r.place) ref.place = r.place.slug;
      else if (r.ambiguous) warnings.push(`"${ref.as}" is ambiguous at ${meta.occurred}: ${r.candidates.map((c) => c.slug).join(", ")}. Set place explicitly.`);
      else warnings.push(`Could not resolve place "${ref.as}". Create a place topic or give an address.`);
    }
    for (const ev of meta.events ?? []) {
      if (ev.place && !this.getTopic(ev.place)) {
        const r = this.resolvePlace(ev.place, ev.date);
        if (r.place) ev.place = r.place.slug;
        else warnings.push(`Event ${ev.id}: unknown place "${ev.place}".`);
      }
    }
  }

  /** Every topic an entry links to: explicit, wikilinks, its project, people, places, event refs. */
  private linkedTopics(meta: EntryMeta, body: string, explicit: string[], warnings: string[]): string[] {
    if (meta.project) {
      const t = this.getTopic(meta.project);
      if (t && t.meta.type !== "projects") throw new Error(`"${meta.project}" is a ${t.meta.type} topic, not a project.`);
    }
    const fromRefs = [
      meta.project,
      ...(meta.people ?? []),
      meta.written_at?.place,
      ...(meta.itinerary ?? []).map((s) => s.place),
      ...(meta.events ?? []).flatMap((e) => [...(e.people ?? []), e.place, e.source?.said_by]),
    ].filter((x): x is string => !!x);
    const all = uniq([...explicit, ...wikilinks(body), ...fromRefs]);
    const unknown = all.filter((s) => !this.getTopic(s));
    if (unknown.length) warnings.push(`Linked topics without a topic note yet: ${unknown.join(", ")}`);
    return all;
  }

  private entryRel(meta: EntryMeta, ext: string, dir: string, name: string): string {
    const day = startKey(meta.occurred);
    const base = `${dir}/${day.slice(0, 4)}/${day.slice(5, 7)}/${pathStamp(meta.occurred)}_${name}`;
    let rel = `${base}${ext}`;
    for (let i = 2; existsSync(this.p(rel)); i++) rel = `${base}-${i}${ext}`;
    return rel;
  }

  private async writeEntry(meta: EntryMeta, body: string, rel?: string): Promise<string> {
    rel ??= this.entryRel(meta, ".md", "journal", slugify(meta.title, 50));
    body = await this.sealParts(meta, body);
    const text = stringifyDoc(meta, withGenerated(body, renderGenerated(meta, this)));
    await atomicWrite(this.p(rel), text);
    const s = await stat(this.p(rel));
    this.store.putEntry({ meta, body, path: rel }, s.mtimeMs, s.size);
    await this.indexParts(meta);
    return rel;
  }

  private async writePrivate(meta: EntryMeta, body: string, rel?: string): Promise<string> {
    if (!this.config.recipient) throw new Error("Private tier is not set up. Run \"llacer init\" to create the keypair.");
    meta.private = true;
    body = unwrapParts(body);
    rel ??= this.entryRel(meta, ".md.age", "private", meta.id);
    const text = stringifyDoc(meta, withGenerated(body, renderGenerated(meta, this)));
    await atomicWrite(this.p(rel), await encryptText(text, this.config.recipient));
    if (this.session.unlocked) {
      const entry = { meta, body, path: rel };
      this.privateEntries.set(meta.id, entry);
      this.store.putPrivate(entry);
    }
    return rel;
  }

  private async saveEntry(entry: Entry): Promise<void> {
    entry.meta.updated = localIso();
    if (entry.meta.private) await this.writePrivate(entry.meta, entry.body, entry.path);
    else await this.writeEntry(entry.meta, entry.body, entry.path);
  }

  /**
   * Writes an entry whose start changed to the path its new start gives (journal|private/YYYY/MM/
   * <stamp>_<name>), then removes the old file: the locked private tier reads days from file names.
   * The new file is written first, so a failure leaves a duplicate, never a loss.
   */
  private async moveEntry(entry: Entry): Promise<void> {
    const old = entry.path;
    entry.meta.updated = localIso();
    entry.path = entry.meta.private ? await this.writePrivate(entry.meta, entry.body) : await this.writeEntry(entry.meta, entry.body);
    await unlink(this.p(old));
    if (!entry.meta.private) this.store.removePath(old);
  }

  /**
   * Rewrites an entry's text (and optionally its title). The text before the edit is kept in
   * .llacer/history/entries/<id>/ (encrypted for a private entry), once per burst of edits, so
   * autosave while typing keeps the version from before the burst. With `expected_rev` (from
   * entryRev), the edit is refused if the entry changed since the caller read it.
   */
  async editEntry(
    id: string,
    patch: { body?: string; title?: string; expected_rev?: string },
    opts: { keep?: "always"; mark_edited?: boolean } = {},
  ): Promise<{ id: string; path: string; rev: string; updated: string; edited?: string; topics: string[]; warnings: string[] }> {
    await this.refresh();
    const entry = await this.loadEntry(id);
    const m = entry.meta;
    if (patch.expected_rev && patch.expected_rev !== this.entryRev(entry)) {
      throw new ConflictError(`"${m.title}" was changed somewhere else (at ${m.updated}). Reload it before editing.`, this.entryRev(entry));
    }
    const warnings: string[] = [];
    // The text as the caller read it: with its private parts in place while unlocked.
    const shown = (await this.revealBody(entry)).body;
    if (patch.body !== undefined && patch.body.trim() !== shown.trim() && patch.body.trim() !== entry.body.trim()) {
      await this.history.keep(`entries/${id}`, stringifyDoc(m, entry.body), { encrypt: !!m.private, always: opts.keep === "always" });
      // Topics that came only from the old text's [[links]] go with it.
      const old = new Set(wikilinks(entry.body));
      const kept = m.topics.filter((t) => !old.has(t));
      entry.body = m.private ? patch.body.trim() : await this.sealParts(m, patch.body.trim(), warnings);
      if (opts.mark_edited !== false) m.edited = localIso();
      m.topics = this.linkedTopics(m, entry.body, kept, warnings);
    }
    if (patch.title !== undefined) {
      if (!patch.title.trim()) throw new Error("title can't be empty");
      m.title = patch.title.trim();
    }
    await this.saveEntry(entry);
    // The fingerprint of what's now on disk (as the next read will see it).
    return { id, path: entry.path, rev: this.entryRev(await this.loadEntry(id)), updated: m.updated, edited: m.edited, topics: m.topics, warnings };
  }

  /**
   * Records `- [ ]` items as turned into to-dos (captureEntry in work.ts): merges `keys` into a
   * public entry's `captured`. A metadata write: no history version, `edited` unchanged, and
   * nothing written when every key is already there.
   */
  async setCaptured(id: string, keys: string[]): Promise<string[]> {
    await this.refresh();
    const entry = await this.loadEntry(id);
    if (entry.meta.private) throw new Error("Private entries don't record captured items.");
    const had = (entry.meta.captured ?? []).map(String);
    const next = uniq([...had, ...keys.map(String).filter(Boolean)]);
    if (next.length === had.length) return had;
    entry.meta.captured = next;
    await this.saveEntry(entry);
    return next;
  }

  /** The entry's content fingerprint, for editEntry's `expected_rev`. */
  entryRev(entry: Entry): string {
    return revOf(entry.meta, entry.body);
  }

  // --- Inline private parts ------------------------------------------------------
  /**
   * Encrypts the `<private>…</private>` parts of a public entry's text into `meta.private_parts`
   * and leaves `<private id="p1"/>` in their place. Placeholders keep their part; a part whose
   * text didn't change keeps its ciphertext; parts no longer in the text are dropped.
   */
  private async sealParts(meta: EntryMeta, body: string, warnings: string[] = []): Promise<string> {
    const parts = parseParts(body);
    if (!parts.length && !meta.private_parts) return body;
    const old: Record<string, string> = meta.private_parts ?? {};
    const next: Record<string, string> = {};
    let n = Object.keys(old).reduce((max, id) => Math.max(max, Number(id.slice(1)) || 0), 0);
    const sealed = new Map<number, string>(); // a part's start → its id
    for (const p of parts) {
      if (p.text === undefined) {
        if (p.id && old[p.id] && !next[p.id]) next[p.id] = old[p.id];
        else warnings.push(`Unknown private part "${p.id ?? ""}" was dropped.`);
        continue;
      }
      const text = p.text.trim();
      if (!text) continue;
      const same = p.id && old[p.id] && !next[p.id] ? p.id : undefined;
      const id = same ?? `p${++n}`;
      if (same && this.partText.get(old[same]) === text) next[id] = old[same];
      else {
        if (!this.config.recipient) throw new Error("Private tier is not set up. Run \"llacer init\" to create the keypair.");
        next[id] = Buffer.from(await encryptText(text, this.config.recipient)).toString("base64");
        if (this.session.unlocked) this.partText.set(next[id], text);
      }
      sealed.set(p.start, id);
    }
    meta.private_parts = Object.keys(next).length ? next : undefined;
    return replaceParts(body, (p) => {
      const id = p.text === undefined ? (p.id && next[p.id] ? p.id : undefined) : sealed.get(p.start);
      return id ? placeholder(id) : "";
    });
  }

  /**
   * An entry's text as a reader sees it: while unlocked, its private parts in place
   * (`<private id="p1">…</private>`); while locked, placeholders, counted in `hidden`.
   */
  async revealBody(entry: Entry): Promise<{ body: string; hidden: number }> {
    const parts = entry.meta.private_parts;
    if (entry.meta.private || !parts || !Object.keys(parts).length) return { body: entry.body, hidden: 0 };
    if (!this.session.unlocked) return { body: entry.body, hidden: Object.keys(parts).length };
    const texts = new Map<string, string>();
    for (const [id, ct] of Object.entries(parts)) texts.set(id, await this.partPlain(ct as string));
    const body = replaceParts(entry.body, (p) => {
      const text = p.text === undefined && p.id ? texts.get(p.id) : undefined;
      return text === undefined ? entry.body.slice(p.start, p.end) : revealed(p.id!, text, isBlock(entry.body, p));
    });
    return { body, hidden: 0 };
  }

  private async partPlain(ciphertext: string): Promise<string> {
    let text = this.partText.get(ciphertext);
    if (text === undefined) {
      try {
        text = await decryptText(new Uint8Array(Buffer.from(ciphertext, "base64")), this.session.key());
      } catch (err: any) {
        console.error(`llacer: cannot decrypt a private part: ${err.message}`);
        text = "";
      }
      this.partText.set(ciphertext, text);
    }
    return text;
  }

  /** Private parts are searchable (in memory) while unlocked. */
  private async indexParts(meta: EntryMeta): Promise<void> {
    if (!this.session.unlocked || meta.private) return;
    const cts = Object.values(meta.private_parts ?? {}) as string[];
    if (!cts.length) return this.store.removePrivate(`parts:${meta.id}`);
    const texts: string[] = [];
    for (const ct of cts) texts.push(await this.partPlain(ct));
    this.store.putPrivateDoc(`parts:${meta.id}`, "parts", meta.title ?? "", texts.join("\n\n"));
  }

  /** Earlier versions of an entry's text, newest first. */
  async entryHistory(id: string): Promise<Version[]> {
    await this.refresh();
    const e = this.getEntry(id);
    if (!e) await this.loadEntry(id); // the usual "not found / unlock first" error
    return this.history.list(`entries/${id}`);
  }

  /** One earlier version of an entry (a private one needs unlock). */
  async entryVersion(id: string, file: string): Promise<{ meta: EntryMeta; body: string }> {
    await this.entryHistory(id);
    const { meta, body } = parseDoc<EntryMeta>(await this.history.read(`entries/${id}`, file));
    return { meta, body: stripGenerated(body) };
  }

  /**
   * Adds text under an "## Addendum <time>" heading, unique in the entry: `meta.appended` names it
   * (removeAddendum). The version before is always kept, so what came with it can be told apart.
   */
  async appendToEntry(id: string, text: string): Promise<Entry> {
    await this.refresh();
    const entry = await this.loadEntry(id);
    const warnings: string[] = [];
    let at = new Date();
    while (entry.body.includes(addendumHeading(localIso(at)))) at = new Date(at.getTime() + 1000);
    const now = localIso(at);
    await this.keepVersion(entry);
    entry.body = `${entry.body.trim()}\n\n${addendumHeading(now)}\n\n${text.trim()}`;
    entry.meta.appended = now;
    if (!entry.meta.private) entry.body = await this.sealParts(entry.meta, entry.body, warnings);
    entry.meta.topics = this.linkedTopics(entry.meta, entry.body, entry.meta.topics, warnings);
    await this.saveEntry(entry);
    return entry;
  }

  /** Keeps an entry as it is now in its history (encrypted for a private one). */
  private async keepVersion(entry: Entry): Promise<string> {
    const v = await this.history.keep(`entries/${entry.meta.id}`, stringifyDoc(structuredClone(entry.meta), entry.body), { encrypt: !!entry.meta.private, always: true });
    return v!.file;
  }

  /**
   * Takes one addendum back out ("Don't journal" on what the chat added): its text, and the
   * moments, events, food, exercise, photos and links that came with it, which are the ones the
   * version before the addendum didn't have (up to the next addendum, whose own stay). Everything
   * else in the entry stays. `undo` is the version to give restoreVersion.
   */
  async removeAddendum(id: string, at: string): Promise<{ entry: Entry; undo: string }> {
    await this.refresh();
    const entry = await this.loadEntry(id);
    const m = entry.meta;
    const blocks = addenda(entry.body);
    const i = blocks.findIndex((b) => b.at === at);
    if (i < 0) throw new Error("Addendum not found.");
    // The entry before this addendum, and with it but before the next one.
    const has = (body: string, stamp: string) => addenda(body).some((b) => b.at === stamp);
    let before: { meta: EntryMeta; body: string } | undefined, after: { meta: EntryMeta; body: string } = { meta: m, body: entry.body };
    const next = blocks[i + 1]?.at;
    for (const { file } of await this.entryHistory(id)) {
      const v = await this.entryVersion(id, file);
      if (!has(v.body, at)) { before = v; break; }
      if (next && !has(v.body, next) && has(after.body, next)) after = v;
    }
    const undo = await this.keepVersion(entry);
    entry.body = `${entry.body.slice(0, blocks[i].start).trimEnd()}\n\n${entry.body.slice(blocks[i].end).trimStart()}`.trim();
    const linked = new Set(wikilinks(entry.body));
    if (before) {
      const old = before.meta as Record<string, any>, now = after.meta as Record<string, any>, cur = m as Record<string, any>;
      const key = (x: unknown) => JSON.stringify(x);
      const came = (field: string) => {
        const had = new Set<string>((old[field] ?? []).map(key));
        return new Set<string>((now[field] ?? []).map(key).filter((k: string) => !had.has(k)));
      };
      for (const field of ["moments", "events", "intake", "activity", "photos", "itinerary", "people", "topics", "tags"]) {
        const gone = came(field);
        if (!gone.size || !Array.isArray(cur[field])) continue;
        const names = field === "people" || field === "topics";
        const left = cur[field].filter((x: unknown) => !gone.has(key(x)) || (names && linked.has(String(x))));
        // An entry not picked apart before goes back to that ("moments" there at all says it was).
        if (left.length || field === "topics" || field === "tags" || old[field]) cur[field] = left;
        else delete cur[field];
      }
      if (key(now.weight) !== key(old.weight) && key(m.weight) === key(now.weight)) {
        if (old.weight) m.weight = old.weight;
        else delete m.weight;
      }
    }
    const last = addenda(entry.body).at(-1)?.at;
    if (last) m.appended = last;
    else delete m.appended;
    m.topics = this.linkedTopics(m, entry.body, m.topics, []);
    await this.saveEntry(entry);
    return { entry: await this.loadEntry(id), undo };
  }

  /** Puts back a version from the entry's history (what it was meanwhile is kept there too). */
  async restoreVersion(id: string, file: string, expectedRev?: string): Promise<Entry> {
    await this.refresh();
    const entry = await this.loadEntry(id);
    if (expectedRev && expectedRev !== this.entryRev(entry)) throw new ConflictError(`"${entry.meta.title}" was changed since, so this can't be undone.`, this.entryRev(entry));
    const { meta, body } = await this.entryVersion(id, file);
    await this.keepVersion(entry);
    await this.saveEntry({ meta: { ...meta, occurred: entry.meta.occurred }, body, path: entry.path });
    return this.loadEntry(id);
  }

  /**
   * Metadata-only update (the body is append-only; use appendToEntry). A change to the start
   * (`occurred`) or end keeps the version before it in history, marks the entry edited and is
   * refused when the end would come before the start; `end: ""` clears the end. A new start moves
   * the file to its new date-stamped path. With `expected_rev`, refuses if the entry changed since.
   */
  async updateEntryMeta(id: string, patch: Partial<EntryInput> & { add_tags?: string[]; remove_tags?: string[]; add_intake?: IntakeInput[]; add_activity?: ActivityInput[]; expected_rev?: string }): Promise<WriteResult> {
    await this.refresh();
    const entry = await this.loadEntry(id);
    const m = entry.meta;
    if (patch.expected_rev && patch.expected_rev !== this.entryRev(entry)) {
      throw new ConflictError(`"${m.title}" was changed somewhere else (at ${m.updated}). Reload it before editing.`, this.entryRev(entry));
    }
    // The times first, checked before anything changes.
    const oldOccurred = m.occurred;
    const occurred = patch.occurred ? normalizeDate(patch.occurred) : m.occurred;
    const end = patch.end === undefined || patch.end === null ? m.end : patch.end === "" ? undefined : normalizeDate(patch.end);
    if ((patch.occurred || (patch.end !== undefined && patch.end !== null)) && end && endBeforeStart(occurred, end)) {
      throw new Error(`The end (${whenText(end)}) is before the start (${whenText(occurred)}).`);
    }
    const timesChanged = occurred !== m.occurred || end !== m.end;
    const before = timesChanged ? stringifyDoc(structuredClone(m), entry.body) : undefined;
    const warnings: string[] = [];
    let created: string[] = [];
    let tagWarnings: TagWarning[] = [];
    const simple = ["title", "type", "project", "occurred_precision", "importance", "mood", "energy", "confidence", "review", "people", "sources", "written_at", "itinerary"] as const;
    const oldProject = m.project;
    for (const k of simple) if (patch[k] !== undefined) (m as any)[k] = patch[k];
    if (patch.project !== undefined) {
      m.project = patch.project || undefined;
      // A move to another project takes the old one out of the entry's topics (unless the text links it).
      if (oldProject && oldProject !== m.project && !wikilinks(entry.body).includes(oldProject)) m.topics = m.topics.filter((t) => t !== oldProject);
    }
    if (patch.confidence_pct !== undefined) {
      m.confidence_pct = validPct(patch.confidence_pct);
      if (patch.confidence === undefined && m.confidence_pct !== undefined) m.confidence = bandOf(m.confidence_pct);
    }
    if (patch.review_question !== undefined) m.review_question = patch.review_question.trim() || undefined;
    if (m.review !== "pending") { // answered: nothing is asked any more
      delete m.review_question;
      delete m.review_held;
    }
    if (patch.flags !== undefined) m.flags = cleanFlags(patch.flags);
    if (timesChanged) {
      m.occurred = occurred;
      if (end) m.end = end;
      else delete m.end;
    }
    if (patch.tags || patch.add_tags || patch.remove_tags) {
      const res = this.tags.ensure([...(patch.tags ?? m.tags), ...(patch.add_tags ?? [])]);
      const remove = new Set((patch.remove_tags ?? []).map((t) => this.tags.lookup(t) ?? t));
      const split = this.splitPeopleTags(res.slugs.filter((t) => !remove.has(t)), res.created, warnings);
      m.tags = split.tags;
      if (split.people.length) m.people = uniq([...(m.people ?? []), ...split.people]);
      created = res.created.filter((t) => !split.people.includes(t));
      tagWarnings = res.warnings;
      if (created.length) await this.saveTags();
    }
    if (patch.events) m.events = this.normalizeEvents(patch.events, []);
    if (patch.moments) m.moments = normalizeMoments(patch.moments);
    await this.applyHealth(m, patch);
    this.resolvePlaceRefs(m, warnings);
    m.topics = this.linkedTopics(m, entry.body, uniq([...(patch.topics ?? []), ...m.topics]), warnings);
    if (m.private && patch.follow_ups !== undefined) m.follow_ups = patch.follow_ups;
    if (before !== undefined) {
      await this.history.keep(`entries/${id}`, before, { encrypt: !!m.private, always: true });
      m.edited = localIso();
    }
    if (pathStamp(m.occurred) !== pathStamp(oldOccurred)) await this.moveEntry(entry);
    else await this.saveEntry(entry);
    const todos = await this.followUpTodos(m, patch.follow_ups ?? []);
    return { id, path: entry.path, tags_created: created, warnings, tag_warnings: tagWarnings, todos_created: todos.length ? todos : undefined, day_so_far: await this.healthLine(m, patch) };
  }

  async addEvent(entryId: string, event: Omit<EntryEvent, "id">): Promise<EntryEvent> {
    await this.refresh();
    const entry = await this.loadEntry(entryId);
    const before = entry.meta.events ?? [];
    entry.meta.events = this.normalizeEvents([event], before);
    const added = entry.meta.events[entry.meta.events.length - 1];
    const warnings: string[] = [];
    this.resolvePlaceRefs(entry.meta, warnings);
    entry.meta.topics = this.linkedTopics(entry.meta, entry.body, entry.meta.topics, warnings);
    await this.saveEntry(entry);
    return added;
  }

  async updateEvent(eventId: string, patch: Partial<EntryEvent>): Promise<EntryEvent> {
    const [entryId, eid] = eventId.split("#");
    await this.refresh();
    const entry = await this.loadEntry(entryId);
    const ev = (entry.meta.events ?? []).find((e) => e.id === eid);
    if (!ev) throw new Error(`Event ${eventId} not found.`);
    Object.assign(ev, { ...patch, id: ev.id });
    if (patch.date) ev.date = normalizeDate(String(patch.date));
    if (patch.date_range) ev.date_range = [normalizeDate(String(patch.date_range[0])), normalizeDate(String(patch.date_range[1]))];
    const warnings: string[] = [];
    this.resolvePlaceRefs(entry.meta, warnings);
    entry.meta.topics = this.linkedTopics(entry.meta, entry.body, entry.meta.topics, warnings);
    await this.saveEntry(entry);
    return ev;
  }

  /**
   * Moves an entry to .llacer/trash (restoreEntry brings it back), e.g. a rejected research draft.
   * A private entry goes without an unlock: it's moved as it is, still encrypted, and nothing of it is read.
   */
  async trashEntry(id: string): Promise<string> {
    await this.refresh();
    const ref = this.getEntry(id);
    const rel = ref?.path ?? (await this.listPrivateStubs()).find((x) => x.id === id)?.path;
    if (!rel) await this.loadEntry(id); // the usual "not found / unlock first" error
    const from = rel!;
    const ext = from.endsWith(".md.age") ? ".md.age" : ".md";
    const base = this.p(".llacer", "trash", path.basename(from, ext));
    let dest = `${base}${ext}`;
    for (let i = 2; existsSync(dest); i++) dest = `${base}-${i}${ext}`;
    await mkdir(path.dirname(dest), { recursive: true });
    await rename(this.p(from), dest);
    if (ext === ".md.age") {
      this.store.removePrivate(id);
      this.privateEntries.delete(id);
    } else {
      this.store.removePath(from);
      this.store.removePrivate(`parts:${id}`);
    }
    return toPosix(path.relative(this.root, dest));
  }

  /** Brings an entry back from .llacer/trash (a private one stays encrypted, and shows once unlocked). */
  async restoreEntry(id: string): Promise<string> {
    await this.refresh();
    if (this.getEntry(id) || (await this.listPrivateStubs()).some((x) => x.id === id)) throw new Error("The entry is already in the journal.");
    const dir = this.p(".llacer", "trash");
    for (const name of existsSync(dir) ? readdirSync(dir) : []) {
      const stamp = /^(\d{4})-(\d{2})-/.exec(name);
      if (!stamp) continue;
      const file = path.join(dir, name);
      const place = async (top: string, base: string, ext: string) => {
        const at = `${top}/${stamp[1]}/${stamp[2]}/${base}`;
        let rel = `${at}${ext}`;
        for (let i = 2; existsSync(this.p(rel)); i++) rel = `${at}-${i}${ext}`;
        await mkdir(path.dirname(this.p(rel)), { recursive: true });
        await rename(file, this.p(rel));
        return rel;
      };
      if (name.endsWith(".md.age")) {
        const [at, named] = path.basename(name, ".md.age").split("_");
        if (named?.split("-")[0] !== id) continue; // "-2": a second of that name in the trash
        const rel = await place("private", `${at}_${id}`, ".md.age");
        if (this.session.unlocked) {
          const { meta, body } = this.parseEntry(rel, await decryptText(new Uint8Array(await readFile(this.p(rel))), this.session.key()));
          const entry = { meta: { ...meta, private: true as const }, body, path: rel };
          this.privateEntries.set(id, entry);
          this.store.putPrivate(entry);
        }
        return rel;
      }
      if (!name.endsWith(".md")) continue;
      const text = await readFile(file, "utf8");
      if (!text.includes(id)) continue;
      const { meta, body } = this.parseEntry(name, text);
      if (meta.id !== id) continue;
      const rel = await place("journal", path.basename(name, ".md"), ".md");
      const s = await stat(this.p(rel));
      this.store.putEntry({ meta, body, path: rel }, s.mtimeMs, s.size);
      await this.indexParts(meta);
      return rel;
    }
    throw new Error("Entry not found in the trash.");
  }

  listEntries(q: {
    from?: string; to?: string; tags?: string[]; topic?: string; type?: string; review?: string;
    author?: string; research_run?: string; limit?: number; offset?: number; include_private?: boolean;
  } = {}): EntryMeta[] {
    const tagSet = this.expandTags(q.tags);
    const range = this.queryRange(q.from, q.to);
    const list = this.allEntries(q.include_private !== false)
      .filter((e) => overlaps(entryInterval(e.meta), range))
      .filter((e) => !tagSet || e.meta.tags.some((t) => tagSet.has(t)))
      .filter((e) => !q.topic || e.meta.topics.includes(q.topic))
      .filter((e) => !q.type || e.meta.type === q.type)
      .filter((e) => !q.review || (e.meta.review ?? "approved") === q.review)
      .filter((e) => !q.author || (e.meta.author ?? "me") === q.author)
      .filter((e) => !q.research_run || e.meta.research_run === q.research_run)
      .sort((a, b) => startKey(b.meta.occurred).localeCompare(startKey(a.meta.occurred)));
    const offset = q.offset ?? 0;
    return list.slice(offset, offset + (q.limit ?? 50)).map((e) => ({ ...publicMeta(e.meta), path: e.path }));
  }

  expandTags(tags?: string[]): Set<string> | null {
    if (!tags?.length) return null;
    return new Set(tags.flatMap((t) => this.tags.descendants(t)));
  }

  private queryRange(from?: string, to?: string) {
    return {
      start: from ? startKey(normalizeDate(from)) : "0000-01-01T00:00:00",
      end: to ? interval(normalizeDate(to)).end : "9999-12-31T23:59:59",
    };
  }

  findBySource(ref: string): { id: string; title: string; path: string; occurred: string }[] {
    return this.allEntries()
      .filter((e) => (e.meta.sources ?? []).some((s) => s.ref === ref))
      .map((e) => ({ id: e.meta.id, title: e.meta.title, path: e.path, occurred: e.meta.occurred }));
  }

  // --- Timeline --------------------------------------------------------------
  timeline(q: TimelineQuery = {}): TimelineItem[] {
    const range = this.queryRange(q.from, q.to);
    const tagSet = this.expandTags(q.tags);
    const topics = this.topicMap();
    const placeMatches = (slug?: string): boolean => {
      if (!q.place && !q.city && !q.state && !q.country && !q.near) return true;
      if (!slug) return false;
      if (q.place && slug !== q.place) return false;
      const t = topics.get(slug);
      const a = t?.meta.address ?? {};
      if (q.city && normName(a.city ?? "") !== normName(q.city)) return false;
      if (q.state && normName(a.state ?? "") !== normName(q.state)) return false;
      if (q.country && normName(a.country ?? "") !== normName(q.country)) return false;
      if (q.near) {
        if (!t?.meta.coords) return false;
        if (distanceKm(t.meta.coords, q.near) > q.near.km) return false;
      }
      return true;
    };
    const people = q.people?.length ? new Set(q.people) : null;
    const kinds = q.kinds?.length ? new Set(q.kinds) : null;

    const items: TimelineItem[] = [];
    for (const e of this.allEntries()) {
      const m = e.meta;
      if (tagSet && !m.tags.some((t) => tagSet.has(t))) continue;
      const entryPlaces = [m.written_at?.place, ...(m.itinerary ?? []).map((s) => s.place)];
      const iv = entryInterval(m);
      if (
        overlaps(iv, range) &&
        (!kinds || (m.type && kinds.has(m.type))) &&
        (!people || [...(m.people ?? []), ...m.topics].some((p) => people.has(p))) &&
        (!q.topic || m.topics.includes(q.topic)) &&
        entryPlaces.some((pl) => placeMatches(pl))
      ) {
        items.push({
          item: "entry", id: m.id, date: m.occurred, ...iv, precision: m.occurred_precision,
          title: m.title, entry_id: m.id, private: m.private, kind: m.type, tags: m.tags,
          people: m.people, place: m.written_at?.place,
        });
      }
      for (const ev of m.events ?? []) {
        const evIv = interval(ev.date, ev.precision, ev.date_range);
        const about = [...(ev.people ?? []), ev.place].filter(Boolean) as string[];
        if (!overlaps(evIv, range)) continue;
        if (kinds && !(ev.kind && kinds.has(ev.kind))) continue;
        if (people && !(ev.people ?? []).some((p) => people.has(p))) continue;
        if (q.topic && !about.includes(q.topic)) continue;
        if (!placeMatches(ev.place)) continue;
        items.push({
          item: "event", id: `${m.id}#${ev.id}`, date: ev.date, ...evIv, precision: ev.precision,
          title: ev.summary, entry_id: m.id, entry_title: m.title, private: m.private, kind: ev.kind,
          tags: m.tags, people: ev.people, place: ev.place, said_by: ev.source?.said_by, estimated: ev.estimated,
        });
      }
    }
    // Dates kept on contact records (birthdays, anniversaries, deaths...) are on the timeline too.
    if (!tagSet && !q.place && !q.city && !q.state && !q.country && !q.near) {
      for (const d of this.contactDates()) {
        const iv = interval(d.date, "day");
        if (!overlaps(iv, range)) continue;
        if (kinds && !kinds.has(d.kind)) continue;
        if (people && !people.has(d.topic)) continue;
        if (q.topic && q.topic !== d.topic) continue;
        items.push({ item: "event", id: d.id, date: d.date, ...iv, precision: "day", title: d.title, topic: d.topic, kind: d.kind, people: [d.topic] });
      }
      // Goals: when each was set, reached or dropped.
      if (!people && !q.topic) {
        for (const d of this.goals.dates()) {
          const iv = interval(d.date, "day");
          if (!overlaps(iv, range)) continue;
          if (kinds && !kinds.has(d.kind)) continue;
          items.push({ item: "event", id: d.id, date: d.date, ...iv, precision: "day", title: d.title, kind: d.kind });
        }
      }
    }
    items.sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
    if (q.order === "desc") items.reverse();
    return page(items, q.offset, q.limit).items;
  }

  /** Timeline with a default cap so one query can't flood the conversation. */
  timelinePage(q: TimelineQuery = {}): Page<TimelineItem> {
    return page(this.timeline({ ...q, limit: undefined, offset: undefined }), q.offset ?? 0, q.limit ?? 200);
  }

  // --- Search ------------------------------------------------------------------
  search(query: string, q: { from?: string; to?: string; kind?: "journal" | "topic" | "private" | "contact"; limit?: number } = {}) {
    const terms = query.match(/[\p{L}\p{N}]+/gu) ?? [];
    if (!terms.length) return [];
    const match = terms.map((t) => `"${t}"*`).join(" ");
    const rows = this.store.search(match, this.session.unlocked);
    const range = q.from || q.to ? this.queryRange(q.from, q.to) : null;
    const topicsById = new Map(this.allTopics().map((t) => [t.meta.id, t]));
    const out = [];
    const seen = new Set<string>(); // entries already in the results
    for (const r of rows) {
      // A match in a public entry's private parts is a match in that entry.
      const kind = r.kind === "parts" ? "journal" : r.kind;
      if (q.kind && kind !== q.kind) continue;
      if (r.kind === "contact") {
        if (range) continue;
        // A match in a contact's private notes or ID numbers: point at the contact record.
        const slug = r.id.replace(/^contact:/, "");
        out.push({ kind: "contact", id: r.id, slug, type: this.getTopic(slug)?.meta.type, title: r.title, snippet: r.snippet });
      } else if (r.kind === "topic") {
        if (range) continue;
        const t = topicsById.get(r.id);
        out.push({ kind: "topic", id: r.id, slug: t?.meta.slug, type: t?.meta.type, title: r.title, snippet: r.snippet });
      } else {
        const id = r.id.replace(/^parts:/, "");
        if (seen.has(id)) continue;
        seen.add(id);
        const e = this.getEntry(id);
        if (!e) continue;
        if (range && !overlaps(entryInterval(e.meta), range)) continue;
        out.push({ kind, id, title: r.title, occurred: e.meta.occurred, tags: e.meta.tags, path: e.path, snippet: r.snippet });
      }
      if (out.length >= (q.limit ?? 20)) break;
    }
    return out;
  }

  // --- Topics ----------------------------------------------------------------
  findTopic(name: string, type?: string, atDate?: string) {
    const n = normName(name);
    const scored = this.allTopics()
      .filter((t) => !type || t.meta.type === type)
      .map((t) => {
        const names = [t.meta.slug, t.meta.title, ...(t.meta.aliases ?? [])];
        let score = Math.max(...names.map((x) => (normName(x) === n ? 1 : similarity(name, x))));
        let via: string | undefined;
        for (const r of t.meta.roles ?? []) {
          if ([r.name, ...(r.aliases ?? [])].some((x) => normName(x) === n)) {
            score = Math.max(score, 0.95);
            via = `role "${r.name}" ${r.from ?? "…"} → ${r.to ?? "now"}`;
          }
        }
        return { slug: t.meta.slug, type: t.meta.type, title: t.meta.title, aliases: t.meta.aliases, score: Math.round(score * 100) / 100, via };
      })
      .filter((x) => x.score >= 0.6)
      .sort((a, b) => b.score - a.score);
    const role = atDate ? resolveRole(this.allTopics().filter((t) => !type || t.meta.type === type), name, atDate) : undefined;
    return { matches: scored.slice(0, 10), role_at_date: role };
  }

  async upsertTopic(input: {
    type: string; slug?: string; title: string; summary?: string; aliases?: string[]; tags?: string[];
    fields?: Record<string, any>; append_summary?: boolean;
    /** Tags to take off (`tags` only ever adds). */
    remove_tags?: string[];
    /** Relations to add, or to update when one with the same kind, with, label and from exists. */
    add_relations?: Relation[];
    /** Relations to take off: each removes every relation matching all the keys it gives. */
    remove_relations?: Partial<Relation>[];
    /** ID numbers and private notes, kept in the topic's encrypted sidecar (any topic type). */
    private?: Omit<ContactPrivatePatch, "topic" | "google_note" | "google_note_label">;
  }): Promise<{ slug: string; path: string; created: boolean; private?: "sidecar" | "pending"; warnings: string[] }> {
    await this.refresh();
    const type = slugify(input.type);
    const slug = safeSlug(input.slug ? slugify(input.slug, 80) : slugify(input.title, 80));
    const existing = this.getTopic(slug);
    const warnings: string[] = [];
    if (existing && existing.meta.type !== type) {
      throw new Error(`Topic slug "${slug}" already exists as a ${existing.meta.type} topic. Slugs are unique across all topic types; to change its type, use retype_topic.`);
    }
    if (!existing) {
      const similar = this.findTopic(input.title, type).matches.filter((m) => m.score >= 0.8);
      if (similar.length) warnings.push(`Similar existing topics: ${similar.map((s) => s.slug).join(", ")}`);
    }
    const now = localIso();
    const tagRes = this.tags.ensure(input.tags ?? []);
    if (tagRes.created.length) await this.saveTags();
    const reserved = new Set(["id", "kind", "type", "slug", "created", "updated"]);
    for (const k of ["ids", "private_notes", "notes"]) {
      if (input.fields?.[k] !== undefined) throw new Error(`"${k}" would be public. Put ID numbers and private notes in \`private\` (encrypted).`);
    }
    const fields = Object.fromEntries(Object.entries(input.fields ?? {}).filter(([k]) => !reserved.has(k)));
    // `summary` is the one line the folder's _index.md shows (docs/brain-vault-spec.md §4.2).
    if (typeof fields.summary === "string") fields.summary = oneLine(fields.summary) || undefined;
    const meta: TopicMeta = {
      ...(existing?.meta ?? {}),
      ...fields,
      id: existing?.meta.id ?? ulid(),
      kind: "topic",
      type,
      slug,
      title: input.title,
      aliases: uniq([...(existing?.meta.aliases ?? []), ...(input.aliases ?? [])]),
      tags: uniq([...(existing?.meta.tags ?? []), ...tagRes.slugs]),
      created: existing?.meta.created ?? now,
      updated: now,
    } as TopicMeta;
    if (input.remove_tags?.length) {
      const drop = new Set(input.remove_tags.map((t) => this.tags.lookup(t) ?? slugify(t)));
      meta.tags = meta.tags!.filter((t) => !drop.has(t));
    }
    if (input.add_relations?.length || input.remove_relations?.length) {
      meta.relations = patchRelations((meta.relations ?? []) as Relation[], input.add_relations ?? [], input.remove_relations ?? []);
      if (!meta.relations.length) delete meta.relations;
    }
    if ("gender" in fields && !GENDERED_TYPES.includes(type)) {
      // Organizations, places, ideas... have no gender; one here usually means a misfiled record.
      delete (meta as any).gender;
      if (normalizeGender(fields.gender)) warnings.push(`A ${type} topic has no gender, so it wasn't stored. If "${slug}" is really a person, retype_topic it to people.`);
    } else if ("gender" in fields) {
      // Stored as "female" or "male"; null or "" clears it.
      const raw = fields.gender;
      const g = normalizeGender(raw);
      if (g) (meta as any).gender = g;
      else if (raw === null || raw === undefined || raw === "") delete (meta as any).gender;
      else throw new Error(`gender is "female" or "male" (got "${raw}"); pass null to clear it.`);
    }
    let body = existing?.body ?? "";
    if (input.summary !== undefined) {
      body = input.append_summary && body ? `${body.trim()}\n\n${input.summary.trim()}` : input.summary;
    }
    const rel = existing?.path ?? `topics/${type}/${slug}.md`;
    await this.writeTopic({ meta, body, path: rel });
    if (!existing) {
      // A new topic reusing a merged-away slug stops redirecting it.
      const redirects = await this.topicRedirects();
      if (redirects[slug]) {
        delete redirects[slug];
        await this.saveRedirects(redirects);
      }
    }
    let privateWrite: "sidecar" | "pending" | undefined;
    if (input.private) privateWrite = (await this.updateContactPrivate({ ...input.private, topic: slug })).written;
    return {
      slug, path: rel, created: !existing, private: privateWrite,
      warnings: [...warnings, ...tagRes.warnings.map((w) => w.message), ...(privateWrite === "pending" ? ["Locked: the private change is queued (encrypted) and merges at the next unlock."] : [])],
    };
  }

  private async writeTopic(topic: Topic): Promise<void> {
    await atomicWrite(this.p(topic.path), stringifyDoc(topic.meta, topic.body));
    const s = await stat(this.p(topic.path));
    this.store.putTopic(topic, s.mtimeMs, s.size);
  }

  // --- Merging & deleting topics -----------------------------------------------------------
  get redirectsPath() { return this.p(".llacer", "topic-redirects.json"); }

  /** Merged-away slug → the topic it was merged into. Private entries are re-pointed with it at unlock. */
  async topicRedirects(): Promise<Record<string, string>> {
    try {
      return JSON.parse(await readFile(this.redirectsPath, "utf8"));
    } catch (err: any) {
      if (err.code === "ENOENT") return {};
      throw err;
    }
  }

  private async saveRedirects(redirects: Record<string, string>): Promise<void> {
    const sorted = Object.fromEntries(Object.entries(redirects).sort(([a], [b]) => a.localeCompare(b)));
    await atomicWrite(this.redirectsPath, JSON.stringify(sorted, null, 2) + "\n");
  }

  /** Everything that points at a topic: entries (body wikilinks too), other topics, to-dos and tags. */
  private async collectReferences(slug: string) {
    const link = new RegExp(`\\[\\[\\s*${slug.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*(\\]\\]|\\||#)`, "i");
    const entries: Entry[] = [];
    const unreadable: string[] = [];
    /** A file's text; undefined when it's gone, or can't be read (noted in `unreadable`). */
    const read = async (rel: string) => {
      try {
        return await readFile(this.p(rel), "utf8");
      } catch (err: any) {
        if (err.code !== "ENOENT") unreadable.push(rel);
        return undefined;
      }
    };
    for (const e of this.allEntries()) {
      const text = e.body ?? await read(e.path);
      if (text === undefined) continue;
      const linked = entryRefs(e.meta, e.body ?? "").includes(slug) || link.test(text);
      const sealed = !!e.meta.private_parts && this.session.unlocked;
      if (!linked && !sealed) continue;
      let full: Entry;
      try {
        full = e.body !== undefined ? (e as Entry) : { meta: e.meta, body: this.parseEntry(e.path, text).body, path: e.path };
      } catch {
        unreadable.push(e.path); // no longer valid since it was indexed
        continue;
      }
      // Unlocked: [[links]] inside a public entry's private parts count too.
      if (linked || link.test((await this.revealBody(full)).body)) entries.push(full);
    }
    // Entry files the index skipped because they couldn't be read when it looked.
    for (const file of await walk(this.p("journal"), (n) => n.endsWith(".md"))) {
      const rel = toPosix(path.relative(this.root, file));
      if (this.store.entries.has(rel)) continue;
      const text = await read(rel);
      if (text === undefined) continue;
      let full: Entry;
      try {
        full = this.parseEntry(rel, text);
      } catch {
        continue; // not an entry
      }
      if (entryRefs(full.meta, full.body).includes(slug) || link.test(text) || link.test((await this.revealBody(full)).body)) entries.push(full);
    }
    const points = (s: string) => (s === slug ? "\0" : s);
    const topics = this.allTopics().filter((t) => t.meta.slug !== slug && redirectTopic(structuredClone(t.meta), points));
    const todos = (await this.todos.all()).filter((t) => (t.meta.about_topics ?? []).includes(slug));
    const tags = Object.entries(this.tags.tags).filter(([, d]) => tagTopicIs(d.topic, slug)).map(([s]) => s);
    // Locked: private entries and private parts can't be read. Merges re-point them at the next unlock.
    const privateUnchecked = !this.session.unlocked && !!this.config.recipient
      && ((await this.listPrivateStubs()).length > 0 || this.allEntries(false).some((e) => e.meta.private_parts));
    return { entries, topics, todos, tags, privateUnchecked, unreadable };
  }

  /** What points at a topic, briefly. */
  async topicReferences(slug: string) {
    await this.refresh();
    if (!this.getTopic(slug)) throw new Error(`Topic "${slug}" not found.`);
    return briefReferences(await this.collectReferences(slug));
  }

  /**
   * Merges topic `from` into `into` when they turn out to be the same thing: `from`'s
   * fields, notes, aliases and private data fold into `into` (which wins disagreements,
   * reported as conflicts), every entry, topic, to-do and tag that pointed at `from` is
   * re-pointed (entry bodies' [[wikilinks]] too), and `from` moves to .llacer/trash.
   */
  async mergeTopics(from: string, into: string, opts: { dry_run?: boolean } = {}): Promise<TopicMergeResult> {
    await this.refresh();
    const src = this.getTopic(from);
    const dst = this.getTopic(into);
    if (!src) throw new Error(`Topic "${from}" not found.`);
    if (!dst) throw new Error(`Topic "${into}" not found.`);
    if (src === dst) throw new Error("Those are the same topic.");
    const warnings: string[] = [];
    if (src.meta.type !== dst.meta.type) warnings.push(`"${from}" is a ${src.meta.type} topic and "${into}" is a ${dst.meta.type} topic; the merged topic stays ${dst.meta.type}.`);
    const srcPrivate = existsSync(this.p(sidecarPath(src.path))) || this.pendingPrivateFiles(from).length > 0;
    // A project's pages follow it, so only into another project.
    const srcPages = await this.pages.pagesIn(from);
    if (srcPages.length && dst.meta.type !== "projects") {
      throw new Error(`"${from}" has project pages (topics/projects/${from}/); merge it into a project, or move or delete the pages first.`);
    }
    const pagePlan = await this.pages.adopt(from, into, { dry_run: true });
    for (const p of pagePlan.pages) if (p.renamed) warnings.push(`Page "${p.from}" was renamed "${p.to}" (the name was taken in ${into}).`);
    warnings.push(...pagePlan.warnings);

    const meta = structuredClone(dst.meta);
    const conflicts = mergeTopicMeta(meta, src.meta);
    const body = mergeBodies(dst.body, src.body, src.meta.title);
    const map = (s: string) => (s === from ? into : s);
    redirectTopic(meta, map);
    const refs = await this.collectReferences(from);
    const topics = refs.topics.filter((t) => t.meta.slug !== into);
    const result = {
      merged: from, into, title: meta.title, aliases: meta.aliases, conflicts, warnings,
      ...briefReferences({ ...refs, topics }),
      ...(pagePlan.pages.length ? { pages: pagePlan.pages } : {}),
    };
    if (opts.dry_run) return { dry_run: true, ...result };
    requireReadable(`Can't merge "${from}" into "${into}"`, refs.unreadable);

    meta.updated = localIso();
    await this.writeTopic({ meta, body, path: dst.path });
    const redirects = await this.topicRedirects();
    for (const [k, v] of Object.entries(redirects)) if (v === from) redirects[k] = into;
    redirects[from] = into;
    await this.saveRedirects(redirects);
    for (const e of refs.entries) {
      // While unlocked, [[links]] inside private parts are re-pointed too (saving re-encrypts them).
      e.body = redirectEntry(e.meta, (await this.revealBody(e)).body, map).body;
      await this.saveEntry(e);
    }
    for (const t of topics) {
      redirectTopic(t.meta, map);
      t.meta.updated = localIso();
      await this.writeTopic(t);
    }
    for (const t of refs.todos) await this.todos.update(t.meta.id, { about_topics: uniq(t.meta.about_topics!.map(map)) });
    if (refs.tags.length) {
      for (const s of refs.tags) this.tags.tags[s].topic = this.tags.tags[s].topic!.slice(0, -from.length) + into;
      await this.saveTags();
    }
    // Its pages move before its file goes, so a failure here leaves `from` in place to merge again.
    await this.pages.adopt(from, into);
    const privateData = srcPrivate ? await this.mergeContactPrivate(src, dst) : undefined;
    const trashed = await this.trashFile(src.path, "topics");
    this.store.removePath(src.path);
    return {
      dry_run: false, ...result, trashed, private: privateData,
      advice: conflicts.length ? `Kept ${into}'s values where the two disagreed (conflicts). Fix any that are wrong with upsert_topic.` : undefined,
    };
  }

  /**
   * Moves a topic (and a contact's encrypted sidecar) to .llacer/trash. A topic something
   * still points at is not deleted unless `force` (the references are then left dangling);
   * a duplicate should be merged (mergeTopics) instead.
   */
  async deleteTopic(slug: string, opts: { force?: boolean; dry_run?: boolean } = {}): Promise<TopicDeleteResult> {
    await this.refresh();
    const t = this.getTopic(slug);
    if (!t) throw new Error(`Topic "${slug}" not found.`);
    const refs = briefReferences(await this.collectReferences(slug));
    const pages = (await this.pages.pagesIn(slug)).map((p) => p.slug);
    const withPages = pages.length ? { pages } : {};
    const referenced = refs.entries.length + refs.topics.length + refs.todos.length + refs.tags.length + pages.length > 0;
    if (opts.dry_run || (referenced && !opts.force)) {
      const advice = referenced && !opts.dry_run
        ? `"${slug}" is still referenced. If it is another name for an existing topic, use merge_topics instead; to delete it anyway (leaving those references pointing at nothing), pass force.${pages.length ? ` It has ${pages.length} project page(s); force moves them to the trash too.` : ""}`
        : undefined;
      return { deleted: false, slug, ...refs, ...withPages, advice };
    }
    requireReadable(`Can't delete "${slug}"`, refs.unreadable);
    const pagesTrashed = pages.length || existsSync(this.p("topics", "projects", slug)) ? await this.pages.trashAll(slug) : [];
    const trashed = await this.trashFile(t.path, "topics");
    if (existsSync(this.p(sidecarPath(t.path)))) await this.trashFile(sidecarPath(t.path), "topics");
    for (const name of this.pendingPrivateFiles(slug)) await this.trashFile(`${PENDING_PRIVATE_DIR}/${name}`, "pending-private");
    this.store.removePath(t.path);
    this.contactPrivate.delete(slug);
    this.store.removePrivate(`contact:${slug}`);
    return { deleted: true, slug, trashed, ...refs, ...withPages, ...(pagesTrashed.length ? { pages_trashed: pagesTrashed } : {}) };
  }

  /**
   * Changes a topic's type in place (an "orgs" topic that is really a tag-worthy role, a
   * "people" record for something that isn't a person): the file moves to the new type's
   * folder, keeping its slug, id, fields, relations, tags and notes, so every reference
   * stays valid. Its private sidecar (ID numbers, private notes) moves with it.
   */
  async retypeTopic(slug: string, type: string, opts: { dry_run?: boolean } = {}) {
    await this.refresh();
    const t = this.getTopic(slug);
    if (!t) throw new Error(`Topic "${slug}" not found.`);
    const to = slugify(type);
    if (!to) throw new Error("A type is needed.");
    const from = t.meta.type;
    if (from === to) throw new Error(`"${slug}" is already a ${to} topic.`);
    const sidecar = sidecarPath(t.path);
    const hasPrivate = existsSync(this.p(sidecar)) || this.pendingPrivateFiles(slug).length > 0;
    if (from === "projects" && existsSync(this.p("topics", "projects", slug))) {
      throw new Error(`"${slug}" has project pages (topics/projects/${slug}/); a non-project can't keep them.`);
    }
    const rel = `topics/${to}/${slug}.md`;
    if (existsSync(this.p(rel))) throw new Error(`${rel} already exists.`);
    const meta = { ...structuredClone(t.meta), type: to } as TopicMeta;
    const dropped: string[] = [];
    if ((meta as any).gender !== undefined && !GENDERED_TYPES.includes(to)) {
      delete (meta as any).gender;
      dropped.push("gender");
    }
    const incoming = this.allTopics().filter((o) => o.meta.slug !== slug && ((o.meta.relations ?? []) as Relation[]).some((r) => r.with === slug)).map((o) => o.meta.slug);
    const workEntries = from === "projects" ? this.allEntries().filter((e) => e.meta.project === slug).length : 0;
    const warnings = [
      ...(incoming.length ? [`${incoming.length} topic(s) have relations to "${slug}" (${incoming.slice(0, 10).join(", ")}${incoming.length > 10 ? "…" : ""}); they still point at it. Check that their kinds (member-of, works-at…) still make sense for a ${to} topic.`] : []),
      ...(workEntries ? [`${workEntries} work entries name "${slug}" as their project; a project field only means something for a projects topic.`] : []),
    ];
    const result = { slug, from, to, path: rel, dropped, private: hasPrivate ? "moved" as const : undefined, incoming_relations: incoming.length, warnings };
    if (opts.dry_run) return { dry_run: true, ...result };

    meta.updated = localIso();
    await this.writeTopic({ meta, body: t.body, path: rel });
    await unlink(this.p(t.path));
    this.store.removePath(t.path);
    if (existsSync(this.p(sidecar))) await rename(this.p(sidecar), this.p(sidecarPath(rel)));
    const linked = Object.entries(this.tags.tags).filter(([, d]) => d.topic === `${from}/${slug}`);
    if (linked.length) {
      for (const [, d] of linked) d.topic = `${to}/${slug}`;
      await this.saveTags();
    }
    return { dry_run: false, ...result };
  }

  /** A merged contact's sidecar folds into the target's (unlocked), or follows it until the next unlock. */
  private async mergeContactPrivate(src: Topic, dst: Topic): Promise<"merged" | "moved" | "pending" | "queued"> {
    const pendingDir = this.p(PENDING_PRIVATE_DIR);
    const queued = this.pendingPrivateFiles(src.meta.slug);
    for (const name of queued) await rename(path.join(pendingDir, name), path.join(pendingDir, dst.meta.slug + name.slice(src.meta.slug.length)));
    const from = sidecarPath(src.path);
    if (!existsSync(this.p(from))) return "queued";
    const theirs = this.session.unlocked ? this.contactPrivate.get(src.meta.slug) : undefined;
    if (theirs) {
      const now = localIso();
      await this.writeSidecar(dst, foldPrivate(this.contactPrivate.get(dst.meta.slug) ?? emptyPrivate(dst.meta.slug, now), theirs, now));
      this.contactPrivate.delete(src.meta.slug);
      this.store.removePrivate(`contact:${src.meta.slug}`);
      await this.trashFile(from, "topics");
      return "merged";
    }
    const to = sidecarPath(dst.path);
    if (!existsSync(this.p(to))) {
      await rename(this.p(from), this.p(to));
      return "moved";
    }
    await mkdir(this.p(PENDING_MERGE_DIR), { recursive: true });
    await rename(this.p(from), this.p(PENDING_MERGE_DIR, `${dst.meta.slug}.${ulid()}.age`));
    return "pending";
  }

  /** Moves a vault file to .llacer/trash/<dir> (recoverable), never overwriting what's there. */
  /** Moves a file into .llacer/trash/<dir>/ (recoverable). */
  async trashFile(rel: string, dir: string): Promise<string> {
    const base = path.basename(rel);
    let dest = this.p(".llacer", "trash", dir, base);
    if (existsSync(dest)) dest = this.p(".llacer", "trash", dir, base.replace(/^([^.]+)/, `$1-${ulid()}`));
    await mkdir(path.dirname(dest), { recursive: true });
    await rename(this.p(rel), dest);
    return toPosix(path.relative(this.root, dest));
  }

  /** Topics, optionally of one type and/or carrying any of `tags` (hierarchical: "work" includes "acme"). */
  listTopics(type?: string, limit = 200, offset = 0, tags?: string[]) {
    const wanted = this.expandTags(tags?.map((t) => this.tags.lookup(t) ?? slugify(t)));
    const all = this.allTopics()
      .filter((t) => !type || t.meta.type === type)
      .filter((t) => !wanted || (t.meta.tags ?? []).some((x) => wanted.has(x)))
      .map((t) => ({ slug: t.meta.slug, type: t.meta.type, title: t.meta.title, aliases: t.meta.aliases, tags: t.meta.tags?.length ? t.meta.tags : undefined, roles: t.meta.roles, status: t.meta.status }))
      .sort((a, b) => a.type.localeCompare(b.type) || a.title.localeCompare(b.title));
    return page(all, offset, limit);
  }

  /** Topic summary + derived facts + chronological timeline of everything about it. */
  readTopic(slug: string, timelineLimit = 100) {
    const t = this.getTopic(slug);
    if (!t) throw new Error(`Topic "${slug}" not found.`);
    const all = this.timeline({ topic: slug });
    // Long histories (e.g. "home") return the most recent items; page older ones with timeline().
    const timeline = all.slice(Math.max(0, all.length - timelineLimit));
    const facts = this.derivedFacts(slug);
    const nowKey = startKey(localIso());
    const last = all.filter((i) => i.item === "entry" && i.start <= nowKey).pop();
    return {
      meta: t.meta,
      summary: t.body,
      path: t.path,
      facts,
      last_mentioned: last ? { id: last.id, date: last.date, title: last.title } : undefined,
      timeline,
      timeline_total: all.length,
      timeline_note: all.length > timeline.length ? `Showing the latest ${timeline.length} of ${all.length}. Use timeline({topic: "${slug}", from, to}) for older items.` : undefined,
      tag: Object.entries(this.tags.tags).find(([, d]) => d.topic && d.topic.endsWith(slug))?.[0],
      private: this.privateView(t),
    };
  }

  // --- The encrypted sidecar: any topic's ID numbers and private notes -------------------
  /** Unlocked: ID numbers and private notes. Locked: only whether there are any. */
  private privateView(t: Topic) {
    if (this.session.unlocked) {
      const p = this.contactPrivate.get(t.meta.slug);
      return p && (p.ids.length || p.notes.trim()) ? { ids: p.ids, notes: p.notes } : undefined;
    }
    const pending = this.pendingPrivateFiles(t.meta.slug).length;
    if (!existsSync(this.p(sidecarPath(t.path))) && !pending) return undefined;
    return { locked: true, advice: "This topic has ID numbers or private notes. Unlock (request_unlock) to include them." };
  }

  private pendingPrivateFiles(slug?: string): string[] {
    const dir = this.p(PENDING_PRIVATE_DIR);
    if (!existsSync(dir)) return [];
    return readdirSync(dir).filter((n) => n.endsWith(".age") && (!slug || n.startsWith(`${slug}.`))).sort((a, b) => a.split(".")[1].localeCompare(b.split(".")[1]));
  }

  /**
   * Changes a topic's ID numbers or private notes (contact or not). Unlocked: written to the sidecar.
   * Locked: queued encrypted and merged at the next unlock (appending notes and adding IDs
   * work; replacing the notes needs unlock, since they can't be read).
   */
  async updateContactPrivate(patch: ContactPrivatePatch): Promise<{ written: "sidecar" | "pending" }> {
    if (!this.config.recipient) throw new Error("Private tier is not set up. Run \"llacer init\" to create the keypair.");
    const t = this.getTopic(patch.topic);
    if (!t) throw new Error(`Topic "${patch.topic}" not found.`);
    if (!this.session.unlocked) {
      if (patch.replace_notes !== undefined) throw new Error("Replacing private notes needs unlock (request_unlock). Appending works while locked.");
      const rel = `${PENDING_PRIVATE_DIR}/${t.meta.slug}.${ulid()}.age`;
      await mkdir(this.p(PENDING_PRIVATE_DIR), { recursive: true });
      await atomicWrite(this.p(rel), await encryptText(JSON.stringify(patch), this.config.recipient));
      return { written: "pending" };
    }
    const now = localIso();
    await this.writeSidecar(t, applyPrivatePatch(this.contactPrivate.get(t.meta.slug) ?? emptyPrivate(t.meta.slug, now), patch, now));
    return { written: "sidecar" };
  }

  private async writeSidecar(t: Topic, p: ContactPrivate): Promise<void> {
    const { notes, ...meta } = p;
    await atomicWrite(this.p(sidecarPath(t.path)), await encryptText(stringifyDoc({ kind: "contact-private", ...meta }, notes), this.config.recipient!));
    this.contactPrivate.set(t.meta.slug, p);
    this.store.putPrivateDoc(`contact:${t.meta.slug}`, "contact", t.meta.title, privateSearchText(p));
  }

  /** Dates kept on contact records, as timeline items (only dates with a year). */
  contactDates(): { id: string; topic: string; date: string; kind: string; title: string }[] {
    const out: { id: string; topic: string; date: string; kind: string; title: string }[] = [];
    for (const t of this.allTopics()) {
      if (!CONTACT_TYPES.includes(t.meta.type)) continue;
      const { slug, title } = t.meta;
      const birthday = t.meta.birthday ? String(t.meta.birthday) : "";
      if (/^\d{4}-\d{2}-\d{2}$/.test(birthday)) out.push({ id: `${slug}#birthday`, topic: slug, date: birthday, kind: "birth", title: `${title} was born` });
      for (const [i, d] of ((t.meta.dates ?? []) as { label: string; date: string }[]).entries()) {
        const date = String(d.date ?? "");
        if (!/^\d{4}(-\d{2}(-\d{2})?)?$/.test(date)) continue;
        const kind = dateKind(d.label ?? "");
        out.push({ id: `${slug}#date-${i + 1}`, topic: slug, date, kind, title: kind === "death" ? `${title} died` : `${title}: ${d.label}` });
      }
    }
    return out;
  }

  /** Unlocked only: every legacy contact card, to migrate. */
  legacyContactCards(): LegacyContactCard[] {
    return this.session.unlocked ? [...this.legacyCards.values()] : [];
  }

  /** Moves every legacy contact card to .llacer/trash/contacts (recoverable). */
  async trashLegacyContactCards(): Promise<number> {
    const files = await walk(this.p(LEGACY_CONTACTS_DIR), (n) => n.endsWith(".md.age"));
    const dest = this.p(".llacer", "trash", "contacts");
    await mkdir(dest, { recursive: true });
    for (const f of files) await rename(f, path.join(dest, path.basename(f)));
    this.legacyCards.clear();
    return files.length;
  }

  /** Unlocked only: a contact's sidecar. */
  getContactPrivate(slug: string): ContactPrivate | undefined {
    return this.session.unlocked ? this.contactPrivate.get(slug) : undefined;
  }

  /** Writes a topic as given (bulk importers; upsertTopic is the interactive path). */
  async saveTopic(topic: Topic): Promise<void> {
    await this.writeTopic(topic);
  }

  /** born/died/etc. from events, keeping every claim and flagging disagreements. */
  derivedFacts(slug: string) {
    const claims: Record<string, { date: string; precision?: string; said_by?: string; event: string }[]> = {};
    for (const e of this.allEntries()) {
      for (const ev of e.meta.events ?? []) {
        if (!ev.kind || !(ev.people ?? []).includes(slug)) continue;
        if (!["birth", "death", "marriage", "divorce", "graduation", "adoption", "move"].includes(ev.kind)) continue;
        (claims[ev.kind] ??= []).push({ date: ev.date, precision: ev.precision, said_by: ev.source?.said_by, event: `${e.meta.id}#${ev.id}` });
      }
    }
    for (const d of this.contactDates()) {
      if (d.topic !== slug || !["birth", "death", "marriage", "divorce", "graduation", "adoption"].includes(d.kind)) continue;
      (claims[d.kind] ??= []).push({ date: d.date, precision: "day", event: d.id });
    }
    const out: Record<string, any> = {};
    for (const [kind, list] of Object.entries(claims)) {
      const dates = uniq(list.map((c) => c.date));
      out[kind] = { value: dates.length === 1 ? dates[0] : undefined, conflict: dates.length > 1, claims: list };
    }
    return out;
  }

  // --- Places & roles ----------------------------------------------------------
  async upsertPlace(input: {
    slug?: string; title: string; address?: TopicMeta["address"]; coords?: Coords; aliases?: string[];
    place_kind?: string; people?: string[]; precision?: string; summary?: string; tags?: string[];
  }) {
    const slug = safeSlug(input.slug ?? slugify(
      input.address?.street ? [input.address.street, input.address.city, input.address.state].filter(Boolean).join(" ") : input.title,
      80,
    ));
    const existing = this.getTopic(slug)?.meta;
    const fields: Record<string, any> = {
      place_kind: input.place_kind ?? existing?.place_kind,
      address: input.address ? { ...(existing?.address ?? {}), ...input.address } : existing?.address,
      coords: input.coords ?? existing?.coords,
      people: input.people ? uniq([...(existing?.people ?? []), ...input.people]) : existing?.people,
      precision: input.precision ?? existing?.precision ?? (input.address?.street ? "address" : input.coords ? "coords" : input.address?.city ? "city" : undefined),
    };
    return this.upsertTopic({ type: "places", slug, title: input.title, aliases: input.aliases, summary: input.summary, tags: input.tags, fields });
  }

  /** Resolves place text at a date: role → alias/title → fuzzy candidates. */
  resolvePlace(text: string, atDate: string, near?: Coords) {
    const places = this.allTopics().filter((t) => t.meta.type === "places");
    const n = normName(text);
    const role: RoleResolution = resolveRole(places, text, atDate);
    const brief = (t: Topic) => ({ slug: t.meta.slug, title: t.meta.title, address: t.meta.address, coords: t.meta.coords });
    if (role.match && !role.ambiguous) {
      const t = places.find((p) => p.meta.slug === role.match!.slug)!;
      return { place: brief(t), via: `role "${role.match.role.name}"`, ambiguous: false, candidates: [] as any[] };
    }
    if (role.ambiguous) {
      return {
        place: undefined, via: "role", ambiguous: true,
        candidates: role.candidates.map((c) => ({ slug: c.slug, title: c.title, from: c.role.from, to: c.role.to })),
      };
    }
    const exact = places.find((t) => normName(t.meta.slug) === n || slugify(text) === t.meta.slug || normName(t.meta.title) === n || (t.meta.aliases ?? []).some((a) => normName(a) === n));
    if (exact) return { place: brief(exact), via: "name", ambiguous: false, candidates: [] as any[] };
    let candidates = places
      .map((t) => ({ t, score: Math.max(similarity(text, t.meta.title), ...(t.meta.aliases ?? []).map((a) => similarity(text, a))) }))
      .filter((x) => x.score >= 0.6);
    if (near) candidates = candidates.filter((x) => !x.t.meta.coords || distanceKm(near, x.t.meta.coords) < 50);
    candidates.sort((a, b) => b.score - a.score);
    return { place: undefined, via: undefined, ambiguous: false, candidates: candidates.slice(0, 5).map((x) => ({ ...brief(x.t), score: x.score })) };
  }

  /** Nearest known place within `maxKm` of the coordinates. */
  nearestPlace(coords: Coords, maxKm = 0.15) {
    let best: { t: Topic; d: number } | undefined;
    for (const t of this.allTopics()) {
      if (t.meta.type !== "places" || !t.meta.coords) continue;
      const d = distanceKm(coords, t.meta.coords);
      if (d <= maxKm && (!best || d < best.d)) best = { t, d };
    }
    return best ? { slug: best.t.meta.slug, title: best.t.meta.title, distance_km: Math.round(best.d * 1000) / 1000 } : undefined;
  }

  listPlaces(q: { city?: string; state?: string; country?: string; near?: { lat: number; lon: number; km: number }; limit?: number; offset?: number } = {}) {
    const all = this.allTopics()
      .filter((t) => t.meta.type === "places")
      .filter((t) => !q.city || normName(t.meta.address?.city ?? "") === normName(q.city))
      .filter((t) => !q.state || normName(t.meta.address?.state ?? "") === normName(q.state))
      .filter((t) => !q.country || normName(t.meta.address?.country ?? "") === normName(q.country))
      .filter((t) => !q.near || (t.meta.coords && distanceKm(t.meta.coords, q.near) <= q.near.km))
      .map((t) => ({ slug: t.meta.slug, title: t.meta.title, place_kind: t.meta.place_kind, address: t.meta.address, coords: t.meta.coords, roles: t.meta.roles, aliases: t.meta.aliases }));
    return page(all, q.offset ?? 0, q.limit ?? 200);
  }

  /**
   * Gives a topic a time-bound role (moves, job changes), closing the previous
   * holder. Entries are never rewritten; ones whose stored place no longer matches
   * the role at their date are reported for review.
   */
  async setRole(slug: string, role: Role) {
    await this.refresh();
    const map = this.topicMap();
    const res = setRole(map, slug, role);
    for (const s of res.changed) {
      const t = map.get(s)!;
      t.meta.updated = localIso();
      await this.writeTopic(t);
    }
    const affected = [];
    const n = normName(role.name);
    for (const e of this.allEntries()) {
      for (const ref of [e.meta.written_at, ...(e.meta.itinerary ?? [])]) {
        if (!ref?.as || normName(ref.as) !== n) continue;
        const now = resolveRole(map.values(), ref.as, e.meta.occurred);
        if (now.match && now.match.slug !== ref.place) {
          affected.push({ id: e.meta.id, title: e.meta.title, occurred: e.meta.occurred, stored_place: ref.place, role_now_resolves_to: now.match.slug });
        }
      }
    }
    return { ...res, affected_entries: affected };
  }

  roleConflicts() {
    return roleConflicts(this.allTopics());
  }

  // --- Tags --------------------------------------------------------------------
  async upsertTag(slug: string, patch: Partial<TagDef>) {
    await this.refresh();
    const res = this.tags.upsert(slug, patch);
    await this.saveTags();
    return res;
  }

  resolveTags(names: string[], occurred?: string, text?: string) {
    const resolved = names.map((n) => ({ input: n, slug: this.tags.lookup(n), suggestions: this.tags.lookup(n) ? [] : this.tags.similar(n).map((w) => w.similar_to) }));
    const implied = uniq(resolved.flatMap((r) => (r.slug ? this.tags.ancestors(r.slug).filter((a) => a !== r.slug) : [])));
    return {
      resolved,
      implied_categories: implied,
      event_tags_for_date: occurred ? this.tags.eventTagsFor(normalizeDate(occurred)) : [],
      mentioned_in_text: text ? this.tags.mentionedIn(text) : [],
    };
  }

  async tagEntries(ids: string[], add: string[] = [], remove: string[] = []) {
    const results = [];
    for (const id of ids) results.push(await this.updateEntryMeta(id, { add_tags: add, remove_tags: remove }));
    return results;
  }

  /**
   * Rewrites every entry tagged `from` to `into`; `from` becomes an alias of `into`. Locked
   * private entries can't be read, so they're retagged at the next unlock (through the alias).
   */
  async mergeTags(from: string, into: string) {
    await this.refresh();
    const src = this.tags.lookup(from);
    const dst = this.tags.lookup(into);
    if (!src) throw new Error(`Unknown tag "${from}"`);
    if (!dst) throw new Error(`Unknown tag "${into}"`);
    if (src === dst) throw new Error("Tags are already the same.");
    const srcDef = this.tags.tags[src];
    let changed = 0;
    for (const e of this.allEntries()) {
      if (!e.meta.tags.includes(src)) continue;
      const full = await this.loadEntry(e.meta.id);
      full.meta.tags = uniq(full.meta.tags.map((t) => (t === src ? dst : t)));
      await this.saveEntry(full);
      changed++;
    }
    for (const def of Object.values(this.tags.tags)) {
      if (def.parents?.includes(src)) def.parents = uniq(def.parents.map((p) => (p === src ? dst : p)));
    }
    this.tags.remove(src);
    const d = this.tags.tags[dst];
    d.aliases = uniq([...(d.aliases ?? []), srcDef.name, src, ...(srcDef.aliases ?? [])]).filter((a) => a !== dst && a !== d.name);
    await this.saveTags();
    const locked = !this.session.unlocked && !!this.config.recipient && (await this.listPrivateStubs()).length > 0;
    return { merged: src, into: dst, entries_updated: changed, ...(locked ? { warnings: ["Locked: private entries tagged with it are retagged at the next unlock."] } : {}) };
  }

  // --- Private tier ------------------------------------------------------------
  /** Decrypts every private entry into memory (never to disk) after unlock. */
  async loadPrivate(): Promise<number> {
    const key = this.session.key();
    this.store.clearPrivate();
    this.privateEntries.clear();
    this.contactPrivate.clear();
    this.legacyCards.clear();
    await this.loadContactPrivate(key);
    const files = await walk(this.p("private"), (n) => n.endsWith(".md.age"));
    for (const file of files) {
      const rel = toPosix(path.relative(this.root, file));
      try {
        const text = await decryptText(new Uint8Array(await readFile(file)), key);
        if (rel.startsWith(LEGACY_CONTACTS_DIR + "/")) {
          const { meta, body } = parseDoc<LegacyContactCard["meta"]>(text);
          this.legacyCards.set(meta.key, { meta, body, path: rel });
          continue;
        }
        const { meta, body } = parseDoc<EntryMeta>(text);
        const entry = { meta: this.coerceEntryMeta({ ...meta, private: true }), body: stripGenerated(body), path: rel };
        this.privateEntries.set(entry.meta.id, entry);
        this.store.putPrivate(entry);
      } catch (err: any) {
        console.error(`llacer: cannot decrypt ${rel}: ${err.message}`);
      }
    }
    await this.redirectPrivateEntries();
    await this.retagPrivateEntries();
    for (const e of this.allEntries(false)) await this.indexParts(e.meta);
    return this.privateEntries.size;
  }

  /** Tags merged while locked: private entries still carrying the old tag take the one it became. */
  private async retagPrivateEntries(): Promise<void> {
    for (const e of this.privateEntries.values()) {
      const tags = uniq(e.meta.tags.map((t) => (this.tags.has(t) ? t : this.tags.lookup(t) ?? t)));
      if (tags.join("\0") === e.meta.tags.join("\0")) continue;
      e.meta.tags = tags;
      await this.saveEntry(e);
    }
  }

  /**
   * Topics merged while locked: re-point the private entries, and the [[links]] inside public
   * entries' private parts, that still name the old slug.
   */
  private async redirectPrivateEntries(): Promise<void> {
    const redirects = await this.topicRedirects();
    if (!Object.keys(redirects).length) return;
    const map = (s: string) => resolveRedirect(redirects, s);
    for (const e of this.privateEntries.values()) {
      if (!entryRefs(e.meta, e.body).some((s) => redirects[s])) continue;
      e.body = redirectEntry(e.meta, e.body, map).body;
      await this.saveEntry(e);
    }
    for (const ref of this.allEntries(false)) {
      if (!ref.meta.private_parts) continue;
      const e = await this.loadEntry(ref.meta.id);
      const shown = (await this.revealBody(e)).body;
      const inParts = parseParts(shown).flatMap((p) => (p.text === undefined ? [] : wikilinks(p.text)));
      if (!inParts.some((s) => redirects[s])) continue;
      e.body = redirectEntry(e.meta, shown, map).body;
      await this.saveEntry(e);
    }
  }

  /** Decrypts topics' sidecars, then merges changes queued while locked into them. */
  private async loadContactPrivate(key: string): Promise<void> {
    const bySidecar = new Map(this.allTopics().map((t) => [sidecarPath(t.path), t]));
    for (const file of await walk(this.p("topics"), (n) => n.endsWith(SIDECAR_EXT))) {
      const rel = toPosix(path.relative(this.root, file));
      try {
        const { meta, body } = parseDoc<Omit<ContactPrivate, "notes">>(await decryptText(new Uint8Array(await readFile(file)), key));
        const t = bySidecar.get(rel);
        const slug = t?.meta.slug ?? meta.topic;
        const p: ContactPrivate = { topic: slug, ids: (meta.ids ?? []) as ContactId[], notes: body, imported_note_lines: meta.imported_note_lines ?? [], updated: String(meta.updated ?? "") };
        this.contactPrivate.set(slug, p);
        this.store.putPrivateDoc(`contact:${slug}`, "contact", t?.meta.title ?? slug, privateSearchText(p));
      } catch (err: any) {
        console.error(`llacer: cannot decrypt ${rel}: ${err.message}`);
      }
    }
    const touched = new Set<string>();
    const applied: string[] = [];
    const now = localIso();
    const redirects = await this.topicRedirects();
    const mergeDir = this.p(PENDING_MERGE_DIR);
    for (const name of existsSync(mergeDir) ? readdirSync(mergeDir).filter((n) => n.endsWith(".age")) : []) {
      const file = path.join(mergeDir, name);
      try {
        const slug = resolveRedirect(redirects, name.split(".")[0]);
        if (!this.getTopic(slug)) continue; // kept until the record exists again
        const { meta, body } = parseDoc<Omit<ContactPrivate, "notes">>(await decryptText(new Uint8Array(await readFile(file)), key));
        const theirs = { ids: (meta.ids ?? []) as ContactId[], notes: body, imported_note_lines: meta.imported_note_lines ?? [] };
        this.contactPrivate.set(slug, foldPrivate(this.contactPrivate.get(slug) ?? emptyPrivate(slug, now), theirs, now));
        touched.add(slug);
        applied.push(file);
      } catch (err: any) {
        console.error(`llacer: cannot merge ${name}: ${err.message}`);
      }
    }
    for (const name of this.pendingPrivateFiles()) {
      const file = this.p(PENDING_PRIVATE_DIR, name);
      try {
        const patch = JSON.parse(await decryptText(new Uint8Array(await readFile(file)), key)) as ContactPrivatePatch;
        patch.topic = resolveRedirect(redirects, patch.topic); // queued before its contact was merged
        if (!this.getTopic(patch.topic)) continue; // kept until the record exists again
        this.contactPrivate.set(patch.topic, applyPrivatePatch(this.contactPrivate.get(patch.topic) ?? emptyPrivate(patch.topic, now), patch, now));
        touched.add(patch.topic);
        applied.push(file);
      } catch (err: any) {
        console.error(`llacer: cannot apply ${name}: ${err.message}`);
      }
    }
    for (const slug of touched) await this.writeSidecar(this.getTopic(slug)!, this.contactPrivate.get(slug)!);
    for (const file of applied) await unlink(file);
  }

  /** Locked view of the private tier: timestamps and ids only, from filenames. */
  async listPrivateStubs(from?: string, to?: string) {
    const range = this.queryRange(from, to);
    const files = (await walk(this.p("private"), (n) => n.endsWith(".md.age")))
      .filter((f) => !toPosix(path.relative(this.root, f)).startsWith(LEGACY_CONTACTS_DIR + "/"));
    return files
      .map((f) => {
        const name = path.basename(f, ".md.age");
        const [stamp, id] = name.split("_");
        const key = `${stamp.slice(0, 10)}T${stamp.slice(11, 13)}:${stamp.slice(13, 15)}:${stamp.slice(15, 17)}`;
        return { id, timestamp_key: key, path: toPosix(path.relative(this.root, f)) };
      })
      .filter((x) => x.timestamp_key >= range.start && x.timestamp_key <= range.end)
      .sort((a, b) => b.timestamp_key.localeCompare(a.timestamp_key));
  }

  // --- Init ----------------------------------------------------------------------
  static async init(root: string, opts: { recipient?: string; seedTags?: boolean; indexPath?: string; photoStage?: string } = {}): Promise<LocalVault> {
    const v = new LocalVault(root, { indexPath: opts.indexPath, photoStage: opts.photoStage });
    for (const d of ["journal", "private", "topics", "todos", ".llacer", ".llacer/research/ledger", ".llacer/research/runs"]) {
      await mkdir(v.p(d), { recursive: true });
    }
    if (!v.initialized) {
      v.config = { ...DEFAULT_CONFIG, recipient: opts.recipient, created: localIso() };
      await v.saveConfig();
    } else if (opts.recipient) {
      v.config = { ...DEFAULT_CONFIG, ...JSON.parse(await readFile(v.configPath, "utf8")), recipient: opts.recipient };
      await v.saveConfig();
    }
    if (!existsSync(v.tagsPath)) {
      if (opts.seedTags !== false) v.tags = new TagRegistry(SEED_TAGS);
      await v.saveTags();
    }
    return v.open();
  }
}

/** A tag's linked topic is stored as a slug or a path ending in it. */
/** Topic types whose records can have a gender. */
const GENDERED_TYPES = ["people", "pets"];

/** The parts of a relation that tell two of them apart: one works-at stint from the next. */
const relationKey = (r: Partial<Relation>) => [r.kind, r.with, r.label ?? r.title ?? "", r.from ?? ""].join("|");

/**
 * Adds and removes relations without resending the whole list. An added relation with the same
 * kind, with, label and from as one already there updates it (e.g. closing a stint with `to`).
 */
export function patchRelations(list: Relation[], add: Relation[], remove: Partial<Relation>[]): Relation[] {
  const matches = (r: Relation, q: Partial<Relation>) => Object.entries(q).every(([k, v]) => v === undefined || (r as any)[k] === v);
  for (const q of remove) {
    if (!Object.values(q).some((v) => v !== undefined)) throw new Error("A relation to remove needs at least one of kind, with, label, from or to.");
  }
  const out = list.filter((r) => !remove.some((q) => matches(r, q))).map((r) => ({ ...r }));
  for (const r of add) {
    if (!r.kind || !r.with) throw new Error("A relation to add needs kind and with.");
    const same = out.find((x) => relationKey(x) === relationKey(r));
    const clean = Object.fromEntries(Object.entries(r).filter(([, v]) => v !== undefined && v !== "")) as unknown as Relation;
    if (same) Object.assign(same, clean);
    else out.push(clean);
  }
  return out;
}

function tagTopicIs(topic: string | undefined, slug: string): boolean {
  return !!topic && (topic === slug || topic.endsWith(`/${slug}`));
}

function briefReferences(refs: { entries: Entry[]; topics: Topic[]; todos: { meta: { id: string; title: string; status: string } }[]; tags: string[]; privateUnchecked: boolean; unreadable: string[] }) {
  return {
    entries: refs.entries.map((e) => ({ id: e.meta.id, title: e.meta.title, occurred: e.meta.occurred, private: e.meta.private })),
    topics: refs.topics.map((t) => t.meta.slug),
    todos: refs.todos.map((t) => ({ id: t.meta.id, title: t.meta.title, status: t.meta.status })),
    tags: refs.tags,
    private_unchecked: refs.privateUnchecked ? "Locked: private entries and private parts of entries were not checked. Merges re-point them at the next unlock." : undefined,
    /** Entry files that couldn't be read, so may refer to it too: a merge or delete won't run until they can be. */
    unreadable: refs.unreadable.length ? refs.unreadable : undefined,
  };
}

/** Stops a topic merge or delete that would miss references in entry files it can't read. */
function requireReadable(action: string, unreadable: string[] = []): void {
  if (!unreadable.length) return;
  const n = unreadable.length;
  const more = n > 20 ? `\n…and ${n - 20} more` : "";
  throw new Error(`${action}: ${n} entry file${n === 1 ? "" : "s"} couldn't be read and may refer to it, so nothing was changed. If the vault is in a synced folder (OneDrive), make sure the sync app is running and the files are on this PC, then try again:\n${unreadable.slice(0, 20).join("\n")}${more}`);
}

/** One contact's sidecar folded into another's: ID numbers added, notes appended. */
function foldPrivate(into: ContactPrivate, from: Pick<ContactPrivate, "ids" | "notes" | "imported_note_lines">, now: string): ContactPrivate {
  const next = applyPrivatePatch(into, { topic: into.topic, ids: from.ids, notes: from.notes }, now);
  next.imported_note_lines = uniq([...next.imported_note_lines, ...from.imported_note_lines]);
  return next;
}

export const SEED_TAGS: Record<string, TagDef> = {
  work: { name: "Work" },
  health: { name: "Health" },
  fitness: { name: "Fitness", parents: ["health"] },
  finance: { name: "Finance" },
  hobbies: { name: "Hobbies" },
  pets: { name: "Pets" },
  learning: { name: "Learning" },
  travel: { name: "Travel" },
  family: { name: "Family" },
  ideas: { name: "Ideas" },
};

/** "Add details after the trip", "fill in the rest later": the story needs filling in, not a chore. */
export function isGapFollowUp(text: string): boolean {
  return /\b(fill (in|out)|add (more |the )?details?|more detail|write (it |this )?(up|more|about)|the rest (of the story|later)|finish (the|this) (story|entry))\b/i.test(text);
}

export function entryInterval(m: EntryMeta) {
  const iv = interval(m.occurred, m.occurred_precision);
  if (m.end) return { start: iv.start, end: interval(m.end).end };
  return iv;
}

// --- Generated (human-readable) section ---------------------------------------
function stripGenerated(body: string): string {
  const i = body.indexOf(GEN_START);
  if (i < 0) return body.trim();
  const j = body.indexOf(GEN_END, i);
  return (body.slice(0, i) + (j >= 0 ? body.slice(j + GEN_END.length) : "")).trim();
}

function withGenerated(body: string, generated: string): string {
  return generated ? `${body.trim()}\n\n${GEN_START}\n${generated}\n${GEN_END}` : body;
}

/** Renders itinerary and events as readable markdown with wikilinks (for Obsidian). */
function renderGenerated(m: EntryMeta, vault: LocalVault): string {
  const link = (slug?: string, label?: string) => {
    if (!slug) return label ?? "";
    const title = vault.getTopic(slug)?.meta.title;
    const shown = label ?? title ?? slug;
    return shown === slug ? `[[${slug}]]` : `[[${slug}|${shown}]]`;
  };
  const parts: string[] = [];
  const stops = m.itinerary ?? [];
  if (stops.length || m.written_at) {
    parts.push("## Places");
    if (m.written_at) {
      parts.push(`- Written at: ${m.written_at.place ? link(m.written_at.place, m.written_at.as) : m.written_at.address ?? m.written_at.city ?? m.written_at.as ?? "unknown"}`);
    }
    for (const s of stops) {
      const time = s.from || s.to ? `${s.from ?? ""}–${s.to ?? ""} ` : s.arrived ? `arrived ${s.arrived} ` : "";
      const where = s.place ? link(s.place, s.as) : s.address ?? s.city ?? s.as ?? "unknown";
      parts.push(`- ${time}${where}${s.activity ? ` — ${s.activity}` : ""}`);
    }
  }
  const events = [...(m.events ?? [])].sort((a, b) => startKey(a.date).localeCompare(startKey(b.date)));
  if (events.length) {
    parts.push("", "## Events mentioned");
    for (const e of events) {
      const date = e.estimated || (e.precision && e.precision !== "day" && e.precision !== "exact") ? `~${e.date}` : e.date;
      const who = (e.people ?? []).map((p) => link(p)).join(", ");
      const per = e.source?.said_by ? `per ${link(e.source.said_by)}` : "";
      const extra = [who, e.place ? `at ${link(e.place)}` : "", per].filter(Boolean).join("; ");
      parts.push(`- ${date} — ${e.summary}${extra ? ` (${extra})` : ""}`);
    }
  }
  const logged = renderLogged(m, vault);
  if (logged.length) parts.push("", "## Logged", ...logged);
  return parts.join("\n").trim();
}

/** What an entry logs, as list lines: foods by meal (linked to the food's file), exercise, weight. */
function renderLogged(m: EntryMeta, vault: LocalVault): string[] {
  const out: string[] = [];
  const meals = new Map<string, string[]>();
  for (const i of m.intake ?? []) {
    const slug = parseFoodRef(i.food).slug;
    const name = vault.foods.peek(slug)?.name;
    const amount = `${i.estimated ? "~" : ""}${i.qty}${i.unit ? ` ${i.unit}` : i.qty === 1 ? " serving" : " servings"}`;
    const line = `${name && name !== slug ? `[[${slug}|${name}]]` : `[[${slug}]]`} (${amount})`;
    const key = i.meal ? i.meal[0].toUpperCase() + i.meal.slice(1) : "Ate";
    meals.set(key, [...(meals.get(key) ?? []), line]);
  }
  for (const [meal, items] of meals) out.push(`- ${meal}: ${items.join(", ")}`);
  for (const a of m.activity ?? []) out.push(`- Exercise: ${a.name}${a.minutes ? `, ${a.minutes} min` : ""}${a.kcal ? `, ${a.kcal} kcal` : ""}`);
  if (m.weight) out.push(`- Weight: ${m.weight.entered ?? `${m.weight.kg} kg`}`);
  for (const p of m.photos ?? []) out.push(`- Photo${p.meal ? ` (${p.meal})` : ""}: ![[${p.path}]]${p.caption ? ` ${p.caption}` : ""}`);
  return out;
}

/** A private entry is encrypted whole, so its own `<private>` marks are just text. */
function unwrapParts(body: string): string {
  return replaceParts(body, (p) => p.text?.trim() ?? "");
}

const addendumHeading = (at: string) => `## Addendum ${at}`;

/** The addenda in an entry's text: when each was added, and where it starts and ends. */
export function addenda(body: string): { at: string; start: number; end: number }[] {
  const found = [...body.matchAll(/^## Addendum (\d{4}-\d{2}-\d{2}T\S+)[ \t]*$/gm)].map((m) => ({ at: m[1], start: m.index }));
  return found.map((x, i) => ({ ...x, end: found[i + 1]?.start ?? body.length }));
}

/** An entry's moments, checked, in time order (ones at the same time keep the order given). */
export function normalizeMoments(moments: Partial<EntryMoment>[]): EntryMoment[] {
  const out = moments.map((raw) => {
    if (!raw.at || !raw.summary?.trim()) throw new Error("Each moment needs at least at and summary.");
    const m: EntryMoment = { at: normalizeDate(String(raw.at)), summary: raw.summary.trim() };
    if (m.at.length < 10) throw new Error(`A moment's at is a day or a time, not "${raw.at}".`);
    if (raw.approx) m.approx = true;
    if (raw.end) m.end = normalizeDate(String(raw.end));
    if (raw.time_of_day && m.at.length === 10) m.time_of_day = String(raw.time_of_day).trim().toLowerCase();
    if (raw.people?.length) m.people = raw.people;
    if (raw.place) m.place = raw.place;
    return m;
  });
  return out.map((m, i) => ({ m, i })).sort((a, b) => momentKey(a.m).localeCompare(momentKey(b.m)) || a.i - b.i).map((x) => x.m);
}

/** The wall-clock time a moment sorts by: its time, or for a day alone, its part of the day (else the day's start). */
export function momentKey(m: Pick<EntryMoment, "at" | "time_of_day">): string {
  if (m.at.length > 10) return startKey(m.at);
  return `${m.at}T${PART_OF_DAY[m.time_of_day ?? ""] ?? "00:00"}:00`;
}

const PART_OF_DAY: Record<string, string> = { morning: "08:00", midday: "12:00", noon: "12:00", afternoon: "15:00", evening: "19:00", night: "22:00" };

/** An entry's flags, trimmed; none at all is no field. */
function cleanFlags(flags?: string[]): string[] | undefined {
  const out = uniq((flags ?? []).map((f) => String(f).trim()).filter(Boolean));
  return out.length ? out : undefined;
}

/** Entry metadata to hand out: the private parts' ciphertext becomes their count. */
export function publicMeta(meta: EntryMeta): EntryMeta {
  if (!meta.private_parts) return meta;
  const { private_parts, ...rest } = meta;
  return { ...rest, private_parts: Object.keys(private_parts).length } as EntryMeta;
}
