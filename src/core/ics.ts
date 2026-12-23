// A small reader for iCalendar (.ics) files: the events of a calendar feed (a "secret address"
// link or an exported file), for the reminders list. Our own code rather than a library
// (CONTRIBUTING's dependency rule). It reads only what the reminders need:
//
//   VEVENT: UID, SUMMARY, LOCATION, STATUS, DTSTART, DTEND or DURATION, RRULE, EXDATE, RECURRENCE-ID
//   start times: DATE (all day), UTC (…Z), floating (local), or TZID= (an IANA zone; an unknown
//     one, like Outlook's "Eastern Standard Time", reads as local time, with a warning)
//   RRULE: FREQ=DAILY|WEEKLY|MONTHLY|YEARLY with INTERVAL, COUNT, UNTIL, and BYDAY (weekly).
//     Any other part shows only the event's first time, with a warning.
//
// Repeats are worked out in the event's own wall clock, then each time is converted, so a weekly
// 09:00 meeting stays at 09:00 across a daylight-saving change.

/** A date-time as written: its wall-clock parts, and the zone they're in. */
export interface IcsTime {
  y: number; mo: number; d: number;
  /** Absent for a DATE (all day). */
  h?: number; mi?: number; s?: number;
  /** "UTC", an IANA zone, or absent (floating: the server's local time). */
  tz?: string;
}

export interface IcsEvent {
  uid: string;
  summary: string;
  location?: string;
  status?: string;
  start: IcsTime;
  end?: IcsTime;
  /** DURATION, in ms (or whole days for an all-day event, as `days`). */
  duration?: { ms: number; days: number };
  rrule?: Record<string, string>;
  exdates: IcsTime[];
  recurrenceId?: IcsTime;
}

/** One time an event happens, as shown on one day (in the server's local time). */
export interface CalendarEvent {
  uid: string;
  title: string;
  location?: string;
  /** The day it shows on (YYYY-MM-DD). */
  day: string;
  /** "HH:mm" on its first day; absent for all day (and on the later days of a long event). */
  time?: string;
  /** "HH:mm" when it ends the same day it starts. */
  end?: string;
  /** Its start, as a local wall-clock key (YYYY-MM-DDTHH:mm, or the date): part of its id. */
  start: string;
}

const pad = (n: number) => String(n).padStart(2, "0");
const dayKey = (y: number, mo: number, d: number) => `${y}-${pad(mo)}-${pad(d)}`;
const localDay = (ms: number) => { const t = new Date(ms); return dayKey(t.getFullYear(), t.getMonth() + 1, t.getDate()); };
const localHm = (ms: number) => { const t = new Date(ms); return `${pad(t.getHours())}:${pad(t.getMinutes())}`; };
const DAY_MS = 86_400_000;

// --- Lines and properties ------------------------------------------------------------------------

/** Unfolds continuation lines (a line starting with a space or tab goes on the one before). */
function unfold(text: string): string[] {
  return text.replace(/\r\n?/g, "\n").replace(/\n[ \t]/g, "").split("\n");
}

/** TEXT values: \n, \, \; and \\ escapes. */
function unescapeText(v: string): string {
  return v.replace(/\\([nN,;\\])/g, (_, c: string) => (c === "n" || c === "N" ? "\n" : c));
}

/** Splits at `sep` outside double quotes. */
function splitOutside(s: string, sep: string): string[] {
  const out: string[] = [];
  let cur = "", quoted = false;
  for (const ch of s) {
    if (ch === '"') quoted = !quoted;
    if (ch === sep && !quoted) { out.push(cur); cur = ""; } else cur += ch;
  }
  out.push(cur);
  return out;
}

interface Prop { name: string; params: Record<string, string>; value: string }

/** "DTSTART;TZID=Europe/Rome:20270104T090000" → name, params, value (split at the first colon outside quotes). */
function parseProp(line: string): Prop | null {
  let quoted = false, at = -1;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '"') quoted = !quoted;
    else if (line[i] === ":" && !quoted) { at = i; break; }
  }
  if (at < 0) return null;
  const [name, ...rest] = splitOutside(line.slice(0, at), ";");
  const params: Record<string, string> = {};
  for (const p of rest) {
    const eq = p.indexOf("=");
    if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, "");
  }
  return { name: name.toUpperCase(), params, value: line.slice(at + 1) };
}

/** A DATE or DATE-TIME value, with its zone from TZID= or a trailing Z. */
function parseTime(value: string, params: Record<string, string>): IcsTime | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(value.trim());
  if (!m) return null;
  const t: IcsTime = { y: +m[1], mo: +m[2], d: +m[3] };
  if (m[4] !== undefined && params.VALUE !== "DATE") {
    t.h = +m[4]; t.mi = +m[5]; t.s = +(m[6] ?? 0);
    t.tz = m[7] ? "UTC" : params.TZID || undefined;
  }
  return t;
}

