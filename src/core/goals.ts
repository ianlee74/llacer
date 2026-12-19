// Health goals: one markdown file per goal under goals/, set in conversation ("lose 15 lb by March",
// "at least 160 g of protein a day", "150 active minutes a week") and scored from what entries log.
//
//   goals/<slug>.md                          a goal: kind, status, target(s), where a budget came from
//   .llacer/history/goals/<slug>/<stamp>.md  the goal before each change
//
// A nutrient or exercise goal's targets are a schedule: each row applies from its date, so a past day
// is scored against the target in effect then. Weight goals are scored on the smoothed trend.
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { parseDoc, stringifyDoc } from "./frontmatter.ts";
import { addDays, localIso, today } from "./time.ts";
import { atomicWrite, isGuideFile, safeSlug, slugify, ulid } from "./util.ts";
import { FoodError } from "./foods.ts";
import { healthSummary, weighIns, weightTrend, type HealthSummary } from "./health.ts";
import { History } from "./work.ts";
import { nutrient, roundNutrient } from "../shared/nutrients.ts";
import { kgToLb, lbToKg, parseWeight } from "../shared/units.ts";
import type { LocalVault } from "./vault.ts";

export const GOALS_DIR = "goals";
export const GOAL_KINDS = ["weight", "nutrient", "exercise"] as const;
export type GoalKind = (typeof GOAL_KINDS)[number];
export const GOAL_STATUSES = ["active", "paused", "achieved", "dropped"] as const;
export type GoalStatus = (typeof GOAL_STATUSES)[number];
export const EXERCISE_METRICS = ["minutes", "sessions", "kcal"] as const;
export type ExerciseMetric = (typeof EXERCISE_METRICS)[number];

/** Activity factors for Mifflin-St Jeor: how much more than resting a day burns. */
export const ACTIVITY_LEVELS = { sedentary: 1.2, light: 1.375, moderate: 1.55, active: 1.725, "very-active": 1.9 } as const;
export type ActivityLevel = keyof typeof ACTIVITY_LEVELS;
/** Body fat, roughly: 1 kg ≈ 7,700 kcal (1 lb ≈ 3,500). */
export const KCAL_PER_KG = 7700;
/** The adaptive estimate needs this many days with food logged in the last WINDOW. */
export const MEASURED_MIN_DAYS = 21;
export const MEASURED_WINDOW = 28;
/** A measured burn this far from the one in use becomes a proposal. */
export const PROPOSAL_GAP = 150;
/** Budgets under these get a warning (the usual medical floors without supervision). */
export const CALORIE_FLOOR = { female: 1200, male: 1500 } as const;
/** Losing (or gaining) more than this share of body weight a week gets a warning. */
export const MAX_RATE_SHARE = 0.01;
/** Protein suggested with a weight goal, per lb of goal weight. */
export const PROTEIN_PER_LB = 0.8;
/** The rate assumed for a weight goal with neither a date nor a rate: 1 lb a week. */
const DEFAULT_RATE_KG_WEEK = lbToKg(1);
/** Days of trend the pace is fitted over. */
const PACE_DAYS = 14;
/** How far back progress reads (streaks longer than this show as this long). */
const HISTORY_DAYS = 90;

export class GoalError extends FoodError {}

/** A target from a date on. Nutrient amounts are in the nutrient's unit; per_kg scales with the weight trend. */
export interface TargetRow {
  from: string;
  min?: number;
  max?: number;
  per_kg_min?: number;
  per_kg_max?: number;
}

export interface WeightTarget {
  kg: number;
  by?: string;
  rate_kg_week?: number;
  /** The trend when the goal started. */
  start_kg: number;
}

/** Where a calorie budget came from: the burn estimate it was set against. */
export interface GoalBasis {
  tdee: number;
  source: "formula" | "measured";
  /** Budget = tdee − deficit (negative while gaining). */
  deficit?: number;
  /** A measured burn the user said no to, so the same proposal isn't raised again. */
  declined?: number;
}

export interface GoalMeta {
  id: string;
  slug: string;
  name: string;
  kind: GoalKind;
  status: GoalStatus;
  started: string;
  ended?: string;
  target?: WeightTarget;
  schedule?: TargetRow[];
  nutrient?: string;
  exercise?: ExerciseMetric;
  derived_from?: string;
  basis?: GoalBasis;
  created: string;
  updated: string;
}

export interface Goal {
  meta: GoalMeta;
  body: string;
  path: string;
}

export interface GoalInput {
  slug?: string;
  name?: string;
  kind?: GoalKind;
  status?: GoalStatus;
  /** Your words for the goal, kept as its text (replaces it). */
  note?: string;
  /** The day a new goal starts, or a changed target takes effect (default today). */
  from?: string;
  // weight
  target_weight?: string | number;
  by?: string | null;
  rate_per_week?: string | number | null;
  // nutrient / exercise
  nutrient?: string;
  exercise?: ExerciseMetric;
  min?: number | null;
  max?: number | null;
  per_kg_min?: number | null;
  per_kg_max?: number | null;
  per_lb_min?: number | null;
  per_lb_max?: number | null;
  derived_from?: string;
  basis?: Partial<GoalBasis> | null;
  /** The user said no to a measured burn (a proposal): remember it. */
  declined_tdee?: number;
  dry_run?: boolean;
}

/** A goal llacer suggests (a calorie budget or protein target after a weight goal); goal_set saves one. */
export interface GoalSuggestion {
  name: string;
  kind: "nutrient";
  nutrient: string;
  min?: number;
  max?: number;
  derived_from: string;
  basis?: GoalBasis;
  why: string;
}

// --- Profile and burn estimates -------------------------------------------------------------

export interface Profile {
  /** The people record with `relationship: self`. */
  self?: string;
  sex?: "female" | "male";
  birthday?: string;
  age?: number;
  height_cm?: number;
  activity?: ActivityLevel;
  factor?: number;
  /** The weight trend on the day. */
  weight_kg?: number;
  /** What a formula estimate still needs, as field names on the self record (or "self", "weight"). */
  missing: string[];
}

