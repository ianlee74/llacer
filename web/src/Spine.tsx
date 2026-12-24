// The time spine: the whole timeline along the foot of the window, a bar for each month's entries
// (or each quarter's or year's, when there are too many years to tell months apart). A click opens
// that month or year: in the timeline when it's showing, else on the river. Two views have a stretch of time in
// their address, and a drag moves it: the timeline (its center, at the zoom it has) and People › Drift (its
// window, which the bars show in rose; a click there moves it too). The year labels are
// buttons, so the keyboard gets there too. The bars are three SVG paths, however long the timeline is.
import { memo, useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { api, type SpineResponse, type SpineYear } from "./api.ts";
import { lensOf, type ExploreRoute, type Route } from "./router.ts";
import { localPoint } from "./zoom.ts";
import { useWidth } from "./useWidth.ts";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const HEIGHT = 34;
/** The least room a bar and its gap take, and a year's label. */
const MIN_SLOT = 4, MIN_LABEL = 46;
const LABEL_STEPS = [1, 2, 5, 10, 20, 25, 50, 100];

export interface Bar { year: number; /** 0–11: the first month it covers. */ month: number; months: number; n: number }

/** How many months go in a bar, for the bars to fit the width. */
export const monthsPerBar = (years: number, width: number): number => [1, 3].find((m) => (width / (years * 12)) * m >= MIN_SLOT) ?? 12;

export function barsOf(years: SpineYear[], per: number): Bar[] {
  return years.flatMap((y) => Array.from({ length: 12 / per }, (_, i) => ({
    year: y.year, month: i * per, months: per,
    n: y.months.slice(i * per, (i + 1) * per).reduce((a, b) => a + b, 0) + (per === 12 ? y.undated : 0),
  })));
}

const pad = (n: number) => String(n).padStart(2, "0");
/** What a bar opens: its year ("2024"), or its (first) month ("2024-03"). */
const periodOfBar = (b: Bar) => (b.months === 12 ? String(b.year) : `${b.year}-${pad(b.month + 1)}`);

const isDrift = (r: Route): r is ExploreRoute => r.view === "explore" && lensOf(r) === "people" && (r.mode ?? "drift") === "drift";
/** A month so many months from another ("2024-03", -2: "2024-01"). */
const shift = (month: string, by: number) => {
  const n = Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1 + by;
  return `${Math.floor(n / 12)}-${pad((n % 12) + 1)}`;
};

/** The months a view's window covers, first and last (People › Drift). */
export function windowOf(route: Route, today: string): [string, string] | undefined {
  if (!isDrift(route)) return undefined;
  const last = route.at && route.at.length >= 7 ? route.at.slice(0, 7) : today;
  return [shift(last, 1 - (route.span ?? 2) * 12), last];
}

/**
 * Where a drag along the strip takes the view: the timeline centers on that month, and Drift's window has it
 * in the middle (no later than today). Undefined for views whose address has no stretch of time.
 */
export function spineDrag(route: Route, month: string, today: string): Route | undefined {
  if (route.view === "explore" && lensOf(route) === "timeline") return { ...route, lens: "timeline", zoom: route.zoom ?? "years", at: month };
  if (!isDrift(route)) return undefined;
  const end = shift(month, (route.span ?? 2) * 6);
  // The month's last day, so the window has all of it; from this month on, the window ends today.
  return { ...route, lens: "people", at: end >= today ? undefined : `${end}-${new Date(Number(end.slice(0, 4)), Number(end.slice(5)), 0).getDate()}` };
}

/** The route for a month ("2024-03") or year ("2024") picked on the spine. */
export function spineJump(route: Route, at: string): Route {
  if (route.view === "explore" && lensOf(route) === "timeline") return { ...route, lens: "timeline", zoom: at.length === 4 ? "years" : "months", at };
  return at.length === 4 ? { view: "explore", lens: "river", year: Number(at) } : { view: "explore", sel: { kind: "date", id: at } };
}

/** The month or year on screen, to mark on the spine. */
export function periodOf(route: Route): string | undefined {
  if (route.view === "today" || route.view === "health") return route.date?.slice(0, 7);
  if (route.view !== "explore") return undefined;
  if (route.sel?.kind === "date") return route.sel.id.slice(0, 7);
  const lens = lensOf(route);
  if (lens === "timeline") return route.zoom === "months" || route.zoom === "days" ? route.at?.slice(0, 7) : route.at?.slice(0, 4);
  return lens === "river" && route.year ? String(route.year) : undefined;
}

function label(b: Bar): string {
  const when = b.months === 12 ? String(b.year) : b.months === 1 ? `${MONTHS[b.month]} ${b.year}` : `${MONTHS[b.month]}–${MONTHS[b.month + b.months - 1]} ${b.year}`;
  return `${when} · ${b.n || "no"} ${b.n === 1 ? "entry" : "entries"}`;
}

export const Spine = memo(function Spine({ reloadKey, route, go }: {
  /** Changes with the lock, the vaults read and the entry count; empty until they're known. */
  reloadKey: string;
  route: Route;
  go(r: Route, opts?: { replace?: boolean }): void;
}) {
  const [data, setData] = useState<SpineResponse | null>(null);
  const [box, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    if (!reloadKey) return;
    let live = true;
    // On an error nothing shows: after a lock, the old bars would still count private entries.
    api.explore.spine().then((d) => live && setData(d), () => live && setData(null));
    return () => { live = false; };
  }, [reloadKey]);

  const years = data?.years ?? [];
  const now = new Date();
  const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
  const period = periodOf(route) ?? today.slice(0, 4);
  const win = windowOf(route, today)?.join(" ");
  const per = monthsPerBar(years.length || 1, width);
  const bars = useMemo(() => barsOf(years, per), [data, per]);
  const slot = bars.length ? width / bars.length : 0;
  const paths = useMemo(() => {
    const d = { bar: "", on: "", now: "" };
    const most = Math.max(1, ...bars.map((b) => b.n));
    const w = Math.max(1, slot - Math.min(2, slot * 0.4));
    bars.forEach((b, i) => {
      // A square root, so one busy month doesn't flatten the rest; an empty one is a hairline.
      const h = b.n ? Math.max(3, Math.sqrt(b.n / most) * HEIGHT) : 1;
      const covers = (p: string) => (p.length === 4 ? Number(p) === b.year : p.startsWith(`${b.year}-`) && Math.floor((Number(p.slice(5)) - 1) / per) * per === b.month);
      const [from, to] = win?.split(" ") ?? [];
      const on = win ? `${b.year}-${pad(b.month + 1)}` <= to && `${b.year}-${pad(b.month + per)}` >= from : covers(period);
      d[covers(today) ? "now" : on ? "on" : "bar"] += `M${(i * slot).toFixed(2)} ${HEIGHT}v${(-h).toFixed(2)}h${w.toFixed(2)}v${h.toFixed(2)}z`;
    });
    return d;
  }, [bars, slot, per, period, today, win]);

  const at = (e: PointerEvent<HTMLElement> | React.MouseEvent<HTMLElement>) => {
    const i = Math.floor(localPoint(e, e.currentTarget).x / slot);
    return i >= 0 && i < bars.length ? i : null;
  };
  /** A drag under way: the bar it's on, and whether it has left the one it started on. */
  const drag = useRef<{ bar: number | null; moved: boolean } | null>(null);
  const middle = (b: Bar) => `${b.year}-${pad(b.month + Math.ceil(b.months / 2))}`;
  const dragTo = (i: number) => { const r = spineDrag(route, middle(bars[i]), today); if (r) go(r, { replace: true }); };
  const down = (e: PointerEvent<HTMLElement>) => {
    drag.current = null;
    if (e.button || !spineDrag(route, today, today)) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    drag.current = { bar: at(e), moved: false };
  };
  const move = (e: PointerEvent<HTMLElement>) => {
    const i = at(e);
    setHover(i);
    if (!e.buttons) drag.current = null; // let go somewhere else
    const d = drag.current;
    if (!d || i === null || i === d.bar) return;
    drag.current = { bar: i, moved: true };
    dragTo(i);
  };
  const click = (e: React.MouseEvent<HTMLElement>) => {
    const i = at(e), dragged = drag.current?.moved;
    drag.current = null;
    if (i === null || dragged) return;
    if (win) dragTo(i);
    else go(spineJump(route, periodOfBar(bars[i])));
  };
  const step = LABEL_STEPS.find((s) => (width / (years.length || 1)) * s >= MIN_LABEL) ?? 100;
  const hovered = hover === null ? undefined : bars[hover];
  return (
    <nav className="spine" aria-label="Time spine">
      <div className="spine-bars" ref={box} onPointerDown={down} onPointerMove={move} onPointerLeave={() => setHover(null)}
        onPointerCancel={() => { drag.current = null; }} onClick={click}>
        {bars.length > 0 && width > 0 && (
          <svg width={width} height={HEIGHT} aria-hidden="true">
            {hovered && <rect className="spine-hover" x={hover! * slot} y={0} width={slot} height={HEIGHT} />}
            <path d={paths.bar} /><path className="on" d={paths.on} /><path className="now" d={paths.now} />
          </svg>
        )}
        {hovered && <span className="spine-tip" aria-hidden="true" style={{ left: `clamp(80px, ${(hover! + 0.5) * slot}px, 100% - 80px)` }}>{label(hovered)}</span>}
        {data && !years.length && <span className="spine-empty">Your timeline fills in here as you journal.</span>}
      </div>
      <div className="spine-years">
        {years.map((y, i) => (step === 1 || y.year % step === 0) && (
          <button key={y.year} type="button" aria-current={period.startsWith(String(y.year)) ? "true" : undefined}
            style={{ left: `${(i / years.length) * 100}%` }} onClick={() => go(spineJump(route, String(y.year)))}>{y.year}</button>
        ))}
      </div>
    </nav>
  );
});
