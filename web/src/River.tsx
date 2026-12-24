// The timeline river: a streamgraph of everything in the vault by year (entries and dated
// events), split into streams by the kind of topic involved. Empty years pinch it shut, so
// gaps show. Clicking a year opens its months; clicking a month lists what happened then. The
// scroll wheel zooms into a stretch of years where it points; a sideways or Shift + scroll pans.
// Under the axis: blurred bars for rough dates (a year, a decade, "about"), then pins for the
// big moments (births, moves, marriages, new jobs). Tapping a hatched gap offers a gap to-do or
// an interview about those years.
import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { area, curveMonotoneX, stack, stackOffsetSilhouette, stackOrderNone } from "d3-shape";
import {
  api, EXPLORE_STREAMS, type ExploreItem, type ExploreStream, type RiverMilestone, type RiverResponse, type RiverSpan, type RiverYearResponse, type StreamCounts,
} from "./api.ts";
import { LensHead } from "./LensHead.tsx";
import { VaultDot } from "./Vaults.tsx";
import { localPoint } from "./zoom.ts";

export const STREAM_LABELS: Record<ExploreStream, string> = { people: "People", orgs: "Orgs", places: "Places", projects: "Projects", pets: "Pets", other: "Other" };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const color = (s: ExploreStream) => `var(--t-${s})`;

