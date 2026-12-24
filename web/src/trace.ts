// People over time, worked out: what the People lens (People.tsx) and a phone's trace
// (phone/Trace.tsx) share. The days here are numbers, counted since 1970.
import type { PeopleEntry, PeoplePerson, PeopleResponse } from "./api.ts";

export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const DAY_MS = 86_400_000;
export const YEAR = 365.25;

/** Days since 1970 for a YYYY-MM-DD date, and back. */
export const dn = (d: string) => { const [y, m = 1, dd = 1] = d.split("-").map(Number); return Date.UTC(y, m - 1, dd) / DAY_MS; };
export const ds = (n: number) => new Date(Math.round(n) * DAY_MS).toISOString().slice(0, 10);
export const yearStart = (y: number) => Date.UTC(y, 0, 1) / DAY_MS;
export function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
export const monthYear = (n: number) => { const d = new Date(n * DAY_MS); return `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
export const monthDay = (n: number) => { const d = new Date(n * DAY_MS); return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`; };
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Everything the three views share, worked out once per load. */
export interface Model {
  data: PeopleResponse;
  person: Map<string, PeoplePerson>;
  /** Each person's entries, oldest first. */
  of: Map<string, PeopleEntry[]>;
  /** The first entry's day, and today (or the last entry, if that's later). */
  t0: number;
  t1: number;
}

export function model(data: PeopleResponse): Model {
  const of = new Map<string, PeopleEntry[]>(data.people.map((p) => [p.slug, []]));
  for (const e of data.entries) for (const s of e.people) of.get(s)?.push(e);
  const now = dn(today());
  const first = data.entries.length ? dn(data.entries[0].date) : now - YEAR;
  const last = data.entries.length ? dn(data.entries[data.entries.length - 1].date) : now;
  return { data, person: new Map(data.people.map((p) => [p.slug, p])), of, t0: first, t1: Math.max(now, last) };
}

export interface Contact { slug: string; n: number; last: number; places: Set<string>; group: number; remote: number }
export interface Traced {
  /** The entries in those days, and ones dated so roughly they may be. */
  hits: PeopleEntry[];
  maybe: PeopleEntry[];
  /** Who you were with, the latest first, and who only called or wrote (when those aren't counted). */
  list: Contact[];
  callsOnly: string[];
  /** How many of the hits are calls and messages. */
  remote: number;
}

/** Who you were with from one day to another. `calls`: calls and messages count too. */
export function traceOf(m: Model, first: number, last: number, calls: boolean): Traced {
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
}

/** The list to send or keep: a line for each person. */
export function traceText(m: Model, t: Traced, days: number, last: number): string {
  const lines = t.list.map((c) => {
    const where = c.places.size ? ` at ${[...c.places].join(", ")}` : "";
    return `${m.person.get(c.slug)!.title}: last ${monthDay(c.last)} (${plural(c.n + c.remote, "time")}${where})`;
  });
  return `With me in the ${days} days up to ${monthDay(last)}:\n${lines.join("\n")}`;
}