/** The profile on a day: the self record's birthday, gender, height and activity, plus the weight trend. */
export function profile(vault: LocalVault, day = today()): Profile {
  const self = vault.allTopics().find((t) => t.meta.type === "people" && (t.meta as any).relationship === "self");
  const m = (self?.meta ?? {}) as Record<string, any>;
  const sex = m.gender === "female" || m.gender === "male" ? m.gender : undefined;
  const birthday = typeof m.birthday === "string" && /^\d{4}-\d{2}-\d{2}$/.test(m.birthday) ? m.birthday : undefined;
  const height = Number(m.height);
  const height_cm = Number.isFinite(height) && height > 50 && height < 260 ? height : undefined;
  const activity = typeof m.activity === "string" && m.activity in ACTIVITY_LEVELS ? (m.activity as ActivityLevel) : undefined;
  const weight_kg = trendOn(vault, day);
  const missing: string[] = [];
  if (!self) missing.push("self");
  if (!sex) missing.push("gender");
  if (!birthday) missing.push("birthday");
  if (!height_cm) missing.push("height");
  if (!activity) missing.push("activity");
  if (weight_kg === undefined) missing.push("weight");
  return prune({
    self: self?.meta.slug, sex, birthday, age: birthday ? ageOn(birthday, day) : undefined, height_cm, activity,
    factor: activity ? ACTIVITY_LEVELS[activity] : undefined, weight_kg, missing,
  }) as Profile;
}

/** Calories burned a day by formula: Mifflin-St Jeor BMR × the activity factor (undefined while the profile is incomplete). */
export function formulaTdee(p: Profile): { bmr: number; tdee: number } | undefined {
  if (!p.sex || p.age === undefined || !p.height_cm || !p.factor || p.weight_kg === undefined) return undefined;
  const bmr = 10 * p.weight_kg + 6.25 * p.height_cm - 5 * p.age + (p.sex === "male" ? 5 : -161);
  return { bmr: Math.round(bmr), tdee: Math.round(bmr * p.factor) };
}

export interface MeasuredTdee {
  tdee?: number;
  days_logged: number;
  /** The share of the calories counted that rest on estimates, 0..1. */
  estimated_share: number;
  change_kg?: number;
  from: string;
  to: string;
  /** Why there's no estimate yet. */
  reason?: string;
}

/**
 * Calories burned a day, measured: over the last 28 days before `day`, the average intake on days
 * with food logged, less what the weight trend says was stored (or plus what was lost).
 */
export function measuredTdee(vault: LocalVault, s: HealthSummary, day: string): MeasuredTdee {
  const from = addDays(day, -MEASURED_WINDOW);
  const to = addDays(day, -1);
  const eaten = s.days.filter((t) => t.day >= from && t.day <= to && t.items > 0);
  const base = { days_logged: eaten.length, from, to, estimated_share: 0 };
  if (!eaten.length) return { ...base, reason: `No food logged in the last ${MEASURED_WINDOW} days.` };
  const kcal = eaten.reduce((a, t) => a + t.calories_in, 0);
  base.estimated_share = Math.round((eaten.reduce((a, t) => a + t.calories_in * t.estimated_share, 0) / (kcal || 1)) * 100) / 100;
  if (eaten.length < MEASURED_MIN_DAYS) return { ...base, reason: `Needs food logged on ${MEASURED_MIN_DAYS} of the last ${MEASURED_WINDOW} days (${eaten.length} so far).` };
  const trend = new Map(weightTrend(vault, to).map((x) => [x.day, x.trend]));
  const start = trend.get(addDays(from, -1)) ?? trend.get(from);
  const end = trend.get(to);
  if (start === undefined || end === undefined) return { ...base, reason: "Needs a weight trend over the same 28 days (weigh-ins from before then)." };
  const change = end - start;
  const tdee = Math.round(kcal / eaten.length - (change * KCAL_PER_KG) / MEASURED_WINDOW);
  return { ...base, tdee, change_kg: Math.round(change * 100) / 100 };
}

// --- The library ----------------------------------------------------------------------------

export class Goals {
  private cache = new Map<string, { goal: Goal; mtime: number; size: number }>();
  private loadedAt = 0;
  private vault: LocalVault;
  constructor(vault: LocalVault) {
    this.vault = vault;
  }

  get dir() { return this.vault.p(GOALS_DIR); }
  private get history() { return this.vault.history as History; }

  /** Every goal (a handful of small files, read synchronously so the timeline can include them). */
  all(): Goal[] {
    if (Date.now() - this.loadedAt < 1000) return [...this.cache.values()].map((c) => c.goal);
    const live = new Set<string>();
    let names: string[] = [];
    try {
      names = readdirSync(this.dir).filter((n) => n.endsWith(".md") && !isGuideFile(n));
    } catch {
      names = [];
    }
    for (const name of names) {
      const rel = `${GOALS_DIR}/${name}`;
      live.add(rel);
      try {
        const s = statSync(this.vault.p(rel));
        const hit = this.cache.get(rel);
        if (hit && hit.mtime === s.mtimeMs && hit.size === s.size) continue;
        this.cache.set(rel, { goal: parseGoal(rel, readFileSync(this.vault.p(rel), "utf8")), mtime: s.mtimeMs, size: s.size });
      } catch (err: any) {
        console.error(`llacer: cannot read ${rel}: ${err.message}`);
      }
    }
    for (const rel of this.cache.keys()) if (!live.has(rel)) this.cache.delete(rel);
    this.loadedAt = Date.now();
    return [...this.cache.values()].map((c) => c.goal).sort((a, b) => a.meta.started.localeCompare(b.meta.started) || a.meta.slug.localeCompare(b.meta.slug));
  }

  get(slug: string): Goal | undefined {
    return this.all().find((g) => g.meta.slug === slug);
  }

