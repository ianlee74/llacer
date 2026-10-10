import { roleSpan } from "./roles.ts";
import { interval, overlaps } from "./time.ts";
import type { Topic } from "./types.ts";
import { normName, uniq } from "./util.ts";
import type { VaultReader } from "./union.ts";

/**
 * A stored connection on a topic: `relations: [{kind, with, ...}]`.
 * Person → person (spouse, parent, friend...) or person → org (member-of, works-at).
 * Only one side is stored; the other side is derived here.
 */
export interface Relation {
  kind: string;
  with: string; // topic slug
  label?: string; // the source's own wording ("Mother-in-law")
  title?: string; // job title for works-at
  from?: string;
  to?: string;
  source?: string;
}

const INVERSE: Record<string, string> = {
  parent: "child", child: "parent", mother: "child", father: "child", son: "parent", daughter: "parent",
  spouse: "spouse", husband: "spouse", wife: "spouse", partner: "partner", "ex-spouse": "ex-spouse",
  sibling: "sibling", brother: "sibling", sister: "sibling", "half-sibling": "half-sibling", "step-sibling": "step-sibling", friend: "friend", relative: "relative",
  grandparent: "grandchild", grandchild: "grandparent", "step-parent": "step-child", "step-child": "step-parent",
  manager: "reports-to", "reports-to": "manager", assistant: "assists", assists: "assistant",
  "member-of": "has-member", "has-member": "member-of", "works-at": "employs", employs: "works-at",
  "pet-of": "has-pet", "has-pet": "pet-of", owner: "pet", pet: "owner",
  "lives-at": "home of", "lived-at": "home of", "home of": "lived-at", "worked-at": "workplace of", "workplace of": "worked-at",
  owns: "owned by", "owned by": "owns", at: "with", "located-at": "location of", "location of": "located-at", "lived-with": "lived-with",
};

/** Kinds on a pet's side of a relation that point at its owner (either side may be the recorded one). */
const OWNER_KINDS = new Set(["pet-of", "owner", "owned by", "owned-by"]);
/** Relation kinds from a person or pet to the place they live(d). */
const HOME_KINDS = new Set(["lives-at", "lived-at", "resides-at"]);

export function inverseKind(kind: string): string {
  return INVERSE[kind] ?? `${kind} (of)`;
}

/** Maps an address-book label ("_$!<Mother>!$_", "Spouse", "brother-in-law") to a relation kind. */
export function relationKind(label: string): string {
  const l = label.toLowerCase().trim();
  if (/\bex[- ]?(husband|wife|spouse|partner)|divorced/.test(l)) return "ex-spouse";
  if (/in[- ]law/.test(l)) return "relative";
  if (/^(spouse|husband|wife|domestic partner)$/.test(l)) return "spouse";
  if (/partner/.test(l)) return "partner";
  if (/^(mother|father|parent|mom|dad)$/.test(l)) return "parent";
  if (/^(son|daughter|child)$/.test(l)) return "child";
  if (/^(brother|sister|sibling)$/.test(l)) return "sibling";
  if (/^step/.test(l)) return /(son|daughter|child)/.test(l) ? "step-child" : "step-parent";
  if (/grand(mother|father|parent)/.test(l)) return "grandparent";
  if (/grand(son|daughter|child)/.test(l)) return "grandchild";
  if (/friend/.test(l)) return "friend";
  if (/manager|boss/.test(l)) return "manager";
  if (/assistant/.test(l)) return "assistant";
  if (/aunt|uncle|cousin|niece|nephew|relative/.test(l)) return "relative";
  return "related";
}

interface Edge { to: string; kind: string; via: "relation" | "together"; detail?: Record<string, any> }

/** A relation once, as the side that states it says it: recorded on a record, or `derived` from other facts. */
export interface StatedRelation { a: string; b: string; kind: string; label?: string; derived?: boolean }

/**
 * Entry types that are rosters, not scenes: everyone named was touched by one batch job (an
 * import lists the records it found), not present at one event. They never put people together.
 */
const ROSTER_TYPES = new Set(["import"]);

