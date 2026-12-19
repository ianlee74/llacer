// Dates in llacer are stored as text, in the writer's local wall-clock time:
//   "1941", "1941-03", "1941-03-08", "2026-10-04T14:32", "2026-10-04T14:32:00-05:00"
// Ordering and range checks use "keys": zero-padded local wall-clock strings
// ("YYYY-MM-DDTHH:mm:ss") so partial dates and timestamps sort together.

export type Precision = "exact" | "day" | "week" | "month" | "year" | "decade" | "approx";
export const PRECISIONS: Precision[] = ["exact", "day", "week", "month", "year", "decade", "approx"];

const DATE_RE = /^(\d{4})(?:-(\d{2})(?:-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?)?)?$/;

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

function offsetString(minutesEast: number): string {
  const sign = minutesEast >= 0 ? "+" : "-";
  const abs = Math.abs(minutesEast);
  return `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/** Local ISO 8601 timestamp with offset, e.g. 2026-10-04T14:32:00-05:00. */
export function localIso(d = new Date()): string {
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` +
    offsetString(-d.getTimezoneOffset())
  );
}

export function today(d = new Date()): string {
  return localIso(d).slice(0, 10);
}

export function isDateText(value: string): boolean {
  return DATE_RE.test(value.trim());
}

/**
 * Validates and normalizes a date/time. Timestamps without an offset get the
 * local offset for that moment; "Z" times are converted to local time.
 */
export function normalizeDate(value: string): string {
  const v = String(value).trim();
  const m = DATE_RE.exec(v);
  if (!m) throw new Error(`Invalid date "${value}". Use YYYY, YYYY-MM, YYYY-MM-DD or YYYY-MM-DDTHH:mm[:ss][±HH:MM].`);
  const [, y, mo, d, h, mi, s, off] = m;
  if (mo && (+mo < 1 || +mo > 12)) throw new Error(`Invalid month in "${value}"`);
  if (d && (+d < 1 || +d > 31)) throw new Error(`Invalid day in "${value}"`);
  if (!h) return v.slice(0, d ? 10 : mo ? 7 : 4);
  if (off === "Z") return localIso(new Date(v));
  const wall = `${y}-${mo}-${d}T${h}:${mi}:${s ?? "00"}`;
  if (off) return wall + (off.includes(":") ? off : `${off.slice(0, 3)}:${off.slice(3)}`);
  // No offset: interpret as local wall-clock time.
  const local = new Date(+y, +mo - 1, +d, +h, +mi, +(s ?? 0));
  return wall + offsetString(-local.getTimezoneOffset());
}

/** Wall-clock key of the earliest moment the date text can mean. */
export function startKey(value: string): string {
  const m = DATE_RE.exec(String(value).trim());
  if (!m) throw new Error(`Invalid date "${value}"`);
  const [, y, mo, d, h, mi, s] = m;
  return `${y}-${mo ?? "01"}-${d ?? "01"}T${h ?? "00"}:${mi ?? "00"}:${s ?? "00"}`;
}

/** Wall-clock key of the latest moment the date text can mean. */
export function endKey(value: string): string {
  const m = DATE_RE.exec(String(value).trim());
  if (!m) throw new Error(`Invalid date "${value}"`);
  const [, y, mo, d, h, mi, s] = m;
  if (h) return `${y}-${mo}-${d}T${h}:${mi}:${s ?? "59"}`;
  const month = mo ?? "12";
  const day = d ?? pad(new Date(+y, +month, 0).getDate());
  return `${y}-${month}-${day}T23:59:59`;
}

export function addDays(date: string, days: number): string {
  const [y, m, d] = date.slice(0, 10).split("-").map(Number);
  const t = new Date(y, m - 1, d + days);
  return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
}

/**
 * The key interval a dated fact covers, honoring precision and explicit ranges.
 * e.g. ("2026-09-27", "week") → 2026-09-24 .. 2026-09-30.
 */
export function interval(date: string, precision?: Precision, range?: [string, string]): { start: string; end: string } {
  if (range && range.length === 2) return { start: startKey(range[0]), end: endKey(range[1]) };
  const day = /^\d{4}-\d{2}-\d{2}/.test(date) ? date.slice(0, 10) : null;
  switch (precision) {
    case "week":
      if (day) return { start: startKey(addDays(day, -3)), end: endKey(addDays(day, 3)) };
      break;
    case "month":
      return { start: startKey(date.slice(0, 7)), end: endKey(date.slice(0, 7)) };
    case "year":
      return { start: startKey(date.slice(0, 4)), end: endKey(date.slice(0, 4)) };
    case "decade": {
      const decade = date.slice(0, 3);
      return { start: startKey(`${decade}0`), end: endKey(`${decade}9`) };
    }
    case "day":
      if (day) return { start: startKey(day), end: endKey(day) };
      break;
  }
  return { start: startKey(date), end: endKey(date) };
}

export function overlaps(a: { start: string; end: string }, b: { start: string; end: string }): boolean {
  return a.start <= b.end && b.start <= a.end;
}

/** Filename stamp: 2026-10-04T143200-0500 (or 2026-10-04T000000 for date-only). */
export function pathStamp(date: string): string {
  const key = startKey(date);
  const off = /([+-]\d{2}):?(\d{2})$/.exec(date);
  return key.slice(0, 10) + "T" + key.slice(11).replace(/:/g, "") + (off ? off[1] + off[2] : "");
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function hasTime(value: string): boolean {
  const m = DATE_RE.exec(String(value).trim());
  return !!m?.[4];
}

/** Epoch ms of a timed value, rounded down to the minute (offsetless values are local). */
function minuteMs(value: string): number {
  const ms = Date.parse(normalizeDate(value));
  return Math.floor(ms / 60_000) * 60_000;
}

/**
 * True when `end` comes before `start`. Two timed values compare as instants (so offsets are
 * honoured) at minute resolution; otherwise the start's earliest moment is compared with the
 * latest moment the end can mean, so a date-only end on the start's day is fine.
 */
export function endBeforeStart(start: string, end: string): boolean {
  if (hasTime(start) && hasTime(end)) return minuteMs(end) < minuteMs(start);
  return endKey(end).slice(0, 16) < startKey(start).slice(0, 16);
}

/** True when the value starts more than `marginMs` after now. */
export function aheadOfNow(value: string, marginMs = 5 * 60_000, now = Date.now()): boolean {
  if (hasTime(value)) return minuteMs(value) > now + marginMs;
  return startKey(value) > localIso(new Date(now + marginMs)).slice(0, 19);
}

/** A time for messages: "09:12, 7 Oct", "7 Oct" for a date, "Oct 2026" or "2026" for less. */
export function whenText(value: string): string {
  const m = DATE_RE.exec(String(value).trim());
  if (!m) return String(value);
  const [, y, mo, d, h, mi] = m;
  if (!mo) return y;
  if (!d) return `${MONTHS[+mo - 1]} ${y}`;
  const date = `${+d} ${MONTHS[+mo - 1]}`;
  return h ? `${h}:${mi}, ${date}` : date;
}
