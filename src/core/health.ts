// Nutrition, exercise and weight, read from journal entries' `intake`, `activity` and `weight`
// fields (and water from the water log, src/core/water.ts): checking what an entry logs, and adding
// it up by day for the Health view and the "day so far" line. The files stay the source of truth;
// nothing here is stored.
import { readFile } from "node:fs/promises";
import { localIso, startKey, normalizeDate } from "./time.ts";
import { atomicWrite } from "./util.ts";
import { FoodError, parseFoodRef, type Foods } from "./foods.ts";
import { MEALS, type ActivityItem, type EntryMeta, type IntakeItem, type Meal, type WeightRecord } from "./types.ts";
import { addNutrients, nutrient, roundAll, roundNutrient, type Nutrients } from "../shared/nutrients.ts";
import { kgToLb, parseWeight } from "../shared/units.ts";
import { metFor, metKcal } from "../shared/met.ts";
import type { AmountUnit, LoggedDraft, LoggedPreview, LoggedPreviewItem } from "../shared/logged.ts";
import type { LocalVault } from "./vault.ts";
import { waterLabel, type WaterDrink } from "./water.ts";

/** The weight assumed for exercise calories before the first weigh-in. */
export const DEFAULT_KG = 70;
/** Each day's weight trend moves this share of the way toward that day's weigh-in (Hacker's Diet). */
export const TREND_SMOOTHING = 0.1;

export interface IntakeInput {
  food: string;
  qty?: number;
  unit?: string;
  meal?: Meal;
  at?: string;
  estimated?: boolean;
}

export interface ActivityInput {
  name: string;
  minutes?: number;
  kcal?: number;
  kcal_basis?: "met" | "device" | "user";
  met?: number;
  at?: string;
}

export type WeightInput = string | number | { value?: number; unit?: string; kg?: number; at?: string };

/** In a day's items, `entry` for something a plan's check-off logged: "plan:<slug>". */
export const PLAN_REF = "plan:";

/** Units for display:LLACER_HEALTH_UNITS=metric, or US (lb, oz, cups) by default. */
export function healthUnits(): "us" | "metric" {
  return process.env.LLACER_HEALTH_UNITS?.trim().toLowerCase() === "metric" ? "metric" : "us";
}

/** The day (YYYY-MM-DD, local wall clock) a timestamp falls on. */
export function dayOf(at: string): string {
  return startKey(at).slice(0, 10);
}

/**
 * Checks an entry's intake against the food library and pins recipes to their current version,
 * so a later recipe change doesn't rewrite this day. Unknown foods and amounts that can't be
 * measured are errors: save the food first (food_upsert).
 */
export async function normalizeIntake(foods: Foods, items: IntakeInput[]): Promise<IntakeItem[]> {
  const out: IntakeItem[] = [];
  for (const raw of items) {
    if (!raw?.food) throw new FoodError("Each intake item needs a food (a food library slug).");
    const ref = parseFoodRef(String(raw.food));
    const food = await foods.require(ref.slug);
    const slug = food.meta.slug;
    const pinned = food.meta.kind === "composite" ? `${slug}@${ref.version ?? food.meta.version ?? 1}` : slug;
    const qty = raw.qty ?? 1;
    await foods.amount(pinned, qty, raw.unit);
    if (raw.meal && !(MEALS as readonly string[]).includes(raw.meal)) throw new FoodError(`meal must be one of ${MEALS.join(", ")}`);
    out.push(prune({ food: pinned, qty, unit: raw.unit?.trim() || undefined, meal: raw.meal, at: raw.at ? normalizeDate(raw.at) : undefined, estimated: raw.estimated || undefined }));
  }
  return out;
}

