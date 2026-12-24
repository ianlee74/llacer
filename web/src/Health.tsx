// Health: what was eaten, burned and weighed, from the journal's intake, activity and weight, and
// the food library they come from. Five tabs: Day (one day's meals, water, totals and every nutrient
// against its Daily Value and any goal), Trends (weight and its smoothed trend, calories, any
// nutrient over a range, with goal lines), Foods (the library: where each value came from,
// corrections, merges), Goals (how each goal is going) and Plan (meals, vitamins, medications and
// workouts on a schedule, checked off in Today; see HealthPlan.tsx). Nothing else is typed in here
// except corrections to a food and water (a glass at a time): logging and goals happen in the conversation.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, type FoodDetailResponse, type FoodListItem, type HealthDayResponse, type HealthGoal, type HealthGoalsResponse, type HealthItem, type HealthPhoto, type HealthTarget, type HealthTrendsResponse, type HealthWater } from "./api.ts";
import { keptPhotoUrl, uploadPhoto } from "./photos.ts";
import { NUTRIENTS, nutrient, roundNutrient, type NutrientCategory, type NutrientDef } from "../../src/shared/nutrients.ts";
import { kgToLb, mlToFlOz } from "../../src/shared/units.ts";
import { HEALTH_RANGES, type HealthTab, type Route } from "./router.ts";
import { PlansView } from "./HealthPlan.tsx";

const local = (d = new Date()) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
const shift = (date: string, days: number) => { const d = new Date(`${date}T12:00:00`); d.setDate(d.getDate() + days); return local(d); };
const dayTitle = (date: string) => new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
const shortDay = (date: string) => new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });
const num = (n: number) => roundNutrient(n).toLocaleString();
const kcal = (n: number) => Math.round(n).toLocaleString();
const clock = (at: string) => (/T(\d{2}):(\d{2})/.exec(at) ? new Date(`2000-01-01T${at.slice(11, 16)}`).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : "");

/** A weight in the user's units. */
function weight(kg: number | undefined, units: "us" | "metric", digits = 1): string {
  if (kg === undefined) return "—";
  return units === "metric" ? `${kg.toFixed(digits)} kg` : `${kgToLb(kg).toFixed(digits)} lb`;
}

/** An amount of water in the user's units ("1,500 ml", "51 fl oz"). */
function water(ml: number, units: "us" | "metric"): string {
  return units === "metric" ? `${Math.round(ml).toLocaleString()} ml` : `${Math.round(mlToFlOz(ml)).toLocaleString()} fl oz`;
}

/** The Water card's buttons: a glass and a bottle, in the user's units. */
const WATER_SIZES: Record<"us" | "metric", { amount: string; label: string }[]> = {
  us: [{ amount: "8 fl oz", label: "Glass · 8 oz" }, { amount: "16.9 fl oz", label: "Bottle · 16.9 oz" }],
  metric: [{ amount: "250 ml", label: "Glass · 250 ml" }, { amount: "500 ml", label: "Bottle · 500 ml" }],
};

const MEAL_ORDER = ["breakfast", "lunch", "dinner", "snack", "drink", ""] as const;
const MEAL_NAMES: Record<string, string> = { breakfast: "Breakfast", lunch: "Lunch", dinner: "Dinner", snack: "Snacks", drink: "Drinks", "": "Other" };
const CATEGORY_NAMES: Record<NutrientCategory, string> = {
  energy: "Energy", fat: "Fats", carbohydrate: "Carbohydrates", protein: "Protein", vitamin: "Vitamins", mineral: "Minerals", other: "Other",
};

export function Health({ tab = "day", date, food, range, go, reloadKey, onAsk }: {
  tab?: HealthTab; date?: string; food?: string; range?: number; go(r: Route): void; reloadKey: string;
  /** Starts a conversation with this message (goals are set and changed by talking; a label photo is read there). */
  onAsk?(text: string, photos?: string[]): void;
}) {
  const today = local();
  const day = date ?? today;
  const tabs: { id: HealthTab; label: string }[] = [{ id: "day", label: "Day" }, { id: "trends", label: "Trends" }, { id: "plan", label: "Plan" }, { id: "foods", label: "Foods" }, { id: "goals", label: "Goals" }];
  return (
    <div className="health-view">
      <header className="whead">
        <div className="date">
          {tab === "day" ? (
            <div className="day-nav">
              <button type="button" className="iconbtn" aria-label="The day before" onClick={() => go({ view: "health", date: shift(day, -1) })}>‹</button>
              <span className="eyeline">{dayTitle(day)}{day === today && " · today"}</span>
              <button type="button" className="iconbtn" aria-label="The day after" disabled={day >= today} onClick={() => go({ view: "health", date: shift(day, 1) === today ? undefined : shift(day, 1) })}>›</button>
              {day !== today && <button type="button" className="pill-btn" onClick={() => go({ view: "health" })}>Today</button>}
            </div>
          ) : (
            <span className="eyeline">{tab === "trends" ? (range === 365 ? "The last year" : `The last ${range ?? 30} days`) : tab === "plan" ? "What to have and do, and when" : tab === "foods" ? "The food library" : "What you're working toward"}</span>
          )}
          <h1>{tab === "day" ? "Your day" : tabs.find((t) => t.id === tab)!.label}</h1>
        </div>
        {tab === "trends" && (
          <nav className="seg" aria-label="Range">
            {HEALTH_RANGES.map((n) => (
              <button key={n} type="button" aria-pressed={(range ?? 30) === n} onClick={() => go({ view: "health", tab: "trends", range: n === 30 ? undefined : n })}>
                {n === 365 ? "1 y" : `${n} d`}
              </button>
            ))}
          </nav>
        )}
        <nav className="seg h-tabs" aria-label="Health">
          {tabs.map((t) => (
            <button key={t.id} type="button" aria-pressed={tab === t.id}
              onClick={() => go(t.id === "day" ? { view: "health", date } : t.id === "trends" ? { view: "health", tab: "trends", range } : { view: "health", tab: t.id })}>{t.label}</button>
          ))}
        </nav>
      </header>
      <div className="health-body">
        {tab === "day" && <DayView day={day} go={go} reloadKey={reloadKey} />}
        {tab === "trends" && <TrendsView days={range ?? 30} go={go} reloadKey={reloadKey} />}
        {tab === "foods" && <FoodsView open={food} go={go} reloadKey={reloadKey} onAsk={onAsk} />}
        {tab === "goals" && <GoalsView go={go} reloadKey={reloadKey} onAsk={onAsk} />}
        {tab === "plan" && <PlansView reloadKey={reloadKey} onAsk={onAsk} />}
      </div>
    </div>
  );
}

// --- Day -----------------------------------------------------------------------------------

