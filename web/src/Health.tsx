// Health: what was eaten, burned and weighed, from the journal's intake, activity and weight, and
// the food library they come from. Three tabs: Day (one day's meals, totals and every nutrient
// against its Daily Value), Trends (weight and its smoothed trend, calories, any nutrient over a
// range) and Foods (the library: where each value came from, corrections, merges). Nothing is
// typed in here except corrections to a food: logging happens in the journal.
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, type FoodDetailResponse, type FoodListItem, type HealthDayResponse, type HealthItem, type HealthTrendsResponse } from "./api.ts";
import { NUTRIENTS, nutrient, roundNutrient, type NutrientCategory, type NutrientDef } from "../../src/shared/nutrients.ts";
import { kgToLb } from "../../src/shared/units.ts";
import { HEALTH_RANGES, type HealthTab, type Route } from "./router.ts";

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

const MEAL_ORDER = ["breakfast", "lunch", "dinner", "snack", "drink", ""] as const;
const MEAL_NAMES: Record<string, string> = { breakfast: "Breakfast", lunch: "Lunch", dinner: "Dinner", snack: "Snacks", drink: "Drinks", "": "Other" };
const CATEGORY_NAMES: Record<NutrientCategory, string> = {
  energy: "Energy", fat: "Fats", carbohydrate: "Carbohydrates", protein: "Protein", vitamin: "Vitamins", mineral: "Minerals", other: "Other",
};

export function Health({ tab = "day", date, food, range, go, reloadKey }: {
  tab?: HealthTab; date?: string; food?: string; range?: number; go(r: Route): void; reloadKey: string;
}) {
  const today = local();
  const day = date ?? today;
  const tabs: { id: HealthTab; label: string }[] = [{ id: "day", label: "Day" }, { id: "trends", label: "Trends" }, { id: "foods", label: "Foods" }];
  return (
    <div className="health-view">
      <div className="whead">
        <nav className="seg" aria-label="Health">
          {tabs.map((t) => (
            <button key={t.id} type="button" aria-pressed={tab === t.id}
              onClick={() => go(t.id === "day" ? { view: "health", date } : t.id === "trends" ? { view: "health", tab: "trends", range } : { view: "health", tab: "foods" })}>{t.label}</button>
          ))}
        </nav>
        {tab === "day" && (
          <div className="date">
            <button type="button" className="iconbtn" aria-label="The day before" onClick={() => go({ view: "health", date: shift(day, -1) })}>‹</button>
            <span>{dayTitle(day)}{day === today && <small>Today</small>}</span>
            <button type="button" className="iconbtn" aria-label="The day after" disabled={day >= today} onClick={() => go({ view: "health", date: shift(day, 1) === today ? undefined : shift(day, 1) })}>›</button>
            {day !== today && <button type="button" className="pill-btn" onClick={() => go({ view: "health" })}>Today</button>}
          </div>
        )}
        {tab === "trends" && (
          <nav className="seg" aria-label="Range">
            {HEALTH_RANGES.map((n) => (
              <button key={n} type="button" aria-pressed={(range ?? 30) === n} onClick={() => go({ view: "health", tab: "trends", range: n === 30 ? undefined : n })}>
                {n === 365 ? "1 y" : `${n} d`}
              </button>
            ))}
          </nav>
        )}
      </div>
      <div className="health-body">
        {tab === "day" && <DayView day={day} go={go} reloadKey={reloadKey} />}
        {tab === "trends" && <TrendsView days={range ?? 30} go={go} reloadKey={reloadKey} />}
        {tab === "foods" && <FoodsView open={food} go={go} reloadKey={reloadKey} />}
      </div>
    </div>
  );
}

// --- Day -----------------------------------------------------------------------------------

