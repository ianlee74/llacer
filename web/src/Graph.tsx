// The constellation: topics as stars colored by type. Solid lines are recorded relations
// (labeled by kind), dashed lines mean "together" (people in the same entries), heavier the
// more entries they share. Selecting a star dims everything not next to it; a path lights up
// the ways from one topic to another. Drag to pan, scroll or pinch to zoom.
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type SimulationLinkDatum, type SimulationNodeDatum } from "d3-force";
import { LensHead } from "./LensHead.tsx";
import { api, type GraphEdge, type GraphNode, type GraphResponse, type PathResponse } from "./api.ts";
import { TYPE_NAMES } from "./Dialogs.tsx";
import { usePanZoom } from "./panzoom.ts";

type Node = GraphNode & SimulationNodeDatum & { x: number; y: number; fresh?: boolean; home?: Spot };
type Spot = { x: number; y: number };
type Link = SimulationLinkDatum<Node> & GraphEdge;

const TYPED = new Set(["people", "places", "orgs", "projects", "pets"]);
const typeColor = (t: string) => (TYPED.has(t) ? `var(--t-${t})` : "var(--t-other)");
const radius = (n: GraphNode) => Math.min(20, 6 + Math.sqrt(n.entries) * 2.2);
const pair = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/**
 * Lays the graph out once (a fixed number of force ticks), so it doesn't wobble. Given where
 * the stars were before (`was`), those stay put: only new stars move, starting beside the stars
 * they link to, so a reload that brings in a selection's links doesn't rearrange the rest.
 */
function layout(g: GraphResponse, was?: Map<string, Spot>): { nodes: Node[]; links: Link[] } {
  const links: Link[] = g.edges.map((e) => ({ ...e, source: e.a, target: e.b }));
  if (was && g.nodes.some((n) => was.has(n.slug))) {
    const near = new Map<string, Spot[]>();
    for (const e of g.edges) for (const [s, o] of [[e.a, e.b], [e.b, e.a]]) {
      const spot = was.get(o);
      if (spot && !was.has(s)) near.set(s, [...(near.get(s) ?? []), spot]);
    }
    const mid = [...was.values()].reduce((c, p) => ({ x: c.x + p.x / was.size, y: c.y + p.y / was.size }), { x: 0, y: 0 });
    let i = 0;
    const nodes: Node[] = g.nodes.map((n) => {
      const spot = was.get(n.slug);
      if (spot) return { ...n, ...spot, fx: spot.x, fy: spot.y };
      // Around the stars it links to, spread on a spiral so new neighbors don't stack.
      const by = near.get(n.slug);
      const at = by ? { x: by.reduce((t, p) => t + p.x, 0) / by.length, y: by.reduce((t, p) => t + p.y, 0) / by.length } : mid;
      const a = i * 2.4, d = 90 + 14 * Math.sqrt(i++);
      return { ...n, x: at.x + Math.cos(a) * d, y: at.y + Math.sin(a) * d, fresh: true, home: at };
    });
    forceSimulation(nodes)
      .force("link", forceLink<Node, Link>(links).id((d) => d.slug)
        .distance((l) => (l.via === "relation" ? 110 : 140))
        .strength((l) => (l.via === "relation" ? 0.6 : 0.2 + Math.min(l.count ?? 1, 6) * 0.05)))
      .force("charge", forceManyBody<Node>().strength(-260).distanceMax(400))
      .force("x", forceX<Node>((d) => d.home?.x ?? d.x).strength(0.04))
      .force("y", forceY<Node>((d) => d.home?.y ?? d.y).strength(0.04))
      .force("collide", forceCollide<Node>((d) => radius(d) + 10 + Math.min(d.title.length, 18) * 2.6))
      .stop()
      .tick(200);
    for (const n of nodes) { delete n.fx; delete n.fy; delete n.home; }
    return { nodes, links };
  }
  const nodes: Node[] = g.nodes.map((n, i) => ({ ...n, x: Math.cos(i) * 60 * Math.sqrt(i + 1), y: Math.sin(i) * 60 * Math.sqrt(i + 1) }));
  forceSimulation(nodes)
    .force("link", forceLink<Node, Link>(links).id((d) => d.slug)
      .distance((l) => (l.via === "relation" ? 110 : 140))
      .strength((l) => (l.via === "relation" ? 0.6 : 0.2 + Math.min(l.count ?? 1, 6) * 0.05)))
    .force("charge", forceManyBody<Node>().strength(-520))
    .force("x", forceX<Node>(0).strength(0.05))
    .force("y", forceY<Node>(0).strength(0.07))
    // Room for the label under each star.
    .force("collide", forceCollide<Node>((d) => radius(d) + 10 + Math.min(d.title.length, 18) * 2.6))
    .stop()
    .tick(320);
  return { nodes, links };
}