function DayView({ day, go, reloadKey }: { day: string; go(r: Route): void; reloadKey: string }) {
  const [data, setData] = useState<HealthDayResponse | null>(null);
  const [error, setError] = useState("");
  const [allNutrients, setAllNutrients] = useState(false);
  const [changed, setChanged] = useState(0);
  useEffect(() => {
    let live = true;
    setError("");
    api.health.day(day).then((d) => live && setData(d), (e) => live && setError(e.message));
    return () => { live = false; };
  }, [day, reloadKey, changed]);
  if (error) return <p className="w-notice fine">{error}</p>;
  if (!data) return <p className="fine health-loading">Loading…</p>;
  const n = data.nutrients;
  const empty = !data.items.length && !data.activity.length && !data.weigh_ins.length && !data.water.length;
  // A plan's check-off isn't an entry: its chip opens the plans.
  const openEntry = (id: string) => go(id.startsWith("plan:") ? { view: "health", tab: "plan" } : { view: "explore", sel: { kind: "entry", id } });
  const meals = MEAL_ORDER.map((m) => ({ meal: m, items: data.items.filter((i) => (i.meal ?? "") === m) })).filter((g) => g.items.length);
  // Each photo shows with its meal; one whose meal has nothing logged shows on its own.
  const photos = data.photos ?? [];
  const loosePhotos = photos.filter((p) => !meals.some((g) => g.meal === (p.meal ?? "")));
  const cal = data.targets?.calories;
  const calGoal = cal ? cal.max ?? cal.min : undefined;
  const wt = data.targets?.water;
  const waterGoal = wt ? wt.min ?? wt.max : undefined;
  // A water goal is measured against the water card, not the water in foods.
  const { water: _w, ...rest } = data.targets ?? {};
  const nutrientTargets = Object.keys(rest).length ? rest : undefined;

  return (
    <div className="health-day">
      <div className="h-tiles">
        <Tile label="Eaten" value={kcal(data.calories_in)} sub={calGoal === undefined ? "kcal" : cal?.max !== undefined
          ? `of ${kcal(calGoal)} kcal · ${data.calories_in > calGoal ? `${kcal(data.calories_in - calGoal)} over` : `${kcal(calGoal - data.calories_in)} left`}`
          : `of ${kcal(calGoal)} kcal${data.calories_in < calGoal ? ` · ${kcal(calGoal - data.calories_in)} to go` : ""}`} />
        <Tile label="Exercise" value={kcal(data.exercise_kcal)} sub={data.exercise_minutes ? `kcal · ${data.exercise_minutes} min` : "kcal"} tone="live" />
        <Tile label="Net" value={kcal(data.net)} sub="kcal" />
        <Tile label="Protein" value={`${num(n.protein ?? 0)} g`} sub={`C ${num(n.total_carbohydrate ?? 0)} g · F ${num(n.total_fat ?? 0)} g`} tone="accent" />
        <Tile label="Weight" value={weight(data.weight_kg, data.units)} sub={data.trend_kg !== undefined ? `trend ${weight(data.trend_kg, data.units)}` : "no weigh-in"} />
        <Tile label="Water" value={water(data.water_ml, data.units)} tone="water"
          sub={waterGoal !== undefined ? `of ${water(waterGoal, data.units)}${data.water_ml < waterGoal ? ` · ${water(waterGoal - data.water_ml, data.units)} to go` : " · met"}` : `${data.water.length} drink${data.water.length === 1 ? "" : "s"}`} />
      </div>
      {!empty && (
        <p className="fine h-basis">
          {data.estimated_share >= 0.01 ? `~${Math.round(data.estimated_share * 100)}% estimated` : "All from sources"}
          {data.pending > 0 && <span className="pending"> · ⧗ {data.pending} item{data.pending === 1 ? "" : "s"} waiting for a lookup</span>}
          {n.dietary_fiber !== undefined && ` · fiber ${num(n.dietary_fiber)} g`}
        </p>
      )}

      {empty && (
        <div className="h-card h-empty">
          <p>Nothing logged {day === local() ? "yet today" : "this day"}.</p>
          <p className="fine">Mention what you ate, your exercise or a weigh-in when you journal, and it shows up here.</p>
        </div>
      )}

      <WaterCard day={day} drinks={data.water} total={data.water_ml} goal={waterGoal} units={data.units} onChanged={() => setChanged((n) => n + 1)} />

      {(meals.length > 0 || loosePhotos.length > 0) && (
        <section className="h-card" aria-label="Meals">
          {meals.map((g) => (
            <div key={g.meal} className="h-meal">
              <h3>{MEAL_NAMES[g.meal]} <span className="fine">{clock(g.items[0].at)}</span>
                <span className="fine h-meal-kcal">{kcal(g.items.reduce((s, i) => s + i.kcal, 0))} kcal</span></h3>
              <MealPhotos photos={photos.filter((p) => (p.meal ?? "") === g.meal)} onEntry={openEntry} />
              {g.items.map((i, k) => <ItemRow key={k} item={i} onFood={() => go({ view: "health", tab: "foods", food: i.food.split("@")[0] })} onEntry={() => openEntry(i.entry)} />)}
            </div>
          ))}
          {loosePhotos.length > 0 && (
            <div className="h-meal">
              <h3>Photos</h3>
              <MealPhotos photos={loosePhotos} onEntry={openEntry} />
            </div>
          )}
        </section>
      )}

      {(data.activity.length > 0 || data.weigh_ins.length > 0) && (
        <section className="h-card" aria-label="Exercise and weight">
          <h3>Exercise and weight</h3>
          {data.activity.map((a, k) => (
            <div key={k} className="h-row">
              <span className="h-name">{a.name}</span>
              <span className="h-amt">{[a.minutes ? `${a.minutes} min` : "", a.kcal_basis === "met" && a.met ? `MET ${a.met}` : a.kcal_basis === "device" ? "device" : ""].filter(Boolean).join(" · ")}</span>
              <span className="h-kcal">{a.kcal !== undefined ? `${kcal(a.kcal)} kcal` : "—"}</span>
              <EntryChip entry={a.entry} title={a.entry_title} onClick={() => openEntry(a.entry)} />
            </div>
          ))}
          {data.weigh_ins.map((w, k) => (
            <div key={`w${k}`} className="h-row">
              <span className="h-name">Weight</span>
              <span className="h-amt">{clock(w.at)}</span>
              <span className="h-kcal">{weight(w.kg, data.units)}</span>
              <EntryChip entry={w.entry} title="Weigh-in" onClick={() => openEntry(w.entry)} />
            </div>
          ))}
        </section>
      )}

      {data.items.length > 0 && (
        <section className="h-card" aria-label="Nutrients">
          <h3>Nutrients <span className="fine">% Daily Value{nutrientTargets ? " · tick: your goal" : ""}</span></h3>
          <NutrientTable values={n} all={allNutrients} targets={nutrientTargets} />
          <button type="button" className="linkbtn fine" onClick={() => setAllNutrients((x) => !x)}>
            {allNutrients ? "Show the main ones" : `Show all ${Object.keys(n).length}`}
          </button>
        </section>
      )}
    </div>
  );
}

/** The day's water: a button per glass or bottle (or any amount typed), and each drink, which × takes off. */
function WaterCard({ day, drinks, total, goal, units, onChanged }: {
  day: string; drinks: HealthWater[]; total: number; goal?: number; units: "us" | "metric"; onChanged(): void;
}) {
  const [busy, setBusy] = useState(false);
  const [other, setOther] = useState("");
  const [error, setError] = useState("");
  const run = async (f: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    try {
      await f();
      onChanged();
    } catch (e: any) {
      setError(e?.message ?? String(e));
    } finally {
      setBusy(false);
    }
  };
  const add = (amount: string) => run(() => api.health.addWater(amount, day === local() ? undefined : day));
  return (
    <section className="h-card h-water" aria-label="Water">
      <h3>Water <span className="fine">{water(total, units)}{goal !== undefined ? ` of ${water(goal, units)}` : ""}</span></h3>
      {goal !== undefined && <div className="h-gbar water"><i style={{ width: `${Math.round(Math.min(1, total / goal) * 100)}%` }} /></div>}
      <div className="h-water-add">
        {WATER_SIZES[units].map((x) => (
          <button key={x.amount} type="button" className="pill-btn" disabled={busy} onClick={() => add(x.amount)}>+ {x.label}</button>
        ))}
        <form onSubmit={(e) => { e.preventDefault(); if (other.trim()) add(other.trim()).then(() => setOther("")); }}>
          <input className="fin" value={other} onChange={(e) => setOther(e.target.value)} placeholder={units === "metric" ? "330 ml" : "12 oz"} aria-label="Another amount" disabled={busy} />
          <button type="submit" className="pill-btn" disabled={busy || !other.trim()}>Add</button>
        </form>
      </div>
      {error && <p className="fine w-notice">{error}</p>}
      {drinks.map((d) => (
        <div key={d.id} className="h-row h-drink">
          <span className="h-name">{clock(d.at)}</span>
          <span className="h-amt">{d.entered && d.entered !== water(d.ml, units) ? d.entered : ""}</span>
          <span className="h-kcal">{water(d.ml, units)}</span>
          <button type="button" className="iconbtn h-x" aria-label={`Remove ${water(d.ml, units)} at ${clock(d.at)}`} disabled={busy}
            onClick={() => run(() => api.health.removeWater(d.id, day))}>×</button>
        </div>
      ))}
    </section>
  );
}

