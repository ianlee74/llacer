// Read-only views behind Explore: the timeline river (counts by year and month, split by
// topic type), the constellation graph (topics, relations, shared entries, paths), full
// records, and search. None of this calls the model.
//
// Private entries come only from the vault, which leaves them out while the private tier is
// locked (allEntries, timeline, search). So while locked, nothing here can count, link, name
// or find them; the responses carry only how many there are (`hidden_private`).
import type { Vault } from "../core/vault.ts";
import { ConnectionGraph, connections } from "../core/connections.ts";
import { normalizeDate } from "../core/time.ts";
import type { TimelineItem } from "../core/vault.ts";
import {
  EXPLORE_STREAMS, type DateResponse, type EntryRecord, type ExploreItem, type ExploreStream, type GraphEdge, type GraphResponse,
  type PathResponse, type RiverResponse, type RiverYearResponse, type SearchHit, type SearchResponse, type StreamCounts, type TopicRecord,
} from "../shared/api.ts";

const NAMED = new Set<string>(EXPLORE_STREAMS.filter((s) => s !== "other"));
const streamOf = (type?: string): ExploreStream => (type && NAMED.has(type) ? (type as ExploreStream) : "other");
const ordered = (set: Set<ExploreStream>) => EXPLORE_STREAMS.filter((s) => set.has(s));
const DAY_PRECISE = new Set([undefined, "exact", "day"]);

/** Private entries the vault is hiding right now (0 when unlocked or without a private tier). */
export async function hiddenPrivate(vault: Vault): Promise<number> {
  if (vault.session.unlocked || !vault.config.recipient) return 0;
  return (await vault.listPrivateStubs()).length;
}

/** Every topic an entry involves: its topics, people and places. */
function entrySlugs(meta: any): string[] {
  return [...(meta.topics ?? []), ...(meta.people ?? []), meta.written_at?.place, ...(meta.itinerary ?? []).map((s: any) => s?.place)].filter(Boolean);
}

/** Timeline items (entries, their events, contact records' dates) with the streams each involves. */
function items(vault: Vault, q: { from?: string; to?: string; topic?: string } = {}): (ExploreItem & { start: string; end: string })[] {
  const topics = vault.topicMap();
  const streams = (slugs: string[]) => {
    const set = new Set<ExploreStream>();
    for (const s of slugs) {
      const t = topics.get(s);
      if (t) set.add(streamOf(t.meta.type));
    }
    return ordered(set);
  };
  return vault.timeline(q).map((i: TimelineItem) => {
    const entry = i.entry_id ? vault.getEntry(i.entry_id) : undefined;
    let s: ExploreStream[];
    if (i.item === "entry") s = streams(entrySlugs(entry?.meta ?? {}));
    else if (i.topic) s = streams([i.topic]);
    else {
      s = streams([...(i.people ?? []), i.place].filter(Boolean) as string[]);
      if (!s.length && entry) s = streams(entrySlugs(entry.meta));
    }
    return {
      kind: i.item, id: i.id, entry_id: i.entry_id, topic: i.topic,
      title: i.title, date: i.date, fuzzy: DAY_PRECISE.has(i.precision) ? undefined : true,
      what: i.kind, streams: s.length ? s : ["other"], private: i.private || undefined,
      start: i.start, end: i.end,
    };
  });
}

const strip = ({ start, end, ...item }: ExploreItem & { start: string; end: string }): ExploreItem => item;

function add(counts: StreamCounts, streams: ExploreStream[]) {
  for (const s of streams) counts[s] = (counts[s] ?? 0) + 1;
}

/** Counts per year, from the first item's year to the last (empty years too, so gaps show). */
export async function river(vault: Vault): Promise<RiverResponse> {
  const byYear = new Map<number, { counts: StreamCounts; items: number }>();
  for (const i of items(vault)) {
    const y = Number(i.start.slice(0, 4));
    if (!byYear.has(y)) byYear.set(y, { counts: {}, items: 0 });
    const row = byYear.get(y)!;
    add(row.counts, i.streams);
    row.items++;
  }
  const years = [...byYear.keys()];
  const out: RiverResponse = { years: [], hidden_private: await hiddenPrivate(vault) };
  if (!years.length) return out;
  for (let y = Math.min(...years); y <= Math.max(...years); y++) out.years.push({ year: y, ...(byYear.get(y) ?? { counts: {}, items: 0 }) });
  return out;
}

