// People over time: who's in the journal, and when. Three ways to look at it:
// - Threads: a lane per person on a time axis, thicker when they're in more entries, grouped by
//   what they are to you (family, friends, work, others). A stitch joins the lanes of people in
//   the same entry.
// - Drift: the constellation in a window of time. You're at the center, and each person sits
//   nearer the more entries they're in during the window; a tail shows where they were before.
//   Drag the window across the years or press play.
// - Trace: everyone you were with in person in the days before a date, for telling them about an
//   illness. Calls and messages are left out unless you ask for them.
import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { LensHead } from "./LensHead.tsx";
import { api, PEOPLE_CIRCLES, type PeopleCircle, type PeopleEntry, type PeoplePerson, type PeopleResponse } from "./api.ts";
import { useWidth } from "./River.tsx";
import { DRIFT_SPANS, TRACE_DAYS, type PeopleMode } from "./router.ts";

const CIRCLE_NAMES: Record<PeopleCircle, string> = { family: "Family", friends: "Friends", work: "Work", other: "Others" };
const MODES: { mode: PeopleMode; label: string; title: string; hint: string }[] = [
  { mode: "threads", label: "Threads", title: "Who was there", hint: "Who was there, and when" },
  { mode: "drift", label: "Drift", title: "Who was close", hint: "Who was close, and how that changed" },
  { mode: "trace", label: "Trace", title: "Who you were with", hint: "Who you were with before a day" },
];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAY_MS = 86_400_000;
const YEAR = 365.25;

/** Days since 1970 for a YYYY-MM-DD date, and back. */
const dn = (d: string) => { const [y, m = 1, dd = 1] = d.split("-").map(Number); return Date.UTC(y, m - 1, dd) / DAY_MS; };
const ds = (n: number) => new Date(Math.round(n) * DAY_MS).toISOString().slice(0, 10);
const yearStart = (y: number) => Date.UTC(y, 0, 1) / DAY_MS;
function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
const monthYear = (n: number) => { const d = new Date(n * DAY_MS); return `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
const monthDay = (n: number) => { const d = new Date(n * DAY_MS); return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`; };
const color = (c: PeopleCircle) => `var(--c-${c})`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Everything the three views share, worked out once per load. */
interface Model {
  data: PeopleResponse;
  person: Map<string, PeoplePerson>;
  /** Each person's entries, oldest first. */
  of: Map<string, PeopleEntry[]>;
  /** The first entry's day, and today (or the last entry, if that's later). */
  t0: number;
  t1: number;
}

function model(data: PeopleResponse): Model {
  const of = new Map<string, PeopleEntry[]>(data.people.map((p) => [p.slug, []]));
  for (const e of data.entries) for (const s of e.people) of.get(s)?.push(e);
  const now = dn(today());
  const first = data.entries.length ? dn(data.entries[0].date) : now - YEAR;
  const last = data.entries.length ? dn(data.entries[data.entries.length - 1].date) : now;
  return { data, person: new Map(data.people.map((p) => [p.slug, p])), of, t0: first, t1: Math.max(now, last) };
}

/** The busiest `n` people (and the selected one), grouped by circle, busiest first in each. */
function pick(people: PeoplePerson[], n: number, selected?: string): PeoplePerson[] {
  const top = [...people].sort((a, b) => b.entries - a.entries).slice(0, n);
  const sel = selected && !top.some((p) => p.slug === selected) ? people.find((p) => p.slug === selected) : undefined;
  if (sel) top.push(sel);
  return PEOPLE_CIRCLES.flatMap((c) => top.filter((p) => p.circle === c));
}