/** The element's width, kept up to date. */
export function useWidth<T extends HTMLElement>(): [RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    setW(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

const sum = (c: StreamCounts, hidden: Set<ExploreStream>) => EXPLORE_STREAMS.reduce((n, s) => n + (hidden.has(s) ? 0 : c[s] ?? 0), 0);

/**
 * A run of empty years: plain, or rough (a decade or approximate date may fall in it). `todo`: an
 * open gap to-do overlaps it; `covered`: one covers all of it (so there's nothing to add).
 */
interface Gap { a: number; b: number; rough: boolean; todo: boolean; covered: boolean }
/** Where "Add a gap to-do" got to, per gap (`a-b`). */
type GapStatus = { s: "sending" } | { s: "added" | "dup"; title: string } | { s: "error"; msg: string };

const gapKey = (g: { a: number; b: number }) => `${g.a}-${g.b}`;
const range = (a: number, b: number) => (a === b ? String(a) : `${a}–${b}`);
const LIFE = new Set(["birth", "death", "marriage", "divorce", "adoption"]);
const MILESTONE_WORDS: Record<string, string> = { birth: "Birth", death: "Death", marriage: "Marriage", divorce: "Divorce", adoption: "Adoption", graduation: "Graduation", move: "Move", job: "New job" };
const shown = (i: ExploreItem, hidden: Set<ExploreStream>) => i.streams.some((s) => !hidden.has(s));
const trim = (s: string, n = 24) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** A day key (YYYY-MM-DD) as a fractional year; `after`: the end of that day. */
function tOf(d: string, after = false): number {
  const [y, m = 1, dd = 1] = d.slice(0, 10).split("-").map(Number);
  const start = Date.UTC(y, 0, 1), next = Date.UTC(y + 1, 0, 1);
  return y + (Date.UTC(y, m - 1, dd + (after ? 1 : 0)) - start) / (next - start);
}

/** How a rough interval reads: "2024-03", "2025", "the 1990s", "c. 1994", "2019–2021". */
export function whenText(i: { start: string; end: string; date?: string; precision?: string }): string {
  const { start, end } = i;
  if (i.precision === "approx") return `c. ${(i.date ?? start).slice(0, 4)}`;
  if (start === end) return start;
  const y0 = Number(start.slice(0, 4)), y1 = Number(end.slice(0, 4));
  if (start.endsWith("-01-01") && end.endsWith("-12-31")) {
    if (i.precision === "decade" || (y0 % 10 === 0 && y1 === y0 + 9)) return `the ${y0}s`;
    return range(y0, y1);
  }
  if (start.slice(0, 7) === end.slice(0, 7) && start.endsWith("-01")) return start.slice(0, 7);
  return `${start}–${end}`;
}

/** Runs of empty years, split where a decade or approximate date covers some of them (rough gaps). */
function gapsOf(data: RiverResponse): Gap[] {
  const covers = (data.spans ?? []).filter((s) => s.precision === "decade" || s.precision === "approx")
    .map((s) => [Number(s.start.slice(0, 4)), Number(s.end.slice(0, 4))] as const);
  const rough = (y: number) => covers.some(([a, b]) => a <= y && y <= b);
  const gaps: Gap[] = [];
  for (const y of data.years) {
    if (y.items) continue;
    const r = rough(y.year), last = gaps.at(-1);
    if (last && last.b === y.year - 1 && last.rough === r) last.b = y.year;
    else gaps.push({ a: y.year, b: y.year, rough: r, todo: false, covered: false });
  }
  for (const g of gaps) {
    g.todo = (data.gap_todos ?? []).some((t) => t.from <= g.b && g.a <= t.to);
    g.covered = (data.gap_todos ?? []).some((t) => t.from <= g.a && g.b <= t.to);
  }
  return gaps;
}

export function River({ reloadKey, year, onYear, onDate, onItem, onUnlock, onInterview }: {
  reloadKey: string; year?: number;
  onYear(y: number): void; onDate(d: string): void; onItem(i: ExploreItem): void; onUnlock(): void;
  onInterview(from: number, to: number): void;
}) {
  const [data, setData] = useState<RiverResponse | null>(null);
  const [error, setError] = useState("");
  const [hidden, setHidden] = useState(() => new Set<ExploreStream>());
  /** Bumped after a gap to-do is added, so its gap shows it. */
  const [bump, setBump] = useState(0);
  const [status, setStatus] = useState<Record<string, GapStatus>>({});
  useEffect(() => {
    let live = true;
    api.explore.river().then((d) => live && (setData(d), setError("")), (e) => live && setError(e.message));
    return () => { live = false; };
  }, [reloadKey, bump]);

  const gaps = useMemo(() => (data ? gapsOf(data) : []), [data]);
  const addGap = (g: Gap) => {
    const k = gapKey(g);
    setStatus((s) => ({ ...s, [k]: { s: "sending" } }));
    api.work.addTodo({ title: `Write about ${range(g.a, g.b)}`, todo_type: "gap", gap_from: String(g.a), gap_to: String(g.b), tags: [] }).then(
      (t) => { setStatus((s) => ({ ...s, [k]: { s: t.added ? "added" : "dup", title: t.title } })); setBump((n) => n + 1); },
      (e) => setStatus((s) => ({ ...s, [k]: { s: "error", msg: e.message } })),
    );
  };
  const gapActions = { status, addGap, onInterview };

  const present = useMemo(() => EXPLORE_STREAMS.filter((s) => data?.years.some((y) => y.counts[s])), [data]);
  const toggle = (s: ExploreStream) => setHidden((h) => {
    const next = new Set(h);
    if (next.has(s)) next.delete(s);
    else if (present.filter((p) => !next.has(p)).length > 1) next.add(s); // keep one stream showing
    return next;
  });

  if (error) return <p className="error ex-pad">{error}</p>;
  if (!data) return <div className="ex-pad"><div className="skel" /></div>;
  const shownYear = year ?? data.years.at(-1)?.year;
  return (
    <div className="river">
      <LensHead title="The river" over={data.years.length ? `${range(data.years[0].year, data.years.at(-1)!.year)} · ${data.years.reduce((n, y) => n + y.items, 0)} items` : undefined} />
      <div className="rv-filters">
        <div className="rv-types" role="group" aria-label="Show or hide streams">
          {present.map((s) => (
            <button key={s} type="button" className={`chip c-${s}`} aria-pressed={!hidden.has(s)} onClick={() => toggle(s)}>{STREAM_LABELS[s]}</button>
          ))}
        </div>
      </div>
      {data.hidden_private > 0 && (
        <div className="banner lock">◌ {data.hidden_private} private {data.hidden_private === 1 ? "entry isn't" : "entries aren't"} shown (locked). <button type="button" className="linkbtn" onClick={onUnlock}>Unlock</button> to include {data.hidden_private === 1 ? "it" : "them"}.</div>
      )}
      {data.years.length === 0
        ? <p className="muted ex-pad">Nothing dated yet. Entries show up here as you journal.</p>
        : <>
            <Stream data={data} hidden={hidden} year={shownYear} onYear={onYear} onItem={onItem} gaps={gaps} reloadKey={reloadKey} actions={gapActions} />
            {shownYear !== undefined && <YearDetail key={shownYear} year={shownYear} first={data.years[0].year} last={data.years.at(-1)!.year}
              hidden={hidden} reloadKey={reloadKey} onYear={onYear} onDate={onDate} onItem={onItem} />}
            <details className="rv-data">
              <summary>Show the river as a table</summary>
              <div className="scroll-x">
                <table className="rv-table">
                  <thead><tr><th>Year</th>{present.map((s) => <th key={s}>{STREAM_LABELS[s]}</th>)}<th>Items</th></tr></thead>
                  <tbody>
                    {[...data.years].reverse().map((y) => (
                      <tr key={y.year}><td className="mono"><button type="button" className="linkbtn" onClick={() => onYear(y.year)}>{y.year}</button></td>
                        {present.map((s) => <td key={s}>{y.counts[s] ?? 0}</td>)}<td><b>{y.items || "gap"}</b></td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="fine">Each item counts once for every kind of topic it involves, so a family trip to the lodge adds to both people and places.</p>
              {(data.milestones ?? []).length > 0 && <>
                <h4 className="rv-data-h">Milestones</h4>
                <div className="scroll-x">
                  <table className="rv-table left">
                    <thead><tr><th>Date</th><th>What</th><th>Who</th><th>Title</th></tr></thead>
                    <tbody>
                      {[...data.milestones].reverse().map((m) => (
                        <tr key={m.id}>
                          <td className="mono">{whenText(m)}</td><td>{MILESTONE_WORDS[m.what] ?? m.what}</td><td>{m.who ?? ""}</td>
                          <td><button type="button" className={`linkbtn${m.private ? " priv" : ""}`} onClick={() => onItem(m)}><VaultDot id={m.vault} />{m.title}</button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>}
              {gaps.length > 0 && <>
                <h4 className="rv-data-h">Gaps</h4>
                <ul className="rv-gaplist">
                  {[...gaps].reverse().map((g) => (
                    <li key={gapKey(g)}>
                      <span><span className="mono">{range(g.a, g.b)}</span> · {g.rough ? "Rough" : "Gap"}{g.todo ? " · to-do open" : ""}</span>
                      <GapAdd g={g} status={status[gapKey(g)]} onAdd={() => addGap(g)} />
                      <button type="button" className="btn-ghost" onClick={() => onInterview(g.a, g.b)}>Interview me</button>
                    </li>
                  ))}
                </ul>
              </>}
              {(data.spans ?? []).length > 0 && <>
                <h4 className="rv-data-h">Rough dates</h4>
                <div className="scroll-x">
                  <table className="rv-table left">
                    <thead><tr><th>Title</th><th>Range</th><th>Stream</th></tr></thead>
                    <tbody>
                      {data.spans.map((s) => (
                        <tr key={s.id}>
                          <td><button type="button" className={`linkbtn${s.private ? " priv" : ""}`} onClick={() => onItem(s)}><VaultDot id={s.vault} />{s.title}</button></td>
                          <td className="mono">{whenText(s)}</td><td>{s.streams.map((x) => STREAM_LABELS[x]).join(", ")}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>}
            </details>
          </>}
    </div>
  );
}

/** "Add a gap to-do", and where it got to (in the gap menu and the table). */
function GapAdd({ g, status, onAdd, menu }: { g: Gap; status?: GapStatus; onAdd(): void; menu?: boolean }) {
  if (status?.s === "sending") return <button type="button" className="btn-ghost" disabled>Adding…</button>;
  if (status?.s === "added") return <span className="rv-gapdone" role="status">✓ Added to your to-dos: {status.title}</span>;
  if (status?.s === "dup") return <span className="rv-gapdone" role="status">✓ Already on your to-do list</span>;
  if (status?.s === "error") return <span className="rv-gaperr"><span className="error" role="alert">Couldn't add it: {status.msg}</span> <button type="button" className="btn-ghost" onClick={onAdd}>Try again</button></span>;
  if (g.covered) return <>
    <button type="button" className="btn-ghost" disabled>On your to-do list</button>
    {menu && <p className="fine">A gap to-do is open for these years.</p>}
  </>;
  return <button type="button" className="btn-ghost" onClick={onAdd}>Add a gap to-do</button>;
}

const BAR_LANE = 7, BAR_GAP = 3, PIN_STEM = 6, PIN_LANE = 15;

/** The streamgraph itself, sized to its container, with rough-date bars and milestone pins under it. */
function Stream({ data, hidden, year, onYear, onItem, gaps, reloadKey, actions }: {
  data: RiverResponse; hidden: Set<ExploreStream>; year?: number; onYear(y: number): void; onItem(i: ExploreItem): void;
  gaps: Gap[]; reloadKey: string;
  actions: { status: Record<string, GapStatus>; addGap(g: Gap): void; onInterview(from: number, to: number): void };
}) {
  const [box, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  /** The stretch of years in view, when zoomed in; null shows them all. */
  const [win, setWin] = useState<[number, number] | null>(null);
  /** The gap whose menu is open (`a-b`). */
  const [menuKey, setMenuKey] = useState<string | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const W = Math.max(280, width), narrow = W < 560;
  const BASE = narrow ? 210 : 270, M = { l: 12, r: 12, t: 26, b: 28 };
  const axisY = BASE - M.b, CY = (M.t + axisY) / 2, HALF = (axisY - M.t) / 2 - 4;
  const Y0 = data.years[0].year, Y1 = data.years.at(-1)!.year;
  const [lo, hi] = win ?? [Y0, Y1 + 1];
  const PW = W - M.l - M.r;
  const x = (t: number) => M.l + ((t - lo) / (hi - lo)) * PW;
  const yearAt = (px: number) => Math.max(Y0, Math.min(Y1, Math.floor(lo + ((px - M.l) / PW) * (hi - lo))));

  // The bands under the axis: rough-date bars, then milestone pins (each only when it has something).
  const barLanes = narrow ? 2 : 3, pinLanes = narrow ? 1 : 2;
  const spans = (data.spans ?? []).filter((s) => shown(s, hidden));
  const pins = (data.milestones ?? []).filter((m) => shown(m, hidden) && tOf(m.end, true) > Y0 && tOf(m.start) < Y1 + 1);
  const barTop = axisY + 26;
  const barH = spans.length ? barLanes * BAR_LANE + (barLanes - 1) * BAR_GAP + 8 : 0;
  const pinTop = barTop + barH;
  const pinH = pins.length ? PIN_STEM + 4 + pinLanes * PIN_LANE + 4 : 0;
  const H = Math.max(BASE, pinTop + pinH);

  /** Bars in view, narrowest first, each in the first lane with room; the rest are counted. */
  const bars = (() => {
    const taken: [number, number][][] = [];
    const out: { s: RiverSpan; x0: number; x1: number; lane: number }[] = [];
    let more = 0;
    const inView = spans.filter((s) => tOf(s.end, true) > lo && tOf(s.start) < hi)
      .sort((a, b) => (tOf(a.end, true) - tOf(a.start)) - (tOf(b.end, true) - tOf(b.start)) || a.start.localeCompare(b.start));
    for (const s of inView) {
      const x0 = x(tOf(s.start)), x1 = Math.max(x0 + 3, x(tOf(s.end, true)));
      const a = Math.max(x0, M.l) - 2, b = Math.min(x1, W - M.r) + 2;
      let lane = -1;
      for (let l = 0; l < barLanes; l++) if (!(taken[l] ?? []).some(([p, q]) => p < b && a < q)) { lane = l; break; }
      if (lane < 0) { more++; continue; }
      (taken[lane] ??= []).push([a, b]);
      out.push({ s, x0, x1, lane });
    }
    return { out, more };
  })();

  /** Pins in view; labels by rank, then date, each in the first lane where it fits. */
  const placedPins = (() => {
    const rank = (m: RiverMilestone) => (["birth", "death", "marriage"].includes(m.what) ? 0 : ["move", "job"].includes(m.what) ? 1 : 2);
    const taken: [number, number][][] = [];
    const out: { m: RiverMilestone; px: number; lane: number; label: string; lx: number }[] = [];
    const inView = pins.map((m) => ({ m, t: m.fuzzy ? (tOf(m.start) + tOf(m.end, true)) / 2 : tOf(m.start) }))
      .filter(({ t }) => t >= lo && t <= hi)
      .sort((a, b) => rank(a.m) - rank(b.m) || a.m.start.localeCompare(b.m.start));
    for (const { m, t } of inView) {
      const px = x(t);
      const label = trim(m.title);
      const tw = label.length * 6;
      const lx = Math.max(M.l, Math.min(W - M.r - tw, px - tw / 2));
      const a = Math.min(lx, px) - 4, b = Math.max(lx + tw, px) + 4;
      let lane = -1;
      for (let l = 0; l < pinLanes; l++) if (!(taken[l] ?? []).some(([p, q]) => p < b && a < q)) { lane = l; break; }
      if (lane >= 0) (taken[lane] ??= []).push([a, b]);
      out.push({ m, px, lane, label: lane >= 0 ? label : "", lx });
    }
    // Unlabeled ones first, so labels draw on top.
    return out.sort((p, q) => Number(!!p.label) - Number(!!q.label) || p.px - q.px);
  })();

  const menuGap = menuKey ? gaps.find((g) => gapKey(g) === menuKey) : undefined;
  const closeMenu = (refocus = true) => { setMenuKey(null); if (refocus) svgRef.current?.focus(); };
  // The data reloads on lock or unlock: the menu closes.
  useEffect(() => { setMenuKey(null); }, [reloadKey]);
  // Open: focus its first button; a click outside closes it.
  useEffect(() => {
    if (!menuKey) return;
    menuRef.current?.querySelector<HTMLButtonElement>("button:not(.rv-gapx):not(:disabled)")?.focus();
    const away = (e: PointerEvent) => {
      if (!menuRef.current || menuRef.current.contains(e.target as Node)) return;
      setMenuKey(null);
      // Back to the chart, unless the click is on something that takes focus itself (the chart does:
      // a click on another gap opens its menu, which takes focus).
      const t = e.target as Element;
      if (!svgRef.current?.contains(t) && !t.closest?.("button, a, input, select, textarea, [tabindex]")) setTimeout(() => svgRef.current?.focus()); // after the click's own focus change
    };
    // Escape closes it even when focus has left it (the button it was on turned into a result).
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); setMenuKey(null); svgRef.current?.focus(); } };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", esc); };
  }, [menuKey]);

  /** Show the stretch `to` picks from the one in view, kept within the river and at least a few
   *  years wide; all of it is null. (A function, so a burst of wheel events in one frame adds up.) */
  const show = (to: (lo: number, hi: number) => [number, number]) => setWin((w) => {
    const [a, b] = to(...(w ?? [Y0, Y1 + 1]));
    const full = Y1 + 1 - Y0, span = Math.max(Math.min(3, full), Math.min(full, b - a));
    if (span >= full) return null;
    const start = Math.max(Y0, Math.min(Y1 + 1 - span, a));
    return [start, start + span];
  });
  // The scroll wheel zooms where it points; a sideways or Shift + scroll pans.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? W : 1;
      const dx = e.deltaX * unit, dy = e.deltaY * unit;
      if (e.shiftKey || Math.abs(dx) > Math.abs(dy)) {
        const px = e.shiftKey && !dx ? dy : dx;
        show((lo, hi) => { const dt = (px / PW) * (hi - lo); return [lo + dt, hi + dt]; });
      } else {
        const p = (localPoint(e, el).x - M.l) / PW; // layout pixels, also when the app is zoomed (#142)
        const f = Math.exp(dy * (e.ctrlKey || e.metaKey ? 0.004 : 0.0025));
        show((lo, hi) => { const t = lo + p * (hi - lo); return [t - (t - lo) * f, t + (hi - t) * f]; });
      }
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  });

  const { layers, yOf, max } = useMemo(() => {
    type Row = { t: number } & Record<ExploreStream, number>;
    const row = (t: number, c: StreamCounts = {}) => {
      const r = { t } as Row;
      for (const s of EXPLORE_STREAMS) r[s] = hidden.has(s) ? 0 : c[s] ?? 0;
      return r;
    };
    // Pinched at both ends, one point per year in between.
    const rows = [row(Y0), ...data.years.map((y) => row(y.year + 0.5, y.counts)), row(Y1 + 1)];
    const layers = stack<Row, ExploreStream>().keys(EXPLORE_STREAMS).offset(stackOffsetSilhouette).order(stackOrderNone)(rows);
    const max = Math.max(1, ...data.years.map((y) => sum(y.counts, hidden)));
    const yOf = (v: number) => CY - (v / max) * 2 * HALF;
    return { layers, yOf, max };
  }, [data, hidden, Y0, Y1, CY, HALF]);

  const path = area<any>().x((d) => x(d.data.t)).y0((d) => yOf(d[0])).y1((d) => yOf(d[1])).curve(curveMonotoneX);
  const step = Math.max(1, Math.ceil((hi - lo) / Math.floor((W - 24) / 48)));
  const ticks = data.years.filter((y) => (y.year - Y0) % step === 0 && y.year + 0.5 >= lo && y.year + 0.5 <= hi).map((y) => y.year);
  // Direct labels where a stream is widest (when there's room).
  const labels = layers.flatMap((l) => {
    if (hidden.has(l.key)) return [];
    let best: { t: number; mid: number; th: number } | null = null;
    for (const d of l.slice(1, -1)) {
      if (d.data.t < lo + 0.5 || d.data.t > hi - 0.5) continue;
      const th = yOf(d[0]) - yOf(d[1]);
      if (!best || th > best.th) best = { t: d.data.t, mid: (yOf(d[0]) + yOf(d[1])) / 2, th };
    }
    return best && best.th >= 15 ? [{ key: l.key, ...best }] : [];
  });
  const now = new Date();
  const nowT = now.getFullYear() + (now.getMonth() * 30.4 + now.getDate()) / 365;
  const tipYear = hover ?? null;
  const tipRow = tipYear !== null ? data.years.find((y) => y.year === tipYear) : undefined;

  function key(e: ReactKeyboardEvent) {
    if (e.key === "Home") { e.preventDefault(); setWin(null); return; }
    if (e.key === "Escape" && menuKey) { e.preventDefault(); closeMenu(); return; }
    if (e.key === "Enter") {
      const g = year !== undefined ? gaps.find((g) => g.a <= year && year <= g.b) : undefined;
      if (g) { e.preventDefault(); setMenuKey(gapKey(g)); }
      return;
    }
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const base = year ?? Y1;
    const next = Math.max(Y0, Math.min(Y1, base + (e.key === "ArrowLeft" ? -1 : 1)));
    onYear(next);
    if (win && (next < lo || next + 1 > hi)) show((lo, hi) => (next < lo ? [next, next + hi - lo] : [next + 1 - (hi - lo), next + 1])); // keep it in view
  }

  return (
    <div className="rv-plot" ref={box}>
      <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img" tabIndex={0} onKeyDown={key}
        aria-label={`The river, ${Y0} to ${Y1}${win ? `, zoomed to ${Math.ceil(lo)}–${Math.floor(hi) - 1}` : ""}. Scroll to zoom, Home shows every year, arrow keys move between years, Enter on an empty year offers a gap to-do or an interview; the table below has the same numbers, milestones, gaps and rough dates.`}
        onPointerMove={(e) => { const r = e.currentTarget.getBoundingClientRect(); setHover(yearAt(((e.clientX - r.left) / r.width) * W)); }}
        onPointerLeave={() => setHover(null)}
        onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); onYear(yearAt(((e.clientX - r.left) / r.width) * W)); }}>
        <defs>
          <pattern id="rv-hatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="7" className="rv-hatch-line" />
          </pattern>
          <clipPath id="rv-clip"><rect x={M.l} y={0} width={PW} height={H} /></clipPath>
          <filter id="rv-blur" x="-20%" y="-200%" width="140%" height="500%"><feGaussianBlur stdDeviation="2" /></filter>
        </defs>
        <g clipPath="url(#rv-clip)">
        {year !== undefined && year >= Y0 && year <= Y1 && <rect className="rv-sel" x={x(year)} width={x(year + 1) - x(year)} y={M.t - 8} height={axisY - M.t + 8} rx={4} />}
        <g className="rv-gaps">
          {gaps.map((g) => {
            const w = x(g.b + 1) - x(g.a);
            const text = `${g.rough ? "ROUGH" : "GAP"} · ${range(g.a, g.b)}${g.todo && w > 90 ? " · TO-DO" : ""}`;
            return (
              <g key={gapKey(g)} className={`rv-gap${g.rough ? " rough" : ""}${g.todo ? " todo" : ""}`}
                onClick={(e) => {
                  e.stopPropagation();
                  const r = svgRef.current!.getBoundingClientRect();
                  onYear(yearAt(((e.clientX - r.left) / r.width) * W));
                  setMenuKey(gapKey(g));
                }}>
                <rect x={x(g.a) + 2} width={Math.max(0, w - 4)} y={CY - HALF * 0.6} height={HALF * 1.2} rx={8} />
                {w > 54 && <text x={(x(g.a) + x(g.b + 1)) / 2} y={CY - HALF * 0.6 - 6} textAnchor="middle">{text}</text>}
              </g>
            );
          })}
        </g>
        <g>{layers.map((l) => <path key={l.key} className="rv-layer" d={path(l) ?? ""} style={{ fill: color(l.key) }} />)}</g>
        <g className="rv-labels">{labels.map((l) => <text key={l.key} x={x(l.t)} y={l.mid + 4} textAnchor="middle">{STREAM_LABELS[l.key].toUpperCase()}</text>)}</g>
        {barH > 0 && (
          <g className="rv-bars">
            {bars.out.map(({ s, x0, x1, lane }) => {
              const y = barTop + lane * (BAR_LANE + BAR_GAP);
              return (
                <g key={s.id} className={`rv-bar${s.private ? " priv" : ""}`} onClick={(e) => { e.stopPropagation(); onItem(s); }}>
                  <title>{`${s.title} · ${whenText(s)}`}</title>
                  <rect x={x0} width={x1 - x0} y={y} height={BAR_LANE} rx={3} filter="url(#rv-blur)" style={{ fill: s.private ? undefined : color(s.streams[0]) }} />
                  <rect className="hit" x={x0} width={x1 - x0} y={y - 1} height={BAR_LANE + 2} />
                  {x0 < M.l && <text className="rv-clipped" x={M.l + 1} y={y + BAR_LANE - 0.5}>‹</text>}
                  {x1 > W - M.r && <text className="rv-clipped" x={W - M.r - 1} y={y + BAR_LANE - 0.5} textAnchor="end">›</text>}
                </g>
              );
            })}
          </g>
        )}
        {pinH > 0 && (
          <g className="rv-pins">
            {placedPins.map(({ m, px, lane, label, lx }) => {
              const dot = pinTop + PIN_STEM;
              const who = m.who ? ` · ${m.who}` : "";
              return (
                <g key={m.id} className={`rv-pin ${LIFE.has(m.what) ? "life" : "move"}${m.fuzzy ? " hollow" : ""}${m.private ? " priv" : ""}`}
                  onClick={(e) => { e.stopPropagation(); onItem(m); }}>
                  <title>{`${m.title}${who} · ${whenText(m)}`}</title>
                  <line x1={px} x2={px} y1={pinTop} y2={dot} />
                  <circle cx={px} cy={dot} r={3.5} />
                  <circle className="hit" cx={px} cy={dot} r={8} />
                  {label && <text x={lx} y={dot + 4 + (lane + 1) * PIN_LANE - 3}>{label}</text>}
                </g>
              );
            })}
          </g>
        )}
        </g>
        <g className="rv-axis">
          <line x1={M.l} x2={W - M.r} y1={axisY} y2={axisY} />
          {ticks.map((t) => (
            <g key={t}>
              <line x1={x(t + 0.5)} x2={x(t + 0.5)} y1={axisY} y2={axisY + 4} />
              <text x={x(t + 0.5)} y={axisY + 17} textAnchor="middle" className={t === year ? "on" : ""}>{t}</text>
            </g>
          ))}
        </g>
        {nowT >= lo && nowT <= hi && (
          <g className="rv-now"><line x1={x(nowT)} x2={x(nowT)} y1={M.t - 4} y2={axisY} /><text x={x(nowT) - 4} y={M.t - 9} textAnchor="end">NOW</text></g>
        )}
        {tipYear !== null && tipYear + 0.5 >= lo && tipYear + 0.5 <= hi && <line className="rv-cross" x1={x(tipYear + 0.5)} x2={x(tipYear + 0.5)} y1={M.t - 8} y2={axisY} />}
      </svg>
      {tipYear !== null && tipRow && (
        <div className="rv-tip" style={{ left: Math.min(W - 180, Math.max(0, x(tipYear + 0.5) + 14 > W - 190 ? x(tipYear + 0.5) - 190 : x(tipYear + 0.5) + 14)) }}>
          <span className="y">{tipYear}</span>
          {tipRow.items === 0
            ? <span className="muted">Nothing recorded.</span>
            : <>
                {EXPLORE_STREAMS.filter((s) => !hidden.has(s) && tipRow.counts[s]).map((s) => (
                  <span key={s} className="r" style={{ "--c": color(s) } as CSSProperties}><i />{STREAM_LABELS[s]}<b>{tipRow.counts[s]}</b></span>
                ))}
                <span className="r total">Items<b>{tipRow.items}</b></span>
              </>}
        </div>
      )}
      {win && <button type="button" className="linkbtn fine rv-all" onClick={() => setWin(null)} title="Show every year (Home)">Show all years</button>}
      {menuGap && (() => {
        const g = menuGap;
        const heading = `${g.rough ? "Only rough dates" : "Nothing recorded"} · ${range(g.a, g.b)}`;
        const MW = Math.min(280, W);
        const left = Math.max(0, Math.min(W - MW, (x(g.a) + x(g.b + 1)) / 2 - MW / 2));
        return (
          <div ref={menuRef} className="rv-gapmenu" role="dialog" aria-label={heading} style={{ left, width: MW }}
            onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); closeMenu(); } }}>
            <div className="rv-gapmenu-head"><b>{heading}</b><button type="button" className="iconbtn rv-gapx" aria-label="Close" onClick={() => closeMenu()}>✕</button></div>
            {g.rough && <p className="fine">Something dated "the {String(g.a).slice(0, 3)}0s" or "about …" may fall here.</p>}
            <GapAdd g={g} status={actions.status[gapKey(g)]} onAdd={() => actions.addGap(g)} menu />
            <button type="button" className="btn-ghost" onClick={() => { closeMenu(false); actions.onInterview(g.a, g.b); }}>
              {g.a === g.b ? "Interview me about this year" : "Interview me about these years"}
            </button>
            {data.hidden_private > 0 && <p className="fine">Private entries are hidden while locked; they may fill some of these years.</p>}
          </div>
        );
      })()}
      {bars.more > 0 && <p className="fine rv-more">+{bars.more} more rough date{bars.more === 1 ? "" : "s"} in the table</p>}
      <span className="sr-only">Largest year: {max} topic mentions.</span>
    </div>
  );
}