/** A weigh-in as typed ("182.4 lb", 82.7 with unit kg, {kg}) → kg, keeping what was typed. */
export function normalizeWeight(input: WeightInput, defaultUnit: "lb" | "kg" = "lb"): WeightRecord {
  let kg: number | undefined;
  let entered: string | undefined;
  let at: string | undefined;
  if (typeof input === "string" || typeof input === "number") {
    kg = parseWeight(input, defaultUnit);
    entered = typeof input === "string" ? input.trim() : `${input} ${defaultUnit}`;
  } else if (input && typeof input === "object") {
    at = input.at;
    if (input.kg !== undefined) {
      kg = Number(input.kg);
      entered = input.value !== undefined ? `${input.value} ${input.unit ?? defaultUnit}` : undefined;
    } else if (input.value !== undefined) {
      kg = parseWeight(`${input.value} ${input.unit ?? defaultUnit}`, defaultUnit);
      entered = `${input.value} ${input.unit ?? defaultUnit}`;
    }
  }
  if (kg === undefined || !Number.isFinite(kg) || kg < 20 || kg > 400) throw new FoodError(`"${JSON.stringify(input)}" isn't a body weight (give e.g. "182.4 lb" or {value: 82.7, unit: "kg"}).`);
  return prune({ kg: Math.round(kg * 100) / 100, entered, at: at ? normalizeDate(at) : undefined });
}

/** Fills in exercise calories from METs (MET × kg × hours) when the user didn't give them. */
export function normalizeActivity(vault: LocalVault, items: ActivityInput[], occurred: string, ownWeightKg?: number): ActivityItem[] {
  return items.map((raw) => {
    if (!raw?.name?.trim()) throw new FoodError("Each activity needs a name.");
    const item: ActivityItem = { name: raw.name.trim(), minutes: raw.minutes, at: raw.at ? normalizeDate(raw.at) : undefined };
    if (raw.kcal !== undefined) {
      item.kcal = Math.round(raw.kcal);
      item.kcal_basis = raw.kcal_basis && raw.kcal_basis !== "met" ? raw.kcal_basis : "user";
      if (raw.met) item.met = raw.met;
    } else {
      const met = raw.met ?? metFor(item.name)?.met;
      if (met && raw.minutes) {
        const kg = ownWeightKg ?? weightAt(vault, item.at ?? occurred)?.kg ?? DEFAULT_KG;
        item.met = met;
        item.kcal = metKcal(met, kg, raw.minutes);
        item.kcal_basis = "met";
      }
    }
    return prune(item);
  });
}

// --- Reading back ---------------------------------------------------------------------------

export interface WeighIn { at: string; day: string; kg: number; entry: string }

/** Every weigh-in, oldest first. */
export function weighIns(vault: LocalVault): WeighIn[] {
  const out: WeighIn[] = [];
  for (const e of vault.allEntries()) {
    const w = e.meta.weight as WeightRecord | undefined;
    if (!w || typeof w.kg !== "number") continue;
    const at = w.at ?? e.meta.occurred;
    out.push({ at, day: dayOf(at), kg: w.kg, entry: e.meta.id });
  }
  return out.sort((a, b) => startKey(a.at).localeCompare(startKey(b.at)));
}

/** The latest weigh-in at or before a moment. */
export function weightAt(vault: LocalVault, at: string): WeighIn | undefined {
  const key = startKey(at);
  let last: WeighIn | undefined;
  for (const w of weighIns(vault)) {
    if (startKey(w.at) > key) break;
    last = w;
  }
  return last;
}

/**
 * The smoothed weight for each day from the first weigh-in to `to`: each day moves 10% of the way
 * toward that day's (earliest) weigh-in; a day without one keeps the trend.
 */
export function weightTrend(vault: LocalVault, to?: string): { day: string; kg?: number; trend: number }[] {
  const byDay = new Map<string, number>();
  for (const w of weighIns(vault)) if (!byDay.has(w.day)) byDay.set(w.day, w.kg);
  const days = [...byDay.keys()].sort();
  if (!days.length) return [];
  const out: { day: string; kg?: number; trend: number }[] = [];
  let trend = byDay.get(days[0])!;
  const last = to && to > days[days.length - 1] ? to : days[days.length - 1];
  for (let d = days[0]; d <= last; d = nextDay(d)) {
    const kg = byDay.get(d);
    if (kg !== undefined) trend += TREND_SMOOTHING * (kg - trend);
    out.push({ day: d, kg, trend: Math.round(trend * 100) / 100 });
  }
  return out;
}

