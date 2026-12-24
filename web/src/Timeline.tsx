// The zoomable timeline: one horizontal axis from decades down to days. Entries sit above the
// line and dated events below it. A date known only to the month, year or decade is a blurred
// bar as wide as what it could mean. Zoom with the buttons, keys 1–4, the scroll wheel or
// a pinch; drag (or the arrow keys) to move. Filters narrow it to people, tags and places.
import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { LensHead } from "./LensHead.tsx";
import { api, type TimelineFacet, type TimelineLensItem, type TimelineResponse } from "./api.ts";
import { VaultDot } from "./Vaults.tsx";
import { localPoint } from "./zoom.ts";
import { ZOOMS, type Selection, type TimelineFilter, type Zoom } from "./router.ts";
import { useWidth } from "./useWidth.ts";

const DAY_MS = 86_400_000;
/** Pixels per day at each zoom level: a decade, a year, a month or a day gets about this much room. */
export const SCALE: Record<Zoom, number> = { decades: 120 / 3652.5, years: 96 / 365.25, months: 110 / 30.44, days: 46 };
const K_MIN = SCALE.decades / 4, K_MAX = SCALE.days * 2;
const ZOOM_LABEL: Record<Zoom, string> = { decades: "Decades", years: "Years", months: "Months", days: "Days" };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const FILTER_KINDS = [["people", "person"], ["tags", "tag"], ["places", "place"]] as const;
const PRECISION_WORDS: Record<string, string> = { week: "within a week", month: "sometime that month", year: "sometime that year", decade: "sometime that decade", approx: "approximately" };

/** Days since 1970 for a wall-clock key ("2025-09-19T14:00:00") or a date. */
const tOf = (key: string) => {
  const [y, m = 1, d = 1] = key.slice(0, 10).split("-").map(Number);
  const [h = 0, mi = 0, s = 0] = (key.slice(11) || "0:0:0").split(":").map(Number);
  return Date.UTC(y, m - 1, d, h, mi, s) / DAY_MS;
};
const dateOf = (t: number) => new Date(Math.round(t * DAY_MS)).toISOString().slice(0, 10);
/** The middle of what a date text can mean ("2025" is mid-year). */
function centerOf(at: string): number {
  const [y, m, d] = at.split("-").map(Number);
  if (d) return Date.UTC(y, m - 1, d, 12) / DAY_MS;
  if (m) return (Date.UTC(y, m - 1, 1) + Date.UTC(y, m, 1)) / 2 / DAY_MS;
  return (Date.UTC(y, 0, 1) + Date.UTC(y + 1, 0, 1)) / 2 / DAY_MS;
}
const clampK = (k: number) => Math.max(K_MIN, Math.min(K_MAX, k));
/** The zoom level a scale is nearest to (on a log scale). */
export function zoomOf(k: number): Zoom {
  return ZOOMS.reduce((best, z) => (Math.abs(Math.log(k / SCALE[z])) < Math.abs(Math.log(k / SCALE[best])) ? z : best), ZOOMS[0]);
}
/** The finest zoom level that shows `days` within `width` pixels. */
export function zoomForSpan(days: number, width = 700): Zoom {
  return [...ZOOMS].reverse().find((z) => days * SCALE[z] <= width) ?? "decades";
}

interface View { k: number; c: number }

type Step = { unit: "day" | "month" | "year"; n: number; days: number };
const STEPS: Step[] = [
  { unit: "day", n: 1, days: 1 }, { unit: "day", n: 7, days: 7 }, { unit: "month", n: 1, days: 30.44 }, { unit: "month", n: 3, days: 91.3 },
  { unit: "month", n: 6, days: 182.6 }, { unit: "year", n: 1, days: 365.25 }, { unit: "year", n: 2, days: 730.5 }, { unit: "year", n: 5, days: 1826 },
  { unit: "year", n: 10, days: 3652.5 }, { unit: "year", n: 20, days: 7305 }, { unit: "year", n: 50, days: 18262 }, { unit: "year", n: 100, days: 36525 },
];