/** DURATION: P1W, P1D, PT1H30M, P1DT2H… (whole days kept apart for all-day events). */
function parseDuration(v: string): { ms: number; days: number } | null {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(v.trim());
  if (!m) return null;
  const sign = m[1] === "-" ? -1 : 1;
  const days = (+(m[2] ?? 0)) * 7 + +(m[3] ?? 0);
  const ms = ((+(m[4] ?? 0)) * 3600 + (+(m[5] ?? 0)) * 60 + +(m[6] ?? 0)) * 1000;
  return { ms: sign * (days * DAY_MS + ms), days: sign * days };
}

// --- Zones ---------------------------------------------------------------------------------------

const zoneFormat = new Map<string, Intl.DateTimeFormat | null>();
function formatterFor(tz: string): Intl.DateTimeFormat | null {
  if (!zoneFormat.has(tz)) {
    try {
      zoneFormat.set(tz, new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }));
    } catch {
      zoneFormat.set(tz, null);
    }
  }
  return zoneFormat.get(tz)!;
}

/** True when the zone is one Intl knows. */
export function knownZone(tz: string): boolean {
  return tz === "UTC" || !!formatterFor(tz);
}

/** How far ahead of UTC the zone's wall clock is at an instant, in ms. */
function zoneOffset(ms: number, f: Intl.DateTimeFormat): number {
  const parts = Object.fromEntries(f.formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  const wall = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute, +parts.second);
  return wall - Math.floor(ms / 1000) * 1000;
}

/** The instant a wall-clock time in a zone means (floating and unknown zones: the server's local time). */
export function instantOf(t: IcsTime): number {
  const [h, mi, s] = [t.h ?? 0, t.mi ?? 0, t.s ?? 0];
  if (t.tz === "UTC") return Date.UTC(t.y, t.mo - 1, t.d, h, mi, s);
  const f = t.tz ? formatterFor(t.tz) : null;
  if (!f) return new Date(t.y, t.mo - 1, t.d, h, mi, s).getTime();
  const guess = Date.UTC(t.y, t.mo - 1, t.d, h, mi, s);
  let ms = guess - zoneOffset(guess, f);
  ms = guess - zoneOffset(ms, f); // once more, for a guess on the other side of a DST change
  return ms;
}

// --- Parsing -------------------------------------------------------------------------------------

/** The VEVENTs of a calendar. `warnings` say what was read loosely (an unknown zone, an unsupported repeat). */
export function parseIcs(text: string): { events: IcsEvent[]; warnings: string[] } {
  const events: IcsEvent[] = [];
  const zones = new Set<string>();
  const stack: string[] = [];
  let cur: Partial<IcsEvent> & { exdates: IcsTime[] } | null = null;
  for (const line of unfold(text)) {
    if (!line.trim()) continue;
    const p = parseProp(line);
    if (!p) continue;
    if (p.name === "BEGIN") {
      const what = p.value.trim().toUpperCase();
      stack.push(what);
      if (what === "VEVENT" && stack.length >= 1) cur = { exdates: [] };
      continue;
    }
    if (p.name === "END") {
      const what = stack.pop();
      if (what === "VEVENT" && cur) {
        if (cur.start) events.push({ uid: cur.uid ?? `${events.length}`, summary: cur.summary ?? "(no title)", ...cur } as IcsEvent);
        cur = null;
      }
      continue;
    }
    // Only the event's own properties: a VALARM or VTIMEZONE inside has its own DTSTART and RRULE.
    if (!cur || stack[stack.length - 1] !== "VEVENT") continue;
    const tz = p.params.TZID;
    if (tz && !knownZone(tz)) zones.add(tz);
    switch (p.name) {
      case "UID": cur.uid = p.value.trim(); break;
      case "SUMMARY": cur.summary = unescapeText(p.value).trim(); break;
      case "LOCATION": cur.location = unescapeText(p.value).trim() || undefined; break;
      case "STATUS": cur.status = p.value.trim().toUpperCase(); break;
      case "DTSTART": cur.start = parseTime(p.value, p.params) ?? undefined; break;
      case "DTEND": cur.end = parseTime(p.value, p.params) ?? undefined; break;
      case "DURATION": cur.duration = parseDuration(p.value) ?? undefined; break;
      case "RECURRENCE-ID": cur.recurrenceId = parseTime(p.value, p.params) ?? undefined; break;
      case "RRULE":
        cur.rrule = Object.fromEntries(p.value.split(";").map((kv) => kv.split("=")).filter((kv) => kv.length === 2).map(([k, v]) => [k.toUpperCase(), v]));
        break;
      case "EXDATE":
        for (const v of p.value.split(",")) {
          const t = parseTime(v, p.params);
          if (t) cur.exdates.push(t);
        }
        break;
    }
  }
  const warnings: string[] = [];
  if (zones.size) warnings.push(`${zones.size === 1 ? "a time zone" : `${zones.size} time zones`} llacer doesn't know (${[...zones].join(", ")}): read as this computer's time`);
  const loose = events.filter((e) => e.rrule && unsupported(e.rrule).length).length;
  if (loose) warnings.push(`${loose} event${loose === 1 ? " repeats" : "s repeat"} in a way llacer doesn't read: only the first time shows`);
  return { events, warnings };
}

