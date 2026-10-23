// Health › Plan: what you mean to eat, take and do, and when. Four kinds: meals (foods from the
// library, under a meal), vitamins and supplements, medications (their name, dose and notes are
// private, sealed in the vault) and exercise (one plan per workout, each on its days, which together
// make the week's plan). Each plan's times show in Today's list to check off; a meal, supplement or
// workout checked off counts toward that day here in Health. The week at the top shows what's
// planned each day and how much of it was done. Plans can also be made by saying them in the chat.
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { api, type FoodListItem, type HealthPlan, type HealthPlansResponse, type PlanInputBody, type PlanKind, type PlanWeekday } from "./api.ts";
import { PLAN_GLYPH } from "./PlanToday.tsx";

const WEEK: PlanWeekday[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const DAY_LETTER: Record<PlanWeekday, string> = { mon: "M", tue: "T", wed: "W", thu: "T", fri: "F", sat: "S", sun: "S" };
const DAY_NAME: Record<PlanWeekday, string> = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" };
const MEALS = ["breakfast", "lunch", "dinner", "snack", "drink"] as const;
const SECTIONS: { kind: PlanKind; title: string; add: string; empty: string }[] = [
  { kind: "meal", title: "Meals", add: "Add a meal", empty: "Plan a meal with its foods, and the days and time you'll have it." },
  { kind: "supplement", title: "Vitamins and supplements", add: "Add a vitamin", empty: "List the vitamins and supplements you take, and when." },
  { kind: "medication", title: "Medications", add: "Add a medication", empty: "Medications stay private: their names and doses are encrypted in the vault." },
  { kind: "exercise", title: "Exercise", add: "Add a workout", empty: "Build a weekly plan: one workout per row, each on its days." },
];
const local = (d = new Date()) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
const clock = (hm: string) => new Date(`2000-01-01T${hm}`).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

/** "Every day", "Weekdays", "Mon, Wed, Fri". */
function daysLabel(days?: PlanWeekday[]): string {
  if (!days?.length || days.length === 7) return "every day";
  const key = days.join(",");
  if (key === "mon,tue,wed,thu,fri") return "weekdays";
  if (key === "sat,sun") return "weekends";
  return days.map((d) => DAY_NAME[d]).join(", ");
}

/** Is a plan due on a day of this week (the same rule as the server's dueOn)? */
function dueTimes(p: HealthPlan, day: string, wd: PlanWeekday): string[] {
  if (p.status !== "active" || (p.from && day < p.from) || (p.until && day > p.until)) return [];
  return p.times.filter((t) => !t.days?.length || t.days.includes(wd)).map((t) => t.at);
}

export function PlansView({ reloadKey, onAsk }: { reloadKey: string; onAsk?(text: string): void }) {
  const [data, setData] = useState<HealthPlansResponse | null>(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<{ kind: PlanKind; plan?: HealthPlan } | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    api.health.plans().then((d) => live && setData(d), (e) => live && setError(e.message));
    return () => { live = false; };
  }, [reloadKey, n]);
  const reload = () => setN((x) => x + 1);
  if (error) return <p className="w-notice fine">{error}</p>;
  if (!data) return <p className="fine health-loading">Loading…</p>;
  const today = local();

  return (
    <div className="health-plans">
      <WeekGrid data={data} today={today} />
      {SECTIONS.map((s) => {
        const plans = data.plans.filter((p) => p.kind === s.kind);
        const adding = editing?.kind === s.kind && !editing.plan;
        return (
          <section key={s.kind} className="h-card h-plans" aria-label={s.title}>
            <h3><span aria-hidden="true">{PLAN_GLYPH[s.kind]}</span> {s.title}
              {!adding && <button type="button" className="linkbtn fine h-plan-add" onClick={() => setEditing({ kind: s.kind })}>+ {s.add}</button>}
            </h3>
            {!plans.length && !adding && <p className="fine">{s.empty}</p>}
            {plans.map((p) => editing?.plan?.slug === p.slug
              ? <PlanEditor key={p.slug} kind={p.kind} plan={p} foods={data.foods} onAsk={onAsk} onDone={(changed) => { setEditing(null); if (changed) reload(); }} />
              : <PlanRow key={p.slug} p={p} foods={data.foods} onEdit={() => setEditing({ kind: p.kind, plan: p })} />)}
            {adding && <PlanEditor kind={s.kind} foods={data.foods} onAsk={onAsk} onDone={(changed) => { setEditing(null); if (changed) reload(); }} />}
          </section>
        );
      })}
      {onAsk && (
        <p className="fine h-hint">
          Or say it in the chat: "oatmeal with blueberries for breakfast on weekdays at 7:30", "vitamin D every morning".{" "}
          <button type="button" className="linkbtn" onClick={() => onAsk("I'd like to plan my meals, vitamins and exercise.")}>Plan in chat</button>
        </p>
      )}
    </div>
  );
}

