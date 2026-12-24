// Read-only views behind Explore: the timeline river (counts by year and month, split by
// topic type), the constellation graph (topics, relations, shared entries, paths), full
// records, the zoomable timeline, places with role history, the tag tree, and search. None of
// this calls the model.
//
// Private entries come only from the vault, which leaves them out while the private tier is
// locked (allEntries, timeline, search). So while locked, nothing here can count, link, name
// or find them; the responses carry only how many there are (`hidden_private`).
import { FamilyGraph, isFamilyKind } from "../core/family.ts";
import type { VaultReader } from "../core/union.ts";
import { contactCard } from "./contact.ts";
import { ConnectionGraph, connections } from "../core/connections.ts";
import { endKey, interval, localIso, normalizeDate, startKey } from "../core/time.ts";
import { resolveRole, roleNames, roleSpan } from "../core/roles.ts";
import { entryInterval, type TimelineItem } from "../core/vault.ts";
import {
  EXPLORE_STREAMS, type MapTiles, type PlaceInfo, type PlacesResponse, type RoleHistory, type TagNode, type TagsResponse,
  type TimelineFacet, type TimelineLensItem, type TimelineResponse, type DateResponse, type EntryRecord, type ExploreItem, type ExploreStream, type GraphEdge, type GraphResponse,
  type PathResponse, type PeopleCircle, type PeopleEntry, type PeoplePerson, type PeopleResponse, type RiverGapTodo, type RiverMilestone, type RiverResponse, type RiverSpan, type RiverYearResponse, type SearchHit, type SearchResponse, type SpineResponse, type SpineYear, type StreamCounts, type TopicRecord,
} from "../shared/api.ts";

const NAMED = new Set<string>(EXPLORE_STREAMS.filter((s) => s !== "other"));
const streamOf = (type?: string): ExploreStream => (type && NAMED.has(type) ? (type as ExploreStream) : "other");
const ordered = (set: Set<ExploreStream>) => EXPLORE_STREAMS.filter((s) => set.has(s));
const DAY_PRECISE = new Set([undefined, "exact", "day"]);

/** Several vaults read together: results say which vault they're from. */
const multi = (v: VaultReader) => (v.vaultIds?.().length ?? 1) > 1;
const topicVaults = (v: VaultReader, slug: string): string[] | undefined => (multi(v) ? (v.getTopic(slug) as { vaults?: string[] } | undefined)?.vaults : undefined);
const entryVault = (v: VaultReader, id: string): string | undefined => (multi(v) ? v.vaultOfEntry?.(id) : undefined);

/** Private entries the vault is hiding right now (0 when unlocked or without a private tier). */
export async function hiddenPrivate(vault: VaultReader): Promise<number> {
  if (vault.session.unlocked || !vault.config.recipient) return 0;
  return (await vault.listPrivateStubs()).length;
}

/** Every topic an entry involves: its topics, people and places. */
function entrySlugs(meta: any): string[] {
  return [...(meta.topics ?? []), ...(meta.people ?? []), meta.written_at?.place, ...(meta.itinerary ?? []).map((s: any) => s?.place)].filter(Boolean);
}

/** `people`: an event's own people (or a contact record's topic), unlike `about`, which adds its place and entry's topics. */
type Item = ExploreItem & { start: string; end: string; precision?: string; about: string[]; tags: string[]; people?: string[] };

/**
 * Timeline items (entries, their events, contact records' dates) with the streams each involves,
 * and the topics (`about`) and tags each one touches.
 */
function items(vault: VaultReader, q: { from?: string; to?: string; topic?: string; people?: string[]; tags?: string[] } = {}): Item[] {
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
    const entryTopics = entry ? entrySlugs(entry.meta) : [];
    let about: string[];
    let s: ExploreStream[];
    if (i.item === "entry") s = streams(about = entryTopics);
    else if (i.topic) s = streams(about = [i.topic]);
    else {
      s = streams(about = [...(i.people ?? []), i.place].filter(Boolean) as string[]);
      if (!s.length) s = streams(entryTopics);
    }
    return {
      kind: i.item, id: i.id, entry_id: i.entry_id, topic: i.topic,
      title: i.title, date: i.date, fuzzy: DAY_PRECISE.has(i.precision) ? undefined : true,
      what: i.kind, streams: s.length ? s : ["other"], private: i.private || undefined,
      vault: multi(vault) ? i.vault : undefined,
      start: i.start, end: i.end, precision: i.precision,
      // An event belongs where its entry was too (a place filter finds both).
      about: i.item === "event" ? [...new Set([...about, ...entryTopics])] : about,
      tags: i.tags ?? [],
      people: i.people,
    };
  });
}

const strip = ({ start, end, precision, about, tags, people, ...item }: Item): ExploreItem => item;

function add(counts: StreamCounts, streams: ExploreStream[]) {
  for (const s of streams) counts[s] = (counts[s] ?? 0) + 1;
}

/**
 * Counts per year, from the first item's year to the last (empty years too, so gaps show), with
 * the milestones to pin, the rough dates to draw as bars, and the open gap to-dos. An item counts
 * once, in its start year.
 */