export interface DayItem {
  entry: string;
  entry_title: string;
  food: string;
  name: string;
  brand?: string;
  qty: number;
  unit?: string;
  meal?: Meal;
  at: string;
  kcal: number;
  protein: number;
  estimated: boolean;
  pending: boolean;
  /** Why it couldn't be counted (an unknown food, an amount that can't be measured). */
  problem?: string;
}

export interface DayTotals {
  day: string;
  nutrients: Nutrients;
  calories_in: number;
  exercise_kcal: number;
  exercise_minutes: number;
  net: number;
  /** The share of calories resting on an estimate (an estimated food or amount), 0..1. */
  estimated_share: number;
  pending: number;
  items: number;
  weight_kg?: number;
  trend_kg?: number;
  /** Water drunk (the water log). */
  water_ml: number;
  /** Goals' targets in force that day, by nutrient (see Goals.targetsOn); a "water" target is in ml. */
  targets?: Record<string, { min?: number; max?: number; goal: string }>;
}

export interface HealthSummary {
  from: string;
  to: string;
  days: DayTotals[];
  /** Averages over the days with anything logged. */
  averages: { days_logged: number; calories_in: number; exercise_kcal: number; exercise_minutes: number; nutrients: Nutrients; water_ml: number; days_water: number };
  weight: { start?: number; end?: number; trend_start?: number; trend_end?: number; change_kg?: number };
  problems: { entry: string; food: string; problem: string }[];
  /** Per day (only with `items: true`): what was eaten and the activities. */
  detail?: Record<string, { items: DayItem[]; activity: (ActivityItem & { entry: string; entry_title: string; at: string })[]; weigh_ins: WeighIn[]; water: WaterDrink[] }>;
}

/**
 * What a draft would add before it's saved (the Logged strip's preview): counted like an entry,
 * in place of `replaces` when the draft changes one.
 */
export interface DraftLog { occurred: string; intake: IntakeItem[]; activity: ActivityItem[]; weight?: WeightRecord; replaces?: string }