function Tile({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: "live" | "accent" | "water" }) {
  return (
    <div className="h-tile">
      <div className="eyebrow">{label}</div>
      <div className={`h-big${tone ? ` ${tone}` : ""}`}>{value}</div>
      {sub && <div className="fine">{sub}</div>}
    </div>
  );
}

function ItemRow({ item, onFood, onEntry }: { item: HealthItem; onFood(): void; onEntry(): void }) {
  const amount = `${item.qty}${item.unit ? ` ${item.unit}` : item.qty === 1 ? " serving" : " servings"}`;
  return (
    <div className={`h-row${item.problem ? " problem" : ""}`} title={item.problem}>
      <button type="button" className="h-name linkish" onClick={onFood}>
        {item.name}{item.brand && <span className="fine"> {item.brand}</span>}
        {item.estimated && <span className="h-mark est" title="Rests on an estimate"> ~</span>}
        {item.pending && <span className="h-mark pending" title="Waiting for a web lookup"> ⧗</span>}
      </button>
      <span className="h-amt">{item.estimated && !item.unit?.startsWith("~") ? "about " : ""}{amount}</span>
      <span className="h-kcal">{item.problem ? "?" : `${item.estimated ? "~" : ""}${kcal(item.kcal)} kcal`}</span>
      <EntryChip entry={item.entry} title={item.entry_title} onClick={onEntry} />
    </div>
  );
}

/** Where a row came from: a plan check-off keeps its name; a journal entry is just an icon, its preview on hover. */
function EntryChip({ entry, title, onClick }: { entry: string; title: string; onClick(): void }) {
  if (entry.startsWith("plan:")) return <button type="button" className="chip entry" onClick={onClick}>✓ {title}</button>;
  return (
    <button type="button" className="chip entry icon" onClick={onClick} title={title} aria-label={`Journal entry: ${title}`}>
      <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"><rect x="3" y="1.5" width="10" height="13" rx="1.4" /><path d="M5.5 1.5v13M7.8 5h3M7.8 7.5h3" /></svg>
    </button>
  );
}

/** Rows grouped by category: the amount, a bar against the Daily Value, and the percentage. */
function NutrientTable({ values, all, targets }: { values: Record<string, number>; all: boolean; targets?: Record<string, HealthTarget> }) {
  const shown = NUTRIENTS.filter((d) => d.id !== "calories" && (values[d.id] !== undefined || targets?.[d.id]) && (all || d.label || targets?.[d.id]));
  const groups = new Map<NutrientCategory, NutrientDef[]>();
  for (const d of shown) groups.set(d.category, [...(groups.get(d.category) ?? []), d]);
  if (!shown.length) return <p className="fine">No nutrients beyond calories yet.</p>;
  return (
    <div className={`h-nutrients${targets ? " with-goals" : ""}`}>
      {[...groups].map(([cat, defs]) => (
        <div key={cat} className="h-ngroup">
          {all && <div className="eyebrow">{CATEGORY_NAMES[cat]}</div>}
          {defs.map((d) => <NutrientRow key={d.id} def={d} value={values[d.id] ?? 0} target={targets?.[d.id]} />)}
        </div>
      ))}
    </div>
  );
}

/**
 * One nutrient: the bar fills against the FDA Daily Value (scale 0–300%); a goal is a tick on the
 * bar and a second percentage (of its maximum, else its minimum).
 */
function NutrientRow({ def, value, target: t }: { def: NutrientDef; value: number; target?: HealthTarget }) {
  const dv = def.dv ? value / def.dv : undefined;
  const target = t ? t.max ?? t.min : undefined;
  const over = t?.max !== undefined ? value > t.max : def.limit && dv !== undefined && dv > 1;
  const scale = (x: number) => `${Math.min(x, 3) / 3 * 100}%`;
  return (
    <div className={`h-nrow${over ? " over" : ""}`}>
      <span className="h-nname">{def.name}</span>
      <span className="h-nval mono">{num(value)} {def.unit}</span>
      <span className="h-bar" aria-hidden="true">
        {dv !== undefined && <i style={{ width: scale(dv) }} />}
        {dv !== undefined && <b className="dv-mark" style={{ left: scale(1) }} />}
        {target !== undefined && def.dv && <b className="target" style={{ left: scale(target / def.dv) }} />}
      </span>
      <span className="h-npct mono">{dv !== undefined ? `${Math.round(dv * 100)}%` : ""}</span>
      {target === undefined ? <span className="h-npct" /> : <span className={`h-npct mono goal${t?.min !== undefined && value >= t.min && !over ? " met" : ""}`} title={t?.max !== undefined ? `Goal: at most ${num(t.max)} ${def.unit}` : `Goal: at least ${num(target)} ${def.unit}`}>{Math.round((value / target) * 100)}% of {num(target)}</span>}
    </div>
  );
}

// --- Trends --------------------------------------------------------------------------------