/** A year by month: what's in each month, with a few titles. */
function YearDetail({ year, first, last, hidden, reloadKey, onYear, onDate, onItem }: {
  year: number; first: number; last: number; hidden: Set<ExploreStream>; reloadKey: string;
  onYear(y: number): void; onDate(d: string): void; onItem(i: ExploreItem): void;
}) {
  const [data, setData] = useState<RiverYearResponse | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    api.explore.year(year).then((d) => live && setData(d), (e) => live && setError(e.message));
    return () => { live = false; };
  }, [year, reloadKey]);

  const shown = (i: ExploreItem) => i.streams.some((s) => !hidden.has(s));
  const byMonth = useMemo(() => {
    const out: ExploreItem[][] = Array.from({ length: 13 }, () => []);
    for (const i of data?.items ?? []) {
      if (!shown(i)) continue;
      const m = i.fuzzy || i.date.length < 7 ? 12 : Number(i.date.slice(5, 7)) - 1;
      out[m].push(i);
    }
    return out;
  }, [data, hidden]);
  const now = new Date();
  const total = data ? data.months.reduce((n, m) => n + m.items, 0) + data.undated.items : 0;
  const busiest = data ? EXPLORE_STREAMS.filter((s) => !hidden.has(s))
    .map((s) => [s, data.months.reduce((n, m) => n + (m.counts[s] ?? 0), data.undated.counts[s] ?? 0)] as const)
    .sort((a, b) => b[1] - a[1])[0] : undefined;

  const card = (label: string, list: ExploreItem[], count: number, opts: { date?: string; future?: boolean } = {}) => (
    <div key={label} className={`month${opts.future ? " future" : ""}${count ? "" : " blank"}`}>
      <button type="button" className="mn" disabled={!opts.date} onClick={() => opts.date && onDate(opts.date)} title={opts.date ? `What happened in ${opts.date}` : undefined}>
        <span>{label}</span><span>{count || ""}</span>
      </button>
      {list.slice(0, 3).map((i) => (
        <button key={i.id} type="button" className={`named${i.private ? " priv" : ""}`} style={{ "--c": color(i.streams[0]) } as CSSProperties} onClick={() => onItem(i)}>
          <VaultDot id={i.vault} />{i.kind === "event" ? "◆ " : ""}{i.title}
        </button>
      ))}
      {list.length > 3 && <div className="dots" aria-hidden="true">
        {list.slice(3, 23).map((i) => <span key={i.id} className={`d${i.private ? " priv" : ""}`} style={{ "--c": color(i.streams[0]) } as CSSProperties} />)}
        {list.length > 23 && <span className="mono fine">+{list.length - 23}</span>}
      </div>}
      {opts.future && !count && <span className="fine">ahead</span>}
    </div>
  );

  return (
    <section className="rv-detail" aria-label={`${year} by month`}>
      <div className="rv-detail-head">
        <button type="button" className="iconbtn" disabled={year <= first} onClick={() => onYear(year - 1)} aria-label="Previous year">‹</button>
        <h3>{year}</h3>
        <button type="button" className="iconbtn" disabled={year >= last} onClick={() => onYear(year + 1)} aria-label="Next year">›</button>
        <span className="muted">
          {error || (!data ? "Loading…" : total === 0 ? "Nothing recorded this year." : `${total} item${total === 1 ? "" : "s"}${busiest?.[1] ? ` · busiest stream: ${STREAM_LABELS[busiest[0]].toLowerCase()}` : ""}`)}
        </span>
      </div>
      {data && (
        <div className="months">
          {MONTHS.map((m, i) => card(m, byMonth[i], data.months[i].items, {
            date: `${year}-${String(i + 1).padStart(2, "0")}`,
            future: year > now.getFullYear() || (year === now.getFullYear() && i > now.getMonth()),
          }))}
          {data.undated.items > 0 && card(`Sometime in ${year}`, byMonth[12], data.undated.items, { date: String(year) })}
        </div>
      )}
      {data && data.total > data.items.length && <p className="fine">Showing {data.items.length} of {data.total}. Open a month for all of it.</p>}
    </section>
  );
}
