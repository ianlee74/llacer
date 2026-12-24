// Today's plan: the meals, vitamins, medications and workouts planned for the day (Health › Plan),
// in time order, each checked off as it's had or done. A meal, supplement or workout checked off
// counts toward the day in Health, like one logged in the journal; "skip" marks it not done without
// counting anything. A medication shows as private while locked, and can still be checked off.
import { useCallback, useEffect, useState } from "react";
import { api, type PlanDueItem, type PlanKind } from "./api.ts";
import type { Route } from "./router.ts";

export const PLAN_GLYPH: Record<PlanKind, string> = { meal: "🍽", supplement: "◍", medication: "℞", exercise: "▲" };
export const PLAN_KIND_NAMES: Record<PlanKind, string> = { meal: "Meal", supplement: "Vitamin or supplement", medication: "Medication", exercise: "Exercise" };
const clock = (hm: string) => new Date(`2000-01-01T${hm}`).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

export function PlanToday({ date, now, isToday, reloadKey, go, onUnlock, onError }: {
  date: string;
  /** HH:MM, for what's coming up next. */
  now: string;
  isToday: boolean;
  reloadKey: string;
  /** To where plans are made (Health › Plan). A phone hasn't got it. */
  go?(r: Route): void;
  onUnlock(): void;
  onError(msg: string): void;
}) {
  const [items, setItems] = useState<PlanDueItem[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(() => api.health.planDue(date).then((r) => setItems(r.items), () => setItems([])), [date]);
  useEffect(() => { setItems(null); void load(); }, [load, reloadKey]);

  async function check(i: PlanDueItem, status: "done" | "skipped" | null) {
    const key = `${i.plan}@${i.slot}`;
    setBusy(key);
    // Shown at once; the server's answer replaces it.
    setItems((cur) => cur && cur.map((x) => (x === i ? { ...x, status: status ?? undefined } : x)));
    try {
      await api.health.checkPlan({ plan: i.plan, day: date, slot: i.slot, status });
    } catch (e) {
      onError((e as Error).message);
    }
    await load();
    setBusy(null);
  }

  // Nothing planned: a quiet line, so the plan isn't forgotten, but no list.
  if (items && !items.length) {
    return (
      <section className="tsec plans">
        <div className="tsec-h"><span className="section-label">Plan</span>{go ? <button type="button" className="linkbtn fine" onClick={() => go({ view: "health", tab: "plan" })}>Plan meals, vitamins, exercise…</button> : <span className="fine">nothing planned</span>}</div>
      </section>
    );
  }
  const done = items?.filter((i) => i.status === "done").length ?? 0;
  const next = isToday ? items?.find((i) => !i.status && i.slot >= now) : undefined;
  return (
    <section className="tsec plans">
      <div className="tsec-h">
        <span className="section-label">Plan</span>
        <span className="fine">
          {items ? `${done} of ${items.length} done${go ? " · " : ""}` : ""}
          {go && <button type="button" className="linkbtn" onClick={() => go({ view: "health", tab: "plan" })}>Edit</button>}
        </span>
      </div>
      <div className="plist">
        {!items && <div className="muted small">Loading…</div>}
        {items?.map((i) => {
          const key = `${i.plan}@${i.slot}`;
          const late = isToday && !i.status && i.slot < now;
          return (
            <div key={key} className={`todo plan-row ${i.kind}${i.status ? ` ${i.status}` : ""}${late ? " late" : ""}${i === next ? " next" : ""}`}>
              <input type="checkbox" checked={i.status === "done"} disabled={busy === key}
                aria-label={`${i.status === "done" ? "Not done" : "Done"}: ${i.name ?? "a private medication"} at ${clock(i.slot)}`}
                onChange={() => void check(i, i.status === "done" ? null : "done")} />
              <span className="plan-main">
                <span>
                  <span className="pglyph" title={PLAN_KIND_NAMES[i.kind]} aria-hidden="true">{PLAN_GLYPH[i.kind]}</span>
                  {i.locked
                    ? <>◌ Private medication <button type="button" className="linkbtn" onClick={onUnlock}>unlock</button></>
                    : i.name}
                </span>
                <span className="src">{[clock(i.slot), i.detail, i.status === "skipped" ? "skipped" : ""].filter(Boolean).join(" · ")}</span>
              </span>
              <span className="todo-acts">
                {i.status === "skipped"
                  ? <button type="button" className="bicon pskip" title="Not skipped after all" disabled={busy === key} onClick={() => void check(i, null)}>↺</button>
                  : !i.status && <button type="button" className="bicon pskip" title="Skip this one (it won't count)" aria-label={`Skip ${i.name ?? "the private medication"}`} disabled={busy === key} onClick={() => void check(i, "skipped")}>⤼</button>}
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
}
