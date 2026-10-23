// The browser API behind the Health view (/api/health/*): a day's food, exercise, weight and water,
// trends over a range, goals and how they're going, the food library (list, read, correct, merge),
// the draft card's Logged preview, and plans (meals, supplements, medications and workouts on a
// schedule, checked off in Today). A thin layer over src/core/health.ts and src/core/foods.ts;
// nothing here calls the model. All of it is public data (private entries count only while
// unlocked, like everywhere else).
import type { LocalVault } from "../core/vault.ts";
import { FoodError, parseFoodRef } from "../core/foods.ts";
import { dayOf, healthSummary, healthUnits, loggedPreview, weightTrend } from "../core/health.ts";
import { parseLogged } from "../shared/logged.ts";
import { fileProposal, goalProgress, settleReached } from "../core/goals.ts";
import { localIso, normalizeDate } from "../core/time.ts";
import { PlanError, WEEKDAYS, weekday } from "../core/plans.ts";
import type { FoodDetailResponse, FoodListItem, FoodPatch, HealthDayResponse, HealthPhoto, HealthGoalsResponse, HealthPlansResponse, HealthTrendsResponse, PlanDueResponse } from "../shared/api.ts";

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

export async function handleHealth(vault: LocalVault, req: HealthRequest): Promise<HealthReply> {
  try {
    return { status: 200, data: await route(vault, req) };
  } catch (err: any) {
    if (err instanceof HealthError) return { status: err.status, data: { error: err.message } };
    const msg = String(err?.message ?? err);
    if (err instanceof FoodError && /^Unknown food/.test(msg)) return { status: 404, data: { error: msg } };
    if (err instanceof PlanError && /^No plan/.test(msg)) return { status: 404, data: { error: msg } };
    return { status: 400, data: { error: msg } };
  }
}

function day(raw: string | null, fallback?: string): string {
  const d = raw ? normalizeDate(raw).slice(0, 10) : fallback;
  if (!d || !DAY.test(d)) throw new HealthError(400, "Dates are YYYY-MM-DD.");
  return d;
}