/** One year by month. Items whose date spans more than one month count as "undated" in it. */
export async function riverYear(vault: Vault, year: number, limit = 400): Promise<RiverYearResponse> {
  const list = items(vault, { from: String(year), to: String(year) }).filter((i) => Number(i.start.slice(0, 4)) === year);
  const months = Array.from({ length: 12 }, (_, m) => ({ month: m + 1, counts: {} as StreamCounts, items: 0 }));
  const undated = { counts: {} as StreamCounts, items: 0 };
  for (const i of list) {
    const bucket = i.start.slice(0, 7) === i.end.slice(0, 7) ? months[Number(i.start.slice(5, 7)) - 1] : undated;
    add(bucket.counts, i.streams);
    bucket.items++;
  }
  return { year, months, undated, items: list.slice(0, limit).map(strip), total: list.length, hidden_private: await hiddenPrivate(vault) };
}

/** What happened on a day, in a month or in a year. */
export function onDate(vault: Vault, date: string, limit = 200): DateResponse {
  const d = normalizeDate(date).slice(0, 10);
  const list = items(vault, { from: d, to: d });
  return { date: d, items: list.slice(0, limit).map(strip), total: list.length };
}

/**
 * Topics as nodes, linked by recorded relations and by shared entries (people who appear in
 * the same entries, as ConnectionGraph counts them). The best-connected `limit` topics are kept,
 * plus the `focus` topics (what Explore has selected) and everything linked to them.
 */
export async function graph(vault: Vault, limit = 250, focus: string[] = []): Promise<GraphResponse> {
  const g = new ConnectionGraph(vault);
  const mentions = new Map<string, number>();
  for (const e of vault.allEntries()) for (const s of new Set(entrySlugs(e.meta))) mentions.set(s, (mentions.get(s) ?? 0) + 1);

  // Recorded relations and the ones that follow from other facts (pets' owners and homes, who
  // lived or worked at a place); one line per pair, a recorded relation winning over a derived one.
  const edges: GraphEdge[] = [];
  const seen = new Set<string>();
  for (const r of [...g.stated].sort((x, y) => Number(!!x.derived) - Number(!!y.derived))) {
    const key = [r.a, r.b].sort().join("|");
    if (seen.has(key)) continue;
    seen.add(key);
    edges.push({ a: r.a, b: r.b, via: "relation", kind: r.kind, label: r.label, derived: r.derived });
  }
  for (const [key, list] of g.together) {
    const [a, b] = key.split("|");
    if (g.titles.has(a) && g.titles.has(b)) edges.push({ a, b, via: "together", count: list.length });
  }
  const degree = new Map<string, number>();
  for (const e of edges) for (const s of [e.a, e.b]) degree.set(s, (degree.get(s) ?? 0) + 1);

  const weight = (s: string) => (degree.get(s) ?? 0) * 2 + (mentions.get(s) ?? 0);
  const candidates = [...g.titles.keys()].filter((s) => weight(s) > 0).sort((a, b) => weight(b) - weight(a) || a.localeCompare(b));
  const kept = new Set(candidates.slice(0, limit));
  const focused = focus.filter((s) => g.titles.has(s));
  for (const s of focused) kept.add(s);
  for (const e of edges) if (focused.includes(e.a) || focused.includes(e.b)) { kept.add(e.a); kept.add(e.b); }
  return {
    nodes: [...kept].map((slug) => ({ slug, title: g.name(slug), type: g.titles.get(slug)!.type, entries: mentions.get(slug) ?? 0, degree: degree.get(slug) ?? 0 })),
    edges: edges.filter((e) => kept.has(e.a) && kept.has(e.b)),
    omitted: candidates.filter((s) => !kept.has(s)).length,
    hidden_private: await hiddenPrivate(vault),
  };
}

/** The shortest ways from one topic to another, through relations and shared entries. */
export async function path(vault: Vault, from: string, to: string): Promise<PathResponse | null> {
  if (!vault.getTopic(from) || !vault.getTopic(to)) return null;
  const g = new ConnectionGraph(vault);
  const paths = from === to ? [] : g.paths(from, to, 6, 5);
  return {
    from, to,
    paths: paths.map((p) => ({ hops: p.hops, path: p.path.map((s) => ({ ...s, type: g.titles.get(s.slug)?.type })) })),
    hidden_private: await hiddenPrivate(vault),
  };
}

const place = (a: any) => (a ? [a.city, a.state, a.country].filter(Boolean).join(", ") || undefined : undefined);