export async function river(vault: VaultReader): Promise<RiverResponse> {
  const all = items(vault);
  const byYear = new Map<number, { counts: StreamCounts; items: number }>();
  for (const i of all) {
    const y = Number(i.start.slice(0, 4));
    if (!byYear.has(y)) byYear.set(y, { counts: {}, items: 0 });
    const row = byYear.get(y)!;
    add(row.counts, i.streams);
    row.items++;
  }
  const years = [...byYear.keys()];
  const out: RiverResponse = {
    years: [], milestones: riverMilestones(vault, all), spans: riverSpans(all), gap_todos: await riverGapTodos(vault),
    hidden_private: await hiddenPrivate(vault),
  };
  if (!years.length) return out;
  for (let y = Math.min(...years); y <= Math.max(...years); y++) out.years.push({ year: y, ...(byYear.get(y) ?? { counts: {}, items: 0 }) });
  return out;
}

/** Event kinds pinned on the river: the facts `derivedFacts` reads, and new jobs. */
export const MILESTONE_KINDS = ["birth", "death", "marriage", "divorce", "adoption", "graduation", "move", "job"] as const;
const MILESTONE_SET = new Set<string>(MILESTONE_KINDS);
/** Which pins win when there are too many: life events, then moves and jobs, then the rest. */
const MILESTONE_RANK: Record<string, number> = { birth: 0, death: 0, marriage: 0, move: 1, job: 1, adoption: 2, divorce: 2, graduation: 2 };
const MAX_MILESTONES = 200;
const MAX_SPANS = 500;
/** Immediate family, as kinship walks from the owner: parent, child, spouse or partner, sibling. */
const IMMEDIATE = new Set(["P", "C", "S", "PC"]);

const milestoneKind = (kind?: string): string | undefined => {
  const k = (kind ?? "").trim().toLowerCase().replace(/[\s_]+/g, "-");
  const n = k === "new-job" ? "job" : k;
  return MILESTONE_SET.has(n) ? n : undefined;
};

/**
 * The river's pins: dated births, deaths, marriages, moves, new jobs… of the vault owner and
 * their immediate family (entry events and contact records' dates), and the start of each span of
 * the owner's home role (a move) and work role (a new job). An entry event that names nobody is the
 * owner's (the journal is first person). Private entries are already left out of `all` while locked.
 */
export function riverMilestones(vault: VaultReader, all: Item[] = items(vault)): RiverMilestone[] {
  const topics = vault.allTopics();
  const fam = new FamilyGraph(topics);
  const self = fam.self;
  const family = new Map<string, string>(self ? fam.kin(self, 1).filter((k) => IMMEDIATE.has(k.steps)).map((k) => [k.slug, k.title]) : []);

  const events: RiverMilestone[] = [];
  for (const i of all) {
    if (i.kind !== "event") continue;
    const what = milestoneKind(i.what);
    if (!what) continue;
    const named = i.people ?? [];
    let who: string | undefined;
    if (!named.length) {
      if (!i.entry_id) continue; // a contact record's date always names its record
    } else if (self && named.includes(self)) {
      who = undefined;
    } else {
      const kin = named.find((s) => family.has(s));
      if (!kin) continue;
      who = family.get(kin);
    }
    const { about, tags, people, precision, start, end, ...item } = i;
    events.push({ ...item, what, start: day(start), end: day(end), who });
  }

  // Role starts: the owner's homes and workplaces.
  const roleKinds: Record<string, { what: string; title: (t: string) => string }> = {
    home: { what: "move", title: (t) => `Moved to ${t}` },
    work: { what: "job", title: (t) => `Started at ${t}` },
  };
  const roles: RiverMilestone[] = [];
  for (const t of topics) {
    for (const r of t.meta.roles ?? []) {
      if (!r.from) continue;
      const name = roleNames(r).find((n) => Object.hasOwn(roleKinds, n));
      if (!name) continue;
      let iv: { start: string; end: string };
      try { iv = interval(String(r.from), r.from_precision); } catch { continue; }
      const start = day(iv.start), end = day(iv.end);
      roles.push({
        kind: "event", id: `role:${t.meta.slug}:${r.from}`, topic: t.meta.slug, title: roleKinds[name].title(t.meta.title),
        date: String(r.from), fuzzy: !DAY_PRECISE.has(r.from_precision) || start !== end ? true : undefined,
        what: roleKinds[name].what, streams: [streamOf(t.meta.type)], vault: multi(vault) ? topicVaults(vault, t.meta.slug)?.[0] : undefined,
        start, end,
      });
    }
  }

  // An event and a role start of the same kind in the same month are one pin: the event.
  const month = (m: RiverMilestone) => `${m.what}|${m.start.slice(0, 7)}`;
  const covered = new Set(events.map(month));
  const byId = new Map<string, RiverMilestone>();
  for (const m of [...events, ...roles.filter((r) => !covered.has(month(r)))]) if (!byId.has(m.id)) byId.set(m.id, m);

  return [...byId.values()]
    .sort((a, b) => (MILESTONE_RANK[a.what] ?? 9) - (MILESTONE_RANK[b.what] ?? 9) || a.start.localeCompare(b.start))
    .slice(0, MAX_MILESTONES)
    .sort((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id));
}

const ROUGH = new Set(["year", "decade", "approx"]);
const daysOf = (s: { start: string; end: string }) => (Date.parse(day(s.end)) - Date.parse(day(s.start))) / 86_400_000;