  require(slug: string): Goal {
    const g = this.get(slug);
    if (!g) throw new GoalError(`No goal "${slug}". goal_list shows them.`);
    return g;
  }

  list(status?: GoalStatus | "all"): Goal[] {
    return this.all().filter((g) => !status || status === "all" || g.meta.status === status);
  }

  /** Goals in force on a day: started by then and not ended before it (paused goals don't count). */
  activeOn(day: string): Goal[] {
    return this.all().filter((g) => g.meta.started <= day && (g.meta.ended ? g.meta.ended >= day : g.meta.status === "active"));
  }

  /** The nutrient targets in force on a day, by nutrient (per-kg targets use that day's weight trend). */
  targetsOn(day: string, trendKg?: number): Record<string, { min?: number; max?: number; goal: string }> {
    const out: Record<string, { min?: number; max?: number; goal: string }> = {};
    for (const g of this.activeOn(day)) {
      if (g.meta.kind !== "nutrient" || !g.meta.nutrient) continue;
      const t = targetOn(g.meta, day, trendKg);
      if (t) out[g.meta.nutrient] = { ...t, goal: g.meta.slug };
    }
    return out;
  }

  /** Goals on the timeline: when each started, was reached and was dropped. */
  dates(): { id: string; date: string; kind: string; title: string; goal: string }[] {
    const out: { id: string; date: string; kind: string; title: string; goal: string }[] = [];
    for (const g of this.all()) {
      const { slug, name, started, ended, status } = g.meta;
      out.push({ id: `goal:${slug}#started`, date: started, kind: "goal", title: `Goal set: ${name}`, goal: slug });
      if (ended && status === "achieved") out.push({ id: `goal:${slug}#achieved`, date: ended, kind: "goal", title: `Goal reached: ${name}`, goal: slug });
      if (ended && status === "dropped") out.push({ id: `goal:${slug}#dropped`, date: ended, kind: "goal", title: `Goal dropped: ${name}`, goal: slug });
    }
    return out;
  }

  /**
   * Creates or changes a goal. A changed nutrient or exercise target adds a schedule row from
   * `from`, so earlier days keep the target they had. A new weight goal comes back with suggested
   * calorie and protein goals (not saved) and any warnings.
   */
  async set(input: GoalInput): Promise<{ goal: GoalMeta; created: boolean; dry_run?: boolean; warnings: string[]; suggestions?: GoalSuggestion[]; needs?: string[]; tdee?: { formula?: number; measured?: number } }> {
    const existing = input.slug ? this.get(slugify(input.slug)) : undefined;
    if (input.slug && !existing && !input.kind) throw new GoalError(`No goal "${input.slug}". To create one, give its kind.`);
    const kind = existing?.meta.kind ?? input.kind;
    if (!kind || !(GOAL_KINDS as readonly string[]).includes(kind)) throw new GoalError(`kind must be one of ${GOAL_KINDS.join(", ")}`);
    if (input.kind && existing && input.kind !== existing.meta.kind) throw new GoalError(`"${existing.meta.slug}" is a ${existing.meta.kind} goal; a goal's kind can't change. Close it and set a new one.`);
    const now = localIso();
    const day = input.from ? isoDay(input.from) : today();
    const warnings: string[] = [];
    const meta: GoalMeta = existing
      ? structuredClone(existing.meta)
      : { id: `goal_${ulid().slice(-10).toLowerCase()}`, slug: "", name: "", kind, status: "active", started: day, created: now, updated: now };
    if (input.status) {
      if (!(GOAL_STATUSES as readonly string[]).includes(input.status)) throw new GoalError(`status must be one of ${GOAL_STATUSES.join(", ")}`);
      applyStatus(meta, input.status, day);
    }

    if (kind === "weight") {
      const w = meta.target ?? ({} as WeightTarget);
      if (input.target_weight !== undefined) w.kg = round2(weightKg(input.target_weight));
      if (input.by !== undefined) w.by = input.by === null ? undefined : isoDay(input.by);
      if (input.rate_per_week !== undefined) w.rate_kg_week = input.rate_per_week === null ? undefined : round2(Math.abs(weightKg(input.rate_per_week, true)));
      if (!existing) {
        const start = trendOn(this.vault, day) ?? weighIns(this.vault).at(-1)?.kg;
        if (start === undefined) throw new GoalError("A weight goal needs a starting weight: log a weigh-in first (e.g. weight: \"182.4 lb\" on an entry).");
        w.start_kg = round2(start);
      }
      if (w.kg === undefined) throw new GoalError("A weight goal needs target_weight (e.g. \"168 lb\").");
      if (w.by && w.by <= meta.started) throw new GoalError("by must be after the goal starts.");
      meta.target = prune(w) as WeightTarget;
      meta.name = input.name?.trim() || meta.name || weightName(meta.target);
    } else {
      if (kind === "nutrient") {
        const id = input.nutrient ?? meta.nutrient;
        if (!id || !nutrient(id)) throw new GoalError(`A nutrient goal needs a nutrient from the catalog (calories, protein, dietary_fiber, sodium…); "${id ?? ""}" isn't one.`);
        if (existing && input.nutrient && input.nutrient !== existing.meta.nutrient) throw new GoalError("A goal's nutrient can't change. Close it and set a new one.");
        meta.nutrient = id;
      } else {
        const metric = input.exercise ?? meta.exercise ?? "minutes";
        if (!(EXERCISE_METRICS as readonly string[]).includes(metric)) throw new GoalError(`exercise must be one of ${EXERCISE_METRICS.join(", ")}`);
        meta.exercise = metric;
      }
      const row = targetRow(input, day);
      if (row) {
        if (kind === "exercise" && (row.per_kg_min !== undefined || row.per_kg_max !== undefined)) throw new GoalError("An exercise goal takes min (a week's total), not a per-weight target.");
        const rows = (meta.schedule ?? []).filter((r) => r.from !== row.from && r.from < row.from);
        meta.schedule = [...rows, row];
      }
      if (!meta.schedule?.length) throw new GoalError(kind === "exercise" ? "An exercise goal needs min: the week's total to reach." : "A nutrient goal needs min, max or both (or per_lb_min / per_kg_min…).");
      meta.name = input.name?.trim() || (row && !input.name && existing && existing.meta.name === autoName(existing.meta) ? "" : meta.name) || autoName(meta);
    }

    if (input.derived_from !== undefined) meta.derived_from = input.derived_from || undefined;
    if (input.basis !== undefined) {
      if (input.basis === null) meta.basis = undefined;
      else {
        const tdee = Number(input.basis.tdee ?? meta.basis?.tdee);
        if (!Number.isFinite(tdee) || tdee < 800) throw new GoalError("basis.tdee must be the calories burned a day the budget was set against.");
        meta.basis = prune({ ...meta.basis, ...input.basis, tdee: Math.round(tdee), source: input.basis.source ?? meta.basis?.source ?? "formula", declined: undefined }) as GoalBasis;
      }
    }
    if (input.declined_tdee !== undefined) {
      if (!meta.basis) throw new GoalError("declined_tdee applies to a calorie budget with a basis.");
      meta.basis.declined = Math.round(input.declined_tdee);
    }

    if (!existing) meta.slug = this.freshSlug(safeSlug(slugify(input.slug || meta.name)));
    let suggestions: GoalSuggestion[] | undefined;
    let needs: string[] | undefined;
    let tdee: { formula?: number; measured?: number } | undefined;
    if (kind === "weight" && meta.target) {
      const s = await this.suggest(meta, day);
      warnings.push(...s.warnings);
      if (!existing || input.target_weight !== undefined || input.by !== undefined || input.rate_per_week !== undefined) suggestions = s.suggestions;
      needs = s.needs.length ? s.needs : undefined;
      tdee = s.tdee;
    }
    if (kind === "nutrient" && meta.nutrient === "calories") warnings.push(...this.floorWarnings(meta, day));

    meta.updated = now;
    if (input.dry_run) return prune({ goal: meta, created: !existing, dry_run: true, warnings, suggestions, needs, tdee });
    const rel = existing?.path ?? `${GOALS_DIR}/${meta.slug}.md`;
    if (existing) await this.history.keep(`goals/${meta.slug}`, await readFile(this.vault.p(rel), "utf8"), { always: true });
    const body = input.note !== undefined ? input.note.trim() : existing?.body ?? "";
    await this.write(rel, meta, body);
    return prune({ goal: meta, created: !existing, warnings, suggestions, needs, tdee });
  }