const SUPPORTED = new Set(["FREQ", "INTERVAL", "COUNT", "UNTIL", "BYDAY", "WKST"]);
const FREQS = ["DAILY", "WEEKLY", "MONTHLY", "YEARLY"];

/** The parts of a repeat rule this reader doesn't follow. */
function unsupported(r: Record<string, string>): string[] {
  const bad = Object.keys(r).filter((k) => !SUPPORTED.has(k));
  if (!FREQS.includes(r.FREQ ?? "")) bad.push("FREQ");
  if (r.BYDAY && (r.FREQ !== "WEEKLY" || !r.BYDAY.split(",").every((d) => /^(MO|TU|WE|TH|FR|SA|SU)$/.test(d)))) bad.push("BYDAY");
  return bad;
}

// --- Expanding -----------------------------------------------------------------------------------

const WEEKDAY = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 } as Record<string, number>;

/** A calendar date moved by days, months or years (on the plain calendar: no zones, no DST). */
function shift(t: IcsTime, by: { days?: number; months?: number; years?: number }): IcsTime | null {
  const y = t.y + (by.years ?? 0);
  const mo = t.mo + (by.months ?? 0);
  const base = new Date(Date.UTC(y, mo - 1, 1));
  const lastDay = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + 1, 0)).getUTCDate();
  if (!by.days && t.d > lastDay) return null; // the 31st in a short month, Feb 29 in a common year: skipped
  const d = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), t.d + (by.days ?? 0)));
  return { ...t, y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate() };
}

const sameDate = (a: IcsTime, b: IcsTime) => a.y === b.y && a.mo === b.mo && a.d === b.d;
const dateNum = (t: IcsTime) => t.y * 10000 + t.mo * 100 + t.d;
const allDay = (t: IcsTime) => t.h === undefined;

/**
 * The starts of an event's times, in order, up to the day `to` (YYYY-MM-DD, compared on the
 * event's own calendar). A rule this reader can't follow gives the first time only.
 */
function starts(e: IcsEvent, toNum: number): IcsTime[] {
  const r = e.rrule;
  if (!r || unsupported(r).length) return [e.start];
  const interval = Math.max(1, Number(r.INTERVAL) || 1);
  const count = r.COUNT ? Number(r.COUNT) : Infinity;
  const until = r.UNTIL ? parseTime(r.UNTIL, {}) : null;
  const untilMs = until && !allDay(until) ? instantOf(until) : undefined;
  const past = (t: IcsTime) => (until ? (untilMs !== undefined && !allDay(t) ? instantOf(t) > untilMs : dateNum(t) > dateNum(until)) : false);
  const out: IcsTime[] = [];
  const take = (t: IcsTime): boolean => {
    if (dateNum(t) > toNum || past(t) || out.length >= count) return false;
    out.push(t);
    return true;
  };
  const CAP = 20_000;
  if (r.FREQ === "WEEKLY" && r.BYDAY) {
    const days = r.BYDAY.split(",").map((d) => WEEKDAY[d]).sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
    const startDow = new Date(Date.UTC(e.start.y, e.start.mo - 1, e.start.d)).getUTCDay();
    const monday = shift(e.start, { days: -((startDow + 6) % 7) })!;
    for (let w = 0; w < CAP; w += interval) {
      const weekStart = shift(monday, { days: 7 * w })!;
      if (dateNum(weekStart) > toNum) break;
      for (const dow of days) {
        const t = shift(weekStart, { days: (dow + 6) % 7 })!;
        if (dateNum(t) < dateNum(e.start)) continue;
        if (!take(t)) return out;
      }
    }
    return out;
  }
  for (let i = 0; i < CAP; i++) {
    const n = i * interval;
    const t = r.FREQ === "DAILY" ? shift(e.start, { days: n }) : r.FREQ === "WEEKLY" ? shift(e.start, { days: 7 * n })
      : r.FREQ === "MONTHLY" ? shift(e.start, { months: n }) : shift(e.start, { years: n });
    if (!t) continue; // no such day that month or year
    if (!take(t)) return out;
  }
  return out;
}