/** Items with a rough date (year, decade or approx, or running across years): the river's blurred bars. */
function riverSpans(all: Item[]): RiverSpan[] {
  return all
    .filter((i) => (i.precision && ROUGH.has(i.precision)) || i.start.slice(0, 4) !== i.end.slice(0, 4))
    .map(({ about, tags, people, precision, start, end, ...item }): RiverSpan => ({ ...item, start: day(start), end: day(end), precision: precision ?? "range" }))
    .sort((a, b) => daysOf(a) - daysOf(b) || a.start.localeCompare(b.start))
    .slice(0, MAX_SPANS)
    .sort((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id));
}

/** Open gap to-dos with a period, as year ranges (to-dos aren't private, so locked or not). */
async function riverGapTodos(vault: VaultReader): Promise<RiverGapTodo[]> {
  return (await vault.todos.all())
    .map((t) => t.meta)
    .filter((m) => m.status === "open" && m.todo_type === "gap" && m.gap_from)
    .map((m) => ({ id: m.id, title: m.title, from: Number(m.gap_from!.slice(0, 4)), to: Number((m.gap_to ?? m.gap_from!).slice(0, 4)) }))
    .sort((a, b) => a.from - b.from || a.to - b.to);
}

/** One year by month. Items whose date spans more than one month count as "undated" in it. */
export async function riverYear(vault: VaultReader, year: number, limit = 400): Promise<RiverYearResponse> {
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

/** The most years the spine covers, so one stray date can't stretch it out of use. */
const SPINE_YEARS = 200;

/**
 * Entries per month for the strip along the foot of the window, from the first entry's year through
 * this one (empty years too). Only the entries' own dates count, not their events or contact
 * records' dates: it's cheap (nothing is read or sorted), and a grandparent's birthday doesn't
 * squeeze the journal into the last few pixels.
 */
export async function spine(vault: VaultReader, now = new Date()): Promise<SpineResponse> {
  const byYear = new Map<number, SpineYear>();
  const row = (year: number) => {
    if (!byYear.has(year)) byYear.set(year, { year, months: Array(12).fill(0), undated: 0 });
    return byYear.get(year)!;
  };
  for (const { meta } of vault.allEntries()) {
    const { start, end } = interval(meta.occurred, meta.occurred_precision);
    const y = row(Number(start.slice(0, 4)));
    // Known to about the month: a week that straddles two counts in the first.
    const rough = ROUGH.has(meta.occurred_precision ?? "") || daysOf({ start, end }) > 31;
    if (rough) y.undated++;
    else y.months[Number(start.slice(5, 7)) - 1]++;
  }
  const out: SpineResponse = { years: [], hidden_private: await hiddenPrivate(vault) };
  if (!byYear.size) return out;
  const last = Math.max(now.getFullYear(), ...byYear.keys());
  for (let y = Math.max(Math.min(...byYear.keys()), last - SPINE_YEARS + 1); y <= last; y++) out.years.push(row(y));
  return out;
}

/** What happened on a day, in a month or in a year. */
export function onDate(vault: VaultReader, date: string, limit = 200): DateResponse {
  const d = normalizeDate(date).slice(0, 10);
  const list = items(vault, { from: d, to: d });
  return { date: d, items: list.slice(0, limit).map(strip), total: list.length };
}

/**
 * Topics as nodes, linked by recorded relations and by shared entries (people who appear in
 * the same entries, as ConnectionGraph counts them). The best-connected `limit` topics are kept,
 * plus the `focus` topics (what Explore has selected) and everything linked to them.
 */
export async function graph(vault: VaultReader, limit = 500, focus: string[] = []): Promise<GraphResponse> {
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
  // Links to topics left off the graph, so selecting a topic can bring them in.
  const hidden = new Map<string, number>();
  for (const e of edges) {
    if (kept.has(e.a) && !kept.has(e.b)) hidden.set(e.a, (hidden.get(e.a) ?? 0) + 1);
    if (kept.has(e.b) && !kept.has(e.a)) hidden.set(e.b, (hidden.get(e.b) ?? 0) + 1);
  }
  return {
    nodes: [...kept].map((slug) => ({ slug, title: g.name(slug), type: g.titles.get(slug)!.type, entries: mentions.get(slug) ?? 0, degree: degree.get(slug) ?? 0, hidden: hidden.get(slug), vaults: topicVaults(vault, slug) })),
    edges: edges.filter((e) => kept.has(e.a) && kept.has(e.b)),
    omitted: candidates.filter((s) => !kept.has(s)).length,
    hidden_private: await hiddenPrivate(vault),
  };
}

const WORK_KINDS = new Set(["manager", "reports-to", "assistant", "assists", "colleague", "coworker", "co-worker", "mentor", "mentee", "client", "employee", "employer"]);
const EMPLOYED = new Set(["works-at", "worked-at", "member-of"]);
const WORK_WORDS = /\b(co-?worker|colleague|boss|manager|employee|client|team|work|mentor|report)\b/i;
const FRIEND_WORDS = /\bfriend|\bbuddy|\bpal\b|roommate|neighbou?r/i;
/** A call, video call or message, going by an entry's title or tags. */
const REMOTE_WORDS = /\b(call(s|ed|ing)?|phoned?|phone call|facetime|zoom|video ?call|teams meeting|google meet|texts?|texted|texting|e-?mail(s|ed)?|messaged|dm'?d?|voicemail|slack(ed)?)\b/i;

/**
 * Explore's People lens: everyone who appears in entries (in them, as a topic, or in one of
 * their events), sorted into family, friends, work and others by what they are to the vault
 * owner, and each entry's date, place and people. The busiest `limit` people are kept.
 */
export async function people(vault: VaultReader, limit = 150): Promise<PeopleResponse> {
  const topics = vault.allTopics();
  const isPerson = new Set(topics.filter((t) => t.meta.type === "people").map((t) => t.meta.slug));
  const fam = new FamilyGraph(topics);
  const self = fam.self;
  const g = new ConnectionGraph(vault);
  const tm = vault.topicMap();

  const out: PeopleEntry[] = [];
  const stats = new Map<string, { n: number; first: string; last: string }>();
  for (const e of vault.allEntries()) {
    const m = e.meta as any;
    if (m.type === "import") continue; // a roster, not a scene (see ConnectionGraph)
    const who = [...new Set([...(m.people ?? []), ...(m.topics ?? []), ...(m.events ?? []).flatMap((ev: any) => ev.people ?? [])])]
      .filter((s: string) => isPerson.has(s) && s !== self) as string[];
    if (!who.length) continue;
    let iv: { start: string; end: string };
    try { iv = entryInterval(m); } catch { continue; }
    const date = day(iv.start), end = day(iv.end);
    const fuzzy = !DAY_PRECISE.has(m.occurred_precision) || (!!m.end && end !== date);
    const placeSlug: string | undefined = m.written_at?.place ?? (m.topics ?? []).find((s: string) => tm.get(s)?.meta.type === "places") ?? m.itinerary?.find((s: any) => s?.place)?.place;
    const remote = REMOTE_WORDS.test(m.title ?? "") || (m.tags ?? []).some((t: string) => REMOTE_WORDS.test(t.replace(/-/g, " ")));
    out.push({
      id: m.id, title: m.title, date, fuzzy: fuzzy || undefined, end: fuzzy ? end : undefined, people: who,
      place: placeSlug ? tm.get(placeSlug)?.meta.title ?? m.written_at?.as : m.written_at?.as ?? m.written_at?.city,
      place_slug: placeSlug && tm.has(placeSlug) ? placeSlug : undefined,
      remote: remote || undefined, private: m.private || undefined, vault: entryVault(vault, m.id),
    });
    for (const s of who) {
      const st = stats.get(s);
      if (!st) stats.set(s, { n: 1, first: date, last: date });
      else { st.n++; if (date < st.first) st.first = date; if (date > st.last) st.last = date; }
    }
  }
  out.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));

  const ranked = [...stats].sort((a, b) => b[1].n - a[1].n || a[0].localeCompare(b[0]));
  const kept = new Set(ranked.slice(0, limit).map(([s]) => s));

  // What each person is to the owner: family (kin), a relation recorded with them, their
  // `relationship`, or an employer they share.
  const kin = new Map(self ? fam.kin(self, 4).map((k) => [k.slug, k.relation]) : []);
  const selfEdges = (self && g.edges.get(self)) || [];
  const employers = (slug: string) => new Set((g.edges.get(slug) ?? []).filter((x) => x.via === "relation" && EMPLOYED.has(x.kind) && tm.get(x.to)?.meta.type === "orgs").map((x) => x.to));
  const mine = self ? employers(self) : new Set<string>();
  const circleOf = (slug: string): { circle: PeopleCircle; relation?: string } => {
    if (kin.has(slug)) return { circle: "family", relation: kin.get(slug) };
    const rel = tm.get(slug)?.meta as any;
    const said = typeof rel?.relationship === "string" ? rel.relationship as string : undefined;
    const kinds = selfEdges.filter((x) => x.to === slug && x.via === "relation").map((x) => x.kind);
    if (kinds.some(isFamilyKind)) return { circle: "family", relation: said ?? kinds.find(isFamilyKind) };
    if (kinds.some((k) => WORK_KINDS.has(k)) || (said && WORK_WORDS.test(said))) return { circle: "work", relation: said ?? kinds.find((k) => WORK_KINDS.has(k)) };
    if (kinds.includes("friend") || (said && FRIEND_WORDS.test(said))) return { circle: "friends", relation: said ?? "friend" };
    const shared = [...employers(slug)].find((o) => mine.has(o));
    if (shared) return { circle: "work", relation: `works at ${tm.get(shared)?.meta.title ?? shared}` };
    return { circle: "other", relation: said };
  };

  const list: PeoplePerson[] = [...kept].map((slug) => {
    const st = stats.get(slug)!;
    return { slug, title: g.name(slug), ...circleOf(slug), entries: st.n, first: st.first, last: st.last, vaults: topicVaults(vault, slug) };
  });
  const entries = out.flatMap((e) => {
    const who = e.people.filter((s) => kept.has(s));
    return who.length ? [{ ...e, people: who }] : [];
  });
  return { people: list, entries, omitted: stats.size - kept.size, hidden_private: await hiddenPrivate(vault) };
}

