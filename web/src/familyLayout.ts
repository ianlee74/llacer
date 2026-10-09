// Where each person sits on the family tree: a row per generation, couples (and chains of
// marriages) side by side, children under their parents, everything as close together as the
// lines allow. Pure, so it can be measured outside the browser.
import type { FamilyTreeResponse } from "../../src/shared/api.ts";

/** Box size, the gap inside a couple, between neighbors, and between rows (center to center). */
export const W = 150, H = 58, COUPLE = 16, GAP = 20, ROW = 118;

export interface Layout {
  /** Center of each person's box. */
  at: Map<string, { x: number; y: number }>;
  /** The drawing's extent (box edges). */
  x0: number; x1: number; y0: number; y1: number;
  /** Each generation's row: its generation and the y of its centers. */
  rows: { generation: number; y: number }[];
  /** Pairs drawn side by side: married, or (with no marriage recorded) the parents of a child. */
  couples: [string, string][];
}

type Unit = string[];

export function layoutTree(t: FamilyTreeResponse): Layout {
  const gens = [...new Set(t.people.map((p) => p.generation))].sort((a, b) => b - a);
  const row = new Map(t.people.map((p) => [p.slug, gens.indexOf(p.generation)]));
  const rank = new Map(t.people.map((p, i) => [p.slug, i]));
  const parents = new Map<string, string[]>(), children = new Map<string, string[]>(), spouses = new Map<string, string[]>();
  const push = (m: Map<string, string[]>, k: string, v: string) => m.set(k, [...(m.get(k) ?? []), v]);
  for (const l of t.links) {
    if (l.type === "parent" && row.get(l.a)! < row.get(l.b)!) { push(parents, l.b, l.a); push(children, l.a, l.b); }
    if ((l.type === "spouse" || l.type === "ex-spouse") && row.get(l.a) === row.get(l.b)) { push(spouses, l.a, l.b); push(spouses, l.b, l.a); }
  }
  // What a unit is pulled toward: relatives in the rows above and below, and siblings recorded
  // as such in its own row (they sit beside each other).
  const near = new Map<string, string[]>();
  for (const p of t.people) near.set(p.slug, [...(parents.get(p.slug) ?? []), ...(children.get(p.slug) ?? [])]);
  for (const l of t.links) if (l.type === "sibling" && row.get(l.a) === row.get(l.b)) { push(near, l.a, l.b); push(near, l.b, l.a); }

  // Two parents of the same child sit together like a couple, married or not (unless they're
  // already in one chain of marriages).
  const bonds = new Map([...spouses].map(([k, v]) => [k, [...v]]));
  const married = (a: string, b: string) => {
    const seen = new Set([a]), stack = [a];
    while (stack.length) for (const s of spouses.get(stack.pop()!) ?? []) { if (s === b) return true; if (!seen.has(s)) { seen.add(s); stack.push(s); } }
    return false;
  };
  for (const ps of parents.values()) {
    for (let i = 0; i < ps.length; i++) {
      for (let j = i + 1; j < ps.length; j++) {
        const [a, b] = [ps[i], ps[j]];
        if (row.get(a) !== row.get(b) || married(a, b) || bonds.get(a)?.includes(b)) continue;
        push(bonds, a, b); push(bonds, b, a);
      }
    }
  }

  // Units: chains of marriages and co-parents in a row (ex–A–B), walked from one end.
  const rows: Unit[][] = gens.map(() => []);
  const done = new Set<string>();
  for (const p of t.people) {
    if (done.has(p.slug)) continue;
    const comp: string[] = [];
    const stack = [p.slug];
    while (stack.length) {
      const s = stack.pop()!;
      if (done.has(s)) continue;
      done.add(s);
      comp.push(s);
      stack.push(...(bonds.get(s) ?? []));
    }
    const chain: string[] = [];
    const walk = (s: string) => { if (chain.includes(s)) return; chain.push(s); (bonds.get(s) ?? []).forEach(walk); };
    walk(comp.find((s) => (bonds.get(s)?.length ?? 0) <= 1) ?? comp[0]);
    rows[row.get(p.slug)!].push(chain);
  }

  const x = new Map<string, number>();
  const width = (u: Unit) => u.length * W + (u.length - 1) * COUPLE;
  const offset = (u: Unit, i: number) => i * (W + COUPLE) + W / 2 - width(u) / 2; // a member's center from the unit's
  const center = (u: Unit) => (x.get(u[0])! - offset(u, 0));
  const put = (u: Unit, c: number) => u.forEach((s, i) => x.set(s, c + offset(u, i)));
  const pack = (units: Unit[]) => {
    let left = 0;
    for (const u of units) { put(u, left + width(u) / 2); left += width(u) + GAP; }
  };
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : undefined);
  /** Where a unit's relatives (in `rel`) would have its center: each member under or over its own. */
  const pull = (u: Unit, rel: Map<string, string[]>) => mean(u.flatMap((s, i) => (rel.get(s) ?? []).filter((o) => x.has(o)).map((o) => x.get(o)! - offset(u, i))));

  // Order: by first appearance, then sweeps down (by parents) and up (by children); in a couple,
  // the one whose parents sit left goes left.
  rows.forEach((units) => units.sort((a, b) => Math.min(...a.map((s) => rank.get(s)!)) - Math.min(...b.map((s) => rank.get(s)!))));
  rows.forEach(pack);
  for (let i = 0; i < 6; i++) {
    for (const [rel, list] of [[parents, rows], [children, [...rows].reverse()]] as const) {
      for (const units of list) {
        for (const u of units) {
          if (u.length !== 2) continue;
          const [a, b] = u.map((s) => mean((parents.get(s) ?? []).filter((o) => x.has(o)).map((o) => x.get(o)!)));
          if (a !== undefined && b !== undefined && a > b) u.reverse();
        }
        const keys = new Map(units.map((u) => [u, pull(u, rel) ?? pull(u, near) ?? center(u)]));
        units.sort((a, b) => keys.get(a)! - keys.get(b)!);
        pack(units);
      }
    }
  }

  // Positions: each unit is pulled toward its relatives above and below and, more lightly,
  // toward its neighbors in the row, so nothing drifts off; units never overlap.
  const COHESION = 2.5;
  for (let i = 0; i < 120; i++) {
    const order = i % 2 ? [...rows].reverse() : rows;
    for (const units of order) {
      const centers = units.map((u, j) => {
        const n = units[j].flatMap((s) => near.get(s) ?? []).length;
        const target = pull(u, near);
        const left = j > 0 ? center(units[j - 1]) + width(units[j - 1]) / 2 + GAP + width(u) / 2 : undefined;
        const right = j < units.length - 1 ? center(units[j + 1]) - width(units[j + 1]) / 2 - GAP - width(u) / 2 : undefined;
        let sum = target !== undefined ? target * n : 0, weight = target !== undefined ? n : 0;
        for (const side of [left, right]) if (side !== undefined) { sum += side * COHESION; weight += COHESION; }
        const want = weight ? sum / weight : center(u);
        return center(u) + (want - center(u)) * 0.6;
      });
      // No overlaps: push right, pull back left, push right again.
      const min = (j: number) => width(units[j - 1]) / 2 + GAP + width(units[j]) / 2;
      for (let j = 1; j < units.length; j++) centers[j] = Math.max(centers[j], centers[j - 1] + min(j));
      for (let j = units.length - 2; j >= 0; j--) centers[j] = Math.min(centers[j], centers[j + 1] - min(j + 1));
      for (let j = 1; j < units.length; j++) centers[j] = Math.max(centers[j], centers[j - 1] + min(j));
      units.forEach((u, j) => put(u, centers[j]));
    }
  }

  const at = new Map<string, { x: number; y: number }>();
  for (const [s, v] of x) at.set(s, { x: v, y: row.get(s)! * ROW });
  const xs = [...x.values()];
  const couples: [string, string][] = [];
  for (const units of rows) for (const u of units) for (let j = 1; j < u.length; j++) couples.push([u[j - 1], u[j]]);
  return {
    at, couples,
    x0: Math.min(...xs) - W / 2, x1: Math.max(...xs) + W / 2, y0: -H / 2, y1: (gens.length - 1) * ROW + H / 2,
    rows: gens.map((g, i) => ({ generation: g, y: i * ROW })),
  };
}

/** How spread out a layout is: its width, and how far children sit from under their parents. */
export function spread(t: FamilyTreeResponse, l: Layout) {
  let drift = 0, links = 0;
  for (const p of t.people) {
    const ps = t.links.filter((k) => k.type === "parent" && k.b === p.slug && l.at.has(k.a)).map((k) => l.at.get(k.a)!.x);
    if (!ps.length) continue;
    drift += Math.abs(l.at.get(p.slug)!.x - ps.reduce((a, b) => a + b, 0) / ps.length);
    links++;
  }
  return { width: Math.round(l.x1 - l.x0), drift: Math.round(drift / Math.max(1, links)) };
}