export function People({ reloadKey, mode, at, span, days, selected, onView, onSelect, onEntry, onUnlock }: {
  reloadKey: string;
  mode: PeopleMode;
  /** Drift: the window's last day. Trace: the day to look back from. */
  at?: string;
  span?: number;
  days?: number;
  selected?: string;
  onView(v: { mode?: PeopleMode; at?: string; span?: number; days?: number }, replace?: boolean): void;
  onSelect(slug: string): void;
  onEntry(id: string): void;
  onUnlock(): void;
}) {
  const [data, setData] = useState<PeopleResponse | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    setError("");
    api.explore.people().then((d) => live && setData(d), (e) => live && setError(e.message));
    return () => { live = false; };
  }, [reloadKey]);
  const m = useMemo(() => (data ? model(data) : null), [data]);

  const counts = useMemo(() => {
    const c: Partial<Record<PeopleCircle, number>> = {};
    for (const p of data?.people ?? []) c[p.circle] = (c[p.circle] ?? 0) + 1;
    return c;
  }, [data]);

  /** The header, over what the mode shows (each knows its own dates). */
  const head = (over?: string) => (
    <>
      <LensHead title={MODES.find((x) => x.mode === mode)!.title} over={over}>
        <div className="seg" role="group" aria-label="View">
          {MODES.map((x) => (
            <button key={x.mode} type="button" aria-pressed={mode === x.mode} title={x.hint} onClick={() => onView({ mode: x.mode })}>{x.label}</button>
          ))}
        </div>
      </LensHead>
      <div className="pp-legend" aria-label="Circles">
        {PEOPLE_CIRCLES.filter((c) => counts[c]).map((c) => (
          <span key={c} style={{ "--c": color(c) } as CSSProperties}><i />{CIRCLE_NAMES[c]} <b>{counts[c]}</b></span>
        ))}
      </div>
    </>
  );
  let body;
  if (error) body = <>{head()}<div className="banner err">Couldn't load people: {error}</div></>;
  else if (!m) body = <>{head()}<div className="skel" style={{ height: 320 }} /></>;
  else if (!m.data.people.length) body = <>{head()}<p className="ex-hint muted">No one is in your journal yet. Once entries name people, you'll see them here over time.</p></>;
  else if (mode === "threads") body = <Threads m={m} head={head} selected={selected} onSelect={onSelect} onEntry={onEntry} />;
  else if (mode === "trace") body = <Trace m={m} head={head} at={at} days={days ?? 14} selected={selected} onSelect={onSelect} onEntry={onEntry} onView={onView} />;
  else body = <Drift m={m} head={head} at={at} span={span ?? 2} selected={selected} onSelect={onSelect} onView={onView} />;

  return (
    <div className="people">
      {body}
      {data && data.hidden_private > 0 && (
        <div className="banner lock">◌ {plural(data.hidden_private, "private entry", "private entries")} aren't counted while locked. <button type="button" className="linkbtn" onClick={onUnlock}>Unlock</button></div>
      )}
      {data && data.omitted > 0 && <p className="fine">Showing the {data.people.length} people in the most entries; {data.omitted} more are in search (Ctrl K).</p>}
    </div>
  );
}

// ---------------------------------------------------------------- Threads

const LANE = 30, HEAD = 22, LABEL_W = 132, AXIS = 26;
const THREAD_ZOOMS = [1, 2, 4, 8, 16];