/** The shortest ways from one topic to another, through relations and shared entries. */
export async function path(vault: VaultReader, from: string, to: string): Promise<PathResponse | null> {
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
export async function topicRecord(vault: VaultReader, slug: string, limit = 60): Promise<TopicRecord | null> {
  const t = vault.getTopic(slug);
  if (!t) return null;
  const r = await vault.readTopic(slug, 0);
  const c = connections(vault, { slug, limit: 12 }) as any;
  const timeline = items(vault, { topic: slug }).reverse();
  const m = t.meta;
  const graph = m.type === "people" ? new FamilyGraph(vault.allTopics()) : undefined;
  const records = multi(vault) && r.records && r.records.length > 1 ? r.records.map((x) => ({ vault: x.vault, summary: x.summary })) : undefined;
  return {
    slug, title: m.title, type: m.type,
    vaults: topicVaults(vault, slug), records,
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
      const family = m.type === "people" && x.type === "people" && isFamilyKind(x.kind) ? true : undefined;
      return { kind: x.kind, with: x.with, title, type: x.type, label: x.label ?? (x.title !== title ? x.title : undefined), family };
    }),
    gender: graph?.gender.get(slug),
    gender_guessed: graph?.guessed.has(slug) || undefined,
    family: graph
      ? graph.kin(slug).map((k) => ({ slug: k.slug, title: k.title, relation: k.relation, generation: k.generation, via: k.via.length ? k.via.map((v) => v.title) : undefined }))
      : undefined,
    together: c.together.people.slice(0, 12).map((x: any) => ({ with: x.with, title: x.title, type: vault.getTopic(x.with)?.meta.type, count: x.count, last: x.last })),
    timeline: timeline.slice(0, limit).map(strip),
    timeline_total: timeline.length,
    last_mentioned: r.last_mentioned,
    private: r.private ? ("locked" in r.private ? { locked: true } : { ids: r.private.ids, notes: r.private.notes }) : undefined,
    private_editable: vault.session.unlocked && !!vault.config.recipient ? true : undefined,
    contact: contactCard(vault, t),
    hidden_private: await hiddenPrivate(vault),
  };
}

