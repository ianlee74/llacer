// The trace on a phone: who you were with in the days before a date, for telling them about an
// illness. One day at a time (swipe, or ‹ ›), with a strip that says which days had people; under it,
// everyone in the whole stretch, to tell. The desktop's trace (People.tsx) draws them all side by side.
import { useEffect, useMemo, useRef, useState, type CSSProperties, type TouchEvent } from "react";
import { api, type PeopleResponse } from "../api.ts";
import { TRACE_DAYS } from "../router.ts";
import { DAY_MS, dn, model, monthDay, plural, today, traceOf, traceText } from "../trace.ts";
import { BackIcon, NextIcon } from "./icons.tsx";

/** How far a finger goes sideways before it's a swipe, px. */
const SWIPE = 48;
const dayName = (n: number) => new Date(n * DAY_MS).toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric", timeZone: "UTC" });

export function Trace({ reloadKey, at, days, onView, onSelect, onEntry, onUnlock }: {
  reloadKey: string;
  /** The day to look back from (today, when not given), and how many days. */
  at?: string;
  days: number;
  onView(v: { at?: string; days?: number }): void;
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
  const [calls, setCalls] = useState(false);
  const [copied, setCopied] = useState("");
  const from = at && /^\d{4}-\d{2}-\d{2}$/.test(at) ? at : today();
  const last = dn(from), first = last - days + 1;
  const t = useMemo(() => m && traceOf(m, first, last, calls), [m, first, last, calls]);

  /** The day showing, kept inside the stretch. */
  const [picked, setPicked] = useState(last);
  useEffect(() => setPicked(last), [last]);
  const day = Math.min(last, Math.max(first, picked));
  const go = (by: number) => setPicked(Math.min(last, Math.max(first, day + by)));
  const touch = useRef<{ x: number; y: number } | null>(null);
  const start = (e: TouchEvent) => { touch.current = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null; };
  const end = (e: TouchEvent) => {
    const a = touch.current, b = e.changedTouches[0];
    touch.current = null;
    if (!a || !b) return;
    const dx = b.clientX - a.x;
    if (Math.abs(dx) > SWIPE && Math.abs(dx) > 1.5 * Math.abs(b.clientY - a.y)) go(dx < 0 ? 1 : -1);
  };

  if (error) return <div className="banner err">Couldn't load people: {error}</div>;
  if (!m || !t) return <div className="skel" />;
  const shown = t.hits.filter((e) => calls || !e.remote);
  const countOn = (n: number) => new Set(shown.filter((e) => dn(e.date) === n).flatMap((e) => e.people)).size;
  const entries = shown.filter((e) => dn(e.date) === day);
  const who = (slug: string) => {
    const p = m.person.get(slug);
    return p && <button key={slug} type="button" className="pp-who" onClick={() => onSelect(slug)} style={{ "--c": `var(--c-${p.circle})` } as CSSProperties}><i />{p.title}</button>;
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(traceText(m, t, days, last)); setCopied("Copied"); }
    catch { setCopied("Couldn't copy"); }
    setTimeout(() => setCopied(""), 2000);
  };

  return (
    <div className="tr-all" onTouchStart={start} onTouchEnd={end}>
      <div className="tr-from">
        <label>Look back from <input type="date" className="pp-date" value={from} max={today()} onChange={(e) => e.target.value && onView({ at: e.target.value })} /></label>
        <div className="seg" role="group" aria-label="Days">
          {TRACE_DAYS.map((n) => <button key={n} type="button" aria-pressed={days === n} aria-label={`${n} days`} onClick={() => onView({ days: n })}>{n}{n === days ? " days" : ""}</button>)}
        </div>
      </div>
      <section className="tr-day" aria-label="A day">
        <header>
          <button type="button" className="bar-btn" onClick={() => go(-1)} disabled={day === first} aria-label="The day before"><BackIcon /></button>
          <div aria-live="polite"><h2>{dayName(day)}</h2><span className="fine">{countOn(day) ? plural(countOn(day), "person", "people") : "No one written down"}</span></div>
          <button type="button" className="bar-btn" onClick={() => go(1)} disabled={day === last} aria-label="The day after"><NextIcon /></button>
        </header>
        <div className="tr-strip" aria-hidden="true">
          {Array.from({ length: days }, (_, i) => first + i).map((n) => <i key={n} className={`${countOn(n) ? "some" : ""}${n === day ? " on" : ""}`} />)}
        </div>
        {entries.map((e) => (
          <div key={e.id} className="tr-entry">
            <button type="button" className="tr-title" onClick={() => onEntry(e.id)}>{e.title}</button>
            {(e.place || e.remote) && <span className="fine">{[e.place, e.remote && "a call or message"].filter(Boolean).join(" · ")}</span>}
            <div className="tr-who">{e.people.map(who)}</div>
          </div>
        ))}
        {!entries.length && <p className="muted tr-none">No one in your entries for this day.</p>}
      </section>
      <label className="pp-check"><input type="checkbox" checked={calls} onChange={(e) => setCalls(e.target.checked)} /> Count calls and messages</label>

      <section className="tr-tell" aria-label="People to tell">
        <h2>People to tell <span className="fine">{t.list.length}</span></h2>
        <p className="fine">
          In {plural(shown.length, "entry", "entries")} from {monthDay(first)} to {monthDay(last)}.
          {!calls && t.remote > 0 && ` ${plural(t.remote, "call or message", "calls or messages")} left out.`}
        </p>
        <ul>
          {t.list.map((c) => (
            <li key={c.slug}>
              {who(c.slug)}<span className="fine">last {monthDay(c.last)}</span>
              <span className="fine tr-where">
                {[c.n > 0 && `${c.n}× in person`, c.remote > 0 && plural(c.remote, "call"), ...c.places, c.group > 3 && `group of ${c.group}`].filter(Boolean).join(" · ")}
              </span>
            </li>
          ))}
        </ul>
        {t.list.length > 0 && <p><button type="button" className="pill-btn" onClick={() => void copy()}>Copy list</button> <span className="fine" role="status">{copied}</span></p>}
      </section>
      {t.maybe.length > 0 && (
        <section className="tr-tell" aria-label="Might be in these days">
          <h2>Might be in these days</h2>
          <p className="fine">Dated only roughly, so they may fall in this stretch.</p>
          <ul>
            {t.maybe.slice(0, 8).map((e) => (
              <li key={e.id}><button type="button" className="tr-title" onClick={() => onEntry(e.id)}>{e.title}</button><span className="fine tr-where">{e.people.map((s) => m.person.get(s)?.title).filter(Boolean).join(", ")}</span></li>
            ))}
          </ul>
        </section>
      )}
      {m.data.hidden_private > 0 && (
        <div className="banner lock">◌ {plural(m.data.hidden_private, "private entry", "private entries")} aren't counted while locked. <button type="button" className="linkbtn" onClick={onUnlock}>Unlock</button></div>
      )}
      <p className="fine">Only people you wrote down are here. Tap a name for their phone and email.</p>
    </div>
  );
}
