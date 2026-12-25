// A conversation's days, as a text-messaging app shows them: a divider where the day changes, and
// the time under each message. A reply belongs to the day its message was sent, even when it came
// in after midnight. Days are the device's own.
import type { Item } from "./chat.ts";

export interface Day {
  /** Unique in the conversation (a day can come back if the clock was set back). */
  key: string;
  /** YYYY-MM-DD. Null when what it holds has no time. */
  date: string | null;
  items: Item[];
}

const pad = (n: number) => String(n).padStart(2, "0");
/** The device's own date, YYYY-MM-DD (toISOString's is UTC's, a day ahead on an American evening). */
export const dayOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** The items by the day they were sent, in order. */
export function byDay(items: Item[]): Day[] {
  const days: Day[] = [];
  for (const item of items) {
    const date = item.at ? dayOf(new Date(item.at)) : null;
    const last = days.at(-1);
    if (last && (!date || last.date === date)) last.items.push(item);
    else days.push({ key: `${date ?? "undated"}#${days.length}`, date, items: [item] });
  }
  return days;
}

/** "Today", "Yesterday", "Tuesday, Dec 22", or with the year when it's another one. */
export function dayLabel(date: string, now = new Date()): string {
  const [y, m, d] = date.split("-").map(Number);
  if (date === dayOf(now)) return "Today";
  if (date === dayOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))) return "Yesterday";
  return new Date(y, m - 1, d).toLocaleDateString([], { weekday: "long", month: "short", day: "numeric", ...(y === now.getFullYear() ? {} : { year: "numeric" }) });
}

/** "9:42 PM": under a message, where the divider above it says which day. */
export const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { timeStyle: "short" });