/** A whole entry. A private one while locked says only that it's locked; an unknown one is null. */
export async function entryRecord(vault: VaultReader, id: string): Promise<EntryRecord | null> {
  if (!vault.getEntry(id)) {
    const locked = !vault.session.unlocked && !!vault.config.recipient && (await vault.listPrivateStubs()).some((s) => s.id === id);
    return locked ? { id, title: "Private entry", private: true, locked: true } : null;
  }
  const e = await vault.loadEntry(id);
  const { body, hidden } = await vault.revealBody(e);
  const m = e.meta;
  const topics = [...new Set(entrySlugs(m))].flatMap((s) => {
    const t = vault.getTopic(s);
    return t ? [{ slug: s, title: t.meta.title, type: t.meta.type }] : [];
  });
  return {
    id, title: m.title, occurred: m.occurred, fuzzy: DAY_PRECISE.has(m.occurred_precision) ? undefined : true,
    type: m.type, tags: m.tags?.length ? m.tags : undefined, topics,
    events: m.events?.length ? m.events.map((ev) => ({ id: ev.id, date: ev.date, summary: (ev as any).summary, kind: ev.kind })) : undefined,
    body, private: m.private || undefined, private_parts_hidden: hidden || undefined,
    vault: entryVault(vault, id),
  };
}

export interface TimelineLensQuery {
  /** The window (any date text; empty means all time). */
  from?: string;
  to?: string;
  people?: string[];
  tags?: string[];
  places?: string[];
  /** Most items to return (more are thinned evenly). */
  limit?: number;
}

const day = (key: string) => key.slice(0, 10);

/**
 * The zoomable timeline: the items in a window, the filtered set's extent and years (for gaps
 * and "fit"), and what each filter can choose from.
 */
