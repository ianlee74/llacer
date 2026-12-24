// Family: a person's whole family tree, every generation up and down, drawn in rows by generation
// (couples side by side, children under the line between their parents), and an editor for the
// person in focus: add a parent, spouse, sibling or child (someone already in llacer or a new
// person), remove a link a record states, and set their gender ("mother" rather than "parent").
// Drag to move around, scroll or pinch to zoom (as in the constellation); picking someone opens
// their record and re-centers the tree on them.
import { useEffect, useMemo, useState, type CSSProperties, type ReactElement } from "react";
import { LensHead } from "./LensHead.tsx";
import { api, type FamilyLinkView, type FamilyPerson, type FamilyTreeResponse, type SearchHit } from "./api.ts";
import { H, ROW, W, layoutTree, type Layout } from "./familyLayout.ts";
import { usePanZoom } from "./panzoom.ts";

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
      // Already drawn through a parent in between.
      if ((parentsOf.get(l.b) ?? []).some((p) => (parentsOf.get(p.a) ?? []).some((gp) => gp.a === l.a))) continue;
      out.push(<path key={`g${l.a}${l.b}`} className="fam-line skip" d={`M${a.x},${a.y + H / 2} C${a.x},${(a.y + b.y) / 2} ${b.x},${(a.y + b.y) / 2} ${b.x},${b.y - H / 2}`} />);
    } else if (l.type === "sibling") {
      const pa = new Set((parentsOf.get(l.a) ?? []).map((x) => x.a));
      if ((parentsOf.get(l.b) ?? []).some((x) => pa.has(x.a))) continue; // their parents' line shows it
      const top = Math.min(a.y, b.y) - H / 2;
      out.push(<path key={`s${l.a}${l.b}`} className={`fam-line sib${l.mod ? " step" : ""}`} d={`M${a.x},${a.y - H / 2} V${top - 14} H${b.x} V${b.y - H / 2}`} />);
    }
  }

  // Parents side by side with no marriage recorded: a faint line, so their children hang from it.
  const wed = new Set(t.links.filter((l) => l.type === "spouse" || l.type === "ex-spouse").map((l) => [l.a, l.b].sort().join("|")));
  for (const [a, b] of lay.couples) {
    if (wed.has([a, b].sort().join("|"))) continue;
    const [l, r] = [at.get(a)!, at.get(b)!].sort((p, q) => p.x - q.x);
    out.push(<line key={`c${a}${b}`} className="fam-line coparent" x1={l.x + W / 2} y1={l.y} x2={r.x - W / 2} y2={r.y} />);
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
    const bus = Math.min(childTop - 10, Math.max(parentBottom + 10, childTop - (ROW - H) + 16 + level * 9));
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
  const [edit, setEdit] = useState(false);
  const [version, setVersion] = useState(0);
  const pz = usePanZoom({ onTap: (el) => { const s = el?.closest<SVGGElement>("[data-slug]")?.dataset.slug; if (s) onSelect(s); }, minK: 0.15, maxK: 2.5 });
  const { box, size, view, flying } = pz;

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
  /** The whole tree, with a margin for the generation labels. */
  const fitAll = (animate = true) => lay && pz.fitTo({ x0: lay.x0 - 24, x1: lay.x1 + 24, y0: lay.y0 - 36, y1: lay.y1 + 24 }, 1, animate);
  // A new tree, a new focus or a new size (the record panel opening): the whole tree if it fits
  // readably, else the person in focus at full size. A jump: the old view means nothing on a new layout.
  useEffect(() => {
    if (!lay || !tree || !size.w) return;
    const k = Math.min(size.w / (lay.x1 - lay.x0 + 48), size.h / (lay.y1 - lay.y0 + 60));
    if (k >= 0.7) fitAll(false);
    else pz.center(lay.at.get(tree.focus)!, 1, false);
  }, [lay, tree?.focus, size.w, size.h]);

  const changed = () => { setVersion((v) => v + 1); onChanged(); };
  const focus = tree?.people.find((p) => p.focus);

  return (
    <div className="fam-wrap">
      <LensHead title={focus ? `${focus.title}'s family` : "Family"} over={tree ? `${tree.people.length} ${tree.people.length === 1 ? "person" : "people"}` : undefined}>
        {tree && lay && (
          <div className="pills" role="group" aria-label="Move">
            <button type="button" className="pill-btn" aria-label="Zoom out" onClick={() => pz.zoomBy(1 / 1.4)}>−</button>
            <button type="button" className="pill-btn" aria-label="Zoom in" onClick={() => pz.zoomBy(1.4)}>+</button>
            <button type="button" className="pill-btn" onClick={() => fitAll()}>Fit</button>
            {focus && <button type="button" className="pill-btn" title={`Center on ${focus.title}`} onClick={() => pz.center(lay.at.get(focus.slug)!, Math.max(view.k, 0.9))}>{focus.title.split(" ")[0]}</button>}
          </div>
        )}
        {focus && <button type="button" className={`pill-btn${edit ? " on" : ""}`} aria-pressed={edit} onClick={() => setEdit((e) => !e)}>Edit family</button>}
      </LensHead>
      <div className="fam-stage">
        {edit && tree && <FamilyEditor tree={tree} onChanged={changed} onClose={() => setEdit(false)} />}
        <div className="fam-box" ref={box} {...pz.handlers}>
          {error && <p className="muted ex-pad">{error}</p>}
          {!tree && !error && <div className="ex-pad"><div className="skel" /></div>}
          {tree && focus && tree.people.length === 1 && (
            <p className="muted fam-empty">No family recorded for {focus.title} yet. Add a parent, spouse, sibling or child with <b>Edit family</b>.</p>
          )}
          {tree && lay && size.w > 0 && (
            <svg className="fam-svg" width={size.w} height={size.h} role="img" aria-label={`${focus?.title}'s family tree`}>
              <g className={flying ? "fly" : ""} style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` } as CSSProperties}>
                <Lines t={tree} lay={lay} />
                {tree.people.map((p) => {
                  const c = lay.at.get(p.slug)!;
                  const years = lifespan(p);
                  return (
                    <g key={p.slug} data-slug={p.slug} className={`fam-node${p.focus ? " focus" : ""}${p.gender ? ` g-${p.gender}` : ""}`} transform={`translate(${c.x - W / 2},${c.y - H / 2})`}
                      tabIndex={0} role="button" aria-label={`${p.title}, ${p.relation}`}
                      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(p.slug); } }}>
                      <title>{p.via?.length ? `${p.title}: ${p.relation}, through ${p.via.join(" → ")}` : `${p.title}: ${p.relation}`}</title>
                      <rect width={W} height={H} rx={9} />
                      <text x={11} y={19} className="fam-name">{short(p.title, 19)}</text>
                      <text x={11} y={35} className="fam-rel">{short(p.focus ? "in focus" : p.relation, 23)}</text>
                      {years && <text x={11} y={50} className="fam-years">{years}</text>}
                    </g>
                  );
                })}
              </g>
            </svg>
          )}
          {/* Generation names stay at the left edge, level with their rows. */}
          {lay && lay.rows.map((r) => {
            const top = view.y + (r.y - H / 2) * view.k - 15;
            return top > -20 && top < size.h ? <span key={r.generation} className={`fam-gen-tag${flying ? " fly" : ""}`} style={{ top }}>{generationLabel(r.generation)}</span> : null;
          })}
        </div>
      </div>
      <p className="fine fam-legend">Drag to move, scroll or pinch to zoom · solid: parents and children · dashed: step, ex or skipped generations · dotted: parents with no marriage recorded.</p>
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
