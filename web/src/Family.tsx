// Family: a person's whole family tree, every generation up and down, drawn in rows by generation
// (couples side by side, children under the line between their parents), and an editor for the
// person in focus: add a parent, spouse, sibling or child (someone already in llacer or a new
// person), remove a link a record states, and set their gender ("mother" rather than "parent").
// Picking someone on the tree opens their record and re-centers the tree on them.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { api, type FamilyLinkView, type FamilyPerson, type FamilyTreeResponse, type SearchHit } from "./api.ts";

const W = 160, H = 64, COUPLE = 24, GAP = 34, ROW = 150, PAD = 36;

interface Layout {
  /** Center of each person's box. */
  at: Map<string, { x: number; y: number }>;
  width: number;
  height: number;
  /** Pairs drawn side by side, joined by their marriage line. */
  couples: [string, string][];
}

/**
 * Rows by generation; in each row, couples (and chains of marriages) kept together. Units are
 * ordered by where their parents and children sit (a few sweeps down and up), then nudged toward
 * them without overlapping.
 */
export function layoutTree(t: FamilyTreeResponse): Layout {
  const gens = [...new Set(t.people.map((p) => p.generation))].sort((a, b) => b - a);
  const row = new Map(t.people.map((p) => [p.slug, gens.indexOf(p.generation)]));
  const rank = new Map(t.people.map((p, i) => [p.slug, i]));
  const parents = new Map<string, string[]>(), children = new Map<string, string[]>();
  const spouses = new Map<string, string[]>();
  const push = (m: Map<string, string[]>, k: string, v: string) => m.set(k, [...(m.get(k) ?? []), v]);
  for (const l of t.links) {
    if (l.type === "parent") { push(parents, l.b, l.a); push(children, l.a, l.b); }
    if ((l.type === "spouse" || l.type === "ex-spouse") && row.get(l.a) === row.get(l.b)) { push(spouses, l.a, l.b); push(spouses, l.b, l.a); }
  }

  // Units: chains of marriages in a row (A–B, or ex–A–B), walked from one end.
  const rows: string[][][] = gens.map(() => []);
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
      stack.push(...(spouses.get(s) ?? []));
    }
    const end = comp.find((s) => (spouses.get(s)?.length ?? 0) <= 1) ?? comp[0];
    const chain: string[] = [];
    const walk = (s: string) => { if (chain.includes(s)) return; chain.push(s); (spouses.get(s) ?? []).forEach(walk); };
    walk(end);
    rows[row.get(p.slug)!].push(chain);
  }

  const x = new Map<string, number>();
  const unitWidth = (u: string[]) => u.length * W + (u.length - 1) * COUPLE;
  const place = (units: string[][], lefts?: number[]) => {
    let left = 0;
    units.forEach((u, i) => {
      left = lefts ? lefts[i] : left;
      u.forEach((s, j) => x.set(s, left + j * (W + COUPLE) + W / 2));
      left += unitWidth(u) + GAP;
    });
  };
  rows.forEach((units) => units.sort((a, b) => Math.min(...a.map((s) => rank.get(s)!)) - Math.min(...b.map((s) => rank.get(s)!))));
  rows.forEach((units) => place(units));
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : undefined);
  const near = (s: string, rel: Map<string, string[]>) => mean((rel.get(s) ?? []).flatMap((o) => (x.has(o) ? [x.get(o)!] : [])));
  const center = (u: string[]) => (x.get(u[0])! + x.get(u.at(-1)!)!) / 2;
  const key = (u: string[], rel: Map<string, string[]>) => mean(u.flatMap((s) => { const n = near(s, rel); return n === undefined ? [] : [n]; })) ?? center(u);

  // Order: sweep down by parents, up by children. In a couple, the one whose parents sit left goes left.
  for (let i = 0; i < 4; i++) {
    for (const [rel, list] of [[parents, rows], [children, [...rows].reverse()]] as const) {
      for (const units of list) {
        for (const u of units) {
          if (u.length === 2) {
            const [a, b] = u.map((s) => near(s, parents));
            if (a !== undefined && b !== undefined && a > b) u.reverse();
          }
        }
        const keys = new Map(units.map((u) => [u, key(u, rel)]));
        units.sort((a, b) => keys.get(a)! - keys.get(b)!);
        place(units);
      }
    }
  }

  // Positions: each unit drifts toward its relatives above and below; rows never overlap.
  const both = new Map<string, string[]>();
  for (const p of t.people) both.set(p.slug, [...(parents.get(p.slug) ?? []), ...(children.get(p.slug) ?? [])]);
  for (let i = 0; i < 40; i++) {
    for (const units of rows) {
      const lefts = units.map((u) => {
        const want = key(u, both);
        const cur = x.get(u[0])! - W / 2;
        return cur + (want - center(u)) * 0.5;
      });
      for (let j = 1; j < units.length; j++) lefts[j] = Math.max(lefts[j], lefts[j - 1] + unitWidth(units[j - 1]) + GAP);
      for (let j = units.length - 2; j >= 0; j--) lefts[j] = Math.min(lefts[j], lefts[j + 1] - unitWidth(units[j]) - GAP);
      for (let j = 1; j < units.length; j++) lefts[j] = Math.max(lefts[j], lefts[j - 1] + unitWidth(units[j - 1]) + GAP);
      place(units, lefts);
    }
  }

  const xs = [...x.values()];
  const minX = Math.min(...xs) - W / 2, maxX = Math.max(...xs) + W / 2;
  const at = new Map<string, { x: number; y: number }>();
  for (const [s, v] of x) at.set(s, { x: v - minX + PAD, y: PAD + row.get(s)! * ROW + H / 2 });
  const couples: [string, string][] = [];
  for (const units of rows) for (const u of units) for (let j = 1; j < u.length; j++) couples.push([u[j - 1], u[j]]);
  return { at, width: maxX - minX + PAD * 2, height: PAD * 2 + (gens.length - 1) * ROW + H, couples };
}