/** This week, Monday to Sunday: what's planned each day, and how much of it was done. */
function WeekGrid({ data, today }: { data: HealthPlansResponse; today: string }) {
  const days = data.week;
  const cols = useMemo(() => days.map((w, i) => {
    const wd = WEEK[i];
    const items = data.plans.flatMap((p) => dueTimes(p, w.day, wd).map((at) => ({ at, p }))).sort((a, b) => a.at.localeCompare(b.at));
    return { ...w, wd, items };
  }), [data, days]);
  if (!data.plans.length) return null;
  return (
    <section className="h-card h-week" aria-label="This week">
      <h3>This week</h3>
      <div className="h-weekgrid">
        {cols.map((c) => (
          <div key={c.day} className={`h-wday${c.day === today ? " today" : ""}${c.day > today ? " ahead" : ""}`}>
            <div className="h-wday-h">
              <span>{DAY_NAME[c.wd]}</span>
              {c.due > 0 && c.day <= today && <span className="fine">{c.done}/{c.due}</span>}
            </div>
            {c.due > 0 && c.day <= today && <div className="h-bar"><i style={{ width: `${Math.round((c.done / c.due) * 100)}%` }} /></div>}
            <ul>
              {c.items.map(({ at, p }) => (
                <li key={`${p.slug}@${at}`} className={p.kind}>
                  <span className="fine">{clock(at)}</span> <span aria-hidden="true">{PLAN_GLYPH[p.kind]}</span> {p.locked ? "Private" : p.name}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}

function PlanRow({ p, foods, onEdit }: { p: HealthPlan; foods: HealthPlansResponse["foods"]; onEdit(): void }) {
  // Calories per serving are known; an amount in another unit (oz, cups) isn't priced here.
  const kcal = p.intake?.every((i) => !i.unit) ? p.intake.reduce((s, i) => s + (foods[i.food.split("@")[0]]?.kcal ?? 0) * i.qty, 0) : undefined;
  const detail = p.kind === "exercise"
    ? [p.activity && p.activity.name !== p.name ? p.activity.name : "", p.activity?.minutes ? `${p.activity.minutes} min` : ""]
    : [p.dose ?? "", ...(p.intake ?? []).map((i) => `${i.qty !== 1 || i.unit ? `${i.qty}${i.unit ? ` ${i.unit}` : "×"} ` : ""}${foods[i.food.split("@")[0]]?.name ?? i.food}`)];
  return (
    <div className={`h-plan${p.status === "paused" ? " paused" : ""}`}>
      <button type="button" className="h-plan-main" onClick={onEdit} title="Change this plan">
        <span className="h-name">
          {p.locked ? "◌ Private medication" : p.name}
          {p.meal && p.kind === "meal" && <span className="fine"> · {p.meal}</span>}
          {p.status === "paused" && <span className="fine"> · paused</span>}
        </span>
        <span className="fine">{p.times.map((t) => `${clock(t.at)} ${daysLabel(t.days)}`).join(" · ")}{p.until ? ` · until ${p.until}` : ""}</span>
        {detail.some(Boolean) && <span className="fine h-plan-detail">{detail.filter(Boolean).join(" · ")}</span>}
        {p.locked && <span className="fine">Unlock to see or change its name and dose.</span>}
      </button>
      {!!kcal && <span className="h-kcal fine">{Math.round(kcal).toLocaleString()} kcal</span>}
      <button type="button" className="bicon" aria-label={`Change ${p.locked ? "the private medication" : p.name}`} onClick={onEdit}>✎</button>
    </div>
  );
}

interface FoodLine { food: string; name: string; qty: string; unit: string }
interface TimeLine { at: string; days: PlanWeekday[] }

function PlanEditor({ kind, plan, foods, onAsk, onDone }: {
  kind: PlanKind; plan?: HealthPlan; foods: HealthPlansResponse["foods"]; onAsk?(text: string): void;
  /** Closed: `changed` when something was saved or deleted. */
  onDone(changed: boolean): void;
}) {
  const locked = !!plan?.locked;
  const [name, setName] = useState(locked ? "" : plan?.name ?? "");
  const [times, setTimes] = useState<TimeLine[]>(plan?.times.map((t) => ({ at: t.at, days: t.days ?? [...WEEK] })) ?? [{ at: kind === "exercise" ? "06:00" : "08:00", days: [...WEEK] }]);
  const [meal, setMeal] = useState<string>(plan?.meal ?? "");
  const [items, setItems] = useState<FoodLine[]>(plan?.intake?.map((i) => ({ food: i.food, name: foods[i.food.split("@")[0]]?.name ?? i.food, qty: String(i.qty), unit: i.unit ?? "" })) ?? []);
  const [dose, setDose] = useState(plan?.dose ?? "");
  const [activity, setActivity] = useState(plan?.activity?.name ?? "");
  const [minutes, setMinutes] = useState(plan?.activity?.minutes ? String(plan.activity.minutes) : "");
  const [notes, setNotes] = useState(plan?.notes ?? "");
  const [until, setUntil] = useState(plan?.until ?? "");
  const [paused, setPaused] = useState(plan?.status === "paused");
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<FoodListItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const usesFoods = kind === "meal" || kind === "supplement";

  useEffect(() => {
    if (!q.trim()) return setHits([]);
    let live = true;
    const t = setTimeout(() => api.health.foods(q).then((r) => live && setHits(r.items.slice(0, 8)), () => {}), 200);
    return () => { live = false; clearTimeout(t); };
  }, [q]);

  const setTime = (i: number, t: Partial<TimeLine>) => setTimes((cur) => cur.map((x, k) => (k === i ? { ...x, ...t } : x)));
  const toggleDay = (i: number, d: PlanWeekday) => setTimes((cur) => cur.map((x, k) => (k !== i ? x : { ...x, days: x.days.includes(d) ? x.days.filter((y) => y !== d) : WEEK.filter((w) => w === d || x.days.includes(w)) })));

  async function save(e: FormEvent) {
    e.preventDefault();
    if (times.some((t) => !t.days.length)) return setError("Each time needs at least one day.");
    const body: PlanInputBody = {
      status: paused ? "paused" : "active",
      times: times.map((t) => (t.days.length === 7 ? t.at : { at: t.at, days: t.days })),
      until: until || null,
    };
    if (!plan) body.kind = kind;
    if (!locked) {
      body.name = name.trim() || (kind === "exercise" ? activity.trim() : "");
      body.notes = notes;
    }
    if (usesFoods) {
      body.intake = items.map((i) => ({ food: i.food, qty: Number(i.qty) || 1, unit: i.unit.trim() || undefined }));
      if (kind === "meal") body.meal = (meal || null) as PlanInputBody["meal"];
    }
    if ((kind === "supplement" || kind === "medication") && !locked) body.dose = dose.trim() || null;
    if (kind === "exercise") body.activity = activity.trim() || name.trim() ? { name: activity.trim() || name.trim(), minutes: Number(minutes) || undefined } : null;
    setBusy(true);
    setError("");
    try {
      if (plan) await api.health.savePlan(plan.slug, body);
      else await api.health.addPlan(body);
      onDone(true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!plan || !confirm(`Delete "${locked ? "this private medication" : plan.name}"? Days already checked off keep what they logged.`)) return;
    setBusy(true);
    try {
      await api.health.removePlan(plan.slug);
      onDone(true);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <form className="h-plan-ed" onSubmit={save}>
      {!locked && (
        <label className="fl">{kind === "medication" ? "Medication (private)" : "Name"}
          <input className="fin" value={name} onChange={(e) => setName(e.target.value)} autoFocus
            placeholder={{ meal: "Overnight oats", supplement: "Vitamin D3", medication: "Name", exercise: "Upper body" }[kind]} />
        </label>
      )}
      {locked && <p className="fine">◌ Its name, dose and notes are private: unlock to change them. Its times can be changed now.</p>}

      <div className="fl">When
        {times.map((t, i) => (
          <div key={i} className="h-time">
            <input className="fin" type="time" value={t.at} onChange={(e) => setTime(i, { at: e.target.value })} aria-label="Time" required />
            <span className="h-days" role="group" aria-label="Days">
              {WEEK.map((d) => (
                <button key={d} type="button" className="chip" aria-pressed={t.days.includes(d)} title={DAY_NAME[d]} onClick={() => toggleDay(i, d)}>{DAY_LETTER[d]}</button>
              ))}
            </span>
            {times.length > 1 && <button type="button" className="bicon" aria-label="Remove this time" onClick={() => setTimes((cur) => cur.filter((_, k) => k !== i))}>✕</button>}
          </div>
        ))}
        <button type="button" className="linkbtn fine" onClick={() => setTimes((cur) => [...cur, { at: "20:00", days: [...WEEK] }])}>+ Another time</button>
      </div>

      {kind === "meal" && (
        <label className="fl">Counts as
          <select className="fin" value={meal} onChange={(e) => setMeal(e.target.value)}>
            <option value="">(from the time)</option>
            {MEALS.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
        </label>
      )}

      {usesFoods && (
        <div className="fl">{kind === "meal" ? "Foods" : "Food library item (optional, so its nutrients count)"}
          {items.map((it, i) => (
            <div key={i} className="h-fooditem">
              <span className="h-name">{it.name}</span>
              <input className="fin" inputMode="decimal" value={it.qty} aria-label={`How much ${it.name}`} onChange={(e) => setItems((cur) => cur.map((x, k) => (k === i ? { ...x, qty: e.target.value } : x)))} />
              <input className="fin" value={it.unit} placeholder="servings" aria-label={`Unit for ${it.name}`} onChange={(e) => setItems((cur) => cur.map((x, k) => (k === i ? { ...x, unit: e.target.value } : x)))} />
              <button type="button" className="bicon" aria-label={`Remove ${it.name}`} onClick={() => setItems((cur) => cur.filter((_, k) => k !== i))}>✕</button>
            </div>
          ))}
          <input className="fin" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a food in the library" aria-label="Find a food" />
          {hits.length > 0 && (
            <ul className="h-foodhits">
              {hits.map((f) => (
                <li key={f.slug}>
                  <button type="button" className="linkish" onClick={() => { setItems((cur) => [...cur, { food: f.slug, name: f.name, qty: "1", unit: "" }]); setQ(""); }}>
                    {f.name}{f.brand && <span className="fine"> {f.brand}</span>} <span className="fine">· {f.serving}{f.calories !== undefined ? ` · ${Math.round(f.calories)} kcal` : ""}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {q.trim() && !hits.length && (
            <p className="fine">Not in the library yet.{onAsk && <> <button type="button" className="linkbtn" onClick={() => onAsk(`Look up "${q.trim()}" and add it to my food library.`)}>Have llacer look it up</button>, then add it here.</>}</p>
          )}
        </div>
      )}

      {(kind === "supplement" || kind === "medication") && !locked && (
        <label className="fl">Dose
          <input className="fin" value={dose} onChange={(e) => setDose(e.target.value)} placeholder={kind === "medication" ? "500 mg, with food" : "1 softgel"} />
        </label>
      )}

      {kind === "exercise" && (
        <div className="h-ex">
          <label className="fl">Activity
            <input className="fin" value={activity} onChange={(e) => setActivity(e.target.value)} placeholder="weight lifting, running, cycling…" />
          </label>
          <label className="fl">Minutes
            <input className="fin" inputMode="numeric" value={minutes} onChange={(e) => setMinutes(e.target.value)} placeholder="45" />
          </label>
        </div>
      )}

      {!locked && (
        <label className="fl">Notes
          <textarea className="fin" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)}
            placeholder={kind === "exercise" ? "Bench 3×8, rows 3×10, overhead press 3×8" : kind === "medication" ? "How to take it, who prescribed it" : ""} />
        </label>
      )}

      <div className="h-ex">
        <label className="fl">Until (optional)
          <input className="fin" type="date" value={until} onChange={(e) => setUntil(e.target.value)} />
        </label>
        {plan && <label className="h-check"><input type="checkbox" checked={paused} onChange={(e) => setPaused(e.target.checked)} /> Paused</label>}
      </div>

      {error && <p className="fine err">{error}</p>}
      <div className="h-plan-acts">
        <button type="submit" className="pill-btn on" disabled={busy}>{plan ? "Save" : "Add"}</button>
        <button type="button" className="pill-btn" disabled={busy} onClick={() => onDone(false)}>Cancel</button>
        {plan && <button type="button" className="linkbtn danger fine" disabled={busy} onClick={() => void remove()}>Delete</button>}
      </div>
    </form>
  );
}
