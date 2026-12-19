// The food library: one markdown file per food under foods/, found once (USDA, Open Food Facts,
// a label, the web or an estimate) and reused by every journal entry that logs it.
//
//   foods/<slug>.md                                  a food: name, serving, nutrients, sources
//   .llacer/history/foods/<slug>/<stamp>.md          the food before each correction
//   .llacer/history/foods/<slug>/versions/v<N>.md    a recipe's earlier versions, which old entries pin
//   .llacer/food-redirects.json                      merged foods → the food they became
//
// Nutrients are per serving. A correction (better data about the same food) changes every entry
// that logs it; a new version (the recipe itself changed) doesn't: entries pin `slug@N`.
import { readFile, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { parseDoc, stringifyDoc } from "./frontmatter.ts";
import { localIso } from "./time.ts";
import { atomicWrite, normName, safeSlug, similarity, slugify, toPosix, uniq, walk } from "./util.ts";
import { History } from "./work.ts";
import { LABEL_NUTRIENTS, NUTRIENT_IDS, addNutrients, convertNutrientUnit, nutrient, roundAll, type Nutrients } from "../shared/nutrients.ts";
import { normalizeUnit, toGrams, toMl, unitKind } from "../shared/units.ts";
import { INBOX_DIR, PHOTO_ID } from "./photos.ts";
import type { LocalVault } from "./vault.ts";

export const FOODS_DIR = "foods";
export const FOOD_KINDS = ["branded", "generic", "composite", "supplement"] as const;
export type FoodKind = (typeof FOOD_KINDS)[number];
export const SOURCE_TYPES = ["usda-fdc", "off", "label", "web", "user", "ai-estimate"] as const;
export type SourceType = (typeof SOURCE_TYPES)[number];

/** An amount of a food: its serving, or another way to say how much ("medium", "1 scoop"). */
export interface Portion {
  label: string;
  g?: number;
  ml?: number;
  /** How many servings this portion is, when its weight isn't known. */
  servings?: number;
}

export interface FoodSource {
  key: string;
  type: SourceType;
  ref?: string;
  title?: string;
  retrieved?: string;
  note?: string;
}

/** A composite food's part: `qty` of `unit` (a portion label, "serving", or g/oz/ml/cup…) of another food. */
export interface FoodComponent {
  food: string;
  qty: number;
  unit?: string;
}

export interface FoodMeta {
  slug: string;
  kind: FoodKind;
  name: string;
  brand?: string;
  aliases?: string[];
  serving: Portion;
  portions?: Portion[];
  /** Per serving, keyed by nutrient id. A composite's are computed from its components instead. */
  nutrients?: Nutrients;
  sources?: FoodSource[];
  /** Where a nutrient's value came from, when not the first source. */
  nutrient_sources?: Record<string, string>;
  components?: FoodComponent[];
  /** Starts at 1; a recipe change starts the next one. */
  version?: number;
  revision: number;
  /** "web-lookup": better data needs the web; the research routine looks it up. */
  pending?: "web-lookup";
  pending_note?: string;
  created: string;
  updated: string;
  [key: string]: any;
}

export interface Food {
  meta: FoodMeta;
  body: string;
  path: string;
}

export type Basis = "exact" | "estimated";

export interface FoodInput {
  slug?: string;
  name?: string;
  kind?: FoodKind;
  brand?: string;
  aliases?: string[];
  remove_aliases?: string[];
  serving?: Portion;
  portions?: Portion[];
  /** Per serving. Merged into what the food already has; null removes one. */
  nutrients?: Record<string, number | null>;
  /** Per serving, as a label's "% Daily Value" (older labels list vitamins and minerals only so): converted with the FDA Daily Values. */
  percent_dv?: Record<string, number>;
  /**
   * The new `serving` replaces the old one even though entries or recipes log the food by
   * servings (each then means the new serving). Without it, the old serving is kept and values
   * given per the new one are scaled to it by weight.
   */
  replace_serving?: boolean;
  /** Where this call's nutrients came from. Default: user. */
  source?: Omit<FoodSource, "key">;
  /** Ids among `nutrients` that are AI estimates (recorded under an ai-estimate source). */
  estimated?: string[];
  components?: FoodComponent[];
  notes?: string;
  append_notes?: boolean;
  pending?: "web-lookup" | null;
  pending_note?: string | null;
  /** The recipe itself changed: entries already logged keep the version they ate. */
  new_version?: boolean;
  /** Save even though the values fail a check; says why they're right (e.g. "label rounds to 0"). */
  accept_check_failures?: string;
}

export interface Resolved {
  nutrients: Nutrients;
  /** How many servings the amount is. */
  servings: number;
  grams?: number;
  /** Whether calories rest on an estimate (the food's or a component's). */
  estimated: boolean;
  pending: boolean;
}

export class FoodError extends Error {}

/** `slug@2` → { slug, version: 2 }. */
export function parseFoodRef(ref: string): { slug: string; version?: number } {
  const m = /^(.+?)@(\d+)$/.exec(ref.trim());
  return m ? { slug: m[1], version: Number(m[2]) } : { slug: ref.trim() };
}

export class Foods {
  private cache = new Map<string, { food: Food; mtime: number; size: number }>(); // by vault-relative path
  private versions = new Map<string, FoodMeta>(); // "slug@N" → that version (files never change)
  private redirects: Record<string, string> | null = null;
  /** When the folder was last read: within a second, the cache is current enough (a day's totals read many foods). */
  private loadedAt = 0;
  private vault: LocalVault;
  constructor(vault: LocalVault) {
    this.vault = vault;
  }

  get dir() { return this.vault.p(FOODS_DIR); }
  private get redirectsPath() { return this.vault.p(".llacer", "food-redirects.json"); }
  private get history() { return this.vault.history as History; }

  /** Every food, re-reading files changed elsewhere (Obsidian, OneDrive). */
  async all(): Promise<Food[]> {
    if (Date.now() - this.loadedAt < 1000) return [...this.cache.values()].map((c) => c.food);
    const files = await walk(this.dir, (n) => n.endsWith(".md"));
    const live = new Set<string>();
    for (const file of files) {
      const rel = toPosix(path.relative(this.vault.root, file));
      if (rel.split("/").length !== 2) continue; // foods/<slug>.md only
      live.add(rel);
      const s = await stat(file);
      const hit = this.cache.get(rel);
      if (hit && hit.mtime === s.mtimeMs && hit.size === s.size) continue;
      try {
        this.cache.set(rel, { food: parseFood(rel, await readFile(file, "utf8")), mtime: s.mtimeMs, size: s.size });
      } catch (err: any) {
        console.error(`llacer: cannot read ${rel}: ${err.message}`);
      }
    }
    for (const rel of this.cache.keys()) if (!live.has(rel)) this.cache.delete(rel);
    this.loadedAt = Date.now();
    return [...this.cache.values()].map((c) => c.food);
  }

  /** The food a slug names now (following merges). */
  async get(slug: string): Promise<Food | undefined> {
    const target = await this.redirect(slug);
    return (await this.all()).find((f) => f.meta.slug === target);
  }

  /** A food already read (no file access), for rendering: undefined until the folder is read once. */
  peek(slug: string): FoodMeta | undefined {
    const target = this.redirects?.[slug] ?? slug;
    return this.cache.get(`${FOODS_DIR}/${target}.md`)?.food.meta;
  }

  async require(slug: string): Promise<Food> {
    const f = await this.get(slug);
    if (!f) throw new FoodError(`Unknown food "${slug}". Find it with food_find, or look it up (food_lookup) and save it (food_upsert) first.`);
    return f;
  }

  private async redirect(slug: string): Promise<string> {
    if (!this.redirects) {
      try {
        this.redirects = JSON.parse(await readFile(this.redirectsPath, "utf8"));
      } catch {
        this.redirects = {};
      }
    }
    let s = slug;
    for (let i = 0; i < 10 && this.redirects![s]; i++) s = this.redirects![s];
    return s;
  }

  /** A food as logged: `slug` is the current version, `slug@N` that version of a recipe. */
  async resolveRef(ref: string): Promise<FoodMeta> {
    const { slug, version } = parseFoodRef(ref);
    const food = await this.require(slug);
    const current = food.meta.version ?? 1;
    if (!version || version >= current) return food.meta;
    const key = `${food.meta.slug}@${version}`;
    let meta = this.versions.get(key);
    if (!meta) {
      const file = this.vault.p(".llacer", "history", "foods", food.meta.slug, "versions", `v${version}.md`);
      if (!existsSync(file)) return food.meta; // an unknown old version reads as the current one
      meta = parseFood(food.path, await readFile(file, "utf8")).meta;
      this.versions.set(key, meta);
    }
    return meta;
  }

  /** Foods matching a name, brand or alias, best first. */
  async find(query: string, limit = 10): Promise<{ food: Food; score: number }[]> {
    const q = normName(query);
    if (!q) return [];
    const words = q.split(" ");
    const out: { food: Food; score: number }[] = [];
    for (const food of await this.all()) {
      const m = food.meta;
      const names = uniq([m.name, ...(m.aliases ?? []), ...(m.brand ? [`${m.brand} ${m.name}`, `${m.name} ${m.brand}`] : [])]);
      let score = Math.max(...names.map((n) => similarity(n, query)));
      // Every word of the query somewhere in the name, brand and aliases: a good match too.
      const hay = normName([m.name, m.brand ?? "", ...(m.aliases ?? [])].join(" "));
      if (words.every((w) => hay.split(" ").includes(w))) score = Math.max(score, 0.8);
      if (score >= 0.55) out.push({ food, score: Math.round(score * 100) / 100 });
    }
    return out.sort((a, b) => b.score - a.score || a.food.meta.name.localeCompare(b.food.meta.name)).slice(0, limit);
  }

  /** Creates a food or saves a correction (or, with new_version, a recipe change). */
  async upsert(input: FoodInput): Promise<{ food: FoodMeta; created: boolean; warnings: string[]; basis: Basis }> {
    const warnings: string[] = [];
    const now = localIso();
    let existing = input.slug ? await this.get(input.slug) : undefined;
    if (!existing && !input.slug && input.name) {
      const slug = safeSlug(slugify(input.brand ? `${input.brand} ${input.name}` : input.name));
      existing = await this.get(slug);
      if (existing) warnings.push(`A food "${slug}" already exists; this call updated it.`);
    }
    const before = existing ? await readFile(this.vault.p(existing.path), "utf8") : undefined;

    let meta: FoodMeta;
    let body: string;
    if (existing) {
      meta = structuredClone(existing.meta);
      body = existing.body;
    } else {
      if (!input.name?.trim()) throw new FoodError("name is required for a new food");
      const slug = safeSlug(input.slug ? slugify(input.slug) : slugify(input.brand ? `${input.brand} ${input.name}` : input.name));
      if (!input.serving && !input.components?.length) throw new FoodError("serving is required for a new food (e.g. {label: \"1 sandwich\", g: 219})");
      meta = {
        slug, kind: input.kind ?? (input.components?.length ? "composite" : input.brand ? "branded" : "generic"), name: input.name.trim(),
        serving: input.serving ?? { label: "1 serving" }, revision: 0, created: now, updated: now,
      };
      body = "";
    }

    if (input.new_version) {
      if (!existing) throw new FoodError("new_version needs an existing food");
      if (existing.meta.kind !== "composite") throw new FoodError("Only a recipe (composite food) gets versions. A product that changed is a new food: save it under a new name.");
      const v = meta.version ?? 1;
      await atomicWrite(this.vault.p(".llacer", "history", "foods", meta.slug, "versions", `v${v}.md`), before!);
      this.versions.delete(`${meta.slug}@${v}`);
      meta.version = v + 1;
    }

    if (input.name?.trim()) meta.name = input.name.trim();
    if (input.kind) meta.kind = input.kind;
    if (input.brand !== undefined) meta.brand = input.brand || undefined;
    // A food logged by servings keeps its serving: a different one (a label's "2/3 cup (55 g)" for
    // a food logged per 100 g) would change what every past "1 serving" meant. Values given per
    // the new serving are scaled to the old one by weight instead, and the new one becomes a portion.
    let scale = 1;
    if (input.serving) {
      const next = cleanPortion(input.serving);
      const old = existing?.meta.serving;
      const uses = old && normName(old.label) !== normName(next.label) && !input.replace_serving ? await this.servingUses(meta.slug) : 0;
      if (old && uses) {
        const ratio = old.g && next.g ? old.g / next.g : old.ml && next.ml ? old.ml / next.ml : undefined;
        if (!ratio) {
          throw new FoodError(`${meta.name} is logged ${uses} time(s) by its serving ("${old.label}"), which has no ${next.g ? "weight" : "volume"} to compare with "${next.label}". Give that serving's ${next.g ? "grams" : "ml"} first (serving: {label: "${old.label}", ${next.g ? "g" : "ml"}: …}), or pass replace_serving: true if every past serving should now mean "${next.label}".`);
        }
        scale = ratio;
        meta.portions = mergePortions(meta.portions ?? [], [next]);
        if (input.nutrients || input.percent_dv) {
          warnings.push(`Kept the serving "${old.label}" that ${uses} entr${uses === 1 ? "y logs" : "ies or recipes log"}: the values per "${next.label}" were scaled to it (×${Math.round(ratio * 1000) / 1000}), and "${next.label}" is now a portion.`);
        }
      } else {
        meta.serving = next;
      }
    }
    if (input.portions) meta.portions = mergePortions(meta.portions ?? [], input.portions.map(cleanPortion));
    if (input.aliases || input.remove_aliases) {
      const drop = new Set((input.remove_aliases ?? []).map(normName));
      meta.aliases = uniq([...(meta.aliases ?? []), ...(input.aliases ?? [])].map((a) => a.trim()).filter((a) => a && !drop.has(normName(a)) && normName(a) !== normName(meta.name)));
    }
    if (input.notes !== undefined) body = input.append_notes && body.trim() ? `${body.trim()}\n\n${input.notes.trim()}` : input.notes.trim();

    if (input.components) {
      if (input.nutrients && Object.keys(input.nutrients).length) throw new FoodError("A composite food's nutrients come from its components; give one or the other.");
      meta.kind = "composite";
      meta.components = [];
      for (const c of input.components) {
        const ref = parseFoodRef(c.food);
        if (ref.slug === meta.slug) throw new FoodError("A food can't contain itself.");
        const part = await this.require(ref.slug);
        meta.components.push({ food: part.meta.slug, qty: c.qty, unit: c.unit && normalizeUnit(c.unit) !== "serving" && normalizeUnit(c.unit) !== "servings" ? c.unit : undefined });
      }
      meta.nutrients = undefined;
      meta.nutrient_sources = undefined;
      // Each part must be measurable as given.
      for (const c of meta.components) await this.amount(c.food, c.qty, c.unit);
    }

    const incoming: Record<string, number | null> = { ...(input.nutrients ?? {}) };
    for (const [id, pct] of Object.entries(input.percent_dv ?? {})) {
      const def = nutrient(id);
      if (!def) throw new FoodError(`Unknown nutrient in percent_dv: ${id}.`);
      if (!def.dv) throw new FoodError(`${def.name} has no FDA Daily Value; give its amount in nutrients instead.`);
      if (id in incoming) throw new FoodError(`${def.name} is in both nutrients and percent_dv; give one.`);
      incoming[id] = (pct / 100) * def.dv;
    }
    if (scale !== 1) for (const [id, v] of Object.entries(incoming)) if (v !== null) incoming[id] = v * scale;
    // A label photo (an upload's id or an inbox/ photo) is kept once the values pass the checks.
    const photoRef = input.source?.type === "label" && input.source.ref && (PHOTO_ID.test(input.source.ref) || input.source.ref.startsWith(`${INBOX_DIR}/`)) ? input.source.ref : undefined;

    if (Object.keys(incoming).length) {
      if (meta.kind === "composite") throw new FoodError("A composite food's nutrients come from its components; correct the component instead.");
      const unknown = Object.keys(incoming).filter((k) => !nutrient(k));
      if (unknown.length) throw new FoodError(`Unknown nutrients: ${unknown.join(", ")}. Use these ids: ${NUTRIENT_IDS.join(", ")}.`);
      meta.sources ??= [];
      meta.nutrient_sources ??= {};
      const src = addSource(meta.sources, { type: "user", ...input.source, retrieved: input.source?.retrieved ?? now.slice(0, 10) });
      const estimated = new Set(input.estimated ?? []);
      const est = estimated.size ? addSource(meta.sources, { type: "ai-estimate", note: "Estimated by the AI where no source had a value" }, true) : undefined;
      meta.nutrients ??= {};
      for (const [id, v] of Object.entries(incoming)) {
        if (v === null) {
          delete meta.nutrients[id];
          delete meta.nutrient_sources[id];
          continue;
        }
        meta.nutrients[id] = v;
        meta.nutrient_sources[id] = estimated.has(id) ? est! : src;
      }
      // The first source is the default: only the others are listed per nutrient.
      const first = meta.sources[0]?.key;
      for (const [id, k] of Object.entries(meta.nutrient_sources)) if (k === first || !(id in meta.nutrients)) delete meta.nutrient_sources[id];
      meta.sources = meta.sources.filter((s) => s.key === first || Object.values(meta.nutrient_sources!).includes(s.key));
      if (!Object.keys(meta.nutrient_sources).length) meta.nutrient_sources = undefined;
      meta.nutrients = roundAll(meta.nutrients);
    }

    if (meta.kind !== "composite") {
      const problems = checkNutrients(meta.nutrients ?? {}, meta.serving);
      if (problems.length && !input.accept_check_failures) {
        throw new FoodError(`These values don't add up: ${problems.join(" ")} Check the source; if they're right, pass accept_check_failures with the reason.`);
      }
      if (problems.length) warnings.push(`Saved despite: ${problems.join(" ")}`);
      if (!meta.nutrients || meta.nutrients.calories === undefined) warnings.push("No calories yet: the food counts as an estimate until it has them.");
    }

    if (photoRef && meta.sources?.some((src) => src.ref === photoRef)) {
      const kept = await this.vault.photos.keep(photoRef, { date: now.slice(0, 10), name: `${meta.slug}-label` });
      for (const src of meta.sources ?? []) if (src.ref === photoRef) src.ref = kept;
    }

    if (input.pending !== undefined) meta.pending = input.pending ?? undefined;
    if (input.pending_note !== undefined) meta.pending_note = input.pending_note ?? undefined;
    if (!meta.pending) meta.pending_note = undefined;

    meta.revision = (meta.revision ?? 0) + 1;
    meta.updated = now;
    const rel = existing?.path ?? this.freshPath(meta.slug);
    meta.slug = path.basename(rel, ".md");
    if (before) await this.history.keep(`foods/${meta.slug}`, before, { always: true });
    await this.write(rel, meta, body);
    return { food: meta, created: !existing, warnings, basis: await this.basis(meta) };
  }

  private freshPath(slug: string): string {
    let rel = `${FOODS_DIR}/${slug}.md`;
    for (let i = 2; existsSync(this.vault.p(rel)); i++) rel = `${FOODS_DIR}/${slug}-${i}.md`;
    return rel;
  }

  private async write(rel: string, meta: FoodMeta, body: string): Promise<void> {
    await atomicWrite(this.vault.p(rel), stringifyDoc(orderMeta(meta), body));
    const s = await stat(this.vault.p(rel));
    this.cache.set(rel, { food: { meta, body, path: rel }, mtime: s.mtimeMs, size: s.size });
  }

  /** How many servings `qty` `unit` of a food is, and its weight when known. */
  async amount(ref: string, qty: number, unit?: string): Promise<{ servings: number; grams?: number }> {
    return amountOf(await this.resolveRef(ref), qty, unit);
  }

  /** The nutrients in `qty` `unit` of a food (a composite's summed from its parts). */
  async nutrientsOf(ref: string, qty = 1, unit?: string, seen: string[] = []): Promise<Resolved> {
    const food = await this.resolveRef(ref);
    if (seen.includes(food.slug)) throw new FoodError(`"${food.slug}" contains itself (${[...seen, food.slug].join(" → ")}).`);
    const { servings, grams } = amountOf(food, qty, unit);
    if (food.kind === "composite") {
      const total: Nutrients = {};
      let estimated = false;
      let pending = !!food.pending;
      for (const c of food.components ?? []) {
        const part = await this.nutrientsOf(c.food, c.qty * servings, c.unit, [...seen, food.slug]);
        addNutrients(total, part.nutrients);
        estimated ||= part.estimated;
        pending ||= part.pending;
      }
      return { nutrients: total, servings, grams, estimated, pending };
    }
    const nutrients: Nutrients = {};
    addNutrients(nutrients, food.nutrients ?? {}, servings);
    return { nutrients, servings, grams, estimated: sourceOf(food, "calories")?.type === "ai-estimate" || food.nutrients?.calories === undefined, pending: !!food.pending };
  }

  /** Exact when no label nutrient it has rests on an AI estimate (and it has calories). */
  async basis(food: FoodMeta, seen: string[] = []): Promise<Basis> {
    if (food.kind === "composite") {
      for (const c of food.components ?? []) {
        if (seen.includes(c.food)) continue;
        const part = await this.get(parseFoodRef(c.food).slug);
        if (!part || (await this.basis(part.meta, [...seen, food.slug])) === "estimated") return "estimated";
      }
      return "exact";
    }
    if (food.nutrients?.calories === undefined) return "estimated";
    return LABEL_NUTRIENTS.some((id) => food.nutrients?.[id] !== undefined && sourceOf(food, id)?.type === "ai-estimate") ? "estimated" : "exact";
  }

  /** Every entry that logs a food (any version), newest first. */
  /** How many entries and recipes log a food by its serving (so changing the serving would change them). */
  private async servingUses(slug: string): Promise<number> {
    const recipes = (await this.all()).filter((f) => (f.meta.components ?? []).some((c) => parseFoodRef(c.food).slug === slug));
    return this.usesOf(slug).length + recipes.length;
  }

  usesOf(slug: string): { id: string; occurred: string; title: string }[] {
    return this.vault.allEntries().filter((e) => (e.meta.intake ?? []).some((i: any) => parseFoodRef(String(i.food)).slug === slug))
      .map((e) => ({ id: e.meta.id, occurred: e.meta.occurred, title: e.meta.title }))
      .sort((a, b) => b.occurred.localeCompare(a.occurred));
  }

  /** How many entries log each food (one pass). */
  useCounts(): Map<string, number> {
    const counts = new Map<string, number>();
    for (const e of this.vault.allEntries()) {
      for (const slug of uniq((e.meta.intake ?? []).map((i: any) => parseFoodRef(String(i.food)).slug))) counts.set(slug, (counts.get(slug) ?? 0) + 1);
    }
    return counts;
  }

  /** A food with its sources, revisions and uses. */
  async read(slug: string) {
    const food = await this.require(slug);
    const versions = await this.history.list(`foods/${food.meta.slug}`);
    const per = await this.nutrientsOf(food.meta.slug);
    return {
      food: food.meta,
      notes: food.body || undefined,
      basis: await this.basis(food.meta),
      nutrients: roundAll(per.nutrients),
      nutrient_sources: Object.fromEntries(Object.keys(per.nutrients).map((id) => [id, food.meta.kind === "composite" ? "components" : sourceOf(food.meta, id)?.key ?? "?"])),
      revisions: versions,
      uses: this.usesOf(food.meta.slug),
      path: food.path,
    };
  }

  /** An earlier revision of a food (a file from read's `revisions`). */
  async revision(slug: string, file: string): Promise<Food> {
    const food = await this.require(slug);
    return parseFood(food.path, await this.history.read(`foods/${food.meta.slug}`, file));
  }

  /**
   * Folds `from` into `into`: its name and aliases become aliases, entries and recipes that log it
   * point at `into`, and its file goes to .llacer/trash (a redirect keeps old references working).
   */
  async merge(from: string, into: string, opts: { dry_run?: boolean } = {}): Promise<{ dry_run: boolean; from: string; into: string; entries: number; recipes: string[]; added_aliases: string[]; trashed?: string }> {
    const a = await this.require(from);
    const b = await this.require(into);
    if (a.meta.slug === b.meta.slug) throw new FoodError("Those are the same food.");
    const entries = this.usesOf(a.meta.slug);
    const recipes = (await this.all()).filter((f) => (f.meta.components ?? []).some((c) => parseFoodRef(c.food).slug === a.meta.slug));
    const result = { from: a.meta.slug, into: b.meta.slug, entries: entries.length, recipes: recipes.map((r) => r.meta.slug), added_aliases: uniq([a.meta.name, ...(a.meta.aliases ?? [])]).filter((x) => normName(x) !== normName(b.meta.name) && !(b.meta.aliases ?? []).some((y) => normName(y) === normName(x))) };
    if (opts.dry_run) return { dry_run: true, ...result };
    await this.upsert({ slug: b.meta.slug, aliases: result.added_aliases });
    for (const r of recipes) {
      const meta = structuredClone(r.meta);
      meta.components = meta.components!.map((c) => (parseFoodRef(c.food).slug === a.meta.slug ? { ...c, food: b.meta.slug } : c));
      await this.write(r.path, meta, r.body);
    }
    for (const e of entries) await this.vault.repointIntake(e.id, a.meta.slug, b.meta.slug);
    await this.vault.plans.renameFood(a.meta.slug, b.meta.slug);
    this.redirects = { ...(this.redirects ?? {}), [a.meta.slug]: b.meta.slug };
    await atomicWrite(this.redirectsPath, JSON.stringify(this.redirects, null, 2) + "\n");
    const trashed = await this.vault.trashFile(a.path, "foods");
    this.cache.delete(a.path);
    return { dry_run: false, ...result, trashed };
  }

  /** Foods waiting for a web lookup, most used first. */
  async pending(): Promise<{ slug: string; name: string; brand?: string; note?: string; uses: number; updated: string }[]> {
    const counts = this.useCounts();
    return (await this.all()).filter((f) => f.meta.pending)
      .map((f) => ({ slug: f.meta.slug, name: f.meta.name, brand: f.meta.brand, note: f.meta.pending_note, uses: counts.get(f.meta.slug) ?? 0, updated: f.meta.updated }))
      .sort((a, b) => b.uses - a.uses || a.updated.localeCompare(b.updated));
  }
}

// --- Amounts ---------------------------------------------------------------------------------

/** How many servings `qty` `unit` is: a serving, a named portion, or a weight/volume. */
export function amountOf(food: FoodMeta, qty: number, unit?: string): { servings: number; grams?: number } {
  if (!Number.isFinite(qty) || qty < 0) throw new FoodError(`Amount must be a number ≥ 0 (got ${qty}).`);
  const s = food.serving;
  const perServingG = s.g;
  const grams = (servings: number) => (perServingG ? servings * perServingG : undefined);
  const u = unit?.trim();
  if (!u || /^servings?$/i.test(u) || normName(u) === normName(s.label) || normName(`1 ${u}`) === normName(s.label)) {
    return { servings: qty, grams: grams(qty) };
  }
  const portion = (food.portions ?? []).find((p) => normName(p.label) === normName(u) || normName(p.label) === normName(`1 ${u}`))
    ?? (food.portions ?? []).find((p) => normName(p.label).split(" ").includes(normName(u)));
  if (portion) {
    const per = portion.servings ?? (portion.g && perServingG ? portion.g / perServingG : portion.ml && s.ml ? portion.ml / s.ml : undefined);
    if (per === undefined) throw new FoodError(`"${portion.label}" of ${food.name} has no weight to compare with its serving.`);
    return { servings: qty * per, grams: portion.g ? qty * portion.g : grams(qty * per) };
  }
  const kind = unitKind(u);
  if (kind === "mass") {
    const g = toGrams(qty, u)!;
    if (perServingG) return { servings: g / perServingG, grams: g };
    throw new FoodError(`${food.name}'s serving (${s.label}) has no weight, so "${qty} ${u}" can't be measured. Give servings, or add the serving's grams (food_upsert).`);
  }
  if (kind === "volume") {
    const ml = toMl(qty, u)!;
    if (s.ml) return { servings: ml / s.ml, grams: grams(ml / s.ml) };
    throw new FoodError(`${food.name}'s serving (${s.label}) has no volume, so "${qty} ${u}" can't be measured. Give servings, or add the serving's ml (food_upsert).`);
  }
  // "1 sandwich" for a serving of "1 sandwich (219 g)": the unit names the serving.
  if (normName(s.label).split(" ").includes(normName(u))) return { servings: qty, grams: grams(qty) };
  const known = [s.label, ...(food.portions ?? []).map((p) => p.label)].join(", ");
  throw new FoodError(`"${u}" isn't a known amount of ${food.name}. Use servings, a weight or volume, or one of: ${known} (add a portion with food_upsert).`);
}

// --- Checks ----------------------------------------------------------------------------------

/**
 * Values that can't be right: negative, a nutrient heavier than the serving, or calories that don't
 * match the macronutrients (Atwater: 4 kcal/g protein and carbs, 9 fat, 7 alcohol; fiber ~2,
 * sugar alcohols ~2.4), allowing for label rounding.
 */
export function checkNutrients(n: Nutrients, serving: Portion): string[] {
  const out: string[] = [];
  for (const [id, v] of Object.entries(n)) {
    if (typeof v !== "number" || !Number.isFinite(v)) out.push(`${id} isn't a number.`);
    else if (v < 0) out.push(`${id} is negative.`);
  }
  if (out.length) return out;
  if (serving.g) {
    let massG = 0;
    for (const [id, v] of Object.entries(n)) {
      const def = nutrient(id);
      if (!def || def.unit === "kcal") continue;
      const g = convertNutrientUnit(v, def.unit, "g")!;
      if (g > serving.g * 1.02) out.push(`${def.name} (${v} ${def.unit}) weighs more than the serving (${serving.g} g).`);
      if (["total_fat", "total_carbohydrate", "protein", "water", "alcohol"].includes(id)) massG += g;
    }
    if (massG > serving.g * 1.05) out.push(`Fat, carbohydrate, protein, water and alcohol add up to ${Math.round(massG)} g, more than the serving (${serving.g} g).`);
  }
  const { calories, protein, total_fat: fat, total_carbohydrate: carbs } = n;
  if (calories !== undefined && protein !== undefined && fat !== undefined && carbs !== undefined) {
    const fiber = n.dietary_fiber ?? 0;
    const polyols = n.sugar_alcohol ?? 0;
    const est = 4 * protein + 9 * fat + 7 * (n.alcohol ?? 0) + 4 * Math.max(0, carbs - fiber - polyols) + 2 * fiber + 2.4 * polyols;
    if (Math.abs(calories - est) > Math.max(25, 0.25 * Math.max(calories, est))) {
      out.push(`Calories (${calories}) don't match the protein, fat and carbohydrate (about ${Math.round(est)} kcal).`);
    }
  }
  return out;
}

// --- Files -----------------------------------------------------------------------------------

function parseFood(rel: string, text: string): Food {
  const { meta, body } = parseDoc<FoodMeta>(text);
  const slug = path.basename(rel, ".md");
  if (!meta.name) throw new Error("missing name");
  for (const k of ["created", "updated"] as const) if (meta[k] != null) meta[k] = String(meta[k]);
  meta.slug = slug;
  meta.kind = (FOOD_KINDS as readonly string[]).includes(meta.kind) ? meta.kind : "generic";
  meta.serving = meta.serving && typeof meta.serving === "object" ? meta.serving : { label: String(meta.serving ?? "1 serving") };
  meta.serving.label = String(meta.serving.label ?? "1 serving");
  meta.aliases = (meta.aliases ?? []).map(String);
  meta.revision = Number(meta.revision ?? 1);
  if (meta.nutrients) {
    for (const [k, v] of Object.entries(meta.nutrients)) {
      const x = Number(v);
      if (Number.isFinite(x)) meta.nutrients[k] = x;
      else delete meta.nutrients[k];
    }
  }
  return { meta, body, path: rel };
}

/** The keys in reading order, so hand-editing in Obsidian is easy. */
function orderMeta(m: FoodMeta): Record<string, any> {
  const { slug: _slug, name, brand, kind, aliases, serving, portions, nutrients, components, sources, nutrient_sources, version, revision, pending, pending_note, created, updated, ...rest } = m;
  const ordered = nutrients ? Object.fromEntries(NUTRIENT_IDS.filter((id) => id in nutrients).map((id) => [id, nutrients[id]])) : undefined;
  return { name, brand, kind, aliases, serving, portions, nutrients: ordered, components, sources, nutrient_sources, version, revision, pending, pending_note, created, updated, ...rest };
}

function cleanPortion(p: Portion): Portion {
  const out: Portion = { label: String(p.label ?? "").trim() || "1 serving" };
  if (p.g !== undefined && p.g !== null) out.g = Number(p.g);
  if (p.ml !== undefined && p.ml !== null) out.ml = Number(p.ml);
  if (p.servings !== undefined && p.servings !== null) out.servings = Number(p.servings);
  for (const k of ["g", "ml", "servings"] as const) if (out[k] !== undefined && !(out[k]! > 0)) throw new FoodError(`A portion's ${k} must be more than 0.`);
  return out;
}

function mergePortions(old: Portion[], add: Portion[]): Portion[] {
  const out = [...old];
  for (const p of add) {
    const i = out.findIndex((x) => normName(x.label) === normName(p.label));
    if (i >= 0) out[i] = p;
    else out.push(p);
  }
  return out;
}

/** Adds a source (or finds the same one), returning its key. */
function addSource(list: FoodSource[], s: Omit<FoodSource, "key">, reuseType = false): string {
  const same = list.find((x) => x.type === s.type && (reuseType || ((x.ref ?? "") === (s.ref ?? "") && (x.title ?? "") === (s.title ?? ""))));
  if (same) {
    if (s.retrieved) same.retrieved = s.retrieved;
    return same.key;
  }
  const base = s.type === "usda-fdc" ? "usda" : s.type === "ai-estimate" ? "estimate" : s.type;
  let key = base;
  for (let i = 2; list.some((x) => x.key === key); i++) key = `${base}-${i}`;
  list.push(prune({ key, ...s }));
  return key;
}

function prune<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== "")) as T;
}

/** The source a nutrient's value came from. */
export function sourceOf(food: FoodMeta, id: string): FoodSource | undefined {
  const key = food.nutrient_sources?.[id] ?? food.sources?.[0]?.key;
  return food.sources?.find((s) => s.key === key);
}