const GEN_WORDS = ["", "parents'", "grandparents'"];
/** "Grandparents' generation", "Same generation", "Children's generation"… relative to the focus. */
export function generationLabel(g: number) {
  if (g === 0) return "Same generation";
  const n = Math.abs(g);
  const word = n < 3 ? GEN_WORDS[n] : `${"great-".repeat(n - 2)}grandparents'`;
  return g > 0 ? `${word[0].toUpperCase()}${word.slice(1)} generation` : `${(n === 1 ? "children's" : word.replace("parents'", "children's")).replace(/^./, (c) => c.toUpperCase())} generation`;
}

const lifespan = (p: FamilyPerson) => (p.born || p.died ? `${p.born ?? "?"}–${p.died ?? ""}` : "");
const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** The tree's lines: marriages, parents to children (one bus per set of parents), and the rest. */
function Lines({ t, lay }: { t: FamilyTreeResponse; lay: Layout }) {
  const at = lay.at;
  const out: ReactElement[] = [];
  const adjacent = new Set(lay.couples.map(([a, b]) => [a, b].sort().join("|")));
  const parentsOf = new Map<string, FamilyLinkView[]>();
  for (const l of t.links) if (l.type === "parent") parentsOf.set(l.b, [...(parentsOf.get(l.b) ?? []), l]);

  for (const l of t.links) {
    const a = at.get(l.a), b = at.get(l.b);
    if (!a || !b) continue;
    if (l.type === "spouse" || l.type === "ex-spouse") {
      const cls = `fam-line marriage${l.type === "ex-spouse" ? " ex" : ""}`;
      if (adjacent.has([l.a, l.b].sort().join("|"))) {
        const [left, right] = a.x < b.x ? [a, b] : [b, a];
        out.push(<line key={`m${l.a}${l.b}`} className={cls} x1={left.x + W / 2} y1={left.y} x2={right.x - W / 2} y2={right.y} />);
      } else {
        out.push(<path key={`m${l.a}${l.b}`} className={cls} d={`M${a.x},${a.y - H / 2} C${a.x},${a.y - H} ${b.x},${b.y - H} ${b.x},${b.y - H / 2}`} />);
      }
    } else if (l.type === "grandparent") {
      out.push(<path key={`g${l.a}${l.b}`} className="fam-line skip" d={`M${a.x},${a.y + H / 2} C${a.x},${(a.y + b.y) / 2} ${b.x},${(a.y + b.y) / 2} ${b.x},${b.y - H / 2}`} />);
    } else if (l.type === "sibling") {
      const pa = new Set((parentsOf.get(l.a) ?? []).map((x) => x.a));
      if ((parentsOf.get(l.b) ?? []).some((x) => pa.has(x.a))) continue; // their parents' line shows it
      const top = Math.min(a.y, b.y) - H / 2;
      out.push(<path key={`s${l.a}${l.b}`} className={`fam-line sib${l.mod ? " step" : ""}`} d={`M${a.x},${a.y - H / 2} V${top - 14} H${b.x} V${b.y - H / 2}`} />);
    }
  }

  // Children grouped by their set of parents: down from the couple (or each parent) to a bus, then to each child.
  const families = new Map<string, { parents: string[]; kids: string[]; step: boolean }>();
  for (const [kid, ls] of parentsOf) {
    const ps = ls.map((l) => l.a).filter((p) => at.has(p)).sort();
    if (!ps.length || !at.has(kid)) continue;
    const k = ps.join("|");
    const f = families.get(k) ?? { parents: ps, kids: [], step: false };
    f.kids.push(kid);
    f.step ||= ls.some((l) => l.mod === "step");
    families.set(k, f);
  }
  // Each family's bus gets its own level in the gap above its children, so buses that would
  // overlap sideways don't merge into one line.
  const levels = new Map<number, { from: number; to: number; level: number }[]>();
  for (const [k, f] of families) {
    const ps = f.parents.map((p) => at.get(p)!), ks = f.kids.map((c) => at.get(c)!);
    const childTop = Math.min(...ks.map((c) => c.y)) - H / 2;
    const parentBottom = Math.max(...ps.map((p) => p.y)) + H / 2;
    const couple = ps.length === 2 && adjacent.has(f.parents.join("|"));
    const anchors = couple ? [{ x: (ps[0].x + ps[1].x) / 2, y: ps[0].y }] : ps.map((p) => ({ x: p.x, y: p.y + H / 2 }));
    const xs = [...anchors.map((a) => a.x), ...ks.map((c) => c.x)];
    const from = Math.min(...xs), to = Math.max(...xs);
    const taken = levels.get(childTop) ?? [];
    let level = 0;
    while (taken.some((t) => t.level === level && t.from <= to + 12 && from <= t.to + 12)) level++;
    levels.set(childTop, [...taken, { from, to, level }]);
    const bus = Math.min(childTop - 10, Math.max(parentBottom + 10, childTop - (ROW - H) + 18 + level * 12));
    const d = [
      ...anchors.map((a) => `M${a.x},${a.y} V${bus}`),
      `M${from},${bus} H${to}`,
      ...ks.map((c) => `M${c.x},${bus} V${c.y - H / 2}`),
    ].join(" ");
    out.push(<path key={`f${k}`} className={`fam-line kin${f.step ? " step" : ""}`} d={d} />);
  }
  return <g>{out}</g>;
}