/** Ticks for the visible stretch, as far apart as the scale allows (about 64 px at least). */
function ticks(t0: number, t1: number, k: number): { t: number; label: string; major: boolean }[] {
  const step = STEPS.find((s) => s.days * k >= 64) ?? STEPS.at(-1)!;
  const d = new Date(t0 * DAY_MS);
  let y = d.getUTCFullYear(), m = d.getUTCMonth(), day = d.getUTCDate();
  if (step.unit === "year") { y = Math.floor(y / step.n) * step.n; m = 0; day = 1; }
  else if (step.unit === "month") { m = Math.floor(m / step.n) * step.n; day = 1; }
  else if (step.n === 7) day -= (d.getUTCDay() + 6) % 7; // Mondays
  const out: { t: number; label: string; major: boolean }[] = [];
  for (let i = 0; i < 400; i++) {
    const t = Date.UTC(y, m, day) / DAY_MS;
    if (t > t1) break;
    const cur = new Date(t * DAY_MS);
    const cy = cur.getUTCFullYear(), cm = cur.getUTCMonth(), cd = cur.getUTCDate();
    let label: string, major: boolean;
    if (step.unit === "year") { label = step.n >= 10 ? `${cy}s` : String(cy); major = cy % (step.n * 5) === 0; }
    else if (step.unit === "month") { label = cm === 0 ? `${MONTHS[0]} ${cy}` : MONTHS[cm]; major = cm === 0; }
    else { label = cd === 1 || step.n === 7 ? `${MONTHS[cm]} ${cd}` : String(cd); major = cd === 1; }
    if (t >= t0 - step.days) out.push({ t, label, major });
    if (step.unit === "year") y += step.n;
    else if (step.unit === "month") m += step.n;
    else day += step.n;
  }
  return out;
}

const trim = (s: string, n = 30) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const color = (i: TimelineLensItem) => (i.private ? "var(--t-private)" : `var(--t-${i.streams[0]})`);
function when(i: TimelineLensItem): string {
  const p = i.precision && PRECISION_WORDS[i.precision];
  if (i.precision === "decade") return `the ${i.date.slice(0, 3)}0s`;
  return `${i.date.slice(0, 10)}${p ? ` (${p})` : ""}`;
}
const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