export async function timelineLens(vault: VaultReader, q: TimelineLensQuery): Promise<TimelineResponse> {
  const from = q.from ? startKey(normalizeDate(q.from)) : "";
  const to = q.to ? endKey(normalizeDate(q.to)) : "";
  const limit = Math.max(1, Math.min(5000, q.limit ?? 2000));
  const all = items(vault);
  const places = q.places?.length ? new Set(q.places) : null;
  const filtered = (q.people?.length || q.tags?.length ? items(vault, { people: q.people, tags: q.tags }) : all)
    .filter((i) => !places || i.about.some((s) => places.has(s)));

  const inWindow = filtered.filter((i) => (!to || i.start <= to) && (!from || i.end >= from));
  // Too many to draw: an even sample, so no stretch of time goes missing.
  const shown = inWindow.length > limit ? Array.from({ length: limit }, (_, j) => inWindow[Math.floor((j * inWindow.length) / limit)]) : inWindow;

  // An item counts in every year its date could mean, so "the 1990s" leaves no gap there.
  const byYear = new Map<number, number>();
  for (const i of filtered) {
    for (let y = Number(i.start.slice(0, 4)); y <= Number(i.end.slice(0, 4)); y++) byYear.set(y, (byYear.get(y) ?? 0) + 1);
  }
  const ys = [...byYear.keys()];
  const years: TimelineResponse["years"] = [];
  if (ys.length) for (let y = Math.min(...ys); y <= Math.max(...ys); y++) years.push({ year: y, items: byYear.get(y) ?? 0 });

  const topics = vault.topicMap();
  const facet = (counts: Map<string, number>, title: (s: string) => string | undefined): TimelineFacet[] =>
    [...counts].flatMap(([slug, count]) => {
      const t = title(slug);
      return t ? [{ slug, title: t, count }] : [];
    }).sort((a, b) => b.count - a.count || a.title.localeCompare(b.title)).slice(0, 60);
  const people = new Map<string, number>(), tagCounts = new Map<string, number>(), placeCounts = new Map<string, number>();
  const bump = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
  for (const i of all) {
    for (const s of new Set(i.about)) {
      const type = topics.get(s)?.meta.type;
      if (type === "people") bump(people, s);
      else if (type === "places") bump(placeCounts, s);
    }
    for (const t of new Set(i.tags)) bump(tagCounts, t);
  }
  const topicTitle = (s: string) => topics.get(s)?.meta.title;
  return {
    items: shown.map(({ about, tags, people, ...i }): TimelineLensItem => i),
    total: inWindow.length,
    sampled: shown.length < inWindow.length || undefined,
    first: filtered.length ? day(filtered.reduce((m, i) => (i.start < m ? i.start : m), filtered[0].start)) : undefined,
    last: filtered.length ? day(filtered.reduce((m, i) => (i.end > m ? i.end : m), filtered[0].end)) : undefined,
    years,
    facets: { people: facet(people, topicTitle), tags: facet(tagCounts, (s) => vault.tags.tags[s]?.name ?? s), places: facet(placeCounts, topicTitle) },
    hidden_private: await hiddenPrivate(vault),
  };
}

const COARSE = new Set(["week", "month", "year", "decade", "approx"]);

/**
 * Place topics (with coordinates where known, and how many entries involve each) and the
 * history of every role: which place was "home", or which org was "work", when.
 */
export async function places(vault: VaultReader, tiles: MapTiles | null = null): Promise<PlacesResponse> {
  const uses = new Map<string, { n: number; first: string; last: string }>();
  for (const e of vault.allEntries()) {
    const at = entryInterval(e.meta).start;
    for (const s of new Set(entrySlugs(e.meta))) {
      const u = uses.get(s);
      if (!u) uses.set(s, { n: 1, first: at, last: at });
      else {
        u.n++;
        if (at < u.first) u.first = at;
        if (at > u.last) u.last = at;
      }
    }
  }
  const list: PlaceInfo[] = vault.listPlaces({ limit: 100_000 }).items.map((p: any): PlaceInfo => {
    const u = uses.get(p.slug);
    const c = p.coords;
    return {
      slug: p.slug, title: p.title, kind: p.place_kind, address: place(p.address),
      coords: c && Number.isFinite(c.lat) && Number.isFinite(c.lon) ? { lat: c.lat, lon: c.lon } : undefined,
      entries: u?.n ?? 0, first: u ? day(u.first) : undefined, last: u ? day(u.last) : undefined,
      roles: p.roles?.length ? p.roles.map((r: any) => ({ name: r.name, from: r.from, to: r.to })) : undefined,
    };
  }).sort((a, b) => b.entries - a.entries || a.title.localeCompare(b.title));

  // Roles live on any topic (home on a place, work on an org), grouped by name, oldest first.
  const groups = new Map<string, RoleHistory>();
  const topics = vault.allTopics();
  for (const t of topics) {
    for (const r of t.meta.roles ?? []) {
      const key = r.name.trim().toLowerCase();
      if (!groups.has(key)) groups.set(key, { role: r.name, spans: [] });
      groups.get(key)!.spans.push({
        slug: t.meta.slug, title: t.meta.title, type: t.meta.type, from: r.from, to: r.to,
        from_fuzzy: (!!r.from_precision && COARSE.has(r.from_precision)) || undefined,
        to_fuzzy: (!!r.to_precision && COARSE.has(r.to_precision)) || undefined,
      });
    }
  }
  const now = localIso();
  const roles = [...groups.values()].map((g) => {
    g.spans.sort((a, b) => roleSpan({ name: g.role, ...a }).start.localeCompare(roleSpan({ name: g.role, ...b }).start));
    return { ...g, now: resolveRole(topics, g.role, now).match?.slug };
  }).sort((a, b) => {
    const home = (r: RoleHistory) => (r.role.toLowerCase() === "home" ? 0 : 1);
    return home(a) - home(b) || b.spans.length - a.spans.length || a.role.localeCompare(b.role);
  });
  return { places: list, roles, tiles, hidden_private: await hiddenPrivate(vault) };
}

/**
 * The tag hierarchy with entry counts and dates. While the private tier is locked, a tag that
 * no visible entry uses and nobody set up (no kind, dates, parent or children) is left out: it
 * may have come from a private entry.
 */