function TrendsView({ days, go, reloadKey }: { days: number; go(r: Route): void; reloadKey: string }) {
  const to = local();
  const from = shift(to, -(days - 1));
  const [data, setData] = useState<HealthTrendsResponse | null>(null);
  const [error, setError] = useState("");
  const [pick, setPick] = useState("protein");
  useEffect(() => {
    let live = true;
    setError("");
    api.health.trends(from, to).then((d) => live && setData(d), (e) => live && setError(e.message));
    return () => { live = false; };
  }, [from, to, reloadKey]);
  if (error) return <p className="w-notice fine">{error}</p>;
  if (!data) return <p className="fine health-loading">Loading…</p>;
  const a = data.averages;
  const units = data.units;
  const picked = nutrient(pick)!;
  const pickable = NUTRIENTS.filter((d) => d.id !== "calories" && data.days.some((x) => x.nutrients[d.id] !== undefined));
  const toUnits = (kg: number) => (units === "metric" ? kg : kgToLb(kg));
  const waterIn = (ml: number) => Math.round(units === "metric" ? ml : mlToFlOz(ml));
  const dayList = Array.from({ length: days }, (_, i) => shift(from, i));
  const byDay = new Map(data.days.map((d) => [d.day, d]));
  const openDay = (d: string) => go(d === local() ? { view: "health" } : { view: "health", date: d });
  const goalOf = (id: string) => dayList.map((d) => { const t = byDay.get(d)?.targets?.[id]; return t ? t.max ?? t.min : undefined; });
  const wg = data.weight_goal;
  // With a weight goal, the weight chart runs a quarter of the range past today to show where the pace leads.
  const ahead = wg ? Math.max(3, Math.ceil(days / 4)) : 0;
  const weightDays = [...dayList, ...Array.from({ length: ahead }, (_, i) => shift(to, i + 1))];
  const last = data.weight.at(-1);
  const projection = wg && last && wg.pace_kg_week !== undefined
    ? weightDays.filter((d) => d >= last.day).map((d, i) => ({ day: d, v: toUnits(last.trend + (wg.pace_kg_week! / 7) * i) }))
    : undefined;

  return (
    <div className="health-trends">
      <div className="h-tiles">
        <Tile label="Avg eaten" value={kcal(a.calories_in)} sub="kcal a day" />
        <Tile label="Avg protein" value={`${num(a.nutrients.protein ?? 0)} g`} sub="a day" tone="accent" />
        <Tile label="Exercise" value={`${a.exercise_minutes} min`} sub="a day, on average" tone="live" />
        <Tile label="Weight trend" value={data.weight_change_kg !== undefined ? `${data.weight_change_kg > 0 ? "+" : data.weight_change_kg < 0 ? "−" : ""}${Math.abs(toUnits(data.weight_change_kg)).toFixed(1)} ${units === "metric" ? "kg" : "lb"}` : "—"} sub={`over ${days === 365 ? "a year" : `${days} days`}`} />
        <Tile label="Days logged" value={String(a.days_logged)} sub={`of ${days}`} />
        {a.days_water > 0 && <Tile label="Avg water" value={water(a.water_ml, units)} sub={`a day, on ${a.days_water} day${a.days_water === 1 ? "" : "s"}`} tone="water" />}
      </div>

      <section className="h-card">
        <h3>Weight <span className="fine">dots: weigh-ins · line: trend{wg ? ` · dashed: goal ${weight(wg.target_kg, units, 0)}${wg.projected ? `, on pace for ${shortDay(wg.projected)}` : ""}` : ""}</span></h3>
        {data.weight.length
          ? <LineChart days={weightDays} points={data.weight.map((w) => ({ day: w.day, dot: w.kg !== undefined ? toUnits(w.kg) : undefined, line: toUnits(w.trend) }))} unit={units === "metric" ? "kg" : "lb"} onDay={(d) => { if (d <= to) openDay(d); }}
              target={wg ? toUnits(wg.target_kg) : undefined} projection={projection} />
          : <p className="fine">No weigh-ins yet. Mention your weight when you journal ("182.4 this morning").</p>}
      </section>

      <section className="h-card">
        <h3>Calories <span className="fine">bars: eaten · line: 7-day average · teal: exercise{goalOf("calories").some((v) => v !== undefined) ? " · rose: your budget" : ""}</span></h3>
        <BarChart days={dayList} bars={dayList.map((d) => byDay.get(d)?.calories_in)} second={dayList.map((d) => byDay.get(d)?.exercise_kcal || undefined)} avg onDay={openDay} unit="kcal" goal={goalOf("calories")} />
      </section>

      {a.days_water > 0 && (
        <section className="h-card">
          <h3>Water <span className="fine">a day{goalOf("water").some((v) => v !== undefined) ? " · rose: your goal" : ""}</span></h3>
          <BarChart days={dayList} bars={dayList.map((d) => { const ml = byDay.get(d)?.water_ml; return ml ? waterIn(ml) : undefined; })}
            onDay={openDay} unit={units === "metric" ? "ml" : "fl oz"} goal={goalOf("water").map((v) => (v === undefined ? undefined : waterIn(v)))} />
        </section>
      )}

      <section className="h-card">
        <h3>{picked.name} <span className="fine">a day{picked.dv ? ` · dashed: Daily Value (${num(picked.dv)} ${picked.unit})` : ""}{goalOf(pick).some((v) => v !== undefined) ? " · rose: your goal" : ""}</span></h3>
        <div className="h-picks">
          {pickable.slice(0, 12).map((d) => (
            <button key={d.id} type="button" className="chip" aria-pressed={pick === d.id} onClick={() => setPick(d.id)}>{d.name}</button>
          ))}
          {pickable.length > 12 && (
            <select className="fin h-more" value={pickable.slice(0, 12).some((d) => d.id === pick) ? "" : pick} onChange={(e) => e.target.value && setPick(e.target.value)} aria-label="Another nutrient">
              <option value="">More…</option>
              {pickable.slice(12).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          )}
        </div>
        <BarChart days={dayList} bars={dayList.map((d) => byDay.get(d)?.nutrients[pick])} reference={picked.dv} onDay={openDay} unit={picked.unit} goal={goalOf(pick)} />
      </section>
    </div>
  );
}

const W = 640, H = 170, PAD_L = 40, PAD_B = 18, PAD_T = 8;

function axis(min: number, max: number): number[] {
  const span = max - min || 1;
  const step = [1, 2, 5, 10, 20, 50, 100, 200, 250, 500, 1000, 2000, 5000].find((s) => span / s <= 4) ?? 10_000;
  const out: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max; v += step) out.push(v);
  return out;
}

function Frame({ days, min, max, unit, children, onDay }: { days: string[]; min: number; max: number; unit: string; children: ReactNode; onDay(d: string): void }) {
  const y = (v: number) => PAD_T + (1 - (v - min) / (max - min || 1)) * (H - PAD_T - PAD_B);
  const step = (W - PAD_L) / days.length;
  const labels = days.length <= 7 ? days : days.filter((_, i) => i % Math.ceil(days.length / 6) === 0);
  return (
    <svg className="h-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Chart in ${unit}`}>
      {axis(min, max).map((v) => (
        <g key={v}>
          <line x1={PAD_L} x2={W} y1={y(v)} y2={y(v)} className="grid" />
          <text x={PAD_L - 6} y={y(v) + 4} textAnchor="end" className="tick">{v >= 1000 ? `${v / 1000}k` : v}</text>
        </g>
      ))}
      {children}
      {labels.map((d) => (
        <text key={d} x={PAD_L + days.indexOf(d) * step + step / 2} y={H - 4} textAnchor="middle" className="tick">{shortDay(d)}</text>
      ))}
      {days.map((d, i) => (
        <rect key={d} x={PAD_L + i * step} y={PAD_T} width={step} height={H - PAD_T - PAD_B} className="hit" onClick={() => onDay(d)}>
          <title>{shortDay(d)}</title>
        </rect>
      ))}
    </svg>
  );
}

function LineChart({ days, points, unit, onDay, target, projection }: {
  days: string[]; points: { day: string; dot?: number; line: number }[]; unit: string; onDay(d: string): void;
  /** A goal: a line across. */
  target?: number;
  /** Where the current pace leads, from the last trend point on. */
  projection?: { day: string; v: number }[];
}) {
  const vals = [...points.flatMap((p) => [p.line, ...(p.dot !== undefined ? [p.dot] : [])]), ...(target !== undefined ? [target] : []), ...(projection ?? []).map((p) => p.v)];
  const min = Math.floor(Math.min(...vals) - 1), max = Math.ceil(Math.max(...vals) + 1);
  const step = (W - PAD_L) / days.length;
  const x = (d: string) => PAD_L + days.indexOf(d) * step + step / 2;
  const y = (v: number) => PAD_T + (1 - (v - min) / (max - min || 1)) * (H - PAD_T - PAD_B);
  const inRange = points.filter((p) => days.includes(p.day));
  return (
    <Frame days={days} min={min} max={max} unit={unit} onDay={onDay}>
      {inRange.map((p) => p.dot !== undefined && <circle key={p.day} cx={x(p.day)} cy={y(p.dot)} r={2.6} className="dot"><title>{`${shortDay(p.day)}: ${p.dot.toFixed(1)} ${unit}`}</title></circle>)}
      <polyline className="trend" points={inRange.map((p) => `${x(p.day)},${y(p.line)}`).join(" ")} />
      {target !== undefined && <line x1={PAD_L} x2={W} y1={y(target)} y2={y(target)} className="goal"><title>{`Goal: ${target.toFixed(1)} ${unit}`}</title></line>}
      {projection && projection.length > 1 && <polyline className="proj" points={projection.filter((p) => days.includes(p.day)).map((p) => `${x(p.day)},${y(p.v)}`).join(" ")} />}
    </Frame>
  );
}