function DayView({ day, go, reloadKey }: { day: string; go(r: Route): void; reloadKey: string }) {
  const [data, setData] = useState<HealthDayResponse | null>(null);
  const [error, setError] = useState("");
  const [allNutrients, setAllNutrients] = useState(false);
  useEffect(() => {
    let live = true;
    setError("");
    api.health.day(day).then((d) => live && setData(d), (e) => live && setError(e.message));
    return () => { live = false; };
  }, [day, reloadKey]);
  if (error) return <p className="w-notice fine">{error}</p>;
  if (!data) return <p className="fine health-loading">Loading…</p>;
  const n = data.nutrients;
  const empty = !data.items.length && !data.activity.length && !data.weigh_ins.length;
  const openEntry = (id: string) => go({ view: "explore", sel: { kind: "entry", id } });
  const meals = MEAL_ORDER.map((m) => ({ meal: m, items: data.items.filter((i) => (i.meal ?? "") === m) })).filter((g) => g.items.length);

  return (
    <div className="health-day">
      <div className="h-tiles">
        <Tile label="Eaten" value={kcal(data.calories_in)} sub="kcal" />
        <Tile label="Exercise" value={kcal(data.exercise_kcal)} sub={data.exercise_minutes ? `kcal · ${data.exercise_minutes} min` : "kcal"} tone="live" />
        <Tile label="Net" value={kcal(data.net)} sub="kcal" />
        <Tile label="Protein" value={`${num(n.protein ?? 0)} g`} sub={`C ${num(n.total_carbohydrate ?? 0)} g · F ${num(n.total_fat ?? 0)} g`} tone="accent" />
        <Tile label="Weight" value={weight(data.weight_kg, data.units)} sub={data.trend_kg !== undefined ? `trend ${weight(data.trend_kg, data.units)}` : "no weigh-in"} />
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

      {meals.length > 0 && (
        <section className="h-card" aria-label="Meals">
          {meals.map((g) => (
            <div key={g.meal} className="h-meal">
              <h3>{MEAL_NAMES[g.meal]} <span className="fine">{clock(g.items[0].at)}</span>
                <span className="fine h-meal-kcal">{kcal(g.items.reduce((s, i) => s + i.kcal, 0))} kcal</span></h3>
              {g.items.map((i, k) => <ItemRow key={k} item={i} onFood={() => go({ view: "health", tab: "foods", food: i.food.split("@")[0] })} onEntry={() => openEntry(i.entry)} />)}
            </div>
          ))}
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
              <button type="button" className="chip entry" onClick={() => openEntry(a.entry)}>{a.entry_title}</button>
            </div>
          ))}
          {data.weigh_ins.map((w, k) => (
            <div key={`w${k}`} className="h-row">
              <span className="h-name">Weight</span>
              <span className="h-amt">{clock(w.at)}</span>
              <span className="h-kcal">{weight(w.kg, data.units)}</span>
              <button type="button" className="chip entry" onClick={() => openEntry(w.entry)}>Weigh-in</button>
            </div>
          ))}
        </section>
      )}

      {data.items.length > 0 && (
        <section className="h-card" aria-label="Nutrients">
          <h3>Nutrients <span className="fine">% Daily Value</span></h3>
          <NutrientTable values={n} all={allNutrients} />
          <button type="button" className="linkbtn fine" onClick={() => setAllNutrients((x) => !x)}>
            {allNutrients ? "Show the main ones" : `Show all ${Object.keys(n).length}`}
          </button>
        </section>
      )}
    </div>
  );
}

function Tile({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: "live" | "accent" }) {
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
      <button type="button" className="chip entry" onClick={onEntry}>{item.entry_title}</button>
    </div>
  );
}

/** Rows grouped by category: the amount, a bar against the Daily Value, and the percentage. */
function NutrientTable({ values, all, targets }: { values: Record<string, number>; all: boolean; targets?: Record<string, number> }) {
  const shown = NUTRIENTS.filter((d) => values[d.id] !== undefined && d.id !== "calories" && (all || d.label));
  const groups = new Map<NutrientCategory, NutrientDef[]>();
  for (const d of shown) groups.set(d.category, [...(groups.get(d.category) ?? []), d]);
  if (!shown.length) return <p className="fine">No nutrients beyond calories yet.</p>;
  return (
    <div className="h-nutrients">
      {[...groups].map(([cat, defs]) => (
        <div key={cat} className="h-ngroup">
          {all && <div className="eyebrow">{CATEGORY_NAMES[cat]}</div>}
          {defs.map((d) => <NutrientRow key={d.id} def={d} value={values[d.id]} target={targets?.[d.id]} />)}
        </div>
      ))}
    </div>
  );
}

/**
 * One nutrient: the bar fills against the FDA Daily Value (scale 0–300%); a personal target, once
 * goals exist, is a tick on the bar and a second percentage.
 */