function Threads({ m, head, selected, onSelect, onEntry }: { m: Model; head(over: string): ReactNode; selected?: string; onSelect(slug: string): void; onEntry(id: string): void }) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const [zoom, setZoom] = useState(1);
  const [all, setAll] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const shown = useMemo(() => pick(m.data.people, all ? Infinity : 30, selected), [m, all, selected]);

  // Lanes, with a heading per circle.
  const lanes = useMemo(() => {
    const y = new Map<string, number>(), heads: { circle: PeopleCircle; y: number }[] = [];
    let at = AXIS;
    let prev: PeopleCircle | undefined;
    for (const p of shown) {
      if (p.circle !== prev) { heads.push({ circle: p.circle, y: at }); at += HEAD; prev = p.circle; }
      y.set(p.slug, at + LANE / 2);
      at += LANE;
    }
    return { y, heads, height: at + 8 };
  }, [shown]);

  const plotW = Math.max(320, (w - LABEL_W) * zoom);
  const pad = 14;
  const x = (n: number) => pad + ((n - m.t0) / Math.max(1, m.t1 - m.t0)) * (plotW - pad * 2);
  // Keep the most recent years in view after zooming.
  useEffect(() => { const el = scroller.current; if (el) el.scrollLeft = el.scrollWidth; }, [zoom, w]);

  const near = useMemo(() => {
    if (!selected) return null;
    const s = new Set([selected]);
    for (const e of m.of.get(selected) ?? []) for (const o of e.people) s.add(o);
    return s;
  }, [m, selected]);

  // Each lane's thickness: how many entries in each stretch of time.
  const bins = Math.max(12, Math.min(800, Math.round(plotW / 9)));
  const binDays = (m.t1 - m.t0) / bins || 1;
  const bands = useMemo(() => shown.map((p) => {
    const c = new Array(bins).fill(0);
    for (const e of m.of.get(p.slug) ?? []) c[Math.min(bins - 1, Math.max(0, Math.floor((dn(e.date) - m.t0) / binDays)))]++;
    const cy = lanes.y.get(p.slug)!, a = dn(p.first), b = dn(p.last);
    const top: string[] = [], bot: string[] = [];
    for (let i = 0; i < bins; i++) {
      const t = m.t0 + (i + 0.5) * binDays;
      const h = c[i] ? Math.min(LANE / 2 - 3, 1.6 + Math.sqrt(c[i]) * 2.4) : t >= a && t <= b ? 0.7 : 0;
      top.push(`${x(t).toFixed(1)},${(cy - h).toFixed(1)}`);
      bot.unshift(`${x(t).toFixed(1)},${(cy + h).toFixed(1)}`);
    }
    return { p, points: `${top.join(" ")} ${bot.join(" ")}` };
  }), [shown, m, bins, binDays, lanes, plotW]); // eslint-disable-line react-hooks/exhaustive-deps

  const stitches = useMemo(() => m.data.entries.flatMap((e) => {
    const ys = e.people.map((s) => lanes.y.get(s)).filter((v): v is number => v !== undefined);
    return ys.length > 1 ? [{ e, ys, lo: Math.min(...ys), hi: Math.max(...ys) }] : [];
  }), [m, lanes]);

  // Year lines, spaced at least 56px apart; months too when there's room.
  const pxYear = (plotW - pad * 2) / Math.max(1, (m.t1 - m.t0) / YEAR);
  const step = [1, 2, 5, 10, 20, 50].find((s) => s * pxYear >= 56) ?? 100;
  const y0 = new Date(m.t0 * DAY_MS).getUTCFullYear(), y1 = new Date(m.t1 * DAY_MS).getUTCFullYear();
  const ticks: { t: number; label?: string; faint?: boolean }[] = [];
  for (let y = y0; y <= y1 + 1; y++) {
    if (pxYear >= 260) for (let mo = 1; mo < 12; mo++) ticks.push({ t: Date.UTC(y, mo, 1) / DAY_MS, faint: true, label: pxYear >= 600 ? MONTHS[mo] : undefined });
    if (y % step === 0 || step === 1) ticks.push({ t: yearStart(y), label: String(y) });
  }
  const H = lanes.height;
  const now = dn(today());

  return (
    <div className="pp-threads">
      {head(`${monthYear(m.t0)} to ${monthYear(m.t1)}`)}
      <div className="pp-tools">
        <div className="seg" role="group" aria-label="Zoom">
          {THREAD_ZOOMS.map((z) => <button key={z} type="button" aria-pressed={zoom === z} onClick={() => setZoom(z)}>{z === 1 ? "All" : `${z}×`}</button>)}
        </div>
        {m.data.people.length > 30 && (
          <button type="button" className="linkbtn" onClick={() => setAll((a) => !a)}>{all ? "Show the busiest 30" : `Show all ${m.data.people.length}`}</button>
        )}
        <span className="fine">A stitch joins people in the same entry.</span>
      </div>
      <div className="pp-lanes" ref={ref}>
        <svg className="pp-names" width={LABEL_W} height={H} aria-hidden="true">
          {lanes.heads.map((h) => <text key={h.circle} className="pp-head" x={10} y={h.y + 15}>{CIRCLE_NAMES[h.circle].toUpperCase()}</text>)}
          {shown.map((p) => {
            const cy = lanes.y.get(p.slug)!;
            return (
              <g key={p.slug} className={`pp-name${near && !near.has(p.slug) ? " dim" : ""}${selected === p.slug ? " sel" : ""}`} onClick={() => onSelect(p.slug)}>
                <rect x={0} y={cy - LANE / 2} width={LABEL_W} height={LANE} />
                <text x={LABEL_W - 10} y={cy - (p.relation ? 1 : -4)} textAnchor="end">{clip(p.title, 17)}</text>
                {p.relation && <text className="pp-rel" x={LABEL_W - 10} y={cy + 11} textAnchor="end">{clip(p.relation, 22)}</text>}
              </g>
            );
          })}
        </svg>
        <div className="pp-scroll" ref={scroller}>
          <svg width={plotW} height={H} role="img" aria-label={`Lanes for ${plural(shown.length, "person", "people")} over time, stitched where they're in the same entry`}>
            {ticks.map((k, i) => (
              <g key={i} className="tl-axis">
                <line className={k.faint ? "faint" : undefined} x1={x(k.t)} x2={x(k.t)} y1={AXIS - 6} y2={H} />
                {k.label && <text x={x(k.t) + 3} y={13} className={k.faint ? undefined : "major"}>{k.label}</text>}
              </g>
            ))}
            {lanes.heads.map((h) => <line key={h.circle} className="pp-rule" x1={0} x2={plotW} y1={h.y + 4} y2={h.y + 4} />)}
            <line className="pp-now" x1={x(now)} x2={x(now)} y1={AXIS - 6} y2={H} />
            {bands.map(({ p, points }) => (
              <g key={p.slug} className={`pp-lane${near && !near.has(p.slug) ? " dim" : ""}${selected === p.slug ? " sel" : ""}`} onClick={() => onSelect(p.slug)}
                style={{ "--c": color(p.circle) } as CSSProperties}>
                <rect x={0} y={lanes.y.get(p.slug)! - LANE / 2} width={plotW} height={LANE} />
                <polygon points={points} />
                <title>{`${p.title}: ${plural(p.entries, "entry", "entries")}, ${p.first.slice(0, 4)}–${p.last.slice(0, 4)}`}</title>
              </g>
            ))}
            {stitches.map(({ e, ys, lo, hi }) => {
              const on = !!selected && e.people.includes(selected);
              const cx = x(dn(e.date));
              return (
                <g key={e.id} className={`pp-stitch${on ? " on" : ""}${selected && !on ? " dim" : ""}${e.private ? " priv" : ""}`} onClick={() => onEntry(e.id)}>
                  <line className="hit" x1={cx} x2={cx} y1={lo - 5} y2={hi + 5} />
                  <line x1={cx} x2={cx} y1={lo} y2={hi} />
                  {ys.map((y, k) => <circle key={k} cx={cx} cy={y} r={e.people.length > 2 ? 3 : 2.3} style={{ fill: color(m.person.get(e.people[k])!.circle) }} />)}
                  <title>{`${e.title}\n${e.date}${e.fuzzy ? " (roughly)" : ""} · ${e.people.map((s) => m.person.get(s)?.title).join(", ")}`}</title>
                </g>
              );
            })}
          </svg>
        </div>
      </div>
      <PeopleList m={m} people={shown} onSelect={onSelect} />
    </div>
  );
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** The people as a list, for screen readers and keyboards. */
function PeopleList({ m, people, counts, onSelect }: { m: Model; people: PeoplePerson[]; counts?: Map<string, number>; onSelect(slug: string): void }) {
  return (
    <details className="rv-data">
      <summary>Show as a list</summary>
      <ul className="tl-list">
        {people.map((p) => (
          <li key={p.slug}>
            <button type="button" className="linkbtn" onClick={() => onSelect(p.slug)}>{p.title}</button>{" "}
            <span className="fine">{CIRCLE_NAMES[p.circle]}{p.relation ? `, ${p.relation}` : ""}</span>
            <span className="muted"> — {counts ? `${plural(counts.get(p.slug) ?? 0, "entry", "entries")} in this window` : `${plural(p.entries, "entry", "entries")}, ${p.first} to ${p.last}`}</span>
          </li>
        ))}
      </ul>
      {!counts && <p className="fine">{plural(m.data.entries.filter((e) => e.people.length > 1).length, "entry", "entries")} have more than one person in them.</p>}
    </details>
  );
}