function BarChart({ days, bars, second, avg, reference, goal, unit, onDay }: {
  days: string[]; bars: (number | undefined)[]; second?: (number | undefined)[]; avg?: boolean; reference?: number;
  /** Each day's goal (it steps where the goal changed). */
  goal?: (number | undefined)[];
  unit: string; onDay(d: string): void;
}) {
  const vals = [...bars, ...(second ?? []), ...(goal ?? []), reference].filter((v): v is number => v !== undefined);
  if (!bars.some((b) => b !== undefined)) return <p className="fine">Nothing logged in this range.</p>;
  const max = Math.max(...vals, 1) * 1.08;
  const step = (W - PAD_L) / days.length;
  const bw = Math.max(2, Math.min(18, step * (second ? 0.45 : 0.7)));
  const y = (v: number) => PAD_T + (1 - v / max) * (H - PAD_T - PAD_B);
  const base = H - PAD_B;
  const rolling = avg ? bars.map((_, i) => {
    const w = bars.slice(Math.max(0, i - 6), i + 1).filter((v): v is number => v !== undefined);
    return w.length ? w.reduce((s, v) => s + v, 0) / w.length : undefined;
  }) : [];
  return (
    <Frame days={days} min={0} max={max} unit={unit} onDay={onDay}>
      {reference !== undefined && <line x1={PAD_L} x2={W} y1={y(reference)} y2={y(reference)} className="ref" />}
      {bars.map((v, i) => v !== undefined && (
        <rect key={i} x={PAD_L + i * step + step / 2 - (second ? bw : bw / 2)} y={y(v)} width={bw} height={base - y(v)} rx={2} className="bar">
          <title>{`${shortDay(days[i])}: ${num(v)} ${unit}`}</title>
        </rect>
      ))}
      {second?.map((v, i) => v !== undefined && (
        <rect key={`s${i}`} x={PAD_L + i * step + step / 2} y={y(v)} width={bw} height={base - y(v)} rx={2} className="bar2">
          <title>{`${shortDay(days[i])}: ${num(v)} ${unit} exercise`}</title>
        </rect>
      ))}
      {avg && <polyline className="avg" points={rolling.map((v, i) => (v === undefined ? "" : `${PAD_L + i * step + step / 2},${y(v)}`)).filter(Boolean).join(" ")} />}
      {goal && goal.some((v) => v !== undefined) && <polyline className="goal" points={goal.flatMap((v, i) => (v === undefined ? [] : [`${PAD_L + i * step},${y(v)}`, `${PAD_L + (i + 1) * step},${y(v)}`])).join(" ")} />}
    </Frame>
  );
}

// --- Goals ---------------------------------------------------------------------------------

const PACE: Record<string, string> = { ahead: "Ahead", "on-track": "On track", behind: "Behind", reached: "Reached", unknown: "Too early to tell" };

function GoalsView({ go, reloadKey, onAsk }: { go(r: Route): void; reloadKey: string; onAsk?(text: string): void }) {
  const [data, setData] = useState<HealthGoalsResponse | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    setError("");
    api.health.goals().then((d) => live && setData(d), (e) => live && setError(e.message));
    return () => { live = false; };
  }, [reloadKey]);
  if (error) return <p className="w-notice fine">{error}</p>;
  if (!data) return <p className="fine health-loading">Loading…</p>;
  const units = data.units;
  const weights = data.goals.filter((g) => g.kind === "weight");
  const others = data.goals.filter((g) => g.kind !== "weight");
  const ask = (text: string) => onAsk?.(text);
  const openDay = (d: string) => go(d === local() ? { view: "health" } : { view: "health", date: d });

  return (
    <div className="health-goals">
      {data.proposal && (
        <div className="h-proposal" role="note">
          <p>{data.proposal.text}</p>
          {onAsk && <button type="button" className="pill-btn" onClick={() => ask(`About your proposal to change my calorie budget from ${kcal(data.proposal!.current)} to ${kcal(data.proposal!.proposed)} kcal:`)}>Answer in chat</button>}
        </div>
      )}

      {!data.goals.length && (
        <div className="h-card h-empty">
          <p>No goals yet.</p>
          <p className="fine">Tell llacer what you're working toward: "I want to lose 15 lb by March", "at least 160 g of protein a day", "150 active minutes a week".</p>
          {onAsk && <button type="button" className="pill-btn" onClick={() => ask("I'd like to set a health goal.")}>Set a goal</button>}
        </div>
      )}

      {weights.map((g) => <WeightGoal key={g.slug} g={g} units={units} />)}

      {others.length > 0 && (
        <div className="h-goalgrid">
          {others.map((g) => g.kind === "nutrient" ? <NutrientGoal key={g.slug} g={g} onDay={openDay} /> : <ExerciseGoal key={g.slug} g={g} />)}
        </div>
      )}

      {data.goals.length > 0 && (
        <p className="fine h-burn">
          {data.tdee.measured !== undefined
            ? `You burn about ${kcal(data.tdee.measured)} kcal a day, measured from ${data.tdee.days_logged} logged days${data.tdee.formula !== undefined ? ` (the formula says ${kcal(data.tdee.formula)})` : ""}.`
            : data.tdee.formula !== undefined
              ? `Estimated burn: ${kcal(data.tdee.formula)} kcal a day. ${data.tdee.reason ?? ""}`
              : data.missing.length
                ? `For a calorie estimate, llacer needs your ${data.missing.filter((m) => m !== "self" && m !== "weight").join(", ") || "profile"}${data.missing.includes("weight") ? " and a weigh-in" : ""}.`
                : ""}
          {data.tdee.formula === undefined && data.missing.length > 0 && onAsk && <> <button type="button" className="linkbtn" onClick={() => ask("Let's fill in my health profile so you can estimate my calories.")}>Add it in chat</button></>}
        </p>
      )}

      {data.past.length > 0 && (
        <section className="h-card h-past" aria-label="Past goals">
          <div className="eyebrow">Past goals</div>
          {data.past.map((p) => (
            <div key={p.slug} className="h-row">
              <span className="h-name">{p.status === "achieved" ? "✓" : "×"} {p.name}</span>
              <span className="fine">{p.status === "achieved" ? "reached" : "dropped"}{p.ended ? ` ${shortDay(p.ended)}` : ""}</span>
            </div>
          ))}
        </section>
      )}

      {data.goals.length > 0 && <p className="fine h-hint">To add or change a goal, say so in the conversation: "change my protein goal to 170 g".</p>}
    </div>
  );
}