type Span = { start: string; end: string };
const ALWAYS: Span = { start: "0000-01-01T00:00:00", end: "9999-12-31T23:59:59" };

/** Everyone (people and pets) who took part in an entry or one of its events. */
function participants(vault: VaultReader, meta: any, beings: Set<string>): string[] {
  const all = [...(meta.people ?? []), ...(meta.topics ?? []).filter((t: string) => beings.has(t)), ...(meta.events ?? []).flatMap((e: any) => e.people ?? [])];
  return uniq(all);
}

function spanOf(from?: string, to?: string, precision?: any): Span | undefined {
  try {
    if (from && from === to) return interval(String(from), precision);
    return { start: from ? interval(String(from)).start : ALWAYS.start, end: to ? interval(String(to)).end : ALWAYS.end };
  } catch {
    return undefined; // not a date
  }
}
const within = (a: Span, b: Span): Span => ({ start: a.start > b.start ? a.start : b.start, end: a.end < b.end ? a.end : b.end });
const day = (key: string) => (key === ALWAYS.start || key === ALWAYS.end ? undefined : key.slice(0, 10));

const STREET_WORDS: Record<string, string> = { street: "st", road: "rd", court: "ct", drive: "dr", avenue: "ave", lane: "ln", boulevard: "blvd", place: "pl", circle: "cir" };
/** A postal address as a match key (street and city); none without both. */
function addressKey(a: any): string | undefined {
  if (!a?.street || !a?.city) return undefined;
  const street = normName(String(a.street)).replace(/\b(suite|ste|apt|unit)\b.*$/, "").split(/[^a-z0-9]+/).filter(Boolean)
    .map((w) => STREET_WORDS[w] ?? w).join(" ");
  return `${street}|${normName(String(a.city))}`;
}

export class ConnectionGraph {
  readonly edges = new Map<string, Edge[]>();
  /** "a|b" → entries where both appear. */
  readonly together = new Map<string, { id: string; title: string; date: string; private?: boolean }[]>();
  readonly titles = new Map<string, { title: string; type: string }>();
  /** Every relation between known topics once, as the side that states it says it. */
  readonly stated: StatedRelation[] = [];

  constructor(vault: VaultReader) {
    const topics = vault.allTopics();
    for (const t of topics) this.titles.set(t.meta.slug, { title: t.meta.title, type: t.meta.type });
    for (const t of topics) {
      for (const r of (t.meta.relations ?? []) as Relation[]) {
        if (!r?.with || r.with === t.meta.slug) continue;
        this.relate(t.meta.slug, r);
      }
    }
    const beings = new Set(topics.filter((t) => t.meta.type === "people" || t.meta.type === "pets").map((t) => t.meta.slug));
    const entries = vault.allEntries();
    for (const e of entries) {
      if (ROSTER_TYPES.has(e.meta.type ?? "")) continue;
      const who = participants(vault, e.meta, beings);
      if (who.length < 2 || who.length > 40) continue; // huge lists (crowds) say little about who knows whom
      const item = { id: e.meta.id, title: e.meta.title, date: e.meta.occurred, private: e.meta.private || undefined };
      for (let i = 0; i < who.length; i++) {
        for (let j = i + 1; j < who.length; j++) {
          const key = pairKey(who[i], who[j]);
          if (!this.together.has(key)) {
            this.together.set(key, []);
            this.add(who[i], { to: who[j], kind: "together", via: "together" });
            this.add(who[j], { to: who[i], kind: "together", via: "together" });
          }
          this.together.get(key)!.push(item);
        }
      }
    }
    this.derive(topics, entries);
  }

  /** Records a relation `a` states about `r.with`, and its other side. */
  private relate(a: string, r: Relation & { derived?: boolean }) {
    const { kind, with: to, ...detail } = r;
    if (this.related(a, to, kind)) return;
    this.add(a, { to, kind, via: "relation", detail });
    this.add(to, { to: a, kind: inverseKind(kind), via: "relation", detail });
    if (this.titles.has(a) && this.titles.has(to)) this.stated.push({ a, b: to, kind, label: r.label || undefined, derived: r.derived || undefined });
  }

