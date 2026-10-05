import { uniq } from "./util.ts";
import type { Vault } from "./vault.ts";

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
  sibling: "sibling", brother: "sibling", sister: "sibling", friend: "friend", relative: "relative",
  grandparent: "grandchild", grandchild: "grandparent", "step-parent": "step-child", "step-child": "step-parent",
  manager: "reports-to", "reports-to": "manager", assistant: "assists", assists: "assistant",
  "member-of": "has-member", "has-member": "member-of", "works-at": "employs", employs: "works-at",
};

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

/** Everyone (people topics) who took part in an entry or one of its events. */
function participants(vault: Vault, meta: any, peopleSlugs: Set<string>): string[] {
  const all = [...(meta.people ?? []), ...(meta.topics ?? []).filter((t: string) => peopleSlugs.has(t)), ...(meta.events ?? []).flatMap((e: any) => e.people ?? [])];
  return uniq(all);
}

export class ConnectionGraph {
  readonly edges = new Map<string, Edge[]>();
  /** "a|b" → entries where both appear. */
  readonly together = new Map<string, { id: string; title: string; date: string; private?: boolean }[]>();
  readonly titles = new Map<string, { title: string; type: string }>();

  constructor(vault: Vault) {
    const topics = vault.allTopics();
    for (const t of topics) this.titles.set(t.meta.slug, { title: t.meta.title, type: t.meta.type });
    for (const t of topics) {
      for (const r of (t.meta.relations ?? []) as Relation[]) {
        if (!r?.with || r.with === t.meta.slug) continue;
        const { kind, with: to, ...detail } = r;
        this.add(t.meta.slug, { to, kind, via: "relation", detail });
        this.add(to, { to: t.meta.slug, kind: inverseKind(kind), via: "relation", detail });
      }
    }
    const people = new Set(topics.filter((t) => t.meta.type === "people").map((t) => t.meta.slug));
    for (const e of vault.allEntries()) {
      const who = participants(vault, e.meta, people);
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
export function connections(vault: Vault, q: { slug: string; other?: string; limit?: number; max_depth?: number }) {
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