export function Family({ slug, reloadKey, onSelect, onChanged }: {
  /** The person in focus; none: the vault owner. */
  slug?: string;
  reloadKey: string;
  onSelect(slug: string): void;
  /** After an edit, so the record panel reloads too. */
  onChanged(): void;
}) {
  const [tree, setTree] = useState<FamilyTreeResponse | null>(null);
  const [error, setError] = useState("");
  const [scale, setScale] = useState(1);
  const [edit, setEdit] = useState(false);
  const [version, setVersion] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  /** The tree point at the middle of the view, kept there while zooming. */
  const middle = useRef<{ x: number; y: number } | null>(null);
  const zoom = (f: number) => {
    const el = box.current;
    if (el) middle.current = { x: (el.scrollLeft + el.clientWidth / 2) / scale, y: (el.scrollTop + el.clientHeight / 2) / scale };
    setScale((s) => Math.min(2, Math.max(0.4, s * f)));
  };

  useEffect(() => {
    let live = true;
    setError("");
    api.family.tree(slug).then((t) => {
      if (!live) return;
      setTree(t);
      if (t.people.length === 1) setEdit(true);
    }, (e) => live && (setTree(null), setError(e.message === "Not found." ? (slug ? "Only people have a family tree." : "Pick a person (Ctrl K) to see their family tree, or mark your own record with relationship: self.") : e.message)));
    return () => { live = false; };
  }, [slug, reloadKey, version]);

  const lay = useMemo(() => (tree ? layoutTree(tree) : null), [tree]);
  // Bring the person in focus to the middle when the tree changes, and again if the view
  // resizes just after (the record panel opening beside it).
  useLayoutEffect(() => {
    const el = box.current, f = tree && lay?.at.get(tree.focus);
    if (!el || !f) return;
    const center = () => {
      el.scrollLeft = f.x * scale - el.clientWidth / 2;
      el.scrollTop = f.y * scale - el.clientHeight / 2;
    };
    center();
    const until = Date.now() + 800;
    const ro = new ResizeObserver(() => { if (Date.now() < until) center(); });
    ro.observe(el);
    return () => ro.disconnect();
  }, [lay, tree?.focus]);
  useLayoutEffect(() => {
    const el = box.current, m = middle.current;
    if (!el || !m) return;
    el.scrollLeft = m.x * scale - el.clientWidth / 2;
    el.scrollTop = m.y * scale - el.clientHeight / 2;
    middle.current = null;
  }, [scale]);

  const changed = () => { setVersion((v) => v + 1); onChanged(); };
  if (error) return <p className="muted ex-pad">{error}</p>;
  if (!tree || !lay) return <div className="ex-pad"><div className="skel" /></div>;
  const focus = tree.people.find((p) => p.focus)!;
  const rows = [...new Set(tree.people.map((p) => p.generation))].sort((a, b) => b - a);

  return (
    <div className="fam-wrap">
      <div className="fam-bar">
        <span className="fam-title">{focus.title}'s family</span>
        <button type="button" className="pill-btn" aria-label="Zoom out" onClick={() => zoom(1 / 1.25)}>−</button>
        <button type="button" className="pill-btn" aria-label="Zoom in" onClick={() => zoom(1.25)}>+</button>
        <button type="button" className={`pill-btn${edit ? " on" : ""}`} aria-pressed={edit} onClick={() => setEdit((e) => !e)}>Edit family</button>
      </div>
      <div className="fam-stage">
        {edit && <FamilyEditor tree={tree} onChanged={changed} onClose={() => setEdit(false)} />}
        <div className="fam-box" ref={box}>
          {tree.people.length === 1 && (
            <p className="muted fam-empty">No family recorded for {focus.title} yet. Add a parent, spouse, sibling or child with <b>Edit family</b>.</p>
          )}
          <svg className="fam-svg" width={lay.width * scale} height={lay.height * scale} viewBox={`0 0 ${lay.width} ${lay.height}`} role="img" aria-label={`${focus.title}'s family tree`}>
            {rows.map((g, i) => (
              <text key={g} className="fam-gen" x={8} y={PAD + i * ROW - 10}>{generationLabel(g)}</text>
            ))}
            <Lines t={tree} lay={lay} />
            {tree.people.map((p) => {
              const c = lay.at.get(p.slug)!;
              const years = lifespan(p);
              return (
                <g key={p.slug} className={`fam-node${p.focus ? " focus" : ""}${p.gender ? ` g-${p.gender}` : ""}`} transform={`translate(${c.x - W / 2},${c.y - H / 2})`}
                  tabIndex={0} role="button" aria-label={`${p.title}, ${p.relation}`}
                  onClick={() => onSelect(p.slug)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(p.slug); } }}>
                  <title>{p.via?.length ? `${p.title}: ${p.relation}, through ${p.via.join(" → ")}` : `${p.title}: ${p.relation}`}</title>
                  <rect width={W} height={H} rx={10} />
                  <text x={12} y={21} className="fam-name">{short(p.title, 20)}</text>
                  <text x={12} y={38} className="fam-rel">{short(p.focus ? "in focus" : p.relation, 25)}</text>
                  {years && <text x={12} y={54} className="fam-years">{years}</text>}
                </g>
              );
            })}
          </svg>
        </div>
      </div>
      <p className="fine fam-legend">Solid: parents and children · dashed: step, ex or skipped generations · names come from recorded links, shared parents and each record's relationship to you.</p>
    </div>
  );
}