/**
 * The events' times that touch the days `from`..`to` (YYYY-MM-DD, the server's local days), one
 * row per day they show on. Cancelled events and excluded times are left out; a RECURRENCE-ID
 * override replaces the time it names. A timed event that runs past midnight is timed on its first
 * day and all day on the others.
 */
export function expandEvents(events: IcsEvent[], from: string, to: string): CalendarEvent[] {
  // Look a little either side, so events in other zones and long ones that started earlier count.
  const [ty, tm, td] = to.split("-").map(Number);
  const toNum = dateNum(shift({ y: ty, mo: tm, d: td }, { days: 2 })!);
  const fromMs = new Date(`${from}T00:00:00`).getTime();
  const toMs = new Date(`${to}T00:00:00`).getTime() + DAY_MS;
  const overrides = new Map<string, Set<number>>();
  for (const e of events) {
    if (!e.recurrenceId) continue;
    const set = overrides.get(e.uid) ?? new Set<number>();
    set.add(allDay(e.recurrenceId) ? dateNum(e.recurrenceId) : instantOf(e.recurrenceId));
    overrides.set(e.uid, set);
  }
  const out: CalendarEvent[] = [];
  for (const e of events) {
    if (e.status === "CANCELLED") continue; // a cancelled override still hides its time (above)
    const list = e.recurrenceId ? [e.start] : starts(e, toNum);
    const replaced = e.recurrenceId ? undefined : overrides.get(e.uid);
    for (const s of list) {
      const key = allDay(s) ? dateNum(s) : instantOf(s);
      if (replaced?.has(key)) continue;
      if (e.exdates.some((x) => (allDay(x) || allDay(s) ? sameDate(x, s) : instantOf({ ...x, tz: x.tz ?? s.tz }) === key))) continue;
      out.push(...rows(e, s, fromMs, toMs));
    }
  }
  // By day, not by a 24-hour span: a day with a DST change is 23 or 25 hours long.
  return out.filter((r) => r.day >= from && r.day <= to);
}

/** One time of an event, as a row per local day in [fromMs, toMs). */
function rows(e: IcsEvent, s: IcsTime, fromMs: number, toMs: number): CalendarEvent[] {
  const base = { uid: e.uid, title: e.summary, location: e.location };
  if (allDay(s)) {
    // All day: DTEND is the day after the last one; with neither DTEND nor DURATION, one day.
    let days = 1;
    if (e.end && allDay(e.end)) days = Math.max(1, Math.round((Date.UTC(e.end.y, e.end.mo - 1, e.end.d) - Date.UTC(e.start.y, e.start.mo - 1, e.start.d)) / DAY_MS));
    else if (e.duration) days = Math.max(1, e.duration.days);
    const out: CalendarEvent[] = [];
    const start = dayKey(s.y, s.mo, s.d);
    for (let i = 0; i < days && i < 366; i++) {
      const t = shift(s, { days: i })!;
      const day = dayKey(t.y, t.mo, t.d);
      const ms = new Date(`${day}T00:00:00`).getTime();
      if (ms >= fromMs && ms < toMs) out.push({ ...base, day, start });
    }
    return out;
  }
  const startMs = instantOf(s);
  let endMs = startMs;
  if (e.end && !allDay(e.end)) endMs = startMs + (instantOf(e.end) - instantOf(e.start));
  else if (e.duration) endMs = startMs + e.duration.ms;
  if (endMs < startMs) endMs = startMs;
  const first = localDay(startMs);
  const start = `${first}T${localHm(startMs)}`;
  const lastDay = localDay(Math.max(startMs, endMs - 1));
  const out: CalendarEvent[] = [];
  for (let day = first, i = 0; day <= lastDay && i < 366; i++) {
    const ms = new Date(`${day}T00:00:00`).getTime();
    if (ms + DAY_MS > fromMs && ms < toMs) {
      if (day === first) out.push({ ...base, day, time: localHm(startMs), end: endMs > startMs && lastDay === first ? localHm(endMs) : undefined, start });
      else out.push({ ...base, day, start });
    }
    const n = new Date(`${day}T12:00:00`);
    n.setDate(n.getDate() + 1);
    day = dayKey(n.getFullYear(), n.getMonth() + 1, n.getDate());
  }
  return out;
}