// ---------------------------------------------------------------- Drift

const CX = 370, CY = 285, R_NEAR = 58, R_FAR = 236, R_QUIET = 252;

/** Each person's place around you for the window ending on day `end`. */
function snapshot(m: Model, people: PeoplePerson[], angle: Map<string, number>, end: number, len: number) {
  const n = new Map<string, number>();
  let max = 1;
  for (const p of people) {
    let c = 0;
    for (const e of m.of.get(p.slug) ?? []) { const t = dn(e.date); if (t > end - len && t <= end) c++; }
    n.set(p.slug, c);
    max = Math.max(max, c);
  }
  const at = new Map<string, { x: number; y: number; n: number }>();
  for (const p of people) {
    const c = n.get(p.slug)!, r = c ? R_NEAR + (1 - Math.sqrt(c / max)) * (R_FAR - R_NEAR) : R_QUIET, a = angle.get(p.slug)!;
    at.set(p.slug, { x: CX + Math.cos(a) * r, y: CY + Math.sin(a) * r, n: c });
  }
  return at;
}

function Drift({ m, head, at, span, selected, onSelect, onView }: {
  m: Model; head(over: string): ReactNode; at?: string; span: number; selected?: string;
  onSelect(slug: string): void; onView(v: { at?: string; span?: number }, replace?: boolean): void;
}) {
  const len = span * YEAR;
  const clamp = (n: number) => Math.max(Math.min(m.t0 + len, m.t1), Math.min(m.t1, n));
  const [end, setEnd] = useState(() => clamp(at ? dn(at) : m.t1));
  useEffect(() => { setEnd(clamp(at ? dn(at) : m.t1)); }, [at, m, span]); // eslint-disable-line react-hooks/exhaustive-deps
  const [playing, setPlaying] = useState(false);
  const endRef = useRef(end);
  endRef.current = end;
  const settle = () => onView({ at: ds(endRef.current) }, true);

  useEffect(() => {
    if (!playing) return;
    const id = setInterval(() => {
      const next = endRef.current + 30.44;
      if (next >= m.t1) { setEnd(m.t1); setPlaying(false); onView({ at: ds(m.t1) }, true); return; }
      setEnd(next);
    }, 110);
    return () => clearInterval(id);
  }, [playing, m]); // eslint-disable-line react-hooks/exhaustive-deps
  const play = () => {
    if (playing) { setPlaying(false); settle(); return; }
    if (end >= m.t1 - 1) setEnd(Math.min(m.t1, m.t0 + len));
    setPlaying(true);
  };

  const shown = useMemo(() => pick(m.data.people, 40, selected), [m, selected]);
  // One slot around the circle per person, with a gap between circles.
  const angle = useMemo(() => {
    const gap = 0.8, groups = new Set(shown.map((p) => p.circle)).size;
    const slot = (Math.PI * 2) / (shown.length + gap * groups);
    const out = new Map<string, number>();
    let a = -Math.PI / 2 + slot * (gap / 2 + 0.5);
    let prev: PeopleCircle | undefined;
    for (const p of shown) { if (prev && p.circle !== prev) a += slot * gap; out.set(p.slug, a); a += slot; prev = p.circle; }
    return out;
  }, [shown]);

  // First names where they're enough to tell people apart: the sky is crowded.
  const short = useMemo(() => {
    const firsts = new Map<string, number>();
    for (const p of shown) { const f = p.title.split(/\s+/)[0]; firsts.set(f, (firsts.get(f) ?? 0) + 1); }
    return new Map(shown.map((p) => { const f = p.title.split(/\s+/)[0]; return [p.slug, firsts.get(f) === 1 ? f : p.title]; }));
  }, [shown]);
  const now = useMemo(() => snapshot(m, shown, angle, end, len), [m, shown, angle, end, len]);
  const trails = useMemo(() => [1, 0.75, 0.5, 0.25].map((k) => snapshot(m, shown, angle, end - len * k, len)), [m, shown, angle, end, len]);
  const links = useMemo(() => {
    const pc = new Map<string, number>();
    for (const e of m.data.entries) {
      const t = dn(e.date);
      if (t <= end - len || t > end || e.people.length < 2) continue;
      const who = e.people.filter((s) => angle.has(s));
      for (let i = 0; i < who.length; i++) for (let j = i + 1; j < who.length; j++) {
        const k = [who[i], who[j]].sort().join("|");
        pc.set(k, (pc.get(k) ?? 0) + 1);
      }
    }
    return [...pc].map(([k, n]) => { const [a, b] = k.split("|"); return { a, b, n }; });
  }, [m, angle, end, len]);
  const change = useMemo(() => {
    const before = snapshot(m, shown, angle, end - len, len);
    const d = shown.map((p) => ({ p, now: now.get(p.slug)!.n, was: before.get(p.slug)!.n }))
      .map((x) => ({ ...x, d: x.now - x.was, rel: (x.now + 1) / (x.was + 1) }));
    return {
      closer: d.filter((x) => x.d >= 2 && x.rel >= 1.5).sort((a, b) => b.rel - a.rel).slice(0, 4),
      drifted: d.filter((x) => x.d <= -2 && x.rel <= 0.67).sort((a, b) => a.rel - b.rel).slice(0, 4),
    };
  }, [m, shown, angle, end, len, now]);

  const near = selected ? new Set([selected, ...links.filter((l) => l.a === selected || l.b === selected).flatMap((l) => [l.a, l.b])]) : null;
  const inWindow = shown.filter((p) => now.get(p.slug)!.n > 0).length;

  return (
    <div className="pp-drift">
      {head(`${monthYear(end - len)} to ${monthYear(end)}`)}
      <div className="pp-stage">
        <svg viewBox="0 0 740 570" className="pp-sky" role="img" aria-label={`People nearer the center the more entries they're in from ${monthYear(end - len)} to ${monthYear(end)}`}>
          {[R_NEAR, (R_NEAR + R_FAR) / 2, R_FAR].map((r) => <circle key={r} className="pp-guide" cx={CX} cy={CY} r={r} />)}
          <circle className="pp-guide quiet" cx={CX} cy={CY} r={R_QUIET} />
          <text className="pp-gt" x={CX} y={CY - R_NEAR - 5} textAnchor="middle">MOST</text>
          <text className="pp-gt" x={CX} y={CY - R_QUIET - 5} textAnchor="middle">QUIET</text>
          {links.map((l) => {
            const a = now.get(l.a)!, b = now.get(l.b)!, on = !!selected && (l.a === selected || l.b === selected);
            return <line key={`${l.a}|${l.b}`} className={`pp-link${on ? " on" : ""}${selected && !on ? " dim" : ""}`} x1={a.x} y1={a.y} x2={b.x} y2={b.y} strokeWidth={0.6 + Math.sqrt(l.n) * 0.9} />;
          })}
          {shown.map((p) => (
            <polyline key={p.slug} className={`pp-trail${selected && selected !== p.slug ? " dim" : ""}`} style={{ stroke: color(p.circle) }}
              points={[...trails.map((s) => s.get(p.slug)!), now.get(p.slug)!].map((q) => `${q.x.toFixed(1)},${q.y.toFixed(1)}`).join(" ")} />
          ))}
          <circle className="pp-you" cx={CX} cy={CY} r={8} />
          <text className="pp-gt" x={CX} y={CY + 24} textAnchor="middle">YOU</text>
          {shown.map((p) => {
            const q = now.get(p.slug)!, a = angle.get(p.slug)!, c = Math.cos(a), s = Math.sin(a);
            const r = q.n ? 5 + Math.sqrt(q.n) * 1.4 : 4.5;
            const mid = Math.abs(c) < 0.3;
            return (
              <g key={p.slug} className={`pp-star${q.n ? "" : " quiet"}${near && !near.has(p.slug) ? " dim" : ""}${selected === p.slug ? " sel" : ""}`}
                style={{ "--c": color(p.circle) } as CSSProperties} onClick={() => onSelect(p.slug)}
                tabIndex={0} role="button" aria-label={`${p.title}: ${plural(q.n, "entry", "entries")} in this window`}
                onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(p.slug); } }}>
                <circle cx={q.x} cy={q.y} r={r + 6} className="hit" />
                <circle cx={q.x} cy={q.y} r={r} className="body" />
                <text x={q.x + (mid ? 0 : c > 0 ? r + 5 : -r - 5)} y={q.y + (mid ? (s > 0 ? r + 13 : -r - 6) : 4)} textAnchor={mid ? "middle" : c > 0 ? "start" : "end"}>
                  {clip(short.get(p.slug)!, 18)}{q.n > 0 && <tspan className="pp-n" dx={4}>{q.n}</tspan>}
                </text>
              </g>
            );
          })}
        </svg>
        <div className="pp-change">
          <h3 className="pp-h">Compared with the {plural(span, "year")} before</h3>
          <Changes title="Closer" list={change.closer} onSelect={onSelect} />
          <Changes title="Drifted" list={change.drifted} onSelect={onSelect} />
          <p className="fine">{plural(inWindow, "person", "people")} in this window. Distance is each person's share of the window's entries, compared with the busiest.</p>
        </div>
      </div>
      <div className="pp-tools">
        <button type="button" className="pill-btn pp-play" onClick={play} aria-label={playing ? "Pause" : "Play through the years"}>{playing ? "❚❚" : "▶"}</button>
        <div className="seg" role="group" aria-label="Window">
          {DRIFT_SPANS.map((n) => <button key={n} type="button" aria-pressed={span === n} onClick={() => onView({ span: n, at: ds(end) }, true)}>{n} yr</button>)}
        </div>
      </div>
      <Scrubber m={m} end={end} len={len} onMove={(n) => { setPlaying(false); setEnd(clamp(n)); }} onDone={settle} />
      <PeopleList m={m} people={shown.filter((p) => now.get(p.slug)!.n > 0)} counts={new Map(shown.map((p) => [p.slug, now.get(p.slug)!.n]))} onSelect={onSelect} />
    </div>
  );
}