export async function tags(vault: VaultReader): Promise<TagsResponse> {
  const reg = vault.tags;
  const direct = new Map<string, number>();
  const under = new Map<string, { n: number; first: string; last: string }>();
  let untagged = 0;
  for (const e of vault.allEntries()) {
    const own = new Set<string>(e.meta.tags ?? []);
    if (!own.size) { untagged++; continue; }
    const at = day(entryInterval(e.meta).start);
    const lifted = new Set<string>();
    for (const t of own) {
      direct.set(t, (direct.get(t) ?? 0) + 1);
      for (const a of reg.has(t) ? reg.ancestors(t) : [t]) lifted.add(a);
    }
    for (const t of lifted) {
      const u = under.get(t);
      if (!u) under.set(t, { n: 1, first: at, last: at });
      else {
        u.n++;
        if (at < u.first) u.first = at;
        if (at > u.last) u.last = at;
      }
    }
  }
  const locked = !vault.session.unlocked && !!vault.config.recipient;
  const node = (n: any): TagNode | null => {
    const children = (n.children as any[]).map(node).filter((c): c is TagNode => !!c);
    const u = under.get(n.slug);
    if (locked && !u && !children.length && !n.kind && !n.start && !n.parents?.length) return null;
    return {
      slug: n.slug, name: n.name ?? n.slug, kind: n.kind, start: n.start, end: n.end, aliases: n.aliases?.length ? n.aliases : undefined,
      count: direct.get(n.slug) ?? 0, total: u?.n ?? 0, first: u?.first, last: u?.last, children,
    };
  };
  const roots = reg.tree().map(node).filter((r): r is TagNode => !!r);
  // Tags on entries that the registry doesn't know (written by hand) are roots of their own.
  for (const [slug, count] of direct) {
    if (reg.has(slug)) continue;
    const u = under.get(slug)!;
    roots.push({ slug, name: slug, count, total: u.n, first: u.first, last: u.last, children: [] });
  }
  roots.sort((a, b) => a.slug.localeCompare(b.slug));
  return { roots, untagged, hidden_private: await hiddenPrivate(vault) };
}

const DATE_Q = /^\d{4}(-\d{2}(-\d{2})?)?$/;

/** Topics and entries (the vault's own search, which skips private entries while locked), and a date. */
export async function search(vault: VaultReader, q: string, limit = 20): Promise<SearchResponse> {
  const query = q.trim().slice(0, 200);
  const hits: SearchHit[] = [];
  if (DATE_Q.test(query)) {
    try {
      const d = normalizeDate(query);
      hits.push({ kind: "date", id: d, title: d, date: d });
    } catch { /* not a real date */ }
  }
  // Titles and aliases first: "maya" should find Maya Ortiz before entries that mention her.
  // Punctuation aside: "bobs" finds Bob's Auto Repair, and "maya's" finds Maya.
  const words = wordsOf(query);
  const has = (n: unknown, w: string) => { const s = squash(String(n)); return s.includes(w) || (w.length > 3 && w.endsWith("s") && s.includes(w.slice(0, -1))); };
  if (words.length) {
    // Best match first: the name itself, then names it begins, then names it's inside.
    const named = vault.allTopics()
      .filter((t) => words.every((w) => [t.meta.title, ...(t.meta.aliases ?? []), t.meta.slug].some((n) => has(n, w))))
      .map((t) => ({ t, score: nameScore(words, true, namesOf(t)) }))
      .sort((a, b) => b.score - a.score || a.t.meta.title.length - b.t.meta.title.length || a.t.meta.title.localeCompare(b.t.meta.title))
      .slice(0, 8)
      .map(({ t }) => t);
    for (const t of named) hits.push({ kind: "topic", id: t.meta.slug, title: t.meta.title, type: t.meta.type, vaults: topicVaults(vault, t.meta.slug) });
  }
  for (const r of (await vault.search(query, { limit: limit * 2 })) as any[]) {
    if (r.kind === "topic" || r.kind === "contact") {
      if (!r.slug || hits.some((h) => h.kind === "topic" && h.id === r.slug)) continue;
      hits.push({ kind: "topic", id: r.slug, title: vault.getTopic(r.slug)?.meta.title ?? r.title, type: r.type, snippet: r.snippet, vaults: topicVaults(vault, r.slug) });
    } else {
      const e = vault.getEntry(r.id);
      if (!e) continue;
      hits.push({ kind: "entry", id: r.id, title: r.title, date: r.occurred, snippet: r.snippet, private: e.meta.private || undefined, vaults: multi(vault) && r.vault ? [r.vault] : undefined });
    }
    if (hits.length >= limit) break;
  }
  return { q: query, hits: hits.slice(0, limit), private_skipped: !vault.session.unlocked && !!vault.config.recipient };
}

/** Words too common to stand for a topic on their own ("the lake" isn't a jump to "Pine Lake lodge"). */
const STOP = new Set(("the and for with what when where who whom why how did does was were are is has have had you your our ours "
  + "his her hers its they them their this that these those from about into onto over under after before then than not but "
  + "all any can could would should will just some last next day days week weeks month months year years time today "
  + "tomorrow yesterday home work new old one two get got see saw tell told me my mine").split(" "));
const DATE_IN_TEXT = /\b((?:18|19|20|21)\d{2}(?:-\d{2}(?:-\d{2})?)?)\b/g;
/**
 * Text for matching names: lowercase, with punctuation inside words dropped, so "Bob's" is "bobs"
 * and "A&W" is "aw". Spaces, hyphens, slashes and underscores still separate words.
 */
