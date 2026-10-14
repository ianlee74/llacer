import type { TagDef } from "./types.ts";
import { normName, similarity, slugify, uniq } from "./util.ts";
import { interval, overlaps, normalizeDate } from "./time.ts";

export interface TagWarning {
  tag: string;
  similar_to: string;
  score: number;
  message: string;
}

/**
 * The tag registry (.llacer/tags.yaml). Tags are plain data: entries store slugs,
 * and the hierarchy (a DAG via `parents`) lives only here.
 */
export class TagRegistry {
  tags: Record<string, TagDef>;

  constructor(tags: Record<string, TagDef> = {}) {
    this.tags = {};
    for (const [slug, def] of Object.entries(tags ?? {})) {
      this.tags[slug] = { ...def, name: def?.name ?? slug };
      for (const k of ["start", "end"] as const) {
        if (def?.[k] != null) this.tags[slug][k] = String(def[k]);
      }
    }
  }

  has(slug: string): boolean {
    return slug in this.tags;
  }

  /** Finds the slug for a slug, display name or alias (case/punctuation-insensitive). */
  lookup(nameOrSlug: string): string | undefined {
    if (this.has(nameOrSlug)) return nameOrSlug;
    const n = normName(nameOrSlug);
    const s = slugify(nameOrSlug);
    for (const [slug, def] of Object.entries(this.tags)) {
      if (slug === s || normName(def.name) === n) return slug;
      if ((def.aliases ?? []).some((a) => normName(a) === n)) return slug;
    }
    return undefined;
  }

  similar(nameOrSlug: string, exclude?: string): TagWarning[] {
    const out: TagWarning[] = [];
    for (const [slug, def] of Object.entries(this.tags)) {
      if (slug === exclude) continue;
      const score = Math.max(
        similarity(nameOrSlug, slug),
        similarity(nameOrSlug, def.name),
        ...(def.aliases ?? []).map((a) => similarity(nameOrSlug, a)),
      );
      if (score >= 0.75) {
        out.push({
          tag: nameOrSlug,
          similar_to: slug,
          score: Math.round(score * 100) / 100,
          message: `New tag "${nameOrSlug}" looks like existing tag "${slug}" (${def.name}). Use the existing tag, make the new one an alias, or keep both.`,
        });
      }
    }
    return out.sort((a, b) => b.score - a.score);
  }

  /**
   * Maps names to slugs, auto-registering unknown tags (ad hoc, no parent).
   * Returns warnings for new tags that resemble existing ones; never blocks.
   */
  ensure(names: string[]): { slugs: string[]; created: string[]; warnings: TagWarning[] } {
    const slugs: string[] = [];
    const created: string[] = [];
    const warnings: TagWarning[] = [];
    for (const raw of names ?? []) {
      const name = String(raw).trim().replace(/^#/, "");
      if (!name) continue;
      const found = this.lookup(name);
      if (found) {
        slugs.push(found);
        continue;
      }
      const slug = slugify(name);
      warnings.push(...this.similar(name));
      this.tags[slug] = { name };
      created.push(slug);
      slugs.push(slug);
    }
    return { slugs: uniq(slugs), created, warnings };
  }

  upsert(slug: string, patch: Partial<TagDef>): { slug: string; created: boolean; warnings: TagWarning[] } {
    const key = this.lookup(slug) ?? slugify(slug);
    const created = !this.has(key);
    const warnings = created ? this.similar(patch.name ?? slug) : [];
    const next: TagDef = { ...(this.tags[key] ?? { name: patch.name ?? slug }), ...stripUndefined(patch) };
    if (next.parents) {
      next.parents = uniq(next.parents.map((p) => this.lookup(p) ?? this.ensure([p]).slugs[0]));
      if (next.parents.includes(key)) throw new Error(`Tag "${key}" cannot be its own parent.`);
    }
    for (const k of ["start", "end"] as const) if (next[k]) next[k] = normalizeDate(String(next[k]));
    const previous = this.tags[key];
    this.tags[key] = next;
    if (this.hasCycle()) {
      if (previous) this.tags[key] = previous;
      else delete this.tags[key];
      throw new Error(`Setting parents of "${key}" to [${next.parents?.join(", ")}] would create a cycle.`);
    }
    return { slug: key, created, warnings };
  }

  remove(slug: string): void {
    delete this.tags[slug];
    for (const def of Object.values(this.tags)) {
      if (def.parents) def.parents = def.parents.filter((p) => p !== slug);
    }
  }

  /** All tags at or below `slug` in the hierarchy. */
  descendants(slug: string): string[] {
    const root = this.lookup(slug) ?? slugify(slug);
    const out = new Set([root]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const [s, def] of Object.entries(this.tags)) {
        if (!out.has(s) && (def.parents ?? []).some((p) => out.has(p))) {
          out.add(s);
          grew = true;
        }
      }
    }
    return [...out];
  }

  /** All tags at or above `slug` (implied categories: acme → work). */
  ancestors(slug: string): string[] {
    const out = new Set<string>();
    const visit = (s: string) => {
      if (out.has(s)) return;
      out.add(s);
      for (const p of this.tags[s]?.parents ?? []) visit(p);
    };
    visit(slug);
    return [...out];
  }

  hasCycle(): boolean {
    const state = new Map<string, number>(); // 1 = visiting, 2 = done
    const visit = (s: string): boolean => {
      if (state.get(s) === 1) return true;
      if (state.get(s) === 2) return false;
      state.set(s, 1);
      for (const p of this.tags[s]?.parents ?? []) if (visit(p)) return true;
      state.set(s, 2);
      return false;
    };
    return Object.keys(this.tags).some((s) => visit(s));
  }

  /** Event tags (trips etc.) whose date range covers the given date. */
  eventTagsFor(date: string): string[] {
    const when = interval(date);
    return Object.entries(this.tags)
      .filter(([, d]) => d.kind === "event" && d.start)
      .filter(([, d]) => overlaps(when, { start: interval(d.start!).start, end: interval(d.end ?? d.start!).end }))
      .map(([s]) => s);
  }

  /** Finds known tag names/aliases mentioned in free text. */
  mentionedIn(text: string): string[] {
    const hay = ` ${normName(text)} `;
    const out: string[] = [];
    for (const [slug, def] of Object.entries(this.tags)) {
      const names = [def.name, slug.replace(/-/g, " "), ...(def.aliases ?? [])];
      if (names.some((n) => normName(n).length >= 3 && hay.includes(` ${normName(n)} `))) out.push(slug);
    }
    return out;
  }

  tree(): any[] {
    const children = (parent: string | null): any[] =>
      Object.entries(this.tags)
        .filter(([, d]) => (parent === null ? !(d.parents?.length) : (d.parents ?? []).includes(parent)))
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([slug, d]) => ({ slug, ...d, children: children(slug) }));
    return children(null);
  }
}

function stripUndefined<T extends object>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}
