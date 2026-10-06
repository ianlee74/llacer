import { uniq } from "./util.ts";
import type { EntryMeta, TopicMeta } from "./types.ts";

// Merging topics: one topic (`from`) turns out to be another name for another (`into`).
// Everything that pointed at `from` is re-pointed at `into`, and `from`'s fields fold into `into`.

/** Follows a chain of merges (a → b, b → c) to the topic that exists now. */
export function resolveRedirect(redirects: Record<string, string>, slug: string): string {
  const seen = new Set<string>();
  while (redirects[slug] && !seen.has(slug)) {
    seen.add(slug);
    slug = redirects[slug];
  }
  return slug;
}

/** Every topic slug an entry refers to, in its metadata or as a [[wikilink]] in its body. */
export function entryRefs(meta: EntryMeta, body: string): string[] {
  return uniq([
    ...meta.topics,
    ...(meta.people ?? []),
    meta.written_at?.place,
    ...(meta.itinerary ?? []).map((s) => s.place),
    ...(meta.events ?? []).flatMap((e) => [...(e.people ?? []), e.place, e.source?.said_by]),
    ...[...body.matchAll(WIKILINK)].map((m) => m[1].trim()),
  ].filter((x): x is string => !!x));
}

const WIKILINK = /\[\[([^\]|#]+)((?:#[^\]|]*)?(?:\|[^\]]*)?)\]\]/g;

/**
 * Re-points an entry's metadata references with `map` (old slug → new slug), in place,
 * and returns the body with its [[wikilinks]] re-pointed too.
 */
export function redirectEntry(meta: EntryMeta, body: string, map: (slug: string) => string): { changed: boolean; body: string } {
  let changed = false;
  const one = (s: string | undefined) => {
    if (!s) return s;
    const to = map(s);
    if (to !== s) changed = true;
    return to;
  };
  const many = (list: string[] | undefined) => (list ? uniq(list.map((s) => one(s)!)) : list);
  meta.topics = many(meta.topics)!;
  meta.people = many(meta.people);
  if (meta.written_at?.place) meta.written_at.place = one(meta.written_at.place);
  for (const s of meta.itinerary ?? []) if (s.place) s.place = one(s.place);
  for (const e of meta.events ?? []) {
    e.people = many(e.people);
    if (e.place) e.place = one(e.place);
    if (e.source?.said_by) e.source.said_by = one(e.source.said_by);
  }
  const newBody = body.replace(WIKILINK, (all, target: string, rest: string) => {
    const to = map(target.trim());
    if (to === target.trim()) return all;
    changed = true;
    return `[[${to}${rest}]]`;
  });
  return { changed, body: newBody };
}

/** Re-points another topic's references (relations, a place's people). Returns whether anything changed. */
export function redirectTopic(meta: TopicMeta, map: (slug: string) => string): boolean {
  let changed = false;
  if (Array.isArray(meta.relations)) {
    const rels = [];
    const seen = new Set<string>();
    for (const r of meta.relations) {
      const to = r?.with ? map(r.with) : r?.with;
      if (to !== r?.with) changed = true;
      if (to === meta.slug) { changed = true; continue; } // now a relation with itself
      const key = `${r?.kind}|${to}`;
      if (seen.has(key)) { changed = true; continue; }
      seen.add(key);
      rels.push(to === r?.with ? r : { ...r, with: to });
    }
    meta.relations = rels;
  }
  if (Array.isArray(meta.people)) {
    const people = uniq(meta.people.map(map));
    if (people.join("|") !== meta.people.join("|")) { meta.people = people; changed = true; }
  }
  return changed;
}

/** Fields that identify the record itself; never copied from the merged topic. */
const OWN = new Set(["id", "kind", "type", "slug", "title", "aliases", "created", "updated"]);

export interface MergeConflict {
  field: string;
  kept: unknown;
  dropped: unknown;
}

/**
 * Folds `from`'s fields into `into` (mutated). `into` wins on disagreements, which are
 * returned as conflicts; lists are combined; `from`'s names become aliases.
 */
export function mergeTopicMeta(into: TopicMeta, from: TopicMeta): MergeConflict[] {
  const conflicts: MergeConflict[] = [];
  const own = new Set([into.slug, into.title].map(lower));
  into.aliases = uniq([...(into.aliases ?? []), from.title, from.slug, ...(from.aliases ?? [])].filter((a) => a && !own.has(lower(a))));
  if (from.created && (!into.created || String(from.created) < String(into.created))) into.created = from.created;
  for (const [k, theirs] of Object.entries(from)) {
    if (OWN.has(k) || theirs == null) continue;
    const ours = into[k];
    if (ours == null || (Array.isArray(ours) && !ours.length)) into[k] = theirs;
    else if (Array.isArray(ours) && Array.isArray(theirs)) into[k] = uniqBy([...ours, ...theirs]);
    else if (isPlainObject(ours) && isPlainObject(theirs)) {
      for (const [sk, sv] of Object.entries(theirs)) {
        if (sv == null) continue;
        if (ours[sk] == null) ours[sk] = sv;
        else if (!same(ours[sk], sv)) conflicts.push({ field: `${k}.${sk}`, kept: ours[sk], dropped: sv });
      }
    } else if (!same(ours, theirs)) conflicts.push({ field: k, kept: ours, dropped: theirs });
  }
  return conflicts;
}

/** The merged topic's notes go after the target's, unless the target already has them. */
export function mergeBodies(into: string, from: string, fromTitle: string): string {
  const a = into.trim(), b = from.trim();
  if (!b || a.includes(b)) return a;
  if (!a) return b;
  return `${a}\n\n## From ${fromTitle}\n\n${b}`;
}

const lower = (s: string) => String(s).trim().toLowerCase();
const isPlainObject = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b) || (typeof a !== "object" && lower(String(a)) === lower(String(b)));

/** Drops repeated items, comparing by value (lists of objects included). */
function uniqBy(list: unknown[]): unknown[] {
  const seen = new Set<string>();
  return list.filter((x) => {
    const key = typeof x === "string" ? `s:${lower(x)}` : JSON.stringify(x);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