function WeightGoal({ g, units }: { g: HealthGoal; units: "us" | "metric" }) {
  const w = g.weight!;
  const toUnits = (kg: number) => (units === "metric" ? kg : kgToLb(kg));
  const waterIn = (ml: number) => Math.round(units === "metric" ? ml : mlToFlOz(ml));
  const u = units === "metric" ? "kg" : "lb";
  return (
    <section className="h-card h-goal" aria-label={g.name}>
      <div className="h-goalhead">
        <h3>{g.name}</h3>
        <span className={`h-pace ${w.pace}`}>{PACE[w.pace]}</span>
      </div>
      <div className="h-wgoal">
        <GoalSparkline trend={w.trend} start={g.started} startKg={w.start_kg} target={w.target_kg} by={w.by ?? w.projected} toUnits={toUnits} unit={u} />
        <div className="h-wstats">
          <div><span className="h-big">{toUnits(Math.max(0, w.moved_kg)).toFixed(1)}</span> <span className="fine">of {toUnits(Math.abs(w.target_kg - w.start_kg)).toFixed(1)} {u} {w.target_kg < w.start_kg ? "lost" : "gained"} (trend)</span></div>
          <div className="h-gbar"><i style={{ width: `${Math.round(w.progress * 100)}%` }} /></div>
          <div>Trend {weight(w.trend_kg, units)} · goal {weight(w.target_kg, units)}</div>
          {w.projected && <div>On pace for <b>{shortDay(w.projected)}</b>{w.pace_kg_week !== undefined ? ` · ${toUnits(Math.abs(w.pace_kg_week)).toFixed(1)} ${u} a week` : ""}</div>}
          {!w.projected && w.pace_kg_week !== undefined && w.pace !== "reached" && <div>Pace {w.pace_kg_week > 0 ? "+" : "−"}{toUnits(Math.abs(w.pace_kg_week)).toFixed(1)} {u} a week</div>}
          {w.needed_kg_week !== undefined && w.by && w.pace !== "reached" && <div className="fine">Needs {toUnits(Math.abs(w.needed_kg_week)).toFixed(1)} {u} a week to make {shortDay(w.by)}</div>}
          {w.reached && <div className="fine">Reached {shortDay(w.reached)}</div>}
        </div>
      </div>
    </section>
  );
}

/** The trend since the goal started, the line from the start to the target, and the target. */
function GoalSparkline({ trend, start, startKg, target, by, toUnits, unit }: {
  trend: { day: string; kg?: number; trend: number }[]; start: string; startKg: number; target: number; by?: string; toUnits(kg: number): number; unit: string;
}) {
  const w = 560, h = 160, pad = 6;
  const end = by && by > (trend.at(-1)?.day ?? start) ? by : trend.at(-1)?.day ?? start;
  const t0 = Date.parse(`${trend[0]?.day ?? start}T12:00:00`), t1 = Math.max(Date.parse(`${end}T12:00:00`), t0 + 86_400_000);
  const vals = [...trend.flatMap((p) => [p.trend, ...(p.kg !== undefined ? [p.kg] : [])]), startKg, target].map(toUnits);
  const lo = Math.min(...vals) - 0.5, hi = Math.max(...vals) + 0.5;
  const x = (d: string) => pad + ((Date.parse(`${d}T12:00:00`) - t0) / (t1 - t0)) * (w - 2 * pad);
  const y = (kg: number) => pad + (1 - (toUnits(kg) - lo) / (hi - lo || 1)) * (h - 2 * pad - 18);
  return (
    <svg className="h-spark" viewBox={`0 0 ${w} ${h}`} role="img" aria-label={`Weight trend against the goal of ${toUnits(target).toFixed(1)} ${unit}`}>
      <line x1={pad} x2={w - pad} y1={y(target)} y2={y(target)} className="goal" />
      {by && <line x1={x(start)} x2={x(by)} y1={y(startKg)} y2={y(target)} className="plan" />}
      {trend.map((p) => p.kg !== undefined && <circle key={p.day} cx={x(p.day)} cy={y(p.kg)} r={2} className="dot" />)}
      <polyline className="trend" points={trend.map((p) => `${x(p.day)},${y(p.trend)}`).join(" ")} />
      <text x={pad} y={h - 2} className="tick">{shortDay(trend[0]?.day ?? start)}</text>
      <text x={w - pad} y={h - 2} textAnchor="end" className="tick">{shortDay(end)}</text>
      <text x={pad} y={y(target) - 4} className="tick goal-label">goal {toUnits(target).toFixed(1)} {unit}</text>
    </svg>
  );
}

function NutrientGoal({ g, onDay }: { g: HealthGoal; onDay(d: string): void }) {
  const n = g.nutrient!;
  const def = nutrient(n.nutrient);
  const u = n.unit === "kcal" ? " kcal" : ` ${n.unit}`;
  const target = n.max ?? n.min;
  const fill = target && n.today ? Math.min(1, n.today.value / target) : 0;
  const over = n.max !== undefined && (n.today?.value ?? 0) > n.max;
  const rule = n.min !== undefined && n.max !== undefined ? `${num(n.min)}–${num(n.max)}${u}` : n.max !== undefined ? `at most ${num(n.max)}${u}` : n.min !== undefined ? `at least ${num(n.min)}${u}` : "";
  return (
    <section className="h-card h-goal" aria-label={g.name}>
      <div className="h-goalhead">
        <h3>{def?.name ?? n.nutrient}<span className="fine h-rule">{rule}</span></h3>
        {n.streak > 1 && <span className="h-pace streak">{n.streak}-day streak</span>}
      </div>
      <div>
        <span className="h-big">{n.today ? num(n.today.value) : "—"}{n.unit === "kcal" ? "" : ` ${n.unit}`}</span>{" "}
        <span className="fine">{n.today?.left !== undefined ? (over ? `${num(-n.today.left)}${u} over` : n.max !== undefined ? `${num(n.today.left)}${u} left` : n.today.left > 0 ? `${num(n.today.left)}${u} to go` : "met") : "nothing logged today"}</span>
      </div>
      <div className={`h-gbar${over ? " over" : ""}`}><i style={{ width: `${Math.round(fill * 100)}%` }} /></div>
      <div className="h-days" aria-label="The last 7 days">
        {n.recent.map((d) => (
          <button key={d.day} type="button" className={`h-daymark ${d.hit === true ? "hit" : d.hit === false ? "miss" : d.logged ? "open" : "none"}`} onClick={() => onDay(d.day)}
            title={`${shortDay(d.day)}: ${d.value !== undefined ? `${num(d.value)}${u}` : "nothing logged"}${d.hit === true ? " · met" : d.hit === false ? " · missed" : ""}`} />
        ))}
      </div>
      <div className="fine">
        {n.hits_7[1] ? `${n.hits_7[0]} of the last ${n.hits_7[1]} logged days` : "No full days yet"}
        {n.avg_7 !== undefined ? ` · avg ${num(n.avg_7)}${u}` : ""}
        {g.basis ? ` · ${kcal(g.basis.tdee)} burn estimate (${g.basis.source})` : ""}
      </div>
    </section>
  );
}

function ExerciseGoal({ g }: { g: HealthGoal }) {
  const e = g.exercise!;
  const u = e.metric === "minutes" ? "min" : e.metric === "kcal" ? "kcal" : "workouts";
  const fill = e.min ? Math.min(1, e.total / e.min) : 0;
  const letters = ["M", "T", "W", "T", "F", "S", "S"];
  const today = local();
  return (
    <section className="h-card h-goal" aria-label={g.name}>
      <div className="h-goalhead">
        <h3>{g.name}</h3>
        {e.left === 0 && e.min !== undefined && <span className="h-pace ahead">Met</span>}
      </div>
      <div><span className="h-big">{e.total.toLocaleString()} {u}</span> <span className="fine">{e.left > 0 ? `${e.left.toLocaleString()} to go, ${e.days_left} day${e.days_left === 1 ? "" : "s"} left` : "this week"}</span></div>
      <div className="h-gbar ex"><i style={{ width: `${Math.round(fill * 100)}%` }} /></div>
      <div className="h-week fine">
        {e.days.map((d, i) => <span key={d.day} className={d.day > today ? "later" : d.value ? "did" : ""}>{letters[i]} {d.day > today ? "–" : d.value}</span>)}
      </div>
      {e.weeks_met[1] > 0 && <div className="fine">Last {e.weeks_met[1]} week{e.weeks_met[1] === 1 ? "" : "s"}: {e.weeks_met[0]} met</div>}
    </section>
  );
}