function Changes({ title, list, onSelect }: { title: string; list: { p: PeoplePerson; d: number }[]; onSelect(slug: string): void }) {
  return (
    <div>
      <div className="pp-eyebrow">{title}</div>
      {list.length ? (
        <ul className="pp-rows">
          {list.map(({ p, d }) => (
            <li key={p.slug}>
              <button type="button" className="pp-who" onClick={() => onSelect(p.slug)} style={{ "--c": color(p.circle) } as CSSProperties}><i />{p.title}</button>
              <span className="fine">{d > 0 ? "+" : ""}{plural(d, "entry", "entries")}</span>
            </li>
          ))}
        </ul>
      ) : <p className="fine">Nobody stands out.</p>}
    </div>
  );
}

/** Entries per month over the whole journal, with the window as a handle to drag. */
function Scrubber({ m, end, len, onMove, onDone }: { m: Model; end: number; len: number; onMove(end: number): void; onDone(): void }) {
  const W = 1000, H = 72, P = 8;
  const x = (n: number) => P + ((n - m.t0) / Math.max(1, m.t1 - m.t0)) * (W - P * 2);
  const months = useMemo(() => {
    const out = new Map<string, number>();
    for (const e of m.data.entries) out.set(e.date.slice(0, 7), (out.get(e.date.slice(0, 7)) ?? 0) + 1);
    return [...out].map(([k, n]) => ({ t: dn(`${k}-01`), n }));
  }, [m]);
  const max = Math.max(1, ...months.map((x) => x.n));
  const bw = Math.max(1, (W - P * 2) / Math.max(1, (m.t1 - m.t0) / 30.44) - 0.6);
  const y0 = new Date(m.t0 * DAY_MS).getUTCFullYear(), y1 = new Date(m.t1 * DAY_MS).getUTCFullYear();
  const step = [1, 2, 5, 10, 20, 50].find((s) => (y1 - y0) / s <= 12) ?? 100;
  const dragging = useRef(false);
  const toEnd = (e: ReactPointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const t = m.t0 + (((e.clientX - box.left) / box.width) * W - P) / (W - P * 2) * (m.t1 - m.t0);
    onMove(t + len / 2);
  };
  return (
    <svg className="pp-scrub" viewBox={`0 0 ${W} ${H}`} role="slider" tabIndex={0} aria-label="Time window"
      aria-valuemin={Math.round(m.t0)} aria-valuemax={Math.round(m.t1)} aria-valuenow={Math.round(end)} aria-valuetext={`${monthYear(end - len)} to ${monthYear(end)}`}
      onPointerDown={(e) => { dragging.current = true; e.currentTarget.setPointerCapture(e.pointerId); toEnd(e); }}
      onPointerMove={(e) => { if (dragging.current) toEnd(e); }}
      onPointerUp={() => { dragging.current = false; onDone(); }}
      onKeyDown={(e) => {
        const d = e.key === "ArrowRight" ? 30.44 : e.key === "ArrowLeft" ? -30.44 : e.key === "PageUp" ? YEAR : e.key === "PageDown" ? -YEAR : 0;
        if (!d) return;
        e.preventDefault();
        onMove(end + d);
      }}
      onKeyUp={(e) => { if (e.key.startsWith("Arrow") || e.key.startsWith("Page")) onDone(); }}>
      {months.map((b) => <rect key={b.t} className="pp-bar" x={x(b.t)} y={50 - (b.n / max) * 42} width={bw} height={(b.n / max) * 42} />)}
      {Array.from({ length: y1 - y0 + 1 }, (_, i) => y0 + i).filter((y) => y % step === 0 && yearStart(y) >= m.t0).map((y) => (
        <text key={y} className="pp-yr" x={x(yearStart(y))} y={66} textAnchor="middle">{y}</text>
      ))}
      <rect className="pp-brush" x={x(end - len)} y={3} width={Math.max(4, x(end) - x(end - len))} height={50} rx={5} />
    </svg>
  );
}