  /** Marks a goal achieved, dropped or paused (or active again), with an optional note added to its text. */
  async close(slug: string, status: GoalStatus, opts: { note?: string; on?: string } = {}): Promise<GoalMeta> {
    const g = this.require(slug);
    if (!(GOAL_STATUSES as readonly string[]).includes(status)) throw new GoalError(`status must be one of ${GOAL_STATUSES.join(", ")}`);
    const meta = structuredClone(g.meta);
    applyStatus(meta, status, opts.on ? isoDay(opts.on) : today());
    meta.updated = localIso();
    const note = opts.note?.trim() ? `${(opts.on ? isoDay(opts.on) : today())}: ${opts.note.trim()}` : "";
    await this.history.keep(`goals/${meta.slug}`, await readFile(this.vault.p(g.path), "utf8"), { always: true });
    await this.write(g.path, meta, [g.body.trim(), note].filter(Boolean).join("\n\n"));
    return meta;
  }

  /** Suggested calorie and protein goals for a weight goal, with the burn estimate and warnings. */
  async suggest(goal: GoalMeta, day = today()): Promise<{ suggestions: GoalSuggestion[]; warnings: string[]; needs: string[]; tdee: { formula?: number; measured?: number } }> {
    const w = goal.target!;
    const p = profile(this.vault, day);
    const formula = formulaTdee(p)?.tdee;
    const s = await healthSummary(this.vault, { from: addDays(day, -MEASURED_WINDOW), to: day });
    const measured = measuredTdee(this.vault, s, day).tdee;
    const tdee = measured ?? formula;
    const now = p.weight_kg ?? w.start_kg;
    const dir = Math.sign(w.kg - now) || -1;
    const rate = rateKgWeek(w, now, day) ?? DEFAULT_RATE_KG_WEEK;
    const warnings: string[] = [];
    if (!w.by && !w.rate_kg_week) warnings.push(`No date or rate given: suggestions assume ${fmtWeight(DEFAULT_RATE_KG_WEEK)} a week.`);
    if (rate > now * MAX_RATE_SHARE) warnings.push(`That's ${fmtWeight(rate)} a week, more than 1% of body weight (${fmtWeight(now * MAX_RATE_SHARE)}); a later date would be gentler.`);
    const suggestions: GoalSuggestion[] = [];
    if (tdee !== undefined) {
      const deficit = Math.round(((dir < 0 ? 1 : -1) * rate * KCAL_PER_KG) / 7);
      const budget = Math.round((tdee - deficit) / 10) * 10;
      const floor = CALORIE_FLOOR[p.sex ?? "male"];
      if (dir < 0 && budget < floor) warnings.push(`The budget would be ${budget.toLocaleString("en-US")} kcal, under ${floor.toLocaleString("en-US")}; pick a later date or a slower rate.`);
      suggestions.push({
        name: `Calories at most ${budget.toLocaleString("en-US")}`, kind: "nutrient", nutrient: "calories", ...(dir < 0 ? { max: budget } : { min: budget }),
        derived_from: goal.slug || "", basis: { tdee, source: measured !== undefined ? "measured" : "formula", deficit },
        why: `${Math.abs(deficit).toLocaleString("en-US")} ${deficit >= 0 ? "under" : "over"} your ${measured !== undefined ? "measured" : "estimated"} ${tdee.toLocaleString("en-US")} kcal a day, for ${fmtWeight(rate)} a week`,
      });
      if (dir > 0) suggestions[0].name = `Calories at least ${budget.toLocaleString("en-US")}`;
    }
    const protein = Math.round((PROTEIN_PER_LB * kgToLb(w.kg)) / 5) * 5;
    suggestions.push({ name: `Protein at least ${protein} g`, kind: "nutrient", nutrient: "protein", min: protein, derived_from: goal.slug || "", why: `${PROTEIN_PER_LB} g per lb of goal weight` });
    const needs = tdee === undefined ? p.missing : [];
    return { suggestions, warnings, needs, tdee: prune({ formula, measured }) };
  }