// --- Foods ---------------------------------------------------------------------------------

const FILTERS = [{ id: "", label: "All" }, { id: "composite", label: "Recipes" }, { id: "estimated", label: "Estimated" }, { id: "pending", label: "⧗ Waiting" }];

/** A meal's photos: thumbnails that open full size, each with a link to its entry. */
function MealPhotos({ photos, onEntry }: { photos: HealthPhoto[]; onEntry(id: string): void }) {
  if (!photos.length) return null;
  return (
    <div className="h-photos">
      {photos.map((p) => (
        <figure key={p.path}>
          <a href={keptPhotoUrl(p.path)} target="_blank" rel="noreferrer"><img src={keptPhotoUrl(p.path)} alt={p.caption ?? `${MEAL_NAMES[p.meal ?? ""]} photo`} loading="lazy" /></a>
          <figcaption className="fine">{p.caption && <span>{p.caption}</span>}<button type="button" className="linkbtn" onClick={() => onEntry(p.entry)}>{p.entry_title}</button></figcaption>
        </figure>
      ))}
    </div>
  );
}

/**
 * Scan label: the camera (on a phone) or a file, then a new conversation that reads the label into
 * the food library. Nothing is typed here: Claude reads it and says what it saved.
 */
function ScanLabel({ ask, onAsk }: { ask: string; onAsk?(text: string, photos?: string[]): void }) {
  const input = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<{ busy?: boolean; error?: string }>({});
  if (!onAsk) return null;
  const picked = async (file: File | undefined) => {
    if (!file) return;
    setState({ busy: true });
    try {
      const r = await uploadPhoto(file);
      setState({});
      onAsk(ask, [r.id]);
    } catch (e: any) {
      setState({ error: e.message });
    }
  };
  return (
    <>
      <input ref={input} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { void picked(e.target.files?.[0]); e.target.value = ""; }} />
      <button type="button" className="pill-btn" disabled={state.busy} onClick={() => input.current?.click()}
        title="Photograph a Nutrition Facts panel: llacer reads it into the food library">{state.busy ? "Uploading…" : "Scan label"}</button>
      {state.error && <span className="fine h-error">{state.error}</span>}
    </>
  );
}