/** Totals by day between two dates (inclusive), from public entries and, while unlocked, private ones. */
export async function healthSummary(vault: LocalVault, q: { from: string; to: string; items?: boolean; draft?: DraftLog }): Promise<HealthSummary> {
  const from = q.from.slice(0, 10);
  const to = q.to.slice(0, 10);
  if (from > to) throw new FoodError("from must not be after to");
  const days = new Map<string, DayTotals & { estKcal: number }>();
  const detail: HealthSummary["detail"] = {};
  const problems: HealthSummary["problems"] = [];
  const day = (d: string) => {
    let t = days.get(d);
    if (!t) days.set(d, (t = { day: d, nutrients: {}, calories_in: 0, exercise_kcal: 0, exercise_minutes: 0, net: 0, estimated_share: 0, pending: 0, items: 0, water_ml: 0, estKcal: 0 }));
    return t;
  };
  const det = (d: string) => (detail[d] ??= { items: [], activity: [], weigh_ins: [], water: [] });
  const resolved = new Map<string, Awaited<ReturnType<Foods["nutrientsOf"]>> | Error>();

  const metas = vault.allEntries().map((e) => e.meta as EntryMeta).filter((m) => m.id !== q.draft?.replaces);
  if (q.draft) metas.push({ id: "draft", title: "This draft", occurred: q.draft.occurred, intake: q.draft.intake, activity: q.draft.activity } as EntryMeta);
  // A plan checked off as done counts like an entry: what it logged then, at its planned time.
  for (const { day: d, check } of vault.plans.checksBetween(from, to)) {
    if (check.status !== "done" || (!check.intake?.length && !check.activity?.length)) continue;
    const slug = vault.plans.get(check.plan)?.meta.slug ?? check.plan;
    metas.push({ id: `${PLAN_REF}${slug}`, title: check.name ?? "Plan", occurred: normalizeDate(`${d}T${check.slot}`), intake: check.intake, activity: check.activity } as EntryMeta);
  }
  for (const m of metas) {
    for (const item of m.intake ?? []) {
      const at = item.at ?? m.occurred;
      const d = dayOf(at);
      if (d < from || d > to) continue;
      const key = `${item.food}|${item.qty}|${item.unit ?? ""}`;
      if (!resolved.has(key)) {
        try {
          resolved.set(key, await vault.foods.nutrientsOf(item.food, item.qty ?? 1, item.unit));
        } catch (err: any) {
          resolved.set(key, err);
        }
      }
      const r = resolved.get(key)!;
      const food = await vault.foods.get(parseFoodRef(item.food).slug);
      if (r instanceof Error) {
        problems.push({ entry: m.id, food: item.food, problem: r.message });
        if (q.items) det(d).items.push({ entry: m.id, entry_title: m.title, food: item.food, name: food?.meta.name ?? item.food, qty: item.qty, unit: item.unit, meal: item.meal, at, kcal: 0, protein: 0, estimated: true, pending: false, problem: r.message });
        continue;
      }
      const t = day(d);
      addNutrients(t.nutrients, r.nutrients);
      const kcal = r.nutrients.calories ?? 0;
      t.calories_in += kcal;
      t.items++;
      const estimated = r.estimated || !!item.estimated;
      if (estimated) t.estKcal += kcal;
      if (r.pending) t.pending++;
      if (q.items) {
        det(d).items.push({
          entry: m.id, entry_title: m.title, food: item.food, name: food?.meta.name ?? item.food, brand: food?.meta.brand,
          qty: item.qty, unit: item.unit, meal: item.meal, at, kcal: Math.round(kcal), protein: roundNutrient(r.nutrients.protein ?? 0), estimated, pending: r.pending,
        });
      }
    }
    for (const a of m.activity ?? []) {
      const at = a.at ?? m.occurred;
      const d = dayOf(at);
      if (d < from || d > to) continue;
      const t = day(d);
      t.exercise_kcal += a.kcal ?? 0;
      t.exercise_minutes += a.minutes ?? 0;
      if (q.items) det(d).activity.push({ ...a, at, entry: m.id, entry_title: m.title });
    }
  }

  const trend = weightTrend(vault, to);
  const trendOf = new Map(trend.map((x) => [x.day, x]));
  const draftWeight = q.draft?.weight && { at: q.draft.weight.at ?? q.draft.occurred, kg: q.draft.weight.kg, entry: "draft" };
  const weights = [
    ...weighIns(vault).filter((w) => w.entry !== q.draft?.replaces),
    ...(draftWeight ? [{ ...draftWeight, day: dayOf(draftWeight.at) }] : []),
  ].sort((a, b) => startKey(a.at).localeCompare(startKey(b.at)));
  for (const w of weights) {
    if (w.day < from || w.day > to) continue;
    const t = day(w.day);
    t.weight_kg ??= w.kg;
    if (q.items) det(w.day).weigh_ins.push(w);
  }
  for (const { day: d, drink } of vault.water.between(from, to)) {
    day(d).water_ml += drink.ml;
    if (q.items) det(d).water.push(drink);
  }
  for (const t of days.values()) {
    t.trend_kg = trendOf.get(t.day)?.trend;
    const targets = vault.goals.targetsOn(t.day, t.trend_kg);
    if (Object.keys(targets).length) t.targets = targets;
    t.net = Math.round(t.calories_in - t.exercise_kcal);
    t.estimated_share = t.calories_in ? Math.round((t.estKcal / t.calories_in) * 100) / 100 : 0;
    t.calories_in = Math.round(t.calories_in);
    t.nutrients = roundAll(t.nutrients);
  }

  const list = [...days.values()].map(({ estKcal: _e, ...t }) => t).sort((a, b) => a.day.localeCompare(b.day));
  const logged = list.filter((t) => t.items || t.exercise_minutes || t.exercise_kcal);
  const eaten = list.filter((t) => t.items);
  const watered = list.filter((t) => t.water_ml);
  const avg = (xs: number[]) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : 0);
  const nutrientAvg: Nutrients = {};
  for (const t of eaten) addNutrients(nutrientAvg, t.nutrients, 1 / eaten.length);
  const inRange = trend.filter((x) => x.day >= from && x.day <= to);
  const weighed = inRange.filter((x) => x.kg !== undefined);
  return {
    from, to, days: list,
    averages: {
      days_logged: logged.length,
      calories_in: avg(eaten.map((t) => t.calories_in)),
      exercise_kcal: avg(logged.map((t) => t.exercise_kcal)),
      exercise_minutes: avg(logged.map((t) => t.exercise_minutes)),
      nutrients: roundAll(nutrientAvg),
      water_ml: avg(watered.map((t) => t.water_ml)),
      days_water: watered.length,
    },
    weight: {
      start: weighed[0]?.kg, end: weighed[weighed.length - 1]?.kg,
      trend_start: inRange[0]?.trend, trend_end: inRange[inRange.length - 1]?.trend,
      change_kg: inRange.length > 1 ? Math.round((inRange[inRange.length - 1].trend - inRange[0].trend) * 100) / 100 : undefined,
    },
    problems,
    ...(q.items ? { detail } : {}),
  };
}

