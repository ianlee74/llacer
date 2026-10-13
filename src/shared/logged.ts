// The Logged strip on a journal draft card. The agent puts what the draft will log in a
// ~~~logged block (JSON) inside the ```draft block; the card shows it with names, amounts and
// calories from the food library (POST /api/health/preview), lets the user change an amount, swap
// a food or remove one, and sends the changes with "save" (loggedChanges). Shared by the server,
// the web app and the tests, so it has no imports from either.

export type LoggedMeal = "breakfast" | "lunch" | "dinner" | "snack" | "drink";
export const LOGGED_MEALS: readonly LoggedMeal[] = ["breakfast", "lunch", "dinner", "snack", "drink"];

export interface LoggedIntake {
  /** A food library slug (a recipe pinned as slug@version). Empty when `lookup` names a new food. */
  food: string;
  qty?: number;
  unit?: string;
  meal?: LoggedMeal;
  at?: string;
  estimated?: boolean;
  /** A new food the user named on the card: the agent looks it up and saves it when saving. */
  lookup?: string;
}

export interface LoggedActivity {
  name: string;
  minutes?: number;
  kcal?: number;
  kcal_basis?: "met" | "device" | "user";
  met?: number;
  at?: string;
}

/** What the draft will log, as the agent wrote it in the ~~~logged block. */
export interface LoggedDraft {
  /** The day it counts toward (YYYY-MM-DD); today when left out. */
  day?: string;
  /** The entry being changed, when the draft changes one (its own items aren't counted twice). */
  entry?: string;
  intake: LoggedIntake[];
  activity?: LoggedActivity[];
  weight?: string | number;
}

/** An amount a food can be measured in. `unit` "" is its serving; `servings` is how many servings one of it is. */
export interface AmountUnit { unit: string; label: string; servings: number }

export interface LoggedPreviewItem {
  food: string;
  name?: string;
  brand?: string;
  kcal?: number;
  estimated?: boolean;
  pending?: boolean;
  /** Why it can't be counted (unknown food, an amount it can't be measured in). */
  problem?: string;
  /** The amounts the food can be measured in; empty for a food that isn't in the library. */
  units: AmountUnit[];
}

/** POST /api/health/preview: the Logged block, priced from the library, and the day with it. */
export interface LoggedPreview {
  day: string;
  units: "us" | "metric";
  intake: LoggedPreviewItem[];
  activity: { name: string; minutes?: number; kcal?: number }[];
  weight?: { kg: number; label: string };
  /** "Oct 11 with this entry: 1,420 of 2,100 kcal · …" */
  line: string;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The ~~~logged block's JSON, checked; null when it isn't one (the card then shows it as text). */
export function parseLogged(text: string): LoggedDraft | null {
  let raw: any;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const intake = raw.intake ?? [];
  const activity = raw.activity ?? [];
  if (!Array.isArray(intake) || !Array.isArray(activity)) return null;
  const out: LoggedDraft = { intake: [] };
  if (typeof raw.day === "string" && DAY.test(raw.day.slice(0, 10))) out.day = raw.day.slice(0, 10);
  if (typeof raw.entry === "string" && raw.entry.trim()) out.entry = raw.entry.trim();
  for (const i of intake) {
    if (!i || typeof i !== "object") return null;
    const food = typeof i.food === "string" ? i.food.trim() : "";
    const lookup = typeof i.lookup === "string" ? i.lookup.trim() : "";
    if (!food && !lookup) return null;
    const qty = i.qty === undefined ? undefined : Number(i.qty);
    if (qty !== undefined && !(Number.isFinite(qty) && qty >= 0)) return null;
    out.intake.push(prune({
      food, qty, unit: typeof i.unit === "string" && i.unit.trim() ? i.unit.trim() : undefined,
      meal: LOGGED_MEALS.includes(i.meal) ? i.meal : undefined, at: typeof i.at === "string" ? i.at : undefined,
      estimated: i.estimated === true || undefined, lookup: lookup || undefined,
    }));
  }
  if (activity.length) {
    out.activity = [];
    for (const a of activity) {
      if (!a || typeof a !== "object" || typeof a.name !== "string" || !a.name.trim()) return null;
      out.activity.push(prune({
        name: a.name.trim(), minutes: num(a.minutes), kcal: num(a.kcal), met: num(a.met), at: typeof a.at === "string" ? a.at : undefined,
        kcal_basis: ["met", "device", "user"].includes(a.kcal_basis) ? a.kcal_basis : undefined,
      }));
    }
  }
  if (typeof raw.weight === "string" || typeof raw.weight === "number") out.weight = raw.weight;
  return out;
}

const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : undefined);

function prune<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}

// --- Amounts -----------------------------------------------------------------------------------

const FINE = /^(g|ml)$/i;

/**
 * The next amount up (+1) or down (−1): quarters below 1, halves from 1, and 10 g/ml (25 from
 * 100) for grams and millilitres. Never below the smallest step.
 */