function FoodsView({ open, go, reloadKey, onAsk }: { open?: string; go(r: Route): void; reloadKey: string; onAsk?(text: string, photos?: string[]): void }) {
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState("");
  const [items, setItems] = useState<FoodListItem[] | null>(null);
  const [error, setError] = useState("");
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => api.health.foods(q, filter).then((r) => live && setItems(r.items), (e) => live && setError(e.message)), q ? 200 : 0);
    return () => { live = false; clearTimeout(t); };
  }, [q, filter, reloadKey, n]);
  const reload = useCallback(() => setN((x) => x + 1), []);

  return (
    <div className={`health-foods${open ? " has-detail" : ""}`}>
      <div className="h-foodlist">
        <div className="h-search">
          <input className="fin" type="search" placeholder={`Search ${items && !q ? `${items.length} ` : ""}foods`} value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search foods" />
          <div className="h-picks">
            {FILTERS.map((f) => <button key={f.id} type="button" className="chip" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>{f.label}</button>)}
            <ScanLabel ask="Read this nutrition label into my food library." onAsk={onAsk} />
          </div>
        </div>
        {error && <p className="fine">{error}</p>}
        {items && !items.length && <p className="fine h-empty">{q || filter ? "No foods match." : "No foods yet. They're added as you journal what you eat."}</p>}
        <ul className="h-foods">
          {items?.map((f) => (
            <li key={f.slug}>
              <button type="button" className={`h-food${open === f.slug ? " on" : ""}`} onClick={() => go({ view: "health", tab: "foods", food: f.slug })}>
                <span className="h-name">{f.name}{f.brand && <span className="fine"> {f.brand}</span>}{f.kind === "composite" && <span className="fine"> · recipe</span>}</span>
                <span className={`h-badge ${f.pending ? "pending" : f.basis}`}>{f.pending ? "⧗ lookup" : f.basis === "exact" ? "exact" : "~ estimated"}</span>
                <span className="fine h-serv">{f.serving}{f.calories !== undefined ? ` · ${kcal(f.calories)} kcal` : ""}</span>
                <span className="fine h-uses">{f.uses ? `${f.uses}×` : "unused"}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      {open && <FoodDetail key={open} slug={open} go={go} onChanged={reload} onAsk={onAsk} />}
    </div>
  );
}

function FoodDetail({ slug, go, onChanged, onAsk }: { slug: string; go(r: Route): void; onChanged(): void; onAsk?(text: string, photos?: string[]): void }) {
  const [d, setD] = useState<FoodDetailResponse | null>(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<Record<string, string> | null>(null);
  const [saving, setSaving] = useState(false);
  const [merge, setMerge] = useState<{ q: string; hits: FoodListItem[]; into?: FoodListItem; plan?: string } | null>(null);
  useEffect(() => {
    let live = true;
    api.health.food(slug).then((x) => live && setD(x), (e) => live && setError(e.message));
    return () => { live = false; };
  }, [slug]);
  const close = () => go({ view: "health", tab: "foods" });
  const sources = useMemo(() => new Map((d?.food.sources ?? []).map((s) => [s.key, s])), [d]);
  if (error) return <aside className="h-detail"><button type="button" className="iconbtn" onClick={close} aria-label="Close">×</button><p className="fine">{error}</p></aside>;
  if (!d) return <aside className="h-detail"><p className="fine">Loading…</p></aside>;
  const f = d.food;
  const composite = f.kind === "composite";

  const startEdit = () => setEditing(Object.fromEntries(NUTRIENTS.map((x) => [x.id, d.nutrients[x.id] !== undefined ? String(d.nutrients[x.id]) : ""])));
  const save = async () => {
    if (!editing) return;
    const changes: Record<string, number | null> = {};
    for (const x of NUTRIENTS) {
      const raw = editing[x.id].trim();
      const before = d.nutrients[x.id];
      if (raw === "" && before !== undefined) changes[x.id] = null;
      else if (raw !== "" && Number(raw) !== before) {
        const v = Number(raw);
        if (!Number.isFinite(v) || v < 0) { setError(`${x.name}: a number of 0 or more.`); return; }
        changes[x.id] = v;
      }
    }
    if (!Object.keys(changes).length) { setEditing(null); return; }
    setSaving(true);
    setError("");
    try {
      setD(await api.health.saveFood(slug, { nutrients: changes }));
      setEditing(null);
      onChanged();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };
  const stopWaiting = async () => {
    try { setD(await api.health.saveFood(slug, { pending: null })); onChanged(); } catch (e: any) { setError(e.message); }
  };
  const findMerge = async (q: string) => {
    setMerge((m) => m && { ...m, q, into: undefined, plan: undefined });
    if (!q.trim()) return;
    const r = await api.health.foods(q).catch(() => ({ items: [] as FoodListItem[] }));
    setMerge((m) => m && m.q === q ? { ...m, hits: r.items.filter((x) => x.slug !== slug).slice(0, 6) } : m);
  };
  const planMerge = async (into: FoodListItem) => {
    try {
      const r = await api.health.mergeFoods(slug, into.slug, true);
      setMerge((m) => m && { ...m, into, plan: `${f.name} folds into ${into.name}: ${r.entries} entr${r.entries === 1 ? "y" : "ies"}${r.recipes.length ? ` and ${r.recipes.length} recipe${r.recipes.length === 1 ? "" : "s"}` : ""} re-pointed, and "${f.name}" kept as another name. This can't be undone.` });
    } catch (e: any) { setError(e.message); }
  };
  const doMerge = async () => {
    if (!merge?.into) return;
    try {
      await api.health.mergeFoods(slug, merge.into.slug, false);
      onChanged();
      go({ view: "health", tab: "foods", food: merge.into.slug });
    } catch (e: any) { setError(e.message); }
  };

  const servingLabel = `${f.serving.label}${f.serving.g ? ` (${num(f.serving.g)} g)` : f.serving.ml ? ` (${num(f.serving.ml)} ml)` : ""}`;
  return (
    <aside className="h-detail" aria-label={f.name}>
      <div className="h-dhead">
        <div>
          <h2>{f.name}</h2>
          <p className="fine">{[f.brand, composite ? `recipe, version ${f.version}` : f.kind, servingLabel].filter(Boolean).join(" · ")}</p>
          {f.aliases?.length ? <p className="fine">Also called: {f.aliases.join(", ")}</p> : null}
        </div>
        <button type="button" className="iconbtn" onClick={close} aria-label="Close">×</button>
      </div>
      {f.pending && (
        <p className="h-pendnote fine">⧗ Waiting for a web lookup{f.pending_note ? `: ${f.pending_note}` : ""}. Research looks it up; every entry updates when it does.
          {" "}<button type="button" className="linkbtn" onClick={stopWaiting}>Stop waiting</button></p>
      )}
      {error && <p className="fine h-error">{error}</p>}
      <div className="h-actions">
        {!composite && !editing && <button type="button" className="pill-btn" onClick={startEdit}>Edit values</button>}
        {editing && <><button type="button" className="btn-primary" disabled={saving} onClick={save}>Save correction</button><button type="button" className="btn-ghost" onClick={() => setEditing(null)}>Cancel</button></>}
        {!editing && <button type="button" className="pill-btn" onClick={() => setMerge(merge ? null : { q: "", hits: [] })}>Merge into…</button>}
        {!editing && !composite && <ScanLabel ask={`Read this nutrition label into ${f.name} (food ${f.slug}).`} onAsk={onAsk} />}
      </div>
      {editing && <p className="fine">Per {f.serving.label}. Saving updates every entry that logged this food{d.uses.length ? ` (${d.uses.length})` : ""}. Empty removes a value.</p>}
      {merge && (
        <div className="h-merge">
          <input className="fin" autoFocus placeholder="The food this is a duplicate of" value={merge.q} onChange={(e) => void findMerge(e.target.value)} />
          {!merge.plan && merge.hits.map((h) => <button key={h.slug} type="button" className="h-food" onClick={() => void planMerge(h)}><span className="h-name">{h.name}{h.brand && <span className="fine"> {h.brand}</span>}</span></button>)}
          {merge.plan && <><p className="fine">{merge.plan}</p><div className="h-actions"><button type="button" className="btn-primary" onClick={doMerge}>Merge</button><button type="button" className="btn-ghost" onClick={() => setMerge(null)}>Cancel</button></div></>}
        </div>
      )}

      {composite && f.components?.length ? (
        <section>
          <div className="eyebrow">Made of</div>
          <ul className="h-parts">
            {f.components.map((c, i) => (
              <li key={i}><button type="button" className="linkbtn" onClick={() => go({ view: "health", tab: "foods", food: c.food.split("@")[0] })}>{c.food}</button> <span className="fine">× {c.qty}{c.unit ? ` ${c.unit}` : ""}</span></li>
            ))}
          </ul>
        </section>
      ) : null}

      <section>
        <div className="eyebrow">Nutrients per serving</div>
        <table className="h-ntable">
          <tbody>
            {NUTRIENTS.filter((x) => editing || d.nutrients[x.id] !== undefined).map((x) => {
              const src = sources.get(d.nutrient_sources[x.id]);
              return (
                <tr key={x.id}>
                  <td>{x.name}</td>
                  <td className="mono num">
                    {editing
                      ? <input className="fin h-ninput" inputMode="decimal" value={editing[x.id]} onChange={(e) => setEditing({ ...editing, [x.id]: e.target.value })} aria-label={x.name} />
                      : `${src?.type === "ai-estimate" ? "~" : ""}${num(d.nutrients[x.id])} ${x.unit}`}
                  </td>
                  <td><span className={`h-src ${src?.type ?? "components"}`} title={src?.title ?? src?.note ?? src?.ref}>{sourceLabel(src?.type, d.nutrient_sources[x.id])}</span></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      {d.photos?.length ? (
        <section>
          <div className="eyebrow">Label photo{d.photos.length > 1 ? "s" : ""}</div>
          <div className="h-photos">
            {d.photos.map((p) => (
              <figure key={p}><a href={keptPhotoUrl(p)} target="_blank" rel="noreferrer"><img src={keptPhotoUrl(p)} alt={`${f.name} label`} loading="lazy" /></a></figure>
            ))}
          </div>
        </section>
      ) : null}

      {f.sources?.length ? (
        <section>
          <div className="eyebrow">Sources</div>
          <ul className="h-sources fine">
            {f.sources.map((s) => (
              <li key={s.key}><b>{sourceLabel(s.type, s.key)}</b> {s.title ?? s.note ?? ""}{s.ref && /^https?:/.test(s.ref) ? <> · <a href={s.ref} target="_blank" rel="noreferrer">page</a></> : s.ref?.startsWith("media/") ? <> · <a href={keptPhotoUrl(s.ref)} target="_blank" rel="noreferrer">photo</a></> : s.ref ? ` · ${s.ref}` : ""}{s.retrieved ? ` · ${s.retrieved}` : ""}</li>
            ))}
          </ul>
        </section>
      ) : null}

      {d.notes && <section><div className="eyebrow">Notes</div><p className="fine">{d.notes}</p></section>}

      <section>
        <div className="eyebrow">Logged in {d.uses.length} entr{d.uses.length === 1 ? "y" : "ies"}</div>
        <ul className="h-uses-list">
          {d.uses.slice(0, 20).map((u) => (
            <li key={u.id}><button type="button" className="chip entry" onClick={() => go({ view: "explore", sel: { kind: "entry", id: u.id } })}>{u.title}</button> <span className="fine mono">{u.occurred.slice(0, 10)}</span></li>
          ))}
        </ul>
      </section>

      {d.revisions.length > 0 && (
        <p className="fine">Revision {f.revision} · {d.revisions.length} earlier revision{d.revisions.length === 1 ? "" : "s"} kept · last changed {f.updated.slice(0, 10)}</p>
      )}
    </aside>
  );
}

function sourceLabel(type: string | undefined, key: string): string {
  switch (type) {
    case "usda-fdc": return "USDA";
    case "off": return "Open Food Facts";
    case "label": return "Label";
    case "web": return "Web";
    case "user": return "You";
    case "ai-estimate": return "Estimate";
    default: return key === "components" ? "Parts" : key;
  }
}