/**
 * One line for the chat after an entry is saved: "Oct 11 so far: 1,840 kcal · 112 g protein ·
 * 31 g fiber · 520 kcal exercise · ~12% estimated (2 items waiting for a lookup)". With goals, the
 * numbers say how far along they are: "1,420 of 2,100 kcal · 98/160 g protein · sodium 1,840/2,300 mg".
 */
export async function daySoFar(vault: LocalVault, day: string, units: "us" | "metric" = "us", draft?: DraftLog): Promise<{ day: string; line: string; totals?: DayTotals }> {
  const s = await healthSummary(vault, { from: day, to: day, draft });
  const t = s.days[0];
  const label = new Date(`${day}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  if (!t) return { day, line: `${label}: nothing logged yet.` };
  const sofar = draft ? "with this entry" : "so far";
  const fmt = (n: number) => roundNutrient(n).toLocaleString("en-US");
  const goal = (id: string) => {
    const g = t.targets?.[id];
    return g ? (g.max ?? g.min)! : undefined;
  };
  const cal = goal("calories");
  const pro = goal("protein");
  const parts = [
    cal !== undefined ? `${fmt(t.calories_in)} of ${fmt(cal)} kcal` : `${fmt(t.calories_in)} kcal`,
    pro !== undefined ? `${fmt(t.nutrients.protein ?? 0)}/${fmt(pro)} g protein` : `${fmt(t.nutrients.protein ?? 0)} g protein`,
  ];
  if (t.nutrients.dietary_fiber !== undefined || goal("dietary_fiber") !== undefined) {
    const f = goal("dietary_fiber");
    parts.push(f !== undefined ? `${fmt(t.nutrients.dietary_fiber ?? 0)}/${fmt(f)} g fiber` : `${fmt(t.nutrients.dietary_fiber!)} g fiber`);
  }
  for (const [id, g] of Object.entries(t.targets ?? {})) {
    if (["calories", "protein", "dietary_fiber", "water"].includes(id)) continue;
    const def = nutrient(id);
    if (def) parts.push(`${def.name.toLowerCase()} ${fmt(t.nutrients[id] ?? 0)}/${fmt((g.max ?? g.min)!)} ${def.unit}`);
  }
  const water = goal("water");
  if (t.water_ml || water !== undefined) parts.push(water !== undefined ? `${waterLabel(t.water_ml, units).replace(/ (ml|fl oz)$/, "")}/${waterLabel(water, units)} water` : `${waterLabel(t.water_ml, units)} water`);
  if (t.exercise_kcal) parts.push(`${fmt(t.exercise_kcal)} kcal exercise`);
  if (t.weight_kg !== undefined) parts.push(units === "metric" ? `${t.weight_kg.toFixed(1)} kg` : `${kgToLb(t.weight_kg).toFixed(1)} lb`);
  if (t.estimated_share >= 0.01) parts.push(`~${Math.round(t.estimated_share * 100)}% estimated`);
  const pending = t.pending ? ` (${t.pending} item${t.pending === 1 ? "" : "s"} waiting for a lookup)` : "";
  return { day, line: `${label} ${sofar}: ${parts.join(" · ")}${pending}`, totals: t };
}

// --- The Logged strip's preview ------------------------------------------------------------

/**
 * A draft's ~~~logged block priced from the food library: each food's name, calories and the
 * amounts it can be measured in, and the day's line with the draft counted. Saves nothing; items
 * that can't be counted (unknown food, a new one to look up, an amount that doesn't fit) say why
 * and are left out of the line.
 */
export async function loggedPreview(vault: LocalVault, draft: LoggedDraft): Promise<LoggedPreview> {
  const units = healthUnits();
  const now = localIso();
  const day = draft.day ?? now.slice(0, 10);
  const occurred = day === now.slice(0, 10) ? now : `${day}T12:00:00`;
  const counted: IntakeItem[] = [];
  const intake: LoggedPreviewItem[] = [];
  for (const raw of draft.intake) {
    if (!raw.food) {
      intake.push({ food: "", name: raw.lookup, problem: "A new food: looked up when you save.", units: [] });
      continue;
    }
    const food = await vault.foods.get(parseFoodRef(raw.food).slug);
    if (!food) {
      intake.push({ food: raw.food, problem: `Unknown food "${raw.food}".`, units: [] });
      continue;
    }
    const item: LoggedPreviewItem = { food: raw.food, name: food.meta.name, brand: food.meta.brand, units: await amountUnits(vault, raw.food, raw.unit, units) };
    try {
      const [norm] = await normalizeIntake(vault.foods, [{ ...raw, meal: raw.meal }]);
      const r = await vault.foods.nutrientsOf(norm.food, norm.qty ?? 1, norm.unit);
      item.kcal = Math.round(r.nutrients.calories ?? 0);
      item.estimated = r.estimated || !!raw.estimated || undefined;
      item.pending = r.pending || undefined;
      counted.push(norm);
    } catch (err: any) {
      item.problem = err?.message ?? String(err);
    }
    intake.push(item);
  }
  let weight: WeightRecord | undefined;
  try {
    if (draft.weight !== undefined) weight = normalizeWeight(draft.weight, units === "metric" ? "kg" : "lb");
  } catch { /* not a weight: left out */ }
  let activity: ActivityItem[] = [];
  try {
    activity = normalizeActivity(vault, draft.activity ?? [], occurred, weight?.kg);
  } catch { /* an activity without a name: left out */ }
  const log: DraftLog = { occurred, intake: counted, activity, weight, replaces: draft.entry };
  const { line } = await daySoFar(vault, day, units, log);
  return {
    day, units, intake,
    activity: activity.map((a) => prune({ name: a.name, minutes: a.minutes, kcal: a.kcal })),
    weight: weight && { kg: weight.kg, label: units === "metric" ? `${weight.kg.toFixed(1)} kg` : `${kgToLb(weight.kg).toFixed(1)} lb` },
    line,
  };
}

/**
 * What a food can be measured in, for the card's unit picker: its serving, its portions, and a
 * weight or volume unit when the serving has one (oz and cups in US units, g and ml in metric).
 * The unit an item already uses comes first when it's none of those.
 */
async function amountUnits(vault: LocalVault, ref: string, current: string | undefined, units: "us" | "metric"): Promise<AmountUnit[]> {
  const food = await vault.foods.require(parseFoodRef(ref).slug);
  const s = food.meta.serving;
  const out: AmountUnit[] = [{ unit: "", label: s.label, servings: 1 }];
  const add = async (unit: string, label = unit) => {
    if (out.some((u) => u.unit.toLowerCase() === unit.toLowerCase())) return;
    try {
      const { servings } = await vault.foods.amount(ref, 1, unit);
      if (servings > 0) out.push({ unit, label, servings });
    } catch { /* can't be measured that way */ }
  };
  for (const p of food.meta.portions ?? []) await add(p.label);
  if (s.g) await add(units === "metric" ? "g" : "oz");
  if (s.ml) for (const u of units === "metric" ? ["ml"] : ["cup", "fl oz"]) await add(u);
  if (current && !out.some((u) => u.unit.toLowerCase() === current.toLowerCase())) {
    const before = out.length;
    await add(current);
    if (out.length > before) {
      // "sandwich" for a serving of "1 sandwich (219 g)", or "large" for a "1 large" portion, is
      // that amount said another way: it takes the item's word. Anything else comes right after the serving.
      const own = out.pop()!;
      const same = out.findIndex((u) => Math.abs(u.servings - own.servings) < 1e-9);
      if (same >= 0) out[same] = { ...out[same], unit: own.unit };
      else out.splice(1, 0, own);
    }
  }
  return out;
}

function nextDay(d: string): string {
  const x = new Date(`${d}T12:00:00Z`);
  x.setUTCDate(x.getUTCDate() + 1);
  return x.toISOString().slice(0, 10);
}

function prune<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null)) as T;
}

// --- Backfill ------------------------------------------------------------------------------

/** Where the backfill remembers which entries it has been through. */
export const BACKFILL_STATE = ".llacer/research/health-backfill.json";
const BACKFILL_HEADINGS = /^##\s+(Meals|Breakfast|Lunch|Dinner|Snacks?|Exercise|Workout|Weight|Vitamins)\b/im;

interface BackfillState { done: string[]; updated?: string }

async function readBackfill(vault: LocalVault): Promise<BackfillState> {
  try {
    const s = JSON.parse(await readFile(vault.p(BACKFILL_STATE), "utf8"));
    return { done: Array.isArray(s.done) ? s.done.map(String) : [], updated: s.updated };
  } catch {
    return { done: [] };
  }
}

/**
 * Public entries that say what was eaten, done or weighed (a daily check-in, a health or fitness
 * entry, or text with a Meals / Exercise / Weight… section), log nothing yet, and haven't been
 * through the backfill; newest first.
 */
async function backfillList(vault: LocalVault, state: BackfillState, q: { from?: string; to?: string }) {
  const done = new Set(state.done);
  const out = [];
  for (const e of vault.allEntries(false)) {
    const m = e.meta;
    if (done.has(m.id) || m.intake?.length || m.activity?.length || m.weight) continue;
    const day = m.occurred.slice(0, 10);
    if ((q.from && day < q.from) || (q.to && day > q.to)) continue;
    const likely = (m.tags ?? []).includes("daily-check-in") || m.type === "health" || m.type === "fitness";
    if (likely || BACKFILL_HEADINGS.test((await vault.loadEntry(m.id)).body)) out.push(e);
  }
  return out.sort((a, b) => b.meta.occurred.localeCompare(a.meta.occurred));
}

/**
 * The backfill, a batch at a time: `next` hands over entries to read (their food, exercise and
 * weight sections), `done` records the ones finished (logged or not worth logging), `status`
 * counts. The agent does the reading and logs with update_entry_meta; the text is never changed.
 */
export async function healthBackfill(vault: LocalVault, q: { action: "next" | "done" | "status"; limit?: number; ids?: string[]; from?: string; to?: string }) {
  const state = await readBackfill(vault);
  if (q.action === "done") {
    const ids = (q.ids ?? []).filter((id) => vault.getEntry(id));
    state.done = [...new Set([...state.done, ...ids])];
    state.updated = new Date().toISOString();
    await atomicWrite(vault.p(BACKFILL_STATE), JSON.stringify(state, null, 2) + "\n");
    return { recorded: ids.length, remaining: (await backfillList(vault, state, q)).length };
  }
  const list = await backfillList(vault, state, q);
  if (q.action === "status") return { remaining: list.length, done: state.done.length, updated: state.updated };
  const batch = list.slice(0, Math.min(Math.max(q.limit ?? 10, 1), 50));
  return {
    remaining: list.length,
    entries: await Promise.all(batch.map(async (e) => {
      const body = (await vault.loadEntry(e.meta.id)).body;
      return { id: e.meta.id, occurred: e.meta.occurred, title: e.meta.title, sections: healthSections(body) || body.slice(0, 1500) };
    })),
    advice: "For each entry: log what its text says (intake with meal and amounts, activity, weight) with update_entry_meta, resolving each food through food_find, then food_lookup + food_upsert once. Vague food (\"leftovers\") gets a low-confidence estimate, not a question. Then health_backfill({action: \"done\", ids}) for the batch, including entries with nothing to log.",
  };
}

/** The food, exercise and weight sections of an entry's text (private parts stay placeholders). */
function healthSections(body: string): string {
  const out: string[] = [];
  const parts = body.split(/^(?=##\s)/m);
  for (const p of parts) if (BACKFILL_HEADINGS.test(p)) out.push(p.trim());
  return out.join("\n\n");
}