  /** Does `a` already have a relation to `b` (of this kind, or of any)? */
  private related(a: string, b: string, kind?: string) {
    return (this.edges.get(a) ?? []).some((e) => e.to === b && e.via === "relation" && (!kind || e.kind === kind));
  }

  /**
   * Connections that follow from other facts, so pets and places aren't islands:
   * - who lived or worked at a place: the vault owner's "home" and "work" roles, "<name>'s
   *   home" roles, lives-at relations, contact addresses that match a place's, a place's
   *   `people` and `ownership`, and the people who work at an organization located there;
   * - a pet's owner: its recorded one, else the vault owner (the record with `relationship: self`);
   * - where a pet lived: its own lives-at relations, else its owners' homes while it was around
   *   (its dates and the entries it's in); and the pets that lived in one place at the same time.
   */
  private derive(topics: Topic[], entries: ReturnType<VaultReader["allEntries"]>) {
    const typeOf = (s: string) => this.titles.get(s)?.type;
    const self = topics.find((t) => t.meta.type === "people" && (t.meta as any).relationship === "self")?.meta.slug;
    const derived = (a: string, b: string, kind: string, label?: string, span?: Span) => {
      if (a === b || !typeOf(a) || !typeOf(b)) return;
      this.relate(a, { kind, with: b, label, derived: true, from: span && day(span.start), to: span && day(span.end) });
    };

    const homes = new Map<string, { place: string; span: Span }[]>();
    const lived = (who: string, place: string, span: Span, label?: string) => {
      if (!typeOf(who) || !typeOf(place)) return;
      homes.set(who, [...(homes.get(who) ?? []), { place, span }]);
      derived(who, place, "lived-at", label, span);
    };
    const placeByAddress = new Map<string, string>();
    for (const t of topics) {
      const k = t.meta.type === "places" ? addressKey(t.meta.address) : undefined;
      if (k) placeByAddress.set(k, t.meta.slug);
    }
    const byName = (name: string) => topics.find((p) => p.meta.type === "people"
      && [p.meta.title, ...(p.meta.aliases ?? [])].some((n) => normName(n) === name || normName(n).split(" ")[0] === name))?.meta.slug;

    for (const t of topics) {
      const slug = t.meta.slug;
      if (t.meta.type === "places") {
        for (const role of t.meta.roles ?? []) {
          const name = normName(role.name);
          if (/^(my )?(home|house)$/.test(name)) { if (self) lived(self, slug, roleSpan(role)); }
          else if (/^(my )?(work|office)$/.test(name)) { if (self) derived(self, slug, "worked-at", undefined, roleSpan(role)); }
          else {
            // "Maya's" or "mom's home": the person called (or with the alias) Maya or Mom. Read from
            // the raw names: normName drops the apostrophe.
            const person = [role.name, ...(role.aliases ?? [])]
              .map((n) => /^(.+?)['’]s?(?:\s+(?:home|house|place|apartment))?$/i.exec(n.trim())?.[1])
              .map((who) => who && byName(normName(who)))
              .find(Boolean);
            if (person) lived(person, slug, roleSpan(role), role.name);
          }
        }
        for (const p of ((t.meta as any).people ?? []) as string[]) if (!this.related(p, slug)) derived(p, slug, "at");
        for (const o of ((t.meta as any).ownership ?? []) as { who?: string }[]) if (o?.who) derived(o.who, slug, "owns");
        continue;
      }
      for (const r of (t.meta.relations ?? []) as Relation[]) {
        const span = r?.with && HOME_KINDS.has(r.kind) && typeOf(r.with) === "places" ? spanOf(r.from, r.to) : undefined;
        if (span) homes.set(slug, [...(homes.get(slug) ?? []), { place: r.with, span }]);
      }
      for (const a of ((t.meta as any).addresses ?? []) as { label?: string }[]) {
        const place = placeByAddress.get(addressKey(a) ?? "");
        if (!place || this.related(slug, place)) continue;
        if (t.meta.type === "orgs") derived(slug, place, "located-at");
        else if (/work|office|business/i.test(a.label ?? "")) derived(slug, place, "worked-at", a.label);
        else lived(slug, place, ALWAYS, a.label);
      }
    }
    // People who work at an organization worked at its place.
    for (const r of this.stated.filter((x) => x.kind === "located-at")) {
      for (const e of this.edges.get(r.a) ?? []) {
        if (e.kind === "employs" && typeOf(e.to) === "people" && !this.related(e.to, r.b)) derived(e.to, r.b, "worked-at", undefined, spanOf(e.detail?.from, e.detail?.to));
      }
    }

    // Pets: when each was around, from the entries it's in and its own dates.
    const pets = topics.filter((t) => t.meta.type === "pets");
    if (!pets.length) return;
    const around = new Map<string, Span>();
    const widen = (slug: string, s: Span) => {
      const was = around.get(slug);
      around.set(slug, was ? { start: was.start < s.start ? was.start : s.start, end: was.end > s.end ? was.end : s.end } : s);
    };
    const isPet = new Set(pets.map((p) => p.meta.slug));
    for (const e of entries) {
      const m: any = e.meta;
      const span = spanOf(m.occurred, m.occurred, m.occurred_precision);
      if (!span) continue;
      for (const s of new Set<string>([...(m.topics ?? []), ...(m.people ?? []), ...(m.events ?? []).flatMap((x: any) => x.people ?? [])])) {
        if (isPet.has(s)) widen(s, span);
      }
    }
    for (const p of pets) {
      const m: any = p.meta;
      for (const d of [...(m.birthday ? [{ label: "birth", date: m.birthday }] : []), ...(m.dates ?? [])] as { label?: string; date: string }[]) {
        const s = /^\d{4}/.test(String(d.date)) ? spanOf(d.date, d.date) : undefined;
        if (!s) continue;
        widen(p.meta.slug, s);
        const span = around.get(p.meta.slug)!;
        if (/death|died|passed/i.test(d.label ?? "")) span.end = s.end;
        if (/birth|born|adopt/i.test(d.label ?? "")) span.start = s.start;
      }
    }

    // Owners and homes, then pets that shared a home at the same time.
    const petHomes: { pet: string; place: string; span: Span }[] = [];
    for (const p of pets) {
      const slug = p.meta.slug;
      let owners = (this.edges.get(slug) ?? []).filter((e) => e.via === "relation" && OWNER_KINDS.has(e.kind)).map((e) => e.to);
      if (!owners.length && self) { derived(slug, self, "pet-of"); owners = [self]; }
      const span = around.get(slug);
      const own = homes.get(slug) ?? [];
      for (const h of own) petHomes.push({ pet: slug, place: h.place, span: span ? within(h.span, span) : h.span });
      if (own.length || !span) continue;
      for (const o of owners) {
        for (const h of homes.get(o) ?? []) {
          if (!overlaps(h.span, span)) continue;
          petHomes.push({ pet: slug, place: h.place, span: within(h.span, span) });
          derived(slug, h.place, "lived-at", undefined, within(h.span, span));
        }
      }
    }
    for (let i = 0; i < petHomes.length; i++) {
      for (let j = i + 1; j < petHomes.length; j++) {
        const x = petHomes[i], y = petHomes[j];
        if (x.pet !== y.pet && x.place === y.place && overlaps(x.span, y.span)) derived(x.pet, y.pet, "lived-with", `at ${this.name(x.place)}`, within(x.span, y.span));
      }
    }
  }

  private add(from: string, e: Edge) {
    if (!this.edges.has(from)) this.edges.set(from, []);
    const list = this.edges.get(from)!;
    if (!list.some((x) => x.to === e.to && x.kind === e.kind)) list.push(e);
  }

  name(slug: string) {
    return this.titles.get(slug)?.title ?? slug;
  }

  sharedEntries(a: string, b: string) {
    return [...(this.together.get(pairKey(a, b)) ?? [])].sort((x, y) => x.date.localeCompare(y.date));
  }

  /** Shortest paths (fewest hops) from a to b, up to maxDepth. */
  paths(a: string, b: string, maxDepth = 4, maxPaths = 5): { hops: number; path: { slug: string; title: string; kind?: string }[] }[] {
    const out: { hops: number; path: { slug: string; title: string; kind?: string }[] }[] = [];
    let frontier: { at: string; path: { slug: string; kind?: string }[] }[] = [{ at: a, path: [{ slug: a }] }];
    const seenDepth = new Map<string, number>([[a, 0]]);
    for (let depth = 1; depth <= maxDepth && !out.length; depth++) {
      const next: typeof frontier = [];
      for (const f of frontier) {
        for (const e of this.edges.get(f.at) ?? []) {
          if (f.path.some((p) => p.slug === e.to)) continue;
          const d = seenDepth.get(e.to);
          if (d !== undefined && d < depth) continue;
          seenDepth.set(e.to, depth);
          const path = [...f.path, { slug: e.to, kind: e.kind }];
          if (e.to === b) out.push({ hops: depth, path: path.map((p) => ({ ...p, title: this.name(p.slug) })) });
          else next.push({ at: e.to, path });
        }
      }
      frontier = next.slice(0, 20000);
    }
    return out.slice(0, maxPaths);
  }
}

const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/** How a topic connects to others, or how two topics connect. */
export function connections(vault: VaultReader, q: { slug: string; other?: string; limit?: number; max_depth?: number }) {
  const g = new ConnectionGraph(vault);
  const t = vault.getTopic(q.slug);
  if (!t) throw new Error(`Topic "${q.slug}" not found.`);
  const limit = q.limit ?? 30;
  const edges = g.edges.get(q.slug) ?? [];
  const relations = edges.filter((e) => e.via === "relation").map((e) => ({ kind: e.kind, with: e.to, title: g.name(e.to), type: g.titles.get(e.to)?.type, ...e.detail }));

  if (q.other) {
    const o = vault.getTopic(q.other);
    if (!o) throw new Error(`Topic "${q.other}" not found.`);
    const mine = new Set(relations.map((r) => r.with));
    const theirs = (g.edges.get(q.other) ?? []).filter((e) => e.via === "relation");
    const shared = theirs.filter((e) => mine.has(e.to) && e.to !== q.slug).map((e) => ({ slug: e.to, title: g.name(e.to), [q.slug]: relations.find((r) => r.with === e.to)?.kind, [q.other!]: e.kind }));
    const together = g.sharedEntries(q.slug, q.other);
    return {
      a: { slug: q.slug, title: t.meta.title },
      b: { slug: q.other, title: o.meta.title },
      direct: relations.filter((r) => r.with === q.other),
      shared_connections: shared,
      together: { count: together.length, first: together[0]?.date, last: together.at(-1)?.date, entries: together.slice(-limit) },
      paths: g.paths(q.slug, q.other, q.max_depth ?? 4),
    };
  }

  const together = edges
    .filter((e) => e.via === "together")
    .map((e) => {
      const list = g.sharedEntries(q.slug, e.to);
      return { with: e.to, title: g.name(e.to), count: list.length, first: list[0]?.date, last: list.at(-1)?.date, recent: list.slice(-3).map((x) => ({ id: x.id, title: x.title, date: x.date })) };
    })
    .sort((a, b) => b.count - a.count);
  // Fellow members of the groups and organizations this topic belongs to.
  const groups = relations
    .filter((r) => r.type && r.type !== "people")
    .map((r) => {
      const members = (g.edges.get(r.with) ?? []).filter((e) => e.via === "relation" && e.to !== q.slug && g.titles.get(e.to)?.type === "people");
      return { slug: r.with, title: r.title, kind: r.kind, members: members.length, sample: members.slice(0, 10).map((m) => g.name(m.to)) };
    });
  return {
    topic: { slug: q.slug, title: t.meta.title, type: t.meta.type },
    relations,
    groups,
    together: { total: together.length, people: together.slice(0, limit) },
  };
}
