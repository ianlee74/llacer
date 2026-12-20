// `/remind <when> <text>` lines in an entry or draft (captureEntry in work.ts turns them into to-dos
// with a due date and leaves a readable note in their place). Times are the server's local time,
// resolved against the moment capture runs.
//
//   /remind 15:00 call Maya          today at 15:00 (tomorrow if that's passed)
//   - /remind tomorrow 9am call Maya  the list marker and indentation are kept
//   /remind fri 10:00 …, /remind 2027-01-04 …, /remind in 2h …
import { addDays, localIso, normalizeDate } from "./time.ts";

export const REMIND_HELP = "Try 15:00, 3pm, tomorrow 9am, fri, 2027-01-04 or in 2h.";

/** A /remind line: indentation and an optional list marker, then `/remind` and whitespace. */
const LINE = /^(\s*(?:[-*+]\s+)?)\/remind(?:\s+(.*?))?\s*$/i;

const pad = (n: number) => String(n).padStart(2, "0");
const dayOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

const WEEKDAYS: [RegExp, number][] = [
  [/^sun(?:day)?$/, 0], [/^mon(?:day)?$/, 1], [/^tue(?:s|sday)?$/, 2], [/^wed(?:nesday)?$/, 3],
  [/^thu(?:r|rs|rsday)?$/, 4], [/^fri(?:day)?$/, 5], [/^sat(?:urday)?$/, 6],
];

/** A clock time at the start of `s`: 15:00, 3pm, 3:30pm, 9 am. */
const CLOCK = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?(?=\s|$)/i;

function clock(s: string): { h: number; m: number; len: number } | null | "bad" {
  const c = CLOCK.exec(s);
  if (!c) return null;
  if (c[2] === undefined && !c[3]) return null; // a bare number isn't a time
  let h = Number(c[1]);
  const m = Number(c[2] ?? 0);
  const ap = c[3]?.toLowerCase();
  if (ap) {
    if (h < 1 || h > 12) return "bad";
    h = (h % 12) + (ap === "pm" ? 12 : 0);
  }
  if (h > 23 || m > 59) return "bad";
  return { h, m, len: c[0].length };
}

/** `YYYY-MM-DD` plus an optional time, as normalizeDate gives it (local offset for that moment). */
function at(date: string, t?: { h: number; m: number }): string {
  return t ? normalizeDate(`${date}T${pad(t.h)}:${pad(t.m)}`) : date;
}

/** The `<when>` at the start of `s`: its due date text and how much of `s` it took. */
function when(s: string, now: Date): { due: string; len: number } | null {
  const today = dayOf(now);
  // ISO date, optionally with a time ("2027-01-04 15:00", "2027-01-04T15:00").
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?=[\sT]|$)/.exec(s);
  if (iso) {
    const [y, mo, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
    const check = new Date(y, mo - 1, d);
    if (check.getFullYear() !== y || check.getMonth() !== mo - 1 || check.getDate() !== d) return null;
    const date = iso[0];
    const rest = s.slice(date.length);
    const sep = /^(?:T|\s+)/.exec(rest);
    if (sep) {
      const t = clock(rest.slice(sep[0].length));
      if (t === "bad") return null;
      if (t) return { due: at(date, t), len: date.length + sep[0].length + t.len };
    }
    if (rest.startsWith("T")) return null;
    return { due: date, len: date.length };
  }
  // Relative: "in 20 min", "in 2h", "in 3 days".
  const rel = /^in\s+(\d{1,4})\s*(m|mins?|minutes?|h|hrs?|hours?|d|days?|w|wks?|weeks?)(?=\s|$)/i.exec(s);
  if (rel) {
    const n = Number(rel[1]);
    const unit = rel[2].toLowerCase()[0];
    if (unit === "m" || unit === "h") {
      const t = new Date(now.getTime() + n * (unit === "m" ? 60_000 : 3_600_000));
      return { due: at(dayOf(t), { h: t.getHours(), m: t.getMinutes() }), len: rel[0].length };
    }
    return { due: addDays(today, unit === "d" ? n : 7 * n), len: rel[0].length };
  }
  // A day word or weekday, then an optional time.
  const word = /^([a-z]+)(?=\s|$)/i.exec(s);
  if (word) {
    const w = word[1].toLowerCase();
    let date: string | undefined;
    if (w === "today") date = today;
    else if (w === "tomorrow") date = addDays(today, 1);
    else {
      const wd = WEEKDAYS.find(([re]) => re.test(w));
      if (wd) date = addDays(today, ((wd[1] - now.getDay() + 6) % 7) + 1); // the next one, never today
    }
    if (!date) return null;
    const rest = s.slice(word[0].length);
    const sep = /^\s+/.exec(rest);
    if (sep) {
      const t = clock(rest.slice(sep[0].length));
      if (t === "bad") return null;
      if (t) return { due: at(date, t), len: word[0].length + sep[0].length + t.len };
    }
    return { due: date, len: word[0].length };
  }
  // A clock time alone: today, or tomorrow once it's passed.
  const t = clock(s);
  if (t && t !== "bad") {
    const passed = t.h < now.getHours() || (t.h === now.getHours() && t.m <= now.getMinutes());
    return { due: at(passed ? addDays(today, 1) : today, t), len: t.len };
  }
  return null;
}

/** The line as quoted in a warning: `/remind` and its first two words. */
function quoted(rest: string): string {
  const words = rest.split(/\s+/).filter(Boolean);
  return `/remind ${words.slice(0, 2).join(" ")}${words.length > 2 ? " …" : ""}`.trim();
}

/**
 * Reads a `/remind <when> <text>` line. `null` when the line isn't one (the marker must start the
 * line, after indentation and an optional list marker); `{ error }` when its time or text can't be
 * read. `prefix` is the indentation and list marker, kept when the line is rewritten.
 */
export function parseRemind(line: string, now: Date = new Date()): { due: string; text: string; prefix: string } | { error: string } | null {
  const m = LINE.exec(line);
  if (!m) return null;
  const rest = (m[2] ?? "").trim();
  const w = rest ? when(rest, now) : null;
  if (!w) return { error: `Couldn't read the time in "${quoted(rest)}". ${REMIND_HELP}` };
  const text = rest.slice(w.len).trim();
  if (!text) return { error: `Nothing to be reminded of in "${quoted(rest)}": write it after the time, like /remind ${rest} call Maya.` };
  return { due: w.due, text, prefix: m[1] };
}

/** The note a /remind line becomes: "⏰ 2026-12-20 15:00 — call Maya" (or without the time, all day). */
export function remindNote(due: string, text: string): string {
  return `⏰ ${due.slice(0, 10)}${due.length > 10 ? ` ${due.slice(11, 16)}` : ""} — ${text}`;
}

/** True when a due date's day is before `now`'s (a past ISO date is kept, and shows as overdue). */
export function isPast(due: string, now: Date = new Date()): boolean {
  return due.slice(0, 10) < localIso(now).slice(0, 10);
}