  private floorWarnings(meta: GoalMeta, day: string): string[] {
    const row = targetOn(meta, day);
    const p = profile(this.vault, day);
    const floor = CALORIE_FLOOR[p.sex ?? "male"];
    return row?.max !== undefined && row.max < floor ? [`A ${row.max.toLocaleString("en-US")} kcal budget is under ${floor.toLocaleString("en-US")}, the usual floor without a doctor's supervision.`] : [];
  }

  private freshSlug(slug: string): string {
    let s = slug || "goal";
    for (let i = 2; existsSync(this.vault.p(GOALS_DIR, `${s}.md`)); i++) s = `${slug}-${i}`;
    return s;
  }

  private async write(rel: string, meta: GoalMeta, body: string): Promise<void> {
    await atomicWrite(this.vault.p(rel), stringifyDoc(orderMeta(meta), body ? body + "\n" : ""));
    const s = await stat(this.vault.p(rel));
    this.cache.set(rel, { goal: { meta, body, path: rel }, mtime: s.mtimeMs, size: s.size });
  }
}

// --- Progress -------------------------------------------------------------------------------

export interface DayMark { day: string; value?: number; hit: boolean | null; logged: boolean }

export interface GoalProgress {
  slug: string;
  name: string;
  kind: GoalKind;
  status: GoalStatus;
  started: string;
  ended?: string;
  derived_from?: string;
  basis?: GoalBasis;
  weight?: {
    target_kg: number; start_kg: number; trend_kg?: number; by?: string;
    /** How far toward the target the trend has moved, 0..1. */
    progress: number; moved_kg: number; to_go_kg: number;
    /** The trend's slope over the last 14 days, kg a week (negative = losing). */
    pace_kg_week?: number; needed_kg_week?: number; projected?: string;
    pace: "ahead" | "on-track" | "behind" | "reached" | "unknown";
    reached?: string;
    trend: { day: string; kg?: number; trend: number }[];
  };
  nutrient?: {
    nutrient: string; unit: string; min?: number; max?: number;
    today?: { value: number; left?: number; hit: boolean | null };
    recent: DayMark[]; streak: number; hits_7: [number, number]; hits_30: [number, number]; avg_7?: number;
  };
  exercise?: {
    metric: ExerciseMetric; min?: number; week_start: string; days: { day: string; value: number }[];
    total: number; left: number; days_left: number; weeks_met: [number, number];
  };
}

export interface Proposal {
  goal: string;
  weight_goal?: string;
  current_tdee: number;
  measured_tdee: number;
  current: number;
  proposed: number;
  deficit: number;
  days_logged: number;
  estimated_share: number;
  text: string;
  /** The question to-do it was filed as. */
  todo?: string;
}

/**
 * Every goal's progress on a day (default today): weight pace and projection, nutrient hits and
 * streaks, the week's exercise; plus the burn estimates and, when the measured burn has moved away
 * from the one a calorie budget was set against, a proposal (nothing changes until the user says yes).
 */
export async function goalProgress(vault: LocalVault, q: { date?: string; slugs?: string[]; status?: GoalStatus | "all" } = {}) {
  const day = q.date ? isoDay(q.date) : today();
  const goals = vault.goals.list(q.status ?? (q.slugs ? "all" : undefined)).filter((g) => (q.slugs ? q.slugs.includes(g.meta.slug) : q.status ? true : g.meta.status === "active"));
  const s = await healthSummary(vault, { from: addDays(day, -HISTORY_DAYS), to: day, items: true });
  const byDay = new Map(s.days.map((t) => [t.day, t]));
  const trend = weightTrend(vault, day);
  const trendOf = new Map(trend.map((x) => [x.day, x.trend]));
  const out: GoalProgress[] = [];
  for (const g of goals) {
    const m = g.meta;
    const base: GoalProgress = prune({ slug: m.slug, name: m.name, kind: m.kind, status: m.status, started: m.started, ended: m.ended, derived_from: m.derived_from, basis: m.basis });
    if (m.kind === "weight" && m.target) base.weight = weightProgress(m, trend, day);
    if (m.kind === "nutrient" && m.nutrient) base.nutrient = nutrientProgress(m, day, byDay, trendOf);
    if (m.kind === "exercise") base.exercise = exerciseProgress(m, day, s);
    out.push(base);
  }
  const p = profile(vault, day);
  const formula = formulaTdee(p);
  const measured = measuredTdee(vault, s, day);
  return { date: day, goals: out, profile: p, tdee: prune({ formula: formula?.tdee, bmr: formula?.bmr, measured: measured.tdee, measured_detail: measured }), proposal: proposalFor(vault, day, measured) };
}

/** Reached weight goals are marked achieved (dated the day the trend crossed); returns the slugs. */
export async function settleReached(vault: LocalVault, progress: GoalProgress[]): Promise<string[]> {
  const done: string[] = [];
  for (const g of progress) {
    if (g.status !== "active" || !g.weight?.reached) continue;
    await vault.goals.close(g.slug, "achieved", { on: g.weight.reached, note: `Reached ${fmtWeight(g.weight.target_kg)} (trend).` });
    g.status = "achieved";
    g.ended = g.weight.reached;
    done.push(g.slug);
  }
  return done;
}