export function Timeline({ reloadKey, zoom, at, filter, sel, onView, onFilter, onItem, onUnlock }: {
  reloadKey: string; zoom?: Zoom; at?: string; filter?: TimelineFilter; sel?: Selection;
  /** The view settled: write its zoom and center into the address (replacing, not a new history step). */
  onView(zoom: Zoom, at: string): void;
  onFilter(f: TimelineFilter): void;
  onItem(i: TimelineLensItem): void;
  onUnlock(): void;
}) {
  const [box, width] = useWidth<HTMLDivElement>();
  const W = Math.max(280, width);
  const narrow = W < 560;
  const H = narrow ? 330 : 380, AXIS = H / 2, PAD = 18;
  const [view, setView] = useState<View | null>(null);
  const [data, setData] = useState<TimelineResponse | null>(null);
  const [error, setError] = useState("");
  const fetched = useRef<{ from: number; to: number; key: string } | null>(null);
  const written = useRef<string>("");
  /** The view is a fit nobody has moved yet: it follows the canvas's width. */
  const fitted = useRef(false);
  const onViewNow = useRef(onView);
  onViewNow.current = onView;
  const anim = useRef<number>(0);
  /** The view as of the last change, so a burst of wheel events in one frame each builds on the one before. */
  const cur = useRef(view);
  cur.current = view;
  const filterKey = JSON.stringify([filter?.people ?? [], filter?.tags ?? [], filter?.places ?? []]);

  // Where the address says to look, once we know how wide the canvas is (and, to fit, the extent).
  const fromRoute = (d: TimelineResponse | null): View | null => {
    fitted.current = false; // or the next address write would fit it again (the time spine's jumps)
    if (at) return { k: SCALE[zoom ?? "years"], c: centerOf(at) };
    if (!d?.first || !d.last) return zoom ? { k: SCALE[zoom], c: Date.now() / DAY_MS } : null;
    if (zoom) return { k: SCALE[zoom], c: tOf(d.last) - (W / 2 - PAD * 3) / SCALE[zoom] };
    fitted.current = true;
    return fit(d);
  };
  function fit(d: TimelineResponse | null = data): View | null {
    if (!d?.first || !d.last) return null;
    const a = tOf(d.first), b = tOf(d.last) + 1;
    return { k: clampK((W - PAD * 6) / Math.max(1, b - a)), c: (a + b) / 2 };
  }
  // The address changed from outside (Back, a tag picked in the Tags lens): follow it.
  useEffect(() => {
    if (!width) return;
    const key = `${zoom}|${at}`;
    if (view && key === written.current) {
      if (fitted.current) setView(fit());
      return;
    }
    const v = fromRoute(data);
    if (v) setView(v);
  }, [zoom, at, width, filterKey]);

  const t0 = view ? view.c - W / 2 / view.k : 0, t1 = view ? view.c + W / 2 / view.k : 0;

  // Fetch the visible stretch with a view's width on each side, again when the view leaves it.
  useEffect(() => {
    if (!width) return;
    const span = t1 - t0;
    const f = fetched.current;
    const key = `${filterKey}|${reloadKey}`;
    if (view && f && f.key === key && f.from <= t0 && f.to >= t1 && f.to - f.from < span * 8) return;
    let live = true;
    const timer = setTimeout(() => {
      const q = view ? { from: dateOf(t0 - span), to: dateOf(t1 + span) } : {};
      api.explore.timeline({ ...q, people: filter?.people, tags: filter?.tags, places: filter?.places }).then((d) => {
        if (!live) return;
        fetched.current = view ? { from: t0 - span, to: t1 + span, key } : { from: -Infinity, to: Infinity, key };
        setData(d);
        setError("");
        if (!view) setView(fromRoute(d) ?? { k: SCALE.years, c: Date.now() / DAY_MS });
      }, (e) => live && setError(e.message));
    }, view ? 180 : 0);
    return () => { live = false; clearTimeout(timer); };
  }, [Math.round(t0), Math.round(t1), filterKey, reloadKey, width]);

  // Write the settled view into the address.
  useEffect(() => {
    if (!view) return;
    const timer = setTimeout(() => {
      const z = zoomOf(view.k), a = dateOf(view.c);
      written.current = `${z}|${a}`;
      if (z !== zoom || a !== at) onViewNow.current(z, a);
    }, 450);
    return () => clearTimeout(timer);
  }, [view?.k, view?.c]);

  function animateTo(next: View) {
    cancelAnimationFrame(anim.current);
    fitted.current = false;
    if (!view || reducedMotion()) { setView(next); return; }
    const from = view, start = performance.now(), ms = 260;
    const step = (now: number) => {
      const p = Math.min(1, (now - start) / ms), e = 1 - (1 - p) ** 3;
      // Zoom on a log scale, so it doesn't lurch at the end.
      setView({ k: Math.exp(Math.log(from.k) + (Math.log(next.k) - Math.log(from.k)) * e), c: from.c + (next.c - from.c) * e });
      if (p < 1) anim.current = requestAnimationFrame(step);
    };
    anim.current = requestAnimationFrame(step);
  }
  function fitNow() {
    const f = fit();
    if (!f) return;
    animateTo(f);
    fitted.current = true;
  }
  const zoomTo = (k: number | ((k: number) => number), aroundX = W / 2, animate = true) => {
    const v = cur.current;
    if (!v) return;
    const nk = clampK(typeof k === "function" ? k(v.k) : k);
    const tAt = v.c + (aroundX - W / 2) / v.k;
    const next = { k: nk, c: tAt - (aroundX - W / 2) / nk };
    fitted.current = false;
    if (animate) animateTo(next);
    else setView(cur.current = next);
  };
  const panBy = (px: number, animate = false) => {
    const v = cur.current;
    if (!v) return;
    const next = { ...v, c: v.c + px / v.k };
    fitted.current = false;
    if (animate) animateTo(next);
    else setView(cur.current = next);
  };

  // The scroll wheel (and a trackpad pinch, which browsers send as Ctrl + scroll) zooms where it
  // points; a sideways or Shift + scroll pans.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (!view) return;
      e.preventDefault();
      // Firefox can count in lines or pages rather than pixels.
      const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? W : 1;
      const dx = e.deltaX * unit, dy = e.deltaY * unit;
      if (e.shiftKey || Math.abs(dx) > Math.abs(dy)) {
        panBy(e.shiftKey && !dx ? dy : dx);
      } else {
        cancelAnimationFrame(anim.current);
        // A pinch sends small deltas, so it gets more zoom per pixel than a wheel notch (~100 px).
        zoomTo((k) => k * Math.exp(-dy * (e.ctrlKey || e.metaKey ? 0.004 : 0.0025)), localPoint(e, el).x, false);
      }
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  });

  // Drag pans; two fingers pinch.
  const pointers = useRef(new Map<number, number>());
  const gesture = useRef<{ view: View; x: number; dist: number; moved: number } | null>(null);
  /** In the box's own layout pixels, also when the app is zoomed (#142). */
  const localX = (e: { clientX: number }) => (box.current ? localPoint({ clientX: e.clientX, clientY: 0 }, box.current).x : e.clientX);
  const startGesture = () => {
    const xs = [...pointers.current.values()];
    gesture.current = { view: view!, x: xs.length > 1 ? (xs[0] + xs[1]) / 2 : xs[0], dist: xs.length > 1 ? Math.abs(xs[0] - xs[1]) : 0, moved: gesture.current?.moved ?? 0 };
  };
  function down(e: ReactPointerEvent) {
    if (!view || (e.pointerType === "mouse" && e.button !== 0)) return;
    pointers.current.set(e.pointerId, localX(e));
    cancelAnimationFrame(anim.current);
    gesture.current = null;
    startGesture();
  }
  function move(e: ReactPointerEvent) {
    if (!pointers.current.has(e.pointerId) || !gesture.current) return;
    pointers.current.set(e.pointerId, localX(e));
    const g = gesture.current, xs = [...pointers.current.values()];
    if (xs.length > 1 && g.dist > 10) {
      const mid = (xs[0] + xs[1]) / 2;
      const k = clampK(g.view.k * (Math.abs(xs[0] - xs[1]) / g.dist));
      const tAt = g.view.c + (g.x - W / 2) / g.view.k;
      setView({ k, c: tAt - (mid - W / 2) / k });
      fitted.current = false;
      g.moved = 99;
    } else if (xs.length === 1) {
      const dx = xs[0] - g.x;
      g.moved = Math.max(g.moved, Math.abs(dx));
      if (g.moved > 4) {
        if (!(e.currentTarget as Element).hasPointerCapture(e.pointerId)) (e.currentTarget as Element).setPointerCapture(e.pointerId);
        setView({ ...g.view, c: g.view.c - dx / g.view.k });
        fitted.current = false;
      }
    }
  }
  function up(e: ReactPointerEvent) {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size) startGesture();
    else setTimeout(() => { gesture.current = null; }, 0); // the click that follows a drag sees it
  }
  const dragged = () => (gesture.current?.moved ?? 0) > 4;

  function key(e: ReactKeyboardEvent) {
    if ((e.target as HTMLElement).closest("select, input, textarea") || e.altKey || e.ctrlKey || e.metaKey) return;
    const n = Number(e.key);
    if (n >= 1 && n <= 4) { e.preventDefault(); zoomTo(SCALE[ZOOMS[n - 1]]); }
    else if (e.key === "+" || e.key === "=") { e.preventDefault(); zoomTo(view!.k * 1.6); }
    else if (e.key === "-" || e.key === "_") { e.preventDefault(); zoomTo(view!.k / 1.6); }
    else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      if ((e.target as Element).closest(".tl-item")) return; // items move between themselves
      e.preventDefault();
      panBy((e.key === "ArrowLeft" ? -1 : 1) * W * (e.shiftKey ? 0.8 : 0.25), true);
    } else if (e.key === "Home") { e.preventDefault(); fitNow(); }
  }

  const visible = useMemo(() => (data && view ? data.items.filter((i) => tOf(i.start) <= t1 && tOf(i.end) >= t0) : []), [data, t0, t1]);
  const layout = useMemo(() => (view ? place(visible, view, W, AXIS) : { marks: [], hidden: 0 }), [visible, view?.k, view?.c, W, AXIS]);
  const tickList = view ? ticks(t0, t1, view.k) : [];
  const x = (t: number) => (view ? W / 2 + (t - view.c) * view.k : 0);
  const level = view ? zoomOf(view.k) : zoom ?? "years";
  const nowT = Date.now() / DAY_MS;
  const gaps = useMemo(() => {
    const out: [number, number][] = [];
    for (const y of data?.years ?? []) {
      if (y.items) continue;
      const last = out.at(-1);
      if (last && last[1] === y.year - 1) last[1] = y.year;
      else out.push([y.year, y.year]);
    }
    return out;
  }, [data]);
  const selected = (i: TimelineLensItem) => !!sel && ((sel.kind === "entry" && i.entry_id === sel.id) || (sel.kind === "topic" && !i.entry_id && i.topic === sel.id));
  const span = view ? `${dateLabelFor(t0, level)} – ${dateLabelFor(t1, level)}` : "";
  const facets = data?.facets;
  const active = FILTER_KINDS.flatMap(([k]) => (filter?.[k] ?? []).map((slug) => ({ k, slug, title: facets?.[k].find((f) => f.slug === slug)?.title ?? slug })));
  const setFilter = (k: keyof TimelineFilter, list: string[]) => onFilter({ ...filter, [k]: list.length ? list : undefined });

  return (
    <div className="timeline" onKeyDown={key}>
      <LensHead title="Timeline" over={span}>
        <div className="seg" role="group" aria-label="Zoom">
          {ZOOMS.map((z, i) => (
            <button key={z} type="button" aria-pressed={level === z} onClick={() => zoomTo(SCALE[z])} title={`${ZOOM_LABEL[z]} (${i + 1})`}>
              {ZOOM_LABEL[z]}<span className="kbd-hint" aria-hidden="true">{i + 1}</span>
            </button>
          ))}
        </div>
        <div className="pills" role="group" aria-label="Move">
          <button type="button" className="pill-btn" onClick={() => zoomTo(view!.k / 1.6)} aria-label="Zoom out" disabled={!view}>−</button>
          <button type="button" className="pill-btn" onClick={() => zoomTo(view!.k * 1.6)} aria-label="Zoom in" disabled={!view}>+</button>
          <button type="button" className="pill-btn" onClick={fitNow} disabled={!data?.first} title="Fit everything (Home)">Fit</button>
          <button type="button" className="pill-btn" onClick={() => view && animateTo({ k: Math.max(view.k, SCALE.months), c: nowT })} disabled={!view}>Today</button>
        </div>
      </LensHead>
      <div className="tl-filters" role="group" aria-label="Filters">
        {active.map((f) => (
          <span key={`${f.k}/${f.slug}`} className={`chip ${f.k === "people" ? "c-people" : f.k === "places" ? "c-places" : "tagchip"}`}>
            {f.k === "tags" ? `#${f.title}` : f.title}
            <button type="button" className="chip-x" aria-label={`Remove ${f.title}`} onClick={() => setFilter(f.k, (filter?.[f.k] ?? []).filter((s) => s !== f.slug))}>✕</button>
          </span>
        ))}
        {FILTER_KINDS.map(([k, word]) => (
          <FacetPicker key={k} word={word} facets={(facets?.[k] ?? []).filter((f) => !filter?.[k]?.includes(f.slug))}
            onPick={(slug) => setFilter(k, [...(filter?.[k] ?? []), slug])} />
        ))}
        {active.length > 0 && <button type="button" className="linkbtn fine" onClick={() => onFilter({})}>Clear filters</button>}
      </div>
      {data && data.hidden_private > 0 && (
        <div className="banner lock">◌ {data.hidden_private} private {data.hidden_private === 1 ? "entry isn't" : "entries aren't"} shown (locked). <button type="button" className="linkbtn" onClick={onUnlock}>Unlock</button></div>
      )}
      {error && <p className="error">{error}</p>}
      <div className="tl-plot" ref={box} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
        {!view && !error && <div className="skel" />}
        {view && (
          <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="group" tabIndex={0}
            aria-label={`Timeline, ${ZOOM_LABEL[level].toLowerCase()}, ${span}. Scroll or keys 1 to 4 zoom from decades to days, arrows move, Home fits everything. The list below has the same items.`}
            aria-describedby="tl-status">
            <defs>
              <filter id="tl-blur" x="-20%" y="-200%" width="140%" height="500%"><feGaussianBlur stdDeviation="2.4" /></filter>
              <pattern id="tl-hatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                <line x1="0" y1="0" x2="0" y2="7" className="rv-hatch-line" />
              </pattern>
            </defs>
            {(level === "years" || level === "decades") && gaps.map(([a, b]) => {
              const gx0 = Math.max(-10, x(tOf(`${a}-01-01`))), gx1 = Math.min(W + 10, x(tOf(`${b + 1}-01-01`)));
              if (gx1 <= 0 || gx0 >= W) return null;
              return (
                <g key={a} className="rv-gap">
                  <rect x={gx0 + 2} width={Math.max(0, gx1 - gx0 - 4)} y={AXIS - 70} height={140} rx={10} />
                  {gx1 - gx0 > 70 && <text x={(gx0 + gx1) / 2} y={AXIS - 76} textAnchor="middle">{a === b ? `GAP · ${a}` : `GAP · ${a}–${b}`}</text>}
                </g>
              );
            })}
            <g className="tl-axis">
              <line x1={0} x2={W} y1={AXIS} y2={AXIS} />
              {tickList.map((t) => (
                <g key={t.t}>
                  <line x1={x(t.t)} x2={x(t.t)} y1={AXIS - (t.major ? 6 : 4)} y2={AXIS + (t.major ? 6 : 4)} />
                  <text x={x(t.t) + 4} y={AXIS + 18} className={t.major ? "major" : ""}>{t.label}</text>
                </g>
              ))}
            </g>
            {nowT >= t0 && nowT <= t1 && <g className="rv-now"><line x1={x(nowT)} x2={x(nowT)} y1={PAD} y2={H - PAD} /><text x={x(nowT) - 4} y={PAD + 8} textAnchor="end">NOW</text></g>}
            <text className="tl-side" x={8} y={PAD} aria-hidden="true">ENTRIES ↑</text>
            <text className="tl-side" x={8} y={H - PAD + 10} aria-hidden="true">EVENTS ↓</text>
            {layout.marks.map(({ i, x0, x1, y, lx, label, up }) => (
              <g key={i.id} className={`tl-item${i.fuzzy ? " fuzzy" : ""}${label ? "" : " bare"}${i.private ? " priv" : ""}${i.kind === "event" ? " event" : ""}${selected(i) ? " sel" : ""}`}
                style={{ "--c": color(i) } as CSSProperties} role="button" tabIndex={label ? 0 : -1}
                aria-label={`${i.private ? "Private: " : ""}${i.title}, ${i.kind === "event" ? "event" : "entry"}, ${when(i)}`} aria-pressed={selected(i)}
                onClick={() => !dragged() && onItem(i)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onItem(i); }
                  else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                    const all = [...(e.currentTarget.ownerSVGElement?.querySelectorAll<SVGGElement>(".tl-item[tabindex='0']") ?? [])];
                    const next = all[all.indexOf(e.currentTarget) + (e.key === "ArrowLeft" ? -1 : 1)];
                    if (next) { e.preventDefault(); next.focus(); }
                  }
                }}>
                <line className="tl-stem" x1={(x0 + x1) / 2} x2={(x0 + x1) / 2} y1={AXIS} y2={y} />
                <rect className="tl-hit" x={Math.min(x0, label ? lx - 4 : x0) - 4} width={Math.max(x1 - x0, label ? label.length * 6.6 + 8 : 0) + 8} y={up ? y - 22 : y - 8} height={30} />
                <rect className="tl-mark" x={x0} width={Math.max(0, x1 - x0)} y={y - 5} height={10} rx={i.kind === "event" ? 2 : 5} filter={i.fuzzy ? "url(#tl-blur)" : undefined} />
                {label && <text className="tl-label" x={lx} y={up ? y - 10 : y + 19}>{label}</text>}
              </g>
            ))}
          </svg>
        )}
      </div>
      <div className="tl-foot">
        <div className="legend-inline" aria-hidden="true">
          <span><i />entry</span>
          <span><i className="ev" />event</span>
          <span><i className="fz" />date not exact</span>
          <span><i className="pv" />private</span>
        </div>
        <span id="tl-status" className="fine mono" aria-live="polite">
          {view ? `${ZOOM_LABEL[level]} · ${span} · ${visible.length} item${visible.length === 1 ? "" : "s"}${layout.hidden ? ` (${layout.hidden} too close to label)` : ""}` : "Loading…"}
        </span>
      </div>
      {data?.sampled && <p className="fine">Too many to draw here: showing an even {data.items.length} of {data.total}. Zoom in for all of them.</p>}
      {data && !data.first && <p className="muted">{active.length ? "Nothing matches these filters." : "Nothing dated yet. Entries show up here as you journal."}</p>}
      <details className="rv-data">
        <summary>Show this stretch as a list</summary>
        {visible.length === 0 ? <p className="fine">Nothing in view. Zoom out, or press Home to fit everything.</p> : (
          <ol className="tl-list">
            {visible.map((i) => (
              <li key={i.id}>
                <VaultDot id={i.vault} /><button type="button" className="linkbtn" onClick={() => onItem(i)}>{i.private ? "Private: " : ""}{i.title}</button>
                <span className="fine"> · {i.kind === "event" ? "event" : "entry"} · {when(i)}</span>
              </li>
            ))}
          </ol>
        )}
      </details>
    </div>
  );
}