/** A topic's whole record: its text, facts, relations, who it's with, and its timeline. */
export async function topicRecord(vault: Vault, slug: string, limit = 60): Promise<TopicRecord | null> {
  const t = vault.getTopic(slug);
  if (!t) return null;
  const r = vault.readTopic(slug, 0);
  const c = connections(vault, { slug, limit: 12 }) as any;
  const timeline = items(vault, { topic: slug }).reverse();
  const m = t.meta;
  return {
    slug, title: m.title, type: m.type,
    aliases: m.aliases?.length ? m.aliases : undefined,
    roles: m.roles?.length ? m.roles.map((x) => ({ name: x.name, from: x.from, to: x.to })) : undefined,
    status: typeof m.status === "string" ? m.status : undefined,
    place: place(m.address),
    tags: m.tags?.length ? m.tags : undefined,
    summary: t.body,
    facts: Object.entries(r.facts).map(([kind, f]: [string, any]) => ({ kind, value: f.value, conflict: f.conflict || undefined })),
    // A works-at relation's own `title` is the job title: it becomes the label.
    relations: c.relations.map((x: any) => {
      const title = vault.getTopic(x.with)?.meta.title ?? x.with;
      return { kind: x.kind, with: x.with, title, type: x.type, label: x.label ?? (x.title !== title ? x.title : undefined) };
    }),
    together: c.together.people.slice(0, 12).map((x: any) => ({ with: x.with, title: x.title, type: vault.getTopic(x.with)?.meta.type, count: x.count, last: x.last })),
    timeline: timeline.slice(0, limit).map(strip),
    timeline_total: timeline.length,
    last_mentioned: r.last_mentioned,
    private: r.private ? ("locked" in r.private ? { locked: true } : { ids: r.private.ids, notes: r.private.notes }) : undefined,
    hidden_private: await hiddenPrivate(vault),
  };
}

/** A whole entry. A private one while locked says only that it's locked; an unknown one is null. */
export async function entryRecord(vault: Vault, id: string): Promise<EntryRecord | null> {
  if (!vault.getEntry(id)) {
    const locked = !vault.session.unlocked && !!vault.config.recipient && (await vault.listPrivateStubs()).some((s) => s.id === id);
    return locked ? { id, title: "Private entry", private: true, locked: true } : null;
  }
  const e = await vault.loadEntry(id);
  const m = e.meta;
  const topics = [...new Set(entrySlugs(m))].flatMap((s) => {
    const t = vault.getTopic(s);
    return t ? [{ slug: s, title: t.meta.title, type: t.meta.type }] : [];
  });
  return {
    id, title: m.title, occurred: m.occurred, fuzzy: DAY_PRECISE.has(m.occurred_precision) ? undefined : true,
    type: m.type, tags: m.tags?.length ? m.tags : undefined, topics,
    events: m.events?.length ? m.events.map((ev) => ({ id: ev.id, date: ev.date, summary: (ev as any).summary, kind: ev.kind })) : undefined,
    body: e.body, private: m.private || undefined,
  };
}

const DATE_Q = /^\d{4}(-\d{2}(-\d{2})?)?$/;

/** Topics and entries (the vault's own search, which skips private entries while locked), and a date. */
export function search(vault: Vault, q: string, limit = 20): SearchResponse {
  const query = q.trim().slice(0, 200);
  const hits: SearchHit[] = [];
  if (DATE_Q.test(query)) {
    try {
      const d = normalizeDate(query);
      hits.push({ kind: "date", id: d, title: d, date: d });
    } catch { /* not a real date */ }
  }
  // Titles and aliases first: "maya" should find Maya Ortiz before entries that mention her.
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length) {
    const named = vault.allTopics()
      .filter((t) => words.every((w) => [t.meta.title, ...(t.meta.aliases ?? []), t.meta.slug].some((n) => String(n).toLowerCase().includes(w))))
      .sort((a, b) => a.meta.title.localeCompare(b.meta.title))
      .slice(0, 8);
    for (const t of named) hits.push({ kind: "topic", id: t.meta.slug, title: t.meta.title, type: t.meta.type });
  }
  for (const r of vault.search(query, { limit: limit * 2 }) as any[]) {
    if (r.kind === "topic" || r.kind === "contact") {
      if (!r.slug || hits.some((h) => h.kind === "topic" && h.id === r.slug)) continue;
      hits.push({ kind: "topic", id: r.slug, title: vault.getTopic(r.slug)?.meta.title ?? r.title, type: r.type, snippet: r.snippet });
    } else {
      const e = vault.getEntry(r.id);
      if (!e) continue;
      hits.push({ kind: "entry", id: r.id, title: r.title, date: r.occurred, snippet: r.snippet, private: e.meta.private || undefined });
    }
    if (hits.length >= limit) break;
  }
  return { q: query, hits: hits.slice(0, limit), private_skipped: !vault.session.unlocked && !!vault.config.recipient };
}