/** Files a proposal as a question to-do, once (an open one is left as it is). */
export async function fileProposal(vault: LocalVault, proposal: Proposal): Promise<string> {
  const open = (await vault.todos.all()).find((t) => t.meta.status === "open" && t.meta.todo_type === "question" && t.meta.origin === "goals");
  if (open) return open.meta.id;
  const r = await vault.todos.add({
    todo_type: "question", author: "agent", origin: "goals",
    title: `Change your calorie budget from ${proposal.current.toLocaleString("en-US")} to ${proposal.proposed.toLocaleString("en-US")} kcal?`,
    details: `${proposal.text}\n\nYes: goal_set({slug: "${proposal.goal}", max: ${proposal.proposed}, basis: {tdee: ${proposal.measured_tdee}, source: "measured", deficit: ${proposal.deficit}}}). No: goal_set({slug: "${proposal.goal}", declined_tdee: ${proposal.measured_tdee}}).`,
    options: [`Yes, ${proposal.proposed.toLocaleString("en-US")}`, `No, keep ${proposal.current.toLocaleString("en-US")}`],
  });
  return r.id;
}

function proposalFor(vault: LocalVault, day: string, measured: MeasuredTdee): Proposal | undefined {
  if (measured.tdee === undefined) return undefined;
  const budget = vault.goals.activeOn(day).find((g) => g.meta.status === "active" && g.meta.kind === "nutrient" && g.meta.nutrient === "calories" && g.meta.basis);
  if (!budget?.meta.basis) return undefined;
  const b = budget.meta.basis;
  const gap = Math.abs(measured.tdee - b.tdee);
  if (gap <= PROPOSAL_GAP) return undefined;
  if (b.declined !== undefined && gap <= Math.abs(b.declined - b.tdee) + PROPOSAL_GAP) return undefined;
  const row = targetOn(budget.meta, day);
  const current = row?.max ?? row?.min;
  if (current === undefined) return undefined;
  const deficit = b.deficit ?? b.tdee - current;
  const proposed = Math.round((measured.tdee - deficit) / 10) * 10;
  if (proposed === current) return undefined;
  const est = measured.estimated_share >= 0.05 ? ` (${Math.round(measured.estimated_share * 100)}% of those calories are estimates)` : "";
  const floor = CALORIE_FLOOR[profile(vault, day).sex ?? "male"];
  const low = budget.meta.basis.deficit !== undefined && budget.meta.basis.deficit > 0 && proposed < floor
    ? ` That's under ${floor.toLocaleString("en-US")}, so a slower pace (a later date) may be better than a smaller budget.` : "";
  return {
    goal: budget.meta.slug, weight_goal: budget.meta.derived_from, current_tdee: b.tdee, measured_tdee: measured.tdee, current, proposed, deficit,
    days_logged: measured.days_logged, estimated_share: measured.estimated_share,
    text: `Your last ${measured.days_logged} logged days say you burn about ${measured.tdee.toLocaleString("en-US")} kcal a day, not the ${b.tdee.toLocaleString("en-US")} ${b.source === "formula" ? "the formula estimated" : "measured before"}${est}. The same plan would be ${proposed.toLocaleString("en-US")} kcal instead of ${current.toLocaleString("en-US")}.${low}`,
  };
}

function weightProgress(m: GoalMeta, trend: { day: string; kg?: number; trend: number }[], day: string): GoalProgress["weight"] {
  const w = m.target!;
  const dir = Math.sign(w.kg - w.start_kg) || -1;
  const since = trend.filter((x) => x.day >= m.started && x.day <= day);
  const now = since.at(-1)?.trend ?? trend.filter((x) => x.day <= day).at(-1)?.trend;
  const moved = now !== undefined ? (now - w.start_kg) * dir : 0;
  const total = Math.abs(w.kg - w.start_kg) || 1;
  const reached = since.find((x) => (x.trend - w.kg) * dir >= 0)?.day;
  const window = trend.filter((x) => x.day <= day).slice(-PACE_DAYS);
  const pace = window.length >= 7 ? slope(window.map((x) => x.trend)) * 7 : undefined;
  const needed = now !== undefined ? rateKgWeek(w, now, day, true) : undefined;
  let projected: string | undefined;
  if (pace !== undefined && now !== undefined && pace * dir > 0.01 && !reached) projected = addDays(day, Math.ceil(((w.kg - now) / pace) * 7));
  let status: NonNullable<GoalProgress["weight"]>["pace"] = "unknown";
  if (reached) status = "reached";
  else if (pace !== undefined) {
    const need = needed !== undefined ? needed * dir : undefined;
    if (pace * dir <= 0) status = "behind";
    else if (need === undefined || need <= 0) status = "on-track";
    else status = (pace * dir) / need >= 1.1 ? "ahead" : (pace * dir) / need >= 0.9 ? "on-track" : "behind";
  }
  return prune({
    target_kg: w.kg, start_kg: w.start_kg, trend_kg: now, by: w.by,
    progress: Math.max(0, Math.min(1, Math.round((moved / total) * 1000) / 1000)), moved_kg: round2(moved), to_go_kg: now !== undefined ? round2(Math.max(0, (w.kg - now) * dir)) : round2(total),
    pace_kg_week: pace !== undefined ? round2(pace) : undefined, needed_kg_week: needed !== undefined ? round2(needed) : undefined, projected, pace: status, reached,
    trend: trend.filter((x) => x.day >= addDays(m.started, -14) && x.day <= day),
  }) as GoalProgress["weight"];
}

