// The timeline river: a streamgraph of everything in the vault by year (entries and dated
// events), split into streams by the kind of topic involved. Empty years pinch it shut, so
// gaps show. Clicking a year opens its months; clicking a month lists what happened then. The
// scroll wheel zooms into a stretch of years where it points; a sideways or Shift + scroll pans.
import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { area, curveMonotoneX, stack, stackOffsetSilhouette, stackOrderNone } from "d3-shape";
import { api, EXPLORE_STREAMS, type ExploreItem, type ExploreStream, type RiverResponse, type RiverYearResponse, type StreamCounts } from "./api.ts";
import { VaultDot } from "./Vaults.tsx";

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

export function River({ reloadKey, year, onYear, onDate, onItem, onUnlock }: {
  reloadKey: string; year?: number;
  onYear(y: number): void; onDate(d: string): void; onItem(i: ExploreItem): void; onUnlock(): void;
}) {
  const [data, setData] = useState<RiverResponse | null>(null);
  const [error, setError] = useState("");
  const [hidden, setHidden] = useState(() => new Set<ExploreStream>());
  useEffect(() => {
    let live = true;
    api.explore.river().then((d) => live && (setData(d), setError("")), (e) => live && setError(e.message));
    return () => { live = false; };
  }, [reloadKey]);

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
      <div className="rv-filters">
        <div className="rv-types" role="group" aria-label="Show or hide streams">
          {present.map((s) => (
            <button key={s} type="button" className={`chip c-${s}`} aria-pressed={!hidden.has(s)} onClick={() => toggle(s)}>{STREAM_LABELS[s]}</button>
          ))}
        </div>
        <span className="fine mono">
          {data.years.reduce((n, y) => n + y.items, 0)} items{data.years.length ? ` · ${data.years[0].year}–${data.years.at(-1)!.year}` : ""}
        </span>
      </div>
      {data.hidden_private > 0 && (
        <div className="banner lock">◌ {data.hidden_private} private {data.hidden_private === 1 ? "entry isn't" : "entries aren't"} shown (locked). <button type="button" className="linkbtn" onClick={onUnlock}>Unlock</button> to include {data.hidden_private === 1 ? "it" : "them"}.</div>
      )}
      {data.years.length === 0
        ? <p className="muted ex-pad">Nothing dated yet. Entries show up here as you journal.</p>
        : <>
            <Stream data={data} hidden={hidden} year={shownYear} onYear={onYear} />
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
            </details>
          </>}
    </div>
  );
}

/** The streamgraph itself, sized to its container. */
function Stream({ data, hidden, year, onYear }: { data: RiverResponse; hidden: Set<ExploreStream>; year?: number; onYear(y: number): void }) {
  const [box, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  /** The stretch of years in view, when zoomed in; null shows them all. */
  const [win, setWin] = useState<[number, number] | null>(null);
  const W = Math.max(280, width), narrow = W < 560;
  const H = narrow ? 210 : 270, M = { l: 12, r: 12, t: 26, b: 28 };
  const axisY = H - M.b, CY = (M.t + axisY) / 2, HALF = (axisY - M.t) / 2 - 4;
  const Y0 = data.years[0].year, Y1 = data.years.at(-1)!.year;
  const [lo, hi] = win ?? [Y0, Y1 + 1];
  const PW = W - M.l - M.r;
  const x = (t: number) => M.l + ((t - lo) / (hi - lo)) * PW;
  const yearAt = (px: number) => Math.max(Y0, Math.min(Y1, Math.floor(lo + ((px - M.l) / PW) * (hi - lo))));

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
        const p = (e.clientX - el.getBoundingClientRect().left - M.l) / PW;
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
  // Runs of empty years: gaps worth a look.
  const gaps: [number, number][] = [];
  for (const y of data.years) {
    if (y.items) continue;
    const last = gaps.at(-1);
    if (last && last[1] === y.year - 1) last[1] = y.year;
    else gaps.push([y.year, y.year]);
  }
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
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const base = year ?? Y1;
    const next = Math.max(Y0, Math.min(Y1, base + (e.key === "ArrowLeft" ? -1 : 1)));
    onYear(next);
    if (win && (next < lo || next + 1 > hi)) show((lo, hi) => (next < lo ? [next, next + hi - lo] : [next + 1 - (hi - lo), next + 1])); // keep it in view
  }

  return (
    <div className="rv-plot" ref={box}>
      <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img" tabIndex={0} onKeyDown={key}
        aria-label={`The river, ${Y0} to ${Y1}${win ? `, zoomed to ${Math.ceil(lo)}–${Math.floor(hi) - 1}` : ""}. Scroll to zoom, Home shows every year, arrow keys move between years; the table below has the same numbers.`}
        onPointerMove={(e) => { const r = e.currentTarget.getBoundingClientRect(); setHover(yearAt(((e.clientX - r.left) / r.width) * W)); }}
        onPointerLeave={() => setHover(null)}
        onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); onYear(yearAt(((e.clientX - r.left) / r.width) * W)); }}>
        <defs>
          <pattern id="rv-hatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="7" className="rv-hatch-line" />
          </pattern>
          <clipPath id="rv-clip"><rect x={M.l} y={0} width={PW} height={H} /></clipPath>
        </defs>
        <g clipPath="url(#rv-clip)">
        {year !== undefined && year >= Y0 && year <= Y1 && <rect className="rv-sel" x={x(year)} width={x(year + 1) - x(year)} y={M.t - 8} height={axisY - M.t + 8} rx={4} />}
        <g className="rv-gap">
          {gaps.map(([a, b]) => (
            <g key={a}>
              <rect x={x(a) + 2} width={x(b + 1) - x(a) - 4} y={CY - HALF * 0.6} height={HALF * 1.2} rx={8} />
              {x(b + 1) - x(a) > 54 && <text x={(x(a) + x(b + 1)) / 2} y={CY - HALF * 0.6 - 6} textAnchor="middle">{a === b ? `GAP · ${a}` : `GAP · ${a}–${b}`}</text>}
            </g>
          ))}
        </g>
        <g>{layers.map((l) => <path key={l.key} className="rv-layer" d={path(l) ?? ""} style={{ fill: color(l.key) }} />)}</g>
        <g className="rv-labels">{labels.map((l) => <text key={l.key} x={x(l.t)} y={l.mid + 4} textAnchor="middle">{STREAM_LABELS[l.key].toUpperCase()}</text>)}</g>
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