const squash = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s\-/_]+/gu, "");
const wordsOf = (s: string) => squash(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
/** One word for another, a possessive or plural "s" aside: "mayas" (Maya's) is "maya", "bob" is "bobs" (Bob's). */
const same = (w: string, n: string) => w === n || (Math.min(w.length, n.length) >= 3 && (w === `${n}s` || n === `${w}s`));
/** The name's words appear in a row somewhere in what was said. */
const saysName = (said: string[], name: string[]) =>
  said.some((_, i) => i + name.length <= said.length && name.every((n, j) => same(said[i + j], n)));
/** A topic's names (title and aliases), each as its words. */
const namesOf = (t: { meta: { title: string; aliases?: string[] } }) =>
  [t.meta.title, ...(t.meta.aliases ?? [])].map((n) => wordsOf(String(n))).filter((n) => n.length);

/**
 * How well the end of what's typed matches a name, 0 (not at all) to 100 (it is the name): the
 * more of the name the typed words cover, the higher. The whole text beginning the name ("bob's
 * auto re" for Bob's Auto Repair) beats the end of a sentence beginning it ("call bob's au"),
 * which beats words inside the name ("auto rep"). `typing`: the last word is still being typed,
 * so it may be the start of a name's word.
 */
function nameScore(said: string[], typing: boolean, names: string[][]): number {
  let best = 0;
  for (const name of names) {
    const chars = name.reduce((n, w) => n + w.length, 0);
    for (let k = Math.min(said.length, name.length); k >= 1; k--) {
      const tail = said.slice(-k), whole = k === said.length;
      // A sentence's last word only counts while it's being typed; one common word alone names nothing.
      if (!whole && !typing) continue;
      if (k === 1 && !whole && (STOP.has(tail[0]) || tail[0].length < 2)) continue;
      for (let at = 0; at + k <= name.length; at++) {
        // A whole word counts all of the name's word; one still being typed, what's typed of it.
        const got = tail.map((w, j) => (same(w, name[at + j]) ? name[at + j].length : j === k - 1 && typing && name[at + j].startsWith(w) ? w.length : -1));
        if (got.includes(-1)) continue;
        const cover = got.reduce((n, c) => n + c, 0) / chars;
        // Only an "s" apart ("bobs" for Bob) ranks below the words exactly ("bobs" for Bob's Auto Repair).
        const loose = tail.some((w, j) => w !== name[at + j] && same(w, name[at + j])) ? 20 : 0;
        const score = whole && at === 0 && cover === 1 && !loose ? 100 : (at === 0 ? 50 : 30) + (whole ? 20 : 0) + 19 * cover - loose;
        best = Math.max(best, score);
      }
      if (best) break; // the longest run that fits is the match
    }
  }
  return best;
}

/**
 * What a sentence being typed mentions, for the jump-to list under the ask box: the topics it
 * names (by title or alias, or a person's or pet's first name), the dates in it, and the word being
 * typed now as the start of a name. A short text is also searched as a whole, which finds entries.
 */
export async function mentions(vault: VaultReader, q: string, limit = 8): Promise<SearchResponse> {
  const text = q.slice(0, 500);
  const said = wordsOf(text);
  // The word under the caret (the text doesn't end in a space or punctuation): match it as a prefix.
  const typing = /[\p{L}\p{N}]$/u.test(squash(text)) ? said.at(-1) ?? "" : "";
  const scored: { hit: SearchHit; score: number }[] = [];
  const add = (hit: SearchHit, score: number) => {
    const had = scored.find((s) => s.hit.kind === hit.kind && s.hit.id === hit.id);
    if (had) had.score = Math.max(had.score, score);
    else scored.push({ hit, score });
  };
  for (const m of text.matchAll(DATE_IN_TEXT)) {
    try {
      const d = normalizeDate(m[1]);
      add({ kind: "date", id: d, title: d, date: d }, text.trim() === m[1] ? 100 : 26);
    } catch { /* not a real date */ }
  }
  for (const t of vault.allTopics()) {
    const hit: SearchHit = { kind: "topic", id: t.meta.slug, title: t.meta.title, type: t.meta.type };
    const names = namesOf(t);
    // What's being typed: the end of the text is (the start of) this name, or words in it.
    const typed = nameScore(said, !!typing, names);
    if (typed) { add(hit, typed); continue; }
    // Named earlier in the sentence: the whole name, or its first word (a first name, "maya" for
    // Maya Ortiz, or "northwind" for Northwind Labs).
    if (names.some((n) => saysName(said, n))) { add(hit, 28); continue; }
    const first = names.map((n) => n[0]).find((w) => w.length >= 3 && !STOP.has(w) && said.some((s) => same(s, w)));
    if (first) add(hit, t.meta.type === "people" || t.meta.type === "pets" ? 20 : 12);
  }
  // A few words: what Ctrl K used to find, entries included (below the names above).
  if (said.length && said.length <= 3) {
    const whole = await search(vault, text, limit);
    whole.hits.forEach((h, i) => add(h, 10 - i / 100));
  }
  const hits = scored.sort((a, b) => b.score - a.score || a.hit.title.length - b.hit.title.length || a.hit.title.localeCompare(b.hit.title)).slice(0, limit).map((s) => s.hit);
  return { q: text, hits, private_skipped: !vault.session.unlocked && !!vault.config.recipient };
}