// ---------------------------------------------------------------- Trace

interface Contact { slug: string; n: number; last: number; places: Set<string>; group: number; remote: number }

function Trace({ m, head, at, days, selected, onSelect, onEntry, onView }: {
  m: Model; head(over: string): ReactNode; at?: string; days: number; selected?: string;
  onSelect(slug: string): void; onEntry(id: string): void; onView(v: { at?: string; days?: number }, replace?: boolean): void;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [calls, setCalls] = useState(false);
  const [copied, setCopied] = useState("");
  const day = at && /^\d{4}-\d{2}-\d{2}$/.test(at) ? at : today();
  const last = dn(day), first = last - days + 1;

  const t = useMemo(() => {
    const hits: PeopleEntry[] = [], maybe: PeopleEntry[] = [];
    for (const e of m.data.entries) {
      const a = dn(e.date);
      if (e.fuzzy) { if (a <= last && dn(e.end ?? e.date) >= first) maybe.push(e); }
      else if (a >= first && a <= last) hits.push(e);
    }
    const counted = hits.filter((e) => calls || !e.remote);
    const contacts = new Map<string, Contact>();
    for (const e of counted) for (const s of e.people) {
      const c = contacts.get(s) ?? { slug: s, n: 0, last: 0, places: new Set<string>(), group: 0, remote: 0 };
      if (e.remote) c.remote++; else c.n++;
      c.last = Math.max(c.last, dn(e.date));
      if (e.place && !e.remote) c.places.add(e.place);
      c.group = Math.max(c.group, e.people.length);
      contacts.set(s, c);
    }
    const list = [...contacts.values()].sort((a, b) => b.last - a.last || b.n - a.n);
    const callsOnly = [...new Set(hits.filter((e) => e.remote && !calls).flatMap((e) => e.people))].filter((s) => !contacts.has(s));
    return { hits, maybe, list, callsOnly, remote: hits.filter((e) => e.remote).length };
  }, [m, first, last, calls]);

  const rows = [...t.list.map((c) => c.slug), ...t.callsOnly];
  const ROW = 34, TOP = 28, LW = 140, W = Math.max(560, width || 860);
  const cw = (W - LW - 10) / days;
  const H = TOP + Math.max(1, rows.length) * ROW + 6;
  const y = new Map(rows.map((s, i) => [s, TOP + i * ROW + ROW / 2]));
  const near = selected ? new Set([selected, ...t.hits.filter((e) => e.people.includes(selected)).flatMap((e) => e.people)]) : null;

  const copy = async () => {
    const text = t.list.map((c) => {
      const p = m.person.get(c.slug)!;
      const where = c.places.size ? ` at ${[...c.places].join(", ")}` : "";
      return `${p.title}: last ${monthDay(c.last)} (${plural(c.n + c.remote, "time")}${where})`;
    }).join("\n");
    try { await navigator.clipboard.writeText(`With me in the ${days} days up to ${monthDay(last)}:\n${text}`); setCopied("Copied"); }
    catch { setCopied("Couldn't copy"); }
    setTimeout(() => setCopied(""), 2000);
  };

  return (
    <div className="pp-trace">
      {head(`${monthDay(first)} to ${monthDay(last)}`)}
      <div className="pp-tools">
        <label className="pp-eyebrow" htmlFor="pp-day">Look back from</label>
        <input id="pp-day" type="date" className="pp-date" value={day} max={today()} onChange={(e) => e.target.value && onView({ at: e.target.value }, true)} />
        <div className="seg" role="group" aria-label="Days">
          {TRACE_DAYS.map((n) => <button key={n} type="button" aria-pressed={days === n} onClick={() => onView({ days: n, at: day }, true)}>{n} days</button>)}
        </div>
        <label className="pp-check"><input type="checkbox" checked={calls} onChange={(e) => setCalls(e.target.checked)} /> Count calls and messages</label>
      </div>
      <div className="pp-trace-body">
        <div className="pp-grid" ref={ref}>
          <svg width={W} height={H} role="img" aria-label={`People you were with each day from ${monthDay(first)} to ${monthDay(last)}`}>
            {Array.from({ length: days }, (_, d) => {
              const n = first + d, wd = new Date(n * DAY_MS).getUTCDay(), cx = LW + d * cw;
              const label = days <= 10 || d % 2 === (days - 1) % 2;
              return (
                <g key={d}>
                  {(wd === 0 || wd === 6) && <rect className="pp-weekend" x={cx} y={TOP - 6} width={cw} height={H - TOP + 6} />}
                  <line className="pp-col" x1={cx} x2={cx} y1={TOP - 6} y2={H} />
                  {label && <text className="pp-yr" x={cx + cw / 2} y={14} textAnchor="middle">{monthDay(n)}</text>}
                </g>
              );
            })}
            <line className="pp-day" x1={LW + days * cw} x2={LW + days * cw} y1={TOP - 6} y2={H} />
            {rows.map((s) => {
              const p = m.person.get(s)!, c = t.list.find((x) => x.slug === s), cy = y.get(s)!;
              return (
                <g key={s} className={`pp-name${near && !near.has(s) ? " dim" : ""}${selected === s ? " sel" : ""}${c ? "" : " quiet"}`} onClick={() => onSelect(s)}>
                  <rect x={0} y={cy - ROW / 2} width={LW} height={ROW} />
                  <line className="pp-col" x1={LW} x2={W} y1={cy} y2={cy} />
                  <text x={LW - 12} y={cy - 1} textAnchor="end">{clip(p.title, 18)}</text>
                  <text className="pp-rel" x={LW - 12} y={cy + 11} textAnchor="end">{c ? (c.n ? `${c.n} in person` : "calls only") : "calls only"}</text>
                </g>
              );
            })}
            {t.hits.map((e) => {
              const ys = e.people.map((s) => y.get(s)).filter((v): v is number => v !== undefined);
              if (!ys.length) return null;
              const cx = LW + (dn(e.date) - first + 0.5) * cw, on = !!selected && e.people.includes(selected);
              const lo = Math.min(...ys), hi = Math.max(...ys);
              return (
                <g key={e.id} className={`pp-stitch${on ? " on" : ""}${selected && !on ? " dim" : ""}${e.remote ? " remote" : ""}`} onClick={() => onEntry(e.id)}>
                  <rect className="hit" x={cx - cw / 2} y={lo - 10} width={cw} height={hi - lo + 20} />
                  {ys.length > 1 && <line x1={cx} x2={cx} y1={lo} y2={hi} />}
                  {e.people.map((s) => {
                    const yy = y.get(s);
                    return yy === undefined ? null : <circle key={s} cx={cx} cy={yy} r={e.remote ? 5 : e.people.length > 2 ? 7 : 5.5} style={{ "--c": color(m.person.get(s)!.circle) } as CSSProperties} />;
                  })}
                  <title>{`${e.title}\n${e.date}${e.place ? ` · ${e.place}` : ""}${e.remote ? " · a call or message" : ""}`}</title>
                </g>
              );
            })}
            {!rows.length && <text className="pp-rel" x={(LW + W) / 2} y={TOP + 22} textAnchor="middle">No one in your entries for these days</text>}
          </svg>
        </div>
        <aside className="pp-notify" aria-label="Contacts to notify">
          <div className="pp-eyebrow">People to tell</div>
          <h3 className="pp-big">{plural(t.list.length, "person", "people")}</h3>
          <p className="fine">
            In {plural(t.hits.length - (calls ? 0 : t.remote), "entry", "entries")} from {monthDay(first)} to {monthDay(last)}.
            {!calls && t.remote > 0 && ` ${plural(t.remote, "call or message", "calls or messages")} left out.`}
          </p>
          {t.list.length > 0 && (
            <ul className="pp-rows">
              {t.list.map((c) => {
                const p = m.person.get(c.slug)!;
                return (
                  <li key={c.slug} className="pp-contact">
                    <button type="button" className="pp-who" onClick={() => onSelect(c.slug)} style={{ "--c": color(p.circle) } as CSSProperties}><i />{p.title}</button>
                    <span className="fine">last {monthDay(c.last)}</span>
                    <span className="fine pp-where">
                      {c.n > 0 && `${c.n}× in person`}{c.n > 0 && c.remote > 0 && ", "}{c.remote > 0 && plural(c.remote, "call")}
                      {c.places.size > 0 && ` · ${[...c.places].join(", ")}`}{c.group > 3 && ` · group of ${c.group}`}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
          {t.list.length > 0 && (
            <div className="pp-acts">
              <button type="button" className="pill-btn" onClick={copy}>Copy list</button>
              {copied && <span className="fine" role="status">{copied}</span>}
            </div>
          )}
          {t.maybe.length > 0 && (
            <div className="pp-maybe">
              <div className="pp-eyebrow">Might be in these days</div>
              <p className="fine">Dated only roughly, so they may fall in this window.</p>
              <ul className="pp-rows">
                {t.maybe.slice(0, 8).map((e) => (
                  <li key={e.id}><button type="button" className="linkbtn" onClick={() => onEntry(e.id)}>{e.title}</button>
                    <span className="fine"> {e.people.map((s) => m.person.get(s)?.title).join(", ")}</span></li>
                ))}
              </ul>
            </div>
          )}
          <p className="fine">Only people you wrote down are here. Click a name to see their phone and email.</p>
        </aside>
      </div>
    </div>
  );
}