async function route(vault: LocalVault, req: HealthRequest): Promise<unknown> {
  const { method, query } = req;
  const GET = method === "GET", PUT = method === "PUT", POST = method === "POST", DELETE = method === "DELETE";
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
  if (a === "water") {
    if (POST && !b) {
      const { amount, day: d } = (await req.body()) ?? {};
      if (typeof amount !== "string" && typeof amount !== "number") throw new HealthError(400, "Say how much (\"16 oz\", \"500 ml\").");
      return vault.water.add({ amount, day: d ? day(d) : undefined, defaultUnit: healthUnits() === "metric" ? "ml" : "fl oz" });
    }
    if (DELETE && b && !c) {
      const r = await vault.water.remove(b, query.get("d") ? day(query.get("d")) : undefined);
      if (!r.removed) throw new HealthError(404, "No such drink.");
      return r;
    }
  }
  if (GET && a === "goals" && !b) return goals(vault, day(query.get("d"), localIso().slice(0, 10)));
  if (POST && a === "preview" && !b) {
    const draft = parseLogged(JSON.stringify(await req.body()));
    if (!draft) throw new HealthError(400, "That isn't a Logged block (intake, activity and weight as JSON).");
    return loggedPreview(vault, draft);
  }
  if (a === "plans") {
    if (GET && !b) return plans(vault);
    if (GET && b === "due" && !c) return { day: day(query.get("d"), localIso().slice(0, 10)), items: await vault.plans.due(day(query.get("d"), localIso().slice(0, 10))) } satisfies PlanDueResponse;
    if (POST && b === "check" && !c) {
      const { plan, day: d, slot, status } = await req.body();
      if (typeof plan !== "string" || ![undefined, null, "done", "skipped"].includes(status)) throw new HealthError(400, "Say which plan, and done, skipped or null.");
      return vault.plans.check({ plan, day: day(d ?? null, localIso().slice(0, 10)), slot, status });
    }
    if (POST && !b) {
      const input = await req.body();
      if (!input?.kind) throw new HealthError(400, "A new plan needs its kind.");
      return vault.plans.set({ ...input, slug: undefined });
    }
    if (PUT && b && !c) {
      vault.plans.require(b);
      return vault.plans.set({ ...(await req.body()), slug: b });
    }
    if (DELETE && b && !c) return vault.plans.remove(b);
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

async function dayView(vault: LocalVault, d: string): Promise<HealthDayResponse> {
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
    water_ml: t?.water_ml ?? 0,
    water: (detail?.water ?? []).map(({ id, at, ml, entered }) => ({ id, at, ml, entered })),
    trend_kg: weightTrend(vault, d).find((x) => x.day === d)?.trend,
    targets: t?.targets ?? nonEmpty(vault.goals.targetsOn(d, weightTrend(vault, d).find((x) => x.day === d)?.trend)),
    photos: nonEmpty(dayPhotos(vault, d)) as HealthPhoto[] | undefined,
  };
}

/** Meal photos on the entries of a day (an entry's photos belong to the day it happened). */
function dayPhotos(vault: LocalVault, d: string): HealthPhoto[] {
  const out: HealthPhoto[] = [];
  for (const e of vault.allEntries()) {
    if (!e.meta.photos?.length || dayOf(e.meta.occurred) !== d) continue;
    for (const p of e.meta.photos) out.push({ path: p.path, meal: p.meal, caption: p.caption, entry: e.meta.id, entry_title: e.meta.title, at: e.meta.occurred });
  }
  return out.sort((x, y) => x.at.localeCompare(y.at));
}

/**
 * Goals and how they're going. Like goal_progress, a weight goal the trend has reached is marked
 * achieved, and a budget proposal is filed as a question (once), so it waits for the user either way.
 */
async function goals(vault: LocalVault, d: string): Promise<HealthGoalsResponse> {
  const r = await goalProgress(vault, { date: d });
  await settleReached(vault, r.goals);
  if (r.proposal && d === localIso().slice(0, 10)) r.proposal.todo = await fileProposal(vault, r.proposal);
  const past = vault.goals.list("all").filter((g) => g.meta.status === "achieved" || g.meta.status === "dropped")
    .map((g) => ({ slug: g.meta.slug, name: g.meta.name, kind: g.meta.kind, status: g.meta.status as "achieved" | "dropped", ended: g.meta.ended }))
    .sort((x, y) => (y.ended ?? "").localeCompare(x.ended ?? ""));
  const m = r.tdee.measured_detail;
  return {
    date: d, units: healthUnits(), goals: r.goals.filter((g) => g.status === "active" || g.status === "paused"), past,
    tdee: { formula: r.tdee.formula, bmr: r.tdee.bmr, measured: r.tdee.measured, days_logged: m.days_logged, reason: m.reason },
    proposal: r.proposal && { goal: r.proposal.goal, current: r.proposal.current, proposed: r.proposal.proposed, current_tdee: r.proposal.current_tdee, measured_tdee: r.proposal.measured_tdee, text: r.proposal.text, todo: r.proposal.todo },
    missing: r.profile.missing,
  };
}

/** Every plan (paused ones too), the foods they name, and how this week is going. */
async function plans(vault: LocalVault): Promise<HealthPlansResponse> {
  const list = await vault.plans.list({ status: "all" });
  const foods: HealthPlansResponse["foods"] = {};
  for (const p of list) {
    for (const i of p.intake ?? []) {
      const slug = parseFoodRef(i.food).slug;
      if (foods[slug]) continue;
      const f = (await vault.foods.get(slug))?.meta;
      let kcal: number | undefined;
      try {
        kcal = Math.round((await vault.foods.nutrientsOf(i.food, 1)).nutrients.calories ?? 0);
      } catch { /* an unknown food: no calories */ }
      foods[slug] = { name: f?.name ?? slug, brand: f?.brand, kcal };
    }
  }
  const t = localIso().slice(0, 10);
  const monday = addDays(t, -WEEKDAYS.indexOf(weekday(t)));
  const week = await Promise.all([0, 1, 2, 3, 4, 5, 6].map(async (i) => {
    const d = addDays(monday, i);
    const due = await vault.plans.due(d);
    return { day: d, due: due.length, done: due.filter((x) => x.status === "done").length, skipped: due.filter((x) => x.status === "skipped").length };
  }));
  return { units: healthUnits(), plans: list, foods, week };
}

function nonEmpty<T extends object>(o: T): T | undefined {
  return Object.keys(o).length ? o : undefined;
}

async function trends(vault: LocalVault, from: string, to: string): Promise<HealthTrendsResponse> {
  const s = await healthSummary(vault, { from, to });
  const all = weightTrend(vault, to);
  // The trend coming into the range starts its line, so a range without weigh-ins still shows it.
  const weight = all.filter((x) => x.day >= from && x.day <= to);
  return {
    from, to, units: healthUnits(),
    days: s.days.map(({ day, calories_in, exercise_kcal, exercise_minutes, estimated_share, items, nutrients, water_ml, targets }) => ({ day, calories_in, exercise_kcal, exercise_minutes, estimated_share, items, nutrients, water_ml, targets })),
    weight,
    averages: s.averages,
    weight_change_kg: s.weight.change_kg,
    weight_goal: await weightGoal(vault, to),
  };
}

/** The active weight goal at the end of a range, with its pace, for the Trends chart. */
async function weightGoal(vault: LocalVault, to: string): Promise<HealthTrendsResponse["weight_goal"]> {
  const g = vault.goals.activeOn(to).find((x) => x.meta.kind === "weight" && x.meta.status === "active");
  if (!g) return undefined;
  const w = (await goalProgress(vault, { date: to, slugs: [g.meta.slug] })).goals[0]?.weight;
  if (!w) return undefined;
  return { slug: g.meta.slug, name: g.meta.name, target_kg: w.target_kg, by: w.by, projected: w.projected, trend_kg: w.trend_kg, pace_kg_week: w.pace_kg_week };
}

async function foodList(vault: LocalVault, q: string, filter: string): Promise<FoodListItem[]> {
  const counts = vault.foods.useCounts();
  const foods = q.trim() ? (await vault.foods.find(q, 200)).map((x) => x.food) : await vault.foods.all();
  // "recent": the foods logged lately, latest first (the draft card's swap list).
  const last = filter === "recent" ? lastLogged(vault) : undefined;
  const out: FoodListItem[] = [];
  for (const f of foods) {
    const m = f.meta;
    if (last && !last.has(m.slug)) continue;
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
  if (last) return out.sort((x, y) => last.get(y.slug)!.localeCompare(last.get(x.slug)!) || y.uses - x.uses).slice(0, RECENT);
  // A search keeps its ranking; the whole library is most used first.
  return q.trim() ? out : out.sort((x, y) => y.uses - x.uses || x.name.localeCompare(y.name));
}

/** How many foods the "recent" list holds. */
const RECENT = 12;

/** The day each food was last logged (slug → YYYY-MM-DD). */
function lastLogged(vault: LocalVault): Map<string, string> {
  const last = new Map<string, string>();
  for (const e of vault.allEntries()) {
    for (const i of e.meta.intake ?? []) {
      const slug = parseFoodRef(String(i.food)).slug;
      const d = dayOf(i.at ?? e.meta.occurred);
      if ((last.get(slug) ?? "") < d) last.set(slug, d);
    }
  }
  return last;
}

async function foodDetail(vault: LocalVault, slug: string): Promise<FoodDetailResponse> {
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
    photos: nonEmpty([...new Set((food.sources ?? []).filter((s) => s.type === "label" && s.ref?.startsWith("media/")).map((s) => s.ref!))].reverse()),
  };
}

/** A correction from the Health view: values typed there are the user's own. */
async function correctFood(vault: LocalVault, slug: string, patch: FoodPatch): Promise<void> {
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
    // Typed in the form, the serving is the one the values are per (no scaling to the old one).
    replace_serving: patch.serving ? true : undefined,
    nutrients, source: nutrients ? { type: "user", note: "Corrected in the Health view" } : undefined,
    pending: patch.pending === null ? null : undefined,
  });
}

function addDays(d: string, n: number): string {
  const x = new Date(`${d}T12:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
}