function nutrientProgress(m: GoalMeta, day: string, byDay: Map<string, HealthSummary["days"][number]>, trendOf: Map<string, number>): GoalProgress["nutrient"] {
  const id = m.nutrient!;
  const value = (d: string) => {
    const t = byDay.get(d);
    // Water is measured against the water log (ml), and a day with water drunk counts as logged.
    if (id === "water") return t && (t.items || t.water_ml) ? t.water_ml : undefined;
    if (!t?.items) return undefined;
    return id === "calories" ? t.calories_in : t.nutrients[id] ?? 0;
  };
  const mark = (d: string): DayMark => {
    const v = value(d);
    const t = d >= m.started ? targetOn(m, d, trendOf.get(d)) : undefined;
    if (v === undefined || !t) return prune({ day: d, value: v, hit: null, logged: v !== undefined }) as DayMark;
    const ok = (t.min === undefined || v >= t.min) && (t.max === undefined || v <= t.max);
    if (d < day) return { day: d, value: roundNutrient(v), hit: ok, logged: true };
    // Today is still going: a minimum met counts, a maximum passed is missed; otherwise not yet.
    const hit = t.max !== undefined && v > t.max ? false : t.min !== undefined && v >= t.min && t.max === undefined ? true : null;
    return { day: d, value: roundNutrient(v), hit, logged: true };
  };
  const recent = Array.from({ length: 7 }, (_, i) => mark(addDays(day, i - 6)));
  const past = (n: number) => Array.from({ length: n }, (_, i) => mark(addDays(day, -1 - i))).filter((x) => x.hit !== null);
  const p7 = past(7);
  const p30 = past(30);
  let streak = recent.at(-1)!.hit === true ? 1 : 0;
  for (let i = 1; i <= HISTORY_DAYS; i++) {
    const d = addDays(day, -i);
    if (d < m.started) break;
    const x = mark(d);
    if (!x.logged) continue;
    if (x.hit !== true) break;
    streak++;
  }
  const t = targetOn(m, day, trendOf.get(day));
  const v = value(day);
  const done7 = Array.from({ length: 7 }, (_, i) => value(addDays(day, -1 - i))).filter((x): x is number => x !== undefined);
  return prune({
    nutrient: id, unit: id === "water" ? "ml" : nutrient(id)!.unit, min: t?.min, max: t?.max,
    today: v !== undefined ? { ...prune({ value: roundNutrient(v), left: t?.max !== undefined ? roundNutrient(t.max - v) : t?.min !== undefined ? roundNutrient(Math.max(0, t.min - v)) : undefined }), hit: recent.at(-1)!.hit } : undefined,
    recent, streak,
    hits_7: [p7.filter((x) => x.hit).length, p7.length] as [number, number],
    hits_30: [p30.filter((x) => x.hit).length, p30.length] as [number, number],
    avg_7: done7.length ? roundNutrient(done7.reduce((a, b) => a + b, 0) / done7.length) : undefined,
  }) as GoalProgress["nutrient"];
}

function exerciseProgress(m: GoalMeta, day: string, s: HealthSummary): GoalProgress["exercise"] {
  const metric = m.exercise ?? "minutes";
  const valueOn = (d: string) => {
    const t = s.days.find((x) => x.day === d);
    if (!t) return 0;
    if (metric === "minutes") return t.exercise_minutes;
    if (metric === "kcal") return t.exercise_kcal;
    return s.detail?.[d]?.activity.length ?? 0;
  };
  const start = weekStart(day);
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i)).map((d) => ({ day: d, value: d <= day ? Math.round(valueOn(d)) : 0 }));
  const total = days.reduce((a, x) => a + x.value, 0);
  const t = targetOn(m, day);
  const min = t?.min;
  let met = 0;
  let weeks = 0;
  for (let w = 1; w <= 4; w++) {
    const ws = addDays(start, -7 * w);
    if (addDays(ws, 6) < m.started) break;
    const sum = Array.from({ length: 7 }, (_, i) => valueOn(addDays(ws, i))).reduce((a, b) => a + b, 0);
    const target = targetOn(m, addDays(ws, 6))?.min;
    if (target === undefined) continue;
    weeks++;
    if (sum >= target) met++;
  }
  return prune({ metric, min, week_start: start, days, total, left: min !== undefined ? Math.max(0, Math.round(min - total)) : 0, days_left: daysBetween(day, addDays(start, 6)) + 1, weeks_met: [met, weeks] as [number, number] }) as GoalProgress["exercise"];
}

// --- Helpers --------------------------------------------------------------------------------

/** The target row in force on a day, with per-kg targets resolved against the weight trend. */
export function targetOn(m: GoalMeta, day: string, trendKg?: number): { min?: number; max?: number } | undefined {
  const row = [...(m.schedule ?? [])].sort((a, b) => a.from.localeCompare(b.from)).filter((r) => r.from <= day).at(-1) ?? (day >= m.started ? m.schedule?.[0] : undefined);
  if (!row) return undefined;
  const min = row.min ?? (row.per_kg_min !== undefined && trendKg !== undefined ? roundNutrient(row.per_kg_min * trendKg) : undefined);
  const max = row.max ?? (row.per_kg_max !== undefined && trendKg !== undefined ? roundNutrient(row.per_kg_max * trendKg) : undefined);
  return min === undefined && max === undefined ? undefined : prune({ min, max });
}

function targetRow(input: GoalInput, day: string): TargetRow | undefined {
  const keys = ["min", "max", "per_kg_min", "per_kg_max", "per_lb_min", "per_lb_max"] as const;
  if (!keys.some((k) => input[k] !== undefined && input[k] !== null)) return undefined;
  const num = (v: number | null | undefined) => (v === undefined || v === null ? undefined : Number(v));
  const row: TargetRow = prune({
    from: day,
    min: num(input.min), max: num(input.max),
    per_kg_min: num(input.per_kg_min) ?? (input.per_lb_min != null ? Math.round(Number(input.per_lb_min) * kgToLb(1) * 1e4) / 1e4 : undefined),
    per_kg_max: num(input.per_kg_max) ?? (input.per_lb_max != null ? Math.round(Number(input.per_lb_max) * kgToLb(1) * 1e4) / 1e4 : undefined),
  }) as TargetRow;
  for (const [k, v] of Object.entries(row)) if (k !== "from" && (!Number.isFinite(v as number) || (v as number) < 0)) throw new GoalError(`${k} must be a positive number.`);
  if (row.min !== undefined && row.max !== undefined && row.min > row.max) throw new GoalError("min must not be more than max.");
  return row;
}