const KIND_LABELS: Record<string, string> = {
  parent: "Parent", "step-parent": "Step-parent", child: "Child", "step-child": "Stepchild", spouse: "Spouse", partner: "Partner",
  "ex-spouse": "Ex-spouse", sibling: "Sibling", "half-sibling": "Half-sibling", "step-sibling": "Step-sibling", grandparent: "Grandparent", grandchild: "Grandchild",
};

/** The focus person's own links (removable where a record states them), gender, and a form to add one. */
function FamilyEditor({ tree, onChanged, onClose }: { tree: FamilyTreeResponse; onChanged(): void; onClose(): void }) {
  const focus = tree.people.find((p) => p.focus)!;
  const byslug = new Map(tree.people.map((p) => [p.slug, p]));
  const mine = tree.links.filter((l) => l.a === focus.slug || l.b === focus.slug);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = async (f: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    try { await f(); onChanged(); } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };

  return (
    <aside className="fam-editor" aria-label={`Edit ${focus.title}'s family`}>
      <div className="fam-ed-h">
        <strong>{focus.title}</strong>
        <button type="button" className="iconbtn" onClick={onClose} aria-label="Close the editor">✕</button>
      </div>
      <label className="fam-field">Gender
        <select value={focus.gender ?? ""} disabled={busy} onChange={(e) => run(() => api.family.setGender(focus.slug, (e.target.value || null) as any))}>
          <option value="">Not set</option><option value="female">Female</option><option value="male">Male</option>
        </select>
      </label>
      <h4 className="section-label">Linked directly</h4>
      {mine.length === 0 ? <p className="fine">Nobody yet.</p> : (
        <ul className="fam-links">
          {mine.map((l, i) => {
            const other = byslug.get(l.a === focus.slug ? l.b : l.a);
            if (!other) return null;
            return (
              <li key={i}>
                <span><b>{other.title}</b> <span className="fine">{other.relation}</span></span>
                {l.on && !l.derived
                  ? <button type="button" className="linkbtn" disabled={busy} title={`Remove the ${l.kind} link on ${byslug.get(l.on)?.title ?? l.on}'s record`}
                      onClick={() => run(() => api.family.unlink({ on: l.on!, kind: l.kind, with: l.on === l.a ? l.b : l.a }))}>Remove</button>
                  : <span className="fine" title="From a record's relationship field; change it there">from “{l.kind}”</span>}
              </li>
            );
          })}
        </ul>
      )}
      <AddLink tree={tree} busy={busy} run={run} />
      {error && <p className="error">{error}</p>}
      <p className="fine">Links are saved on {focus.title}'s record. Brothers, cousins and in-laws follow from parents and spouses, so recording parents fills in the most.</p>
    </aside>
  );
}

