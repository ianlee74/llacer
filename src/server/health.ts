// The browser API behind the Health view (/api/health/*): a day's food, exercise and weight,
// trends over a range, and the food library (list, read, correct, merge). A thin layer over
// src/core/health.ts and src/core/foods.ts; nothing here calls the model. All of it is public
// data (private entries count only while unlocked, like everywhere else).
import type { Vault } from "../core/vault.ts";
import { FoodError } from "../core/foods.ts";
import { healthSummary, healthUnits, weightTrend } from "../core/health.ts";
import { localIso, normalizeDate } from "../core/time.ts";
import type { FoodDetailResponse, FoodListItem, FoodPatch, HealthDayResponse, HealthTrendsResponse } from "../shared/api.ts";

export interface HealthRequest {
  method: string;
  /** The path after /api/health. */
  path: string;
  query: URLSearchParams;
  body(): Promise<any>;
}

export interface HealthReply { status: number; data: unknown }

class HealthError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** The longest range Trends adds up at once. */
const MAX_DAYS = 3 * 366;

export async function handleHealth(vault: Vault, req: HealthRequest): Promise<HealthReply> {
  try {
    return { status: 200, data: await route(vault, req) };
  } catch (err: any) {
    if (err instanceof HealthError) return { status: err.status, data: { error: err.message } };
    const msg = String(err?.message ?? err);
    if (err instanceof FoodError && /^Unknown food/.test(msg)) return { status: 404, data: { error: msg } };
    return { status: 400, data: { error: msg } };
  }
}

function day(raw: string | null, fallback?: string): string {
  const d = raw ? normalizeDate(raw).slice(0, 10) : fallback;
  if (!d || !DAY.test(d)) throw new HealthError(400, "Dates are YYYY-MM-DD.");
  return d;
}

async function route(vault: Vault, req: HealthRequest): Promise<unknown> {
  const { method, query } = req;
  const GET = method === "GET", PUT = method === "PUT", POST = method === "POST";
  const seg = req.path.split("/").filter(Boolean).map((s) => decodeURIComponent(s));
  const [a, b, c] = seg;

  if (GET && a === "day" && !b) return dayView(vault, day(query.get("d"), localIso().slice(0, 10)));
  if (GET && a === "trends" && !b) {
    const to = day(query.get("to"), localIso().slice(0, 10));
    const from = day(query.get("from"), addDays(to, -29));
    if (from > to) throw new HealthError(400, "from must not be after to.");
    if ((Date.parse(to) - Date.parse(from)) / 86_400_000 > MAX_DAYS) throw new HealthError(400, "That range is too long (at most three years).");
    return trends(vault, from, to);
  }
  if (a === "foods") {
    if (GET && !b) return { items: await foodList(vault, query.get("q") ?? "", query.get("filter") ?? "") };
    if (POST && b === "merge" && !c) {
      const { from, into, dry_run } = await req.body();
      if (typeof from !== "string" || typeof into !== "string") throw new HealthError(400, "Say which food to merge into which.");
      return vault.foods.merge(from, into, { dry_run: dry_run === true });
    }
    if (GET && b && !c) return foodDetail(vault, b);
    if (PUT && b && !c) {
      await correctFood(vault, b, await req.body());
      return foodDetail(vault, b);
    }
  }
  throw new HealthError(404, "Not found.");
}

async function dayView(vault: Vault, d: string): Promise<HealthDayResponse> {
  const s = await healthSummary(vault, { from: d, to: d, items: true });
  const t = s.days[0];
  const detail = s.detail?.[d];
  const byTime = <T extends { at: string }>(xs: T[]) => [...xs].sort((x, y) => x.at.localeCompare(y.at));
  return {
    day: d,
    units: healthUnits(),
    calories_in: t?.calories_in ?? 0,
    exercise_kcal: t?.exercise_kcal ?? 0,
    exercise_minutes: t?.exercise_minutes ?? 0,
    net: t?.net ?? 0,
    estimated_share: t?.estimated_share ?? 0,
    pending: t?.pending ?? 0,
    nutrients: t?.nutrients ?? {},
    items: byTime(detail?.items ?? []),
    activity: byTime(detail?.activity ?? []).map(({ entry, entry_title, name, minutes, kcal, kcal_basis, met, at }) => ({ entry, entry_title, name, minutes, kcal, kcal_basis, met, at })),
    weigh_ins: (detail?.weigh_ins ?? []).map(({ at, kg, entry }) => ({ at, kg, entry })),
    weight_kg: t?.weight_kg,
    trend_kg: weightTrend(vault, d).find((x) => x.day === d)?.trend,
  };
}

