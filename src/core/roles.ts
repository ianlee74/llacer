import type { Role, Topic } from "./types.ts";
import { addDays, endKey, interval, normalizeDate, startKey, type Precision } from "./time.ts";
import { normName } from "./util.ts";

const COARSE: Precision[] = ["week", "month", "year", "decade", "approx"];

export interface RoleCandidate {
  slug: string;
  title: string;
  role: Role;
}

export interface RoleResolution {
  /** The single topic holding the role at that date, when unambiguous. */
  match?: RoleCandidate;
  /** All topics that could hold the role at that date. */
  candidates: RoleCandidate[];
  /** True when the date falls in an uncertain boundary window; ask, don't guess. */
  ambiguous: boolean;
}

export function roleNames(role: Role): string[] {
  return [role.name, ...(role.aliases ?? [])].map(normName);
}

export function roleSpan(role: Role): { start: string; end: string } {
  return {
    start: role.from ? startKey(role.from) : "0000-01-01T00:00:00",
    end: role.to ? endKey(role.to) : "9999-12-31T23:59:59",
  };
}

/** The window around each boundary whose exact date is not known. */
function fuzzyZones(role: Role): { start: string; end: string }[] {
  const zones = [];
  if (role.from && role.from_precision && COARSE.includes(role.from_precision)) zones.push(interval(role.from, role.from_precision));
  if (role.to && role.to_precision && COARSE.includes(role.to_precision)) zones.push(interval(role.to, role.to_precision));
  return zones;
}

/** Resolves a role name ("home", "mom's") to the topic that held it at `atDate`. */
export function resolveRole(topics: Iterable<Topic>, name: string, atDate: string): RoleResolution {
  const n = normName(name);
  const at = startKey(atDate);
  const holders: RoleCandidate[] = [];
  const fuzzy: RoleCandidate[] = [];
  for (const t of topics) {
    for (const role of t.meta.roles ?? []) {
      if (!roleNames(role).includes(n)) continue;
      const span = roleSpan(role);
      const cand = { slug: t.meta.slug, title: t.meta.title, role };
      const inSpan = span.start <= at && at <= span.end;
      const inZone = fuzzyZones(role).some((z) => z.start <= at && at <= z.end);
      if (inSpan) holders.push(cand);
      if (inZone) fuzzy.push(cand);
    }
  }
  const candidates = [...new Map([...holders, ...fuzzy].map((c) => [c.slug, c])).values()];
  const multi = holders.some((h) => h.role.multi);
  const ambiguous = fuzzy.length > 0 || (holders.length > 1 && !multi);
  return { match: !ambiguous && holders.length >= 1 ? holders[0] : undefined, candidates, ambiguous };
}

export interface RoleConflict {
  role: string;
  a: { slug: string; from?: string; to?: string };
  b: { slug: string; from?: string; to?: string };
}

/** Pairs of topics holding the same (non-multi) role over overlapping dates. */
export function roleConflicts(topics: Iterable<Topic>): RoleConflict[] {
  const all: { slug: string; role: Role }[] = [];
  for (const t of topics) for (const role of t.meta.roles ?? []) all.push({ slug: t.meta.slug, role });
  const out: RoleConflict[] = [];
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      const x = all[i], y = all[j];
      if (x.slug === y.slug || x.role.multi || y.role.multi) continue;
      if (normName(x.role.name) !== normName(y.role.name)) continue;
      const a = roleSpan(x.role), b = roleSpan(y.role);
      if (a.start <= b.end && b.start <= a.end) {
        out.push({
          role: x.role.name,
          a: { slug: x.slug, from: x.role.from, to: x.role.to },
          b: { slug: y.slug, from: y.role.from, to: y.role.to },
        });
      }
    }
  }
  return out;
}

export interface SetRoleResult {
  changed: string[]; // topic slugs modified
  closed: { slug: string; to: string }[];
  conflicts: RoleConflict[];
}

/**
 * Gives `slug` the role from `from` (to `to`), closing other topics' open-ended
 * holdings of the same role the day before. Mutates the topics in place.
 */
export function setRole(
  topics: Map<string, Topic>,
  slug: string,
  role: Role,
): SetRoleResult {
  const target = topics.get(slug);
  if (!target) throw new Error(`Unknown topic "${slug}"`);
  const next: Role = { ...role };
  if (next.from) next.from = normalizeDate(String(next.from));
  if (next.to) next.to = normalizeDate(String(next.to));
  const n = normName(next.name);
  const changed = new Set<string>([slug]);
  const closed: { slug: string; to: string }[] = [];

  // Replace an existing same-name role on the target that overlaps; otherwise add.
  const roles = (target.meta.roles ?? []).filter((r) => {
    if (normName(r.name) !== n) return true;
    const a = roleSpan(r), b = roleSpan(next);
    return !(a.start <= b.end && b.start <= a.end);
  });
  roles.push(next);
  target.meta.roles = roles;

  if (!next.multi && next.from) {
    // "2024-03" starts on the 1st: the day before is the last of February.
    const dayBefore = addDays(startKey(next.from), -1);
    for (const t of topics.values()) {
      if (t.meta.slug === slug) continue;
      for (const r of t.meta.roles ?? []) {
        if (r.multi || normName(r.name) !== n) continue;
        const span = roleSpan(r);
        if (span.start < startKey(next.from) && span.end >= startKey(next.from)) {
          r.to = dayBefore;
          changed.add(t.meta.slug);
          closed.push({ slug: t.meta.slug, to: dayBefore });
        }
      }
    }
  }
  return { changed: [...changed], closed, conflicts: roleConflicts(topics.values()) };
}