export function stepQty(qty: number, dir: 1 | -1, unit?: string): number {
  if (unit && FINE.test(unit.trim())) {
    const step = (dir > 0 ? qty >= 100 : qty > 100) ? 25 : 10;
    const next = dir > 0 ? Math.floor(qty / step) * step + step : Math.ceil(qty / step) * step - step;
    return Math.max(10, next);
  }
  const step = (dir > 0 ? qty >= 1 : qty > 1) ? 0.5 : 0.25;
  const next = dir > 0 ? Math.floor(qty / step + 1e-9) * step + step : Math.ceil(qty / step - 1e-9) * step - step;
  return Math.max(0.25, Math.round(next * 100) / 100);
}

/** The same amount of food in another unit, rounded to that unit's steps (at least one step). */
export function convertQty(qty: number, from: AmountUnit, to: AmountUnit): number {
  const raw = (qty * from.servings) / to.servings;
  if (FINE.test(to.unit)) return Math.max(10, Math.round(raw / 10) * 10);
  const step = raw >= 1 ? 0.5 : 0.25;
  return Math.max(0.25, Math.round(raw / step) * step);
}

const FRACTIONS: Record<string, string> = { "0.25": "¼", "0.5": "½", "0.75": "¾" };

/** 1.5 → "1½", 0.25 → "¼", 2 → "2", 2.3 → "2.3". */
export function qtyText(qty: number): string {
  const whole = Math.floor(qty);
  const frac = Math.round((qty - whole) * 100) / 100;
  const f = FRACTIONS[String(frac)];
  if (f) return whole ? `${whole}${f}` : f;
  return String(Math.round(qty * 100) / 100);
}

// Units and words that read the same for any amount ("2 oz", "2 large").
const SAME = new Set(["g", "mg", "kg", "oz", "lb", "ml", "l", "fl oz", "tbsp", "tsp", "small", "medium", "large", "regular", "whole", "half"]);

/** "sandwich" → "sandwiches", "cup" → "cups", a measure or size as it is. */
function plural(unit: string): string {
  if (SAME.has(unit.toLowerCase()) || /\(|\d/.test(unit)) return unit;
  const m = /^(.*?)([a-z]+)$/i.exec(unit);
  if (!m || m[2].length < 3 || /s$/i.test(m[2])) return unit;
  const [, head, last] = m;
  if (/(ch|sh|x|z)$/i.test(last)) return `${head}${last}es`;
  if (/[^aeiou]y$/i.test(last)) return `${head}${last.slice(0, -1)}ies`;
  return `${head}${last}s`;
}

/**
 * "2 servings", "2 sandwiches", "½ cup", "2 large" (a "1 large" portion), "2 × 1/2 cup dry": the
 * amount as the card shows it.
 */
export function amountText(qty: number | undefined, unit?: string): string {
  const q = qty ?? 1;
  if (!unit) return `${qtyText(q)} ${q === 1 ? "serving" : "servings"}`;
  const u = unit.replace(/^1\s+/, "");
  if (/^[\d.½¼¾]/.test(u)) return `${qtyText(q)} × ${u}`;
  return `${qtyText(q)} ${q > 1 ? plural(u) : u}`;
}

// --- What the user changed ---------------------------------------------------------------------

const MEAL_WORD = (m?: LoggedMeal) => (m ? `${m[0].toUpperCase()}${m.slice(1)}` : "Food");

/**
 * The "Logged changes:" section a save sends, followed by the edited block, or "" when nothing
 * changed. `names` gives each food's name (slug → name) so the lines read naturally. Items are
 * compared by position: the card changes items in place and marks removed ones, never reorders.
 */
export function loggedChanges(before: LoggedDraft, after: LoggedDraft, names: Record<string, string> = {}, removed: Set<number> = new Set()): string {
  const name = (i: LoggedIntake) => (i.lookup ? `a new food, “${i.lookup}” (look it up)` : names[i.food] ?? i.food);
  const lines: string[] = [];
  before.intake.forEach((was, k) => {
    const now = after.intake[k];
    const where = MEAL_WORD(was.meal);
    if (removed.has(k) || !now) {
      lines.push(`- ${where}: remove ${name(was)} (${amountText(was.qty, was.unit)})`);
      return;
    }
    const swapped = now.food !== was.food || now.lookup !== was.lookup;
    const amount = (now.qty ?? 1) !== (was.qty ?? 1) || (now.unit ?? "") !== (was.unit ?? "");
    if (swapped) {
      const slug = now.lookup ? "" : ` (${now.food})`;
      lines.push(`- ${where}: ${name(was)} → ${name(now)}${slug}, ${amountText(now.qty, now.unit)}`);
    } else if (amount) {
      lines.push(`- ${where}: ${name(was)} ${amountText(was.qty, was.unit)} → ${amountText(now.qty, now.unit)}`);
    }
  });
  if (!lines.length) return "";
  const kept: LoggedDraft = { ...after, intake: after.intake.filter((_, k) => !removed.has(k)) };
  return `Logged changes:\n${lines.join("\n")}\n\nLog exactly this:\n~~~logged\n${JSON.stringify(kept)}\n~~~`;
}