async function trends(vault: Vault, from: string, to: string): Promise<HealthTrendsResponse> {
  const s = await healthSummary(vault, { from, to });
  const all = weightTrend(vault, to);
  // The trend coming into the range starts its line, so a range without weigh-ins still shows it.
  const weight = all.filter((x) => x.day >= from && x.day <= to);
  return {
    from, to, units: healthUnits(),
    days: s.days.map(({ day, calories_in, exercise_kcal, exercise_minutes, estimated_share, items, nutrients }) => ({ day, calories_in, exercise_kcal, exercise_minutes, estimated_share, items, nutrients })),
    weight,
    averages: s.averages,
    weight_change_kg: s.weight.change_kg,
  };
}

async function foodList(vault: Vault, q: string, filter: string): Promise<FoodListItem[]> {
  const counts = vault.foods.useCounts();
  const foods = q.trim() ? (await vault.foods.find(q, 200)).map((x) => x.food) : await vault.foods.all();
  const out: FoodListItem[] = [];
  for (const f of foods) {
    const m = f.meta;
    const basis = await vault.foods.basis(m);
    if (filter === "pending" && !m.pending) continue;
    if (filter === "estimated" && basis !== "estimated") continue;
    if (filter === "composite" && m.kind !== "composite") continue;
    const per = await vault.foods.nutrientsOf(m.slug).catch(() => undefined);
    out.push({
      slug: m.slug, name: m.name, brand: m.brand, kind: m.kind, basis, pending: !!m.pending || undefined, pending_note: m.pending_note,
      uses: counts.get(m.slug) ?? 0, serving: m.serving.label,
      calories: per?.nutrients.calories !== undefined ? Math.round(per.nutrients.calories) : undefined,
      protein: per?.nutrients.protein, updated: m.updated,
    });
  }
  // A search keeps its ranking; the whole library is most used first.
  return q.trim() ? out : out.sort((x, y) => y.uses - x.uses || x.name.localeCompare(y.name));
}

async function foodDetail(vault: Vault, slug: string): Promise<FoodDetailResponse> {
  const r = await vault.foods.read(slug);
  const { food } = r;
  return {
    food: {
      slug: food.slug, name: food.name, brand: food.brand, kind: food.kind, aliases: food.aliases, serving: food.serving, portions: food.portions,
      components: food.components, sources: food.sources, version: food.kind === "composite" ? food.version ?? 1 : undefined,
      revision: food.revision, pending: food.pending, pending_note: food.pending_note, created: food.created, updated: food.updated,
    },
    notes: r.notes, basis: r.basis, nutrients: r.nutrients, nutrient_sources: r.nutrient_sources,
    revisions: r.revisions.map(({ at, file }) => ({ at, file })), uses: r.uses,
  };
}

/** A correction from the Health view: values typed there are the user's own. */
async function correctFood(vault: Vault, slug: string, patch: FoodPatch): Promise<void> {
  if (!patch || typeof patch !== "object") throw new HealthError(400, "Send the changes as JSON.");
  const nutrients = patch.nutrients && Object.keys(patch.nutrients).length ? patch.nutrients : undefined;
  if (nutrients) {
    for (const [k, v] of Object.entries(nutrients)) {
      if (v !== null && (typeof v !== "number" || !Number.isFinite(v))) throw new HealthError(400, `${k} must be a number (or empty to remove it).`);
    }
  }
  await vault.foods.upsert({
    slug,
    name: patch.name, brand: patch.brand, aliases: patch.aliases, serving: patch.serving, notes: patch.notes,
    nutrients, source: nutrients ? { type: "user", note: "Corrected in the Health view" } : undefined,
    pending: patch.pending === null ? null : undefined,
  });
}

function addDays(d: string, n: number): string {
  const x = new Date(`${d}T12:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
}