function AddLink({ tree, busy, run }: { tree: FamilyTreeResponse; busy: boolean; run(f: () => Promise<unknown>): Promise<void> }) {
  const focus = tree.focus;
  const [kind, setKind] = useState("parent");
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [pick, setPick] = useState<SearchHit | null>(null);
  const [gender, setGender] = useState("");
  useEffect(() => {
    const term = q.trim();
    if (!term || pick) { setHits([]); return; }
    let live = true;
    const t = setTimeout(() => {
      api.explore.search(term).then((r) => live && setHits(r.hits.filter((h) => h.kind === "topic" && h.type === "people" && h.id !== focus).slice(0, 6)), () => {});
    }, 180);
    return () => { live = false; clearTimeout(t); };
  }, [q, pick, focus]);
  useEffect(() => { setQ(""); setPick(null); }, [focus]);

  const submit = () => run(async () => {
    if (pick) await api.family.link({ person: focus, kind, other: pick.id });
    else await api.family.link({ person: focus, kind, new_person: { title: q.trim(), gender: gender || undefined } });
    setQ(""); setPick(null); setGender("");
  });
  const name = q.trim();
  return (
    <form className="fam-add" onSubmit={(e) => { e.preventDefault(); if (pick || name) submit(); }}>
      <h4 className="section-label">Add a relative</h4>
      <div className="fam-add-row">
        <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Relation">
          {tree.kinds.map((k) => <option key={k} value={k}>{KIND_LABELS[k] ?? k}</option>)}
        </select>
        <input value={pick ? pick.title : q} placeholder="Name: someone in llacer, or someone new"
          onChange={(e) => { setPick(null); setQ(e.target.value); }} aria-label="Person" />
      </div>
      {!pick && hits.length > 0 && (
        <ul className="fam-hits" role="listbox">
          {hits.map((h) => <li key={h.id}><button type="button" onClick={() => setPick(h)}>{h.title}{h.snippet ? <small> · {short(h.snippet, 40)}</small> : null}</button></li>)}
        </ul>
      )}
      {!pick && name && (
        <label className="fam-field">New person's gender
          <select value={gender} onChange={(e) => setGender(e.target.value)}>
            <option value="">Not set</option><option value="female">Female</option><option value="male">Male</option>
          </select>
        </label>
      )}
      <button type="submit" className="pill-btn" disabled={busy || (!pick && !name)}>
        {pick ? `Add ${pick.title} as ${(KIND_LABELS[kind] ?? kind).toLowerCase()}` : name ? `Add new person “${short(name, 24)}”` : "Add"}
      </button>
    </form>
  );
}