export function Graph({ reloadKey, selected, path, onSelect, onPathTo, onClearPath, onUnlock }: {
  reloadKey: string; selected?: string; path?: PathResponse | null;
  onSelect(slug: string): void; onPathTo?: () => void; onClearPath?: () => void; onUnlock(): void;
}) {
  const [data, setData] = useState<GraphResponse | null>(null);
  const [error, setError] = useState("");
  // Drag to pan, scroll or pinch to zoom; a tap on a star selects it.
  const pz = usePanZoom({ onTap: (el) => { const slug = el?.closest<SVGGElement>("[data-slug]")?.dataset.slug; if (slug) onSelect(slug); } });
  const { box, size, view, setView, flying, setFlying } = pz;
  /** Topics the graph must include though they aren't among the best connected (what's selected). */
  const [focus, setFocus] = useState<string | undefined>(selected);

  useEffect(() => {
    let live = true;
    api.explore.graph(focus).then((d) => live && (setData(d), setError("")), (e) => live && setError(e.message));
    return () => { live = false; };
  }, [reloadKey, focus]);
  // A selection or path the graph left out, or a selection with links the graph left out: load
  // it again with them in (and everything they link to).
  useEffect(() => {
    if (!data) return;
    const has = new Map(data.nodes.map((n) => [n.slug, n]));
    const cut = selected && has.get(selected)?.hidden ? [selected] : [];
    const missing = [selected, ...(path?.paths.flatMap((p) => p.path.map((s) => s.slug)) ?? [])].filter((s): s is string => !!s && !has.has(s)).concat(cut);
    if (missing.length) setFocus((f) => [...new Set([...(f?.split(",") ?? []), ...missing])].join(","));
  }, [data, selected, path]);
  // Where the stars are, so a reload keeps them there.
  const spots = useRef<Map<string, Spot>>(undefined);
  const laid = useMemo(() => {
    if (!data) return null;
    const l = layout(data, spots.current);
    spots.current = new Map(l.nodes.map((n) => [n.slug, { x: n.x, y: n.y }]));
    return l;
  }, [data]);
  const byId = useMemo(() => new Map(laid?.nodes.map((n) => [n.slug, n]) ?? []), [laid]);

  // What's lit: the selection and its neighbors, or the paths.
  const lit = useMemo(() => {
    const nodes = new Set<string>(), edges = new Set<string>();
    if (path?.paths.length) {
      for (const p of path.paths) {
        p.path.forEach((s, i) => {
          nodes.add(s.slug);
          if (i) edges.add(pair(p.path[i - 1].slug, s.slug));
        });
      }
    } else if (selected && laid) {
      nodes.add(selected);
      for (const l of laid.links) {
        if (l.a === selected || l.b === selected) { nodes.add(l.a); nodes.add(l.b); edges.add(pair(l.a, l.b)); }
      }
    }
    return { nodes, edges, on: nodes.size > 0 };
  }, [path, selected, laid]);

  /** Fits the given nodes (all of them by default) into view. */
  function fit(only?: Set<string>) {
    if (!laid || !size.w) return;
    const list = laid.nodes.filter((n) => !only || only.has(n.slug));
    if (!list.length) return;
    const xs = list.map((n) => n.x), ys = list.map((n) => n.y);
    // Room for the labels, which are wider than the stars.
    pz.fitTo({ x0: Math.min(...xs) - 70, x1: Math.max(...xs) + 70, y0: Math.min(...ys) - 30, y1: Math.max(...ys) + 44 });
  }
  // The first graph or a new size: fit everything (a reload keeps the stars where they were, so
  // the view stays). A selection or path: fly to it, once, not again when a reload adds its links.
  const fitted = useRef("");
  useEffect(() => {
    const at = `${size.w}x${size.h}`;
    if (!laid || !size.w || fitted.current === at) return;
    fitted.current = at;
    if (!selected && !path) fit();
  }, [laid, size.w, size.h]);
  const flown = useRef<string>(undefined);
  useEffect(() => { flown.current = undefined; }, [selected, path, size.w, size.h]);
  useEffect(() => {
    if (!laid || !size.w) return;
    const key = path?.paths.length ? `path:${path.from}>${path.to}` : selected;
    if (!key || flown.current === key) return;
    if (path?.paths.length) { flown.current = key; fit(lit.nodes); }
    else if (selected && byId.has(selected)) {
      flown.current = key;
      const n = byId.get(selected)!;
      const k = Math.max(view.k, 0.9);
      setFlying(true);
      setView({ k, x: size.w / 2 - n.x * k, y: size.h / 2 - n.y * k });
    }
  }, [selected, path, laid, size.w, size.h]);

  const types = useMemo(() => [...new Set(data?.nodes.map((n) => n.type))].sort((a, b) => (TYPED.has(b) ? 1 : 0) - (TYPED.has(a) ? 1 : 0)), [data]);
  const manyNodes = (laid?.nodes.length ?? 0) > 60;
  const topSlugs = useMemo(() => new Set([...(laid?.nodes ?? [])].sort((a, b) => b.degree * 2 + b.entries - (a.degree * 2 + a.entries)).slice(0, 30).map((n) => n.slug)), [laid]);
  const fewEdges = (laid?.links.length ?? 0) <= 30;

  return (
    <div className="graph-wrap">
      <LensHead title="Constellation" over={data ? `${data.nodes.length} topic${data.nodes.length === 1 ? "" : "s"} · ${data.edges.length} link${data.edges.length === 1 ? "" : "s"}` : undefined}>
        <div className="pills" role="group" aria-label="Move">
          <button type="button" className="pill-btn" aria-label="Zoom out" onClick={() => pz.zoomBy(1 / 1.4)}>−</button>
          <button type="button" className="pill-btn" aria-label="Zoom in" onClick={() => pz.zoomBy(1.4)}>+</button>
          <button type="button" className="pill-btn" onClick={() => fit()}>Fit</button>
          {path ? <button type="button" className="pill-btn on" onClick={onClearPath}>✕ Path</button>
            : selected && onPathTo && <button type="button" className="pill-btn" onClick={onPathTo}>Path to…</button>}
        </div>
      </LensHead>
      <div className={`graph-box${lit.on ? " focusing" : ""}`} ref={box} {...pz.handlers}>
        {error && <p className="error ex-pad">{error}</p>}
        {!data && !error && <div className="ex-pad"><div className="skel" /></div>}
        {data && data.nodes.length === 0 && <p className="muted ex-pad">No topics yet. People, places and projects appear here as entries mention them.</p>}
        {laid && size.w > 0 && (
          <svg className="graph" width={size.w} height={size.h} role="img" aria-label="The constellation of topics. The list below has the same links.">
            <g className={flying ? "fly" : ""} style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` } as CSSProperties}>
              {laid.links.map((l, i) => {
                const s = byId.get(l.a)!, t = byId.get(l.b)!;
                const key = pair(l.a, l.b);
                const on = lit.edges.has(key);
                const isPath = !!path?.paths.length && on;
                const cls = `edge ${l.via}${on ? " near" : ""}${isPath ? " path" : ""}${s.fresh || t.fresh ? " fresh" : ""}`;
                const showLabel = l.via === "relation" && (on || (fewEdges && !lit.on));
                return (
                  <g key={`${l.via}:${key}`}>
                    <line className={cls} x1={s.x} y1={s.y} x2={t.x} y2={t.y} style={l.via === "together" ? { strokeWidth: 1 + Math.log2(l.count ?? 1) } : undefined} />
                    {showLabel && <text className={`elabel${on ? " near" : ""}`} x={(s.x + t.x) / 2} y={(s.y + t.y) / 2 - 4} textAnchor="middle">{l.label ?? l.kind}</text>}
                  </g>
                );
              })}
              {laid.nodes.map((n) => {
                const r = radius(n);
                const on = lit.nodes.has(n.slug);
                const label = !manyNodes || on || topSlugs.has(n.slug) || view.k > 1.4;
                return (
                  <g key={n.slug} data-slug={n.slug} className={`node${on ? " near" : ""}${n.slug === selected ? " sel" : ""}${n.fresh ? " fresh" : ""}`}
                    transform={`translate(${n.x},${n.y})`} style={{ "--c": typeColor(n.type) } as CSSProperties}
                    role="button" tabIndex={0} aria-label={`${n.title}, ${TYPE_NAMES[n.type] ?? n.type}`}
                    onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(n.slug); } }}>
                    <circle className="aura" r={r + 7} />
                    <circle className="body" r={r} />
                    {label && <text y={r + 14} textAnchor="middle">{n.title}</text>}
                  </g>
                );
              })}
            </g>
          </svg>
        )}
        {data && data.nodes.length > 0 && (
          <div className="legend" aria-hidden="true">
            {types.map((t) => <span key={t} style={{ "--c": typeColor(t) } as CSSProperties}><i />{TYPE_NAMES[t] ?? t}</span>)}
            <span><b />relation</span>
            <span><em />together</span>
          </div>
        )}
      </div>
      {data && data.hidden_private > 0 && (
        <div className="banner lock">◌ Private entries aren't counted (locked), so some "together" lines are missing. <button type="button" className="linkbtn" onClick={onUnlock}>Unlock</button></div>
      )}
      {data && data.omitted > 0 && <p className="fine">Showing the {data.nodes.length} best-connected topics; {data.omitted} more are in search (Ctrl K).</p>}
      {data && data.nodes.length > 0 && <GraphList data={data} onSelect={onSelect} />}
    </div>
  );
}

/** The same graph as an outline, for screen readers and keyboards: topic → its links. */
function GraphList({ data, onSelect }: { data: GraphResponse; onSelect(slug: string): void }) {
  const title = new Map(data.nodes.map((n) => [n.slug, n.title]));
  return (
    <details className="rv-data">
      <summary>Show the graph as a list</summary>
      <ul className="graph-list">
        {data.nodes.map((n) => {
          const links = data.edges.filter((e) => e.a === n.slug || e.b === n.slug);
          return (
            <li key={n.slug}>
              <button type="button" className="linkbtn" onClick={() => onSelect(n.slug)}>{n.title}</button> <span className="fine">{TYPE_NAMES[n.type] ?? n.type}</span>
              {links.length > 0 && <span className="muted"> — {links.map((e) => {
                const other = e.a === n.slug ? e.b : e.a;
                return `${title.get(other)} (${e.via === "together" ? `together ×${e.count}` : e.label ?? e.kind})`;
              }).join(", ")}</span>}
            </li>
          );
        })}
      </ul>
    </details>
  );
}