function applyStatus(meta: GoalMeta, status: GoalStatus, day: string): void {
  meta.status = status;
  meta.ended = status === "achieved" || status === "dropped" ? day : undefined;
}

/** The weekly rate a weight goal asks for: its own rate, or what its deadline needs from `now` (signed when `signed`). */
function rateKgWeek(w: WeightTarget, now: number, day: string, signed = false): number | undefined {
  const dir = Math.sign(w.kg - w.start_kg) || -1;
  if (w.rate_kg_week) return signed ? w.rate_kg_week * dir : w.rate_kg_week;
  if (!w.by) return undefined;
  const weeks = Math.max(daysBetween(day, w.by), 1) / 7;
  const r = (w.kg - now) / weeks;
  return signed ? r : Math.abs(r);
}

function trendOn(vault: LocalVault, day: string): number | undefined {
  return weightTrend(vault, day).filter((x) => x.day <= day).at(-1)?.trend;
}

function weightKg(v: string | number, isRate = false): number {
  const kg = parseWeight(typeof v === "number" ? v : v.replace(/\s*(a|per|\/)\s*(week|wk)\b.*$/i, ""), "lb");
  const lo = isRate ? 0.01 : 20;
  const hi = isRate ? 5 : 400;
  if (kg === undefined || !Number.isFinite(kg) || Math.abs(kg) < lo || Math.abs(kg) > hi) throw new GoalError(`"${v}" isn't a ${isRate ? "weekly rate" : "body weight"} (give e.g. "${isRate ? "1 lb" : "168 lb"}" or "${isRate ? "0.5 kg" : "76 kg"}").`);
  return kg;
}

function weightName(w: WeightTarget): string {
  const verb = w.kg < w.start_kg ? "Lose" : "Gain";
  const diff = fmtWeight(Math.abs(w.start_kg - w.kg), 0);
  if (w.by) return `${verb} ${diff} by ${shortDate(w.by)}`;
  if (w.rate_kg_week) return `Get to ${fmtWeight(w.kg, 0)}, ${fmtWeight(w.rate_kg_week)} a week`;
  return `Get to ${fmtWeight(w.kg, 0)}`;
}

function autoName(m: GoalMeta): string {
  const row = m.schedule?.at(-1);
  if (!row) return m.kind === "exercise" ? "Exercise" : nutrient(m.nutrient ?? "")?.name ?? "Goal";
  if (m.kind === "exercise") {
    const n = row.min ?? 0;
    return m.exercise === "sessions" ? `${n} workouts a week` : m.exercise === "kcal" ? `Burn ${n.toLocaleString("en-US")} kcal a week` : `${n} active minutes a week`;
  }
  const def = nutrient(m.nutrient!)!;
  const u = def.unit === "kcal" ? "" : def.id === "water" ? " ml" : ` ${def.unit}`;
  const amt = (v?: number, perKg?: number) => (v !== undefined ? `${v.toLocaleString("en-US")}${u}` : `${round2(perKg! / kgToLb(1))}${u} per lb`);
  const lo = row.min ?? row.per_kg_min;
  const hi = row.max ?? row.per_kg_max;
  if (lo !== undefined && hi !== undefined) return `${def.name} ${amt(row.min, row.per_kg_min)}–${amt(row.max, row.per_kg_max)}`;
  if (lo !== undefined) return `${def.name} at least ${amt(row.min, row.per_kg_min)}`;
  return `${def.name} at most ${amt(row.max, row.per_kg_max)}`;
}

export function fmtWeight(kg: number, digits = 1): string {
  if (process.env.LLACER_HEALTH_UNITS?.trim().toLowerCase() === "metric") return `${kg.toFixed(digits)} kg`;
  return `${kgToLb(kg).toFixed(digits)} lb`;
}

function shortDate(d: string): string {
  return new Date(`${d}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: d.slice(0, 4) === today().slice(0, 4) ? undefined : "numeric" });
}

function isoDay(v: string): string {
  const d = String(v).trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new GoalError(`"${v}" isn't a date (YYYY-MM-DD).`);
  return d;
}

function ageOn(birthday: string, day: string): number {
  const [by, bm, bd] = birthday.split("-").map(Number);
  const [y, m, d] = day.split("-").map(Number);
  return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0);
}

/** Monday of the week a day falls in. */
export function weekStart(day: string): string {
  const dow = new Date(`${day}T12:00:00`).getDay(); // 0 = Sunday
  return addDays(day, -((dow + 6) % 7));
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);
}

/** Least-squares slope of evenly spaced values (per step). */
function slope(ys: number[]): number {
  const n = ys.length;
  const mx = (n - 1) / 2;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (i - mx) * (ys[i] - my);
    den += (i - mx) ** 2;
  }
  return den ? num / den : 0;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function prune<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null)) as T;
}

const ORDER = ["id", "slug", "name", "kind", "status", "started", "ended", "nutrient", "exercise", "target", "schedule", "derived_from", "basis", "created", "updated"];
function orderMeta(meta: GoalMeta): Record<string, any> {
  const m = prune(meta as any) as Record<string, any>;
  return Object.fromEntries([...ORDER.filter((k) => k in m).map((k) => [k, m[k]]), ...Object.keys(m).filter((k) => !ORDER.includes(k)).map((k) => [k, m[k]])]);
}

function parseGoal(rel: string, text: string): Goal {
  const { meta, body } = parseDoc<GoalMeta>(text);
  const slug = rel.split("/").pop()!.replace(/\.md$/, "");
  const m = { ...meta, slug } as GoalMeta;
  for (const k of ["started", "ended", "created", "updated"] as const) if (m[k] !== undefined) (m as any)[k] = String(m[k]);
  if (m.target?.by) m.target.by = String(m.target.by);
  m.schedule = m.schedule?.map((r) => ({ ...r, from: String(r.from) }));
  if (!m.status) m.status = "active";
  return { meta: m, body: body.trim(), path: rel };
}