function NutrientRow({ def, value, target }: { def: NutrientDef; value: number; target?: number }) {
  const dv = def.dv ? value / def.dv : undefined;
  const over = def.limit && (target !== undefined ? value > target : dv !== undefined && dv > 1);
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
      {target !== undefined && <span className="h-npct mono">{Math.round((value / target) * 100)}% of goal</span>}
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
  const dayList = Array.from({ length: days }, (_, i) => shift(from, i));
  const byDay = new Map(data.days.map((d) => [d.day, d]));
  const openDay = (d: string) => go(d === local() ? { view: "health" } : { view: "health", date: d });

  return (
    <div className="health-trends">
      <div className="h-tiles">
        <Tile label="Avg eaten" value={kcal(a.calories_in)} sub="kcal a day" />
        <Tile label="Avg protein" value={`${num(a.nutrients.protein ?? 0)} g`} sub="a day" tone="accent" />
        <Tile label="Exercise" value={`${a.exercise_minutes} min`} sub="a day, on average" tone="live" />
        <Tile label="Weight trend" value={data.weight_change_kg !== undefined ? `${data.weight_change_kg > 0 ? "+" : data.weight_change_kg < 0 ? "−" : ""}${Math.abs(toUnits(data.weight_change_kg)).toFixed(1)} ${units === "metric" ? "kg" : "lb"}` : "—"} sub={`over ${days === 365 ? "a year" : `${days} days`}`} />
        <Tile label="Days logged" value={String(a.days_logged)} sub={`of ${days}`} />
      </div>

      <section className="h-card">
        <h3>Weight <span className="fine">dots: weigh-ins · line: trend</span></h3>
        {data.weight.length
          ? <LineChart days={dayList} points={data.weight.map((w) => ({ day: w.day, dot: w.kg !== undefined ? toUnits(w.kg) : undefined, line: toUnits(w.trend) }))} unit={units === "metric" ? "kg" : "lb"} onDay={openDay} />
          : <p className="fine">No weigh-ins yet. Mention your weight when you journal ("182.4 this morning").</p>}
      </section>

      <section className="h-card">
        <h3>Calories <span className="fine">bars: eaten · line: 7-day average · teal: exercise</span></h3>
        <BarChart days={dayList} bars={dayList.map((d) => byDay.get(d)?.calories_in)} second={dayList.map((d) => byDay.get(d)?.exercise_kcal || undefined)} avg onDay={openDay} unit="kcal" />
      </section>

      <section className="h-card">
        <h3>{picked.name} <span className="fine">a day{picked.dv ? ` · dashed: Daily Value (${num(picked.dv)} ${picked.unit})` : ""}</span></h3>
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
        <BarChart days={dayList} bars={dayList.map((d) => byDay.get(d)?.nutrients[pick])} reference={picked.dv} onDay={openDay} unit={picked.unit} />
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

function LineChart({ days, points, unit, onDay }: { days: string[]; points: { day: string; dot?: number; line: number }[]; unit: string; onDay(d: string): void }) {
  const vals = points.flatMap((p) => [p.line, ...(p.dot !== undefined ? [p.dot] : [])]);
  const min = Math.floor(Math.min(...vals) - 1), max = Math.ceil(Math.max(...vals) + 1);
  const step = (W - PAD_L) / days.length;
  const x = (d: string) => PAD_L + days.indexOf(d) * step + step / 2;
  const y = (v: number) => PAD_T + (1 - (v - min) / (max - min || 1)) * (H - PAD_T - PAD_B);
  const inRange = points.filter((p) => days.includes(p.day));
  return (
    <Frame days={days} min={min} max={max} unit={unit} onDay={onDay}>
      {inRange.map((p) => p.dot !== undefined && <circle key={p.day} cx={x(p.day)} cy={y(p.dot)} r={2.6} className="dot"><title>{`${shortDay(p.day)}: ${p.dot.toFixed(1)} ${unit}`}</title></circle>)}
      <polyline className="trend" points={inRange.map((p) => `${x(p.day)},${y(p.line)}`).join(" ")} />
    </Frame>
  );
}

function BarChart({ days, bars, second, avg, reference, unit, onDay }: {
  days: string[]; bars: (number | undefined)[]; second?: (number | undefined)[]; avg?: boolean; reference?: number; unit: string; onDay(d: string): void;
}) {
  const vals = [...bars, ...(second ?? []), reference].filter((v): v is number => v !== undefined);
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
    </Frame>
  );
}

// --- Foods ---------------------------------------------------------------------------------

const FILTERS = [{ id: "", label: "All" }, { id: "composite", label: "Recipes" }, { id: "estimated", label: "Estimated" }, { id: "pending", label: "⧗ Waiting" }];

function FoodsView({ open, go, reloadKey }: { open?: string; go(r: Route): void; reloadKey: string }) {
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
      {open && <FoodDetail key={open} slug={open} go={go} onChanged={reload} />}
    </div>
  );
}

function FoodDetail({ slug, go, onChanged }: { slug: string; go(r: Route): void; onChanged(): void }) {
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

      {f.sources?.length ? (
        <section>
          <div className="eyebrow">Sources</div>
          <ul className="h-sources fine">
            {f.sources.map((s) => (
              <li key={s.key}><b>{sourceLabel(s.type, s.key)}</b> {s.title ?? s.note ?? ""}{s.ref && /^https?:/.test(s.ref) ? <> · <a href={s.ref} target="_blank" rel="noreferrer">page</a></> : s.ref ? ` · ${s.ref}` : ""}{s.retrieved ? ` · ${s.retrieved}` : ""}</li>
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