function dateLabelFor(t: number, z: Zoom): string {
  const d = new Date(t * DAY_MS);
  const y = d.getUTCFullYear();
  if (z === "decades" || z === "years") return String(y);
  if (z === "months") return `${MONTHS[d.getUTCMonth()]} ${y}`;
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${y}`;
}

/** "Add a person / tag / place": a plain select, so it works with a keyboard, a screen reader and a phone. */
function FacetPicker({ word, facets, onPick }: { word: string; facets: TimelineFacet[]; onPick(slug: string): void }) {
  if (!facets.length) return null;
  return (
    <select className="facet" value="" aria-label={`Filter by ${word}`} onChange={(e) => { if (e.target.value) onPick(e.target.value); }}>
      <option value="">+ {word[0].toUpperCase() + word.slice(1)}</option>
      {facets.map((f) => <option key={f.slug} value={f.slug}>{word === "tag" ? "#" : ""}{f.title} ({f.count})</option>)}
    </select>
  );
}

const LANE = 30, NEAR = 14;

/**
 * Places the visible items: entries in lanes above the axis, events below. Each label needs its
 * own room in a lane; an item that can't get one is drawn as a mark close to the axis, unlabeled
 * (it's still in the list, and still clickable).
 */
function place(items: TimelineLensItem[], view: View, W: number, AXIS: number) {
  const lanes = Math.max(1, Math.floor((AXIS - 40 - NEAR) / LANE));
  const x = (t: number) => W / 2 + (t - view.c) * view.k;
  // What each lane already holds, as [left, right] pixel spans.
  const taken = { up: [] as [number, number][][], down: [] as [number, number][][] };
  const marks: { i: TimelineLensItem; x0: number; x1: number; y: number; lx: number; label: string; up: boolean }[] = [];
  let hidden = 0;
  // Exact dates first, so a decade-wide blur doesn't take the lane a day needs.
  const order = [...items].sort((a, b) => Number(!!a.fuzzy) - Number(!!b.fuzzy) || a.start.localeCompare(b.start));
  for (const i of order) {
    const up = i.kind === "entry";
    const s = x(tOf(i.start)), e = x(tOf(i.end));
    const w = Math.max(10, e - s);
    const x0 = w === 10 ? (s + e) / 2 - 5 : s, x1 = x0 + w;
    const mid = Math.max(6, Math.min(W - 6, (Math.max(x0, 0) + Math.min(x1, W)) / 2));
    const text = trim(i.private && !i.title ? "Private entry" : i.title);
    const tw = text.length * 6.6;
    const lx = Math.max(4, Math.min(W - tw - 4, mid - tw / 2));
    const a = Math.min(Math.max(x0, -20), lx) - 6, b = Math.max(Math.min(x1, W + 20), lx + tw) + 6;
    const side = up ? taken.up : taken.down;
    let lane = -1;
    for (let l = 0; l < lanes; l++) if (!(side[l] ?? []).some(([p, q]) => p < b && a < q)) { lane = l; break; }
    if (lane < 0) {
      hidden++;
      marks.push({ i, x0, x1, y: up ? AXIS - NEAR : AXIS + NEAR, lx, label: "", up });
      continue;
    }
    (side[lane] ??= []).push([a, b]);
    const dy = NEAR + 26 + lane * LANE;
    marks.push({ i, x0, x1, y: up ? AXIS - dy : AXIS + dy, lx, label: text, up });
  }
  // Labeled ones last, so they draw on top; then left to right, for tabbing.
  marks.sort((m, n) => Number(!!m.label) - Number(!!n.label) || m.x0 - n.x0);
  return { marks, hidden };
}
