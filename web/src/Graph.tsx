// The constellation: topics as stars colored by type. Solid lines are recorded relations
// (labeled by kind), dashed lines mean "together" (people in the same entries), heavier the
// more entries they share. Selecting a star dims everything not next to it; a path lights up
// the ways from one topic to another. Drag to pan, scroll or pinch to zoom.
import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type SimulationLinkDatum, type SimulationNodeDatum } from "d3-force";
import { api, type GraphEdge, type GraphNode, type GraphResponse, type PathResponse } from "./api.ts";
import { TYPE_NAMES } from "./Dialogs.tsx";

type Node = GraphNode & SimulationNodeDatum & { x: number; y: number };
type Link = SimulationLinkDatum<Node> & GraphEdge;
interface View { x: number; y: number; k: number }

const TYPED = new Set(["people", "places", "orgs", "projects", "pets"]);
const typeColor = (t: string) => (TYPED.has(t) ? `var(--t-${t})` : "var(--t-other)");
const radius = (n: GraphNode) => Math.min(20, 6 + Math.sqrt(n.entries) * 2.2);
const pair = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/** Lays the graph out once (a fixed number of force ticks), so it doesn't wobble. */
function layout(g: GraphResponse): { nodes: Node[]; links: Link[] } {
  const nodes: Node[] = g.nodes.map((n, i) => ({ ...n, x: Math.cos(i) * 60 * Math.sqrt(i + 1), y: Math.sin(i) * 60 * Math.sqrt(i + 1) }));
  const links: Link[] = g.edges.map((e) => ({ ...e, source: e.a, target: e.b }));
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
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [view, setView] = useState<View>({ x: 0, y: 0, k: 1 });
  const [flying, setFlying] = useState(false);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ moved: number; start?: { view: View; dist: number; mid: { x: number; y: number } } }>({ moved: 0 });
  /** Topics the graph must include though they aren't among the best connected (what's selected). */
  const [focus, setFocus] = useState<string | undefined>(selected);

  useEffect(() => {
    let live = true;
    api.explore.graph(focus).then((d) => live && (setData(d), setError("")), (e) => live && setError(e.message));
    return () => { live = false; };
  }, [reloadKey, focus]);
  // A selection or path the graph left out: load it again with them in (and what they link to).
  useEffect(() => {
    if (!data) return;
    const has = new Set(data.nodes.map((n) => n.slug));
    const missing = [selected, ...(path?.paths.flatMap((p) => p.path.map((s) => s.slug)) ?? [])].filter((s): s is string => !!s && !has.has(s));
    if (missing.length) setFocus((f) => [...new Set([...(f?.split(",") ?? []), ...missing])].join(","));
  }, [data, selected, path]);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const laid = useMemo(() => (data ? layout(data) : null), [data]);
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
    const [x0, x1, y0, y1] = [Math.min(...xs) - 70, Math.max(...xs) + 70, Math.min(...ys) - 30, Math.max(...ys) + 44];
    const k = Math.max(0.3, Math.min(1.6, Math.min(size.w / (x1 - x0), size.h / (y1 - y0))));
    setFlying(true);
    setView({ k, x: size.w / 2 - ((x0 + x1) / 2) * k, y: size.h / 2 - ((y0 + y1) / 2) * k });
  }
  // A new graph or a new size: fit everything. A selection or path: fly to it.
  useEffect(() => { if (!selected && !path) fit(); }, [laid, size.w, size.h]);
  useEffect(() => {
    if (!laid || !size.w) return;
    if (path?.paths.length) fit(lit.nodes);
    else if (selected && byId.has(selected)) {
      const n = byId.get(selected)!;
      const k = Math.max(view.k, 0.9);
      setFlying(true);
      setView({ k, x: size.w / 2 - n.x * k, y: size.h / 2 - n.y * k });
    }
  }, [selected, path, laid, size.w, size.h]);

  // Panning and zooming: one pointer pans, two pinch, the wheel zooms where it points.
  const local = (e: { clientX: number; clientY: number }) => {
    const r = box.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const zoomAt = (p: { x: number; y: number }, factor: number, from = view) => {
    const k = Math.max(0.25, Math.min(4, from.k * factor));
    return { k, x: p.x - ((p.x - from.x) / from.k) * k, y: p.y - ((p.y - from.y) / from.k) * k };
  };
  function down(e: ReactPointerEvent) {
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, local(e));
    setFlying(false);
    gesture.current = { moved: 0, start: startOf() };
  }
  function startOf() {
    const ps = [...pointers.current.values()];
    const mid = ps.length > 1 ? { x: (ps[0].x + ps[1].x) / 2, y: (ps[0].y + ps[1].y) / 2 } : ps[0];
    return { view, dist: ps.length > 1 ? Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y) : 0, mid };
  }
  function move(e: ReactPointerEvent) {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, local(e));
    const s = gesture.current.start!;
    const ps = [...pointers.current.values()];
    if (ps.length > 1 && s.dist) {
      const mid = { x: (ps[0].x + ps[1].x) / 2, y: (ps[0].y + ps[1].y) / 2 };
      const z = zoomAt(s.mid, Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y) / s.dist, s.view);
      setView({ ...z, x: z.x + mid.x - s.mid.x, y: z.y + mid.y - s.mid.y });
      gesture.current.moved = 99;
    } else if (ps.length === 1) {
      const dx = ps[0].x - s.mid.x, dy = ps[0].y - s.mid.y;
      gesture.current.moved = Math.max(gesture.current.moved, Math.hypot(dx, dy));
      if (gesture.current.moved > 4) setView({ ...s.view, x: s.view.x + dx, y: s.view.y + dy });
    }
  }
  function up(e: ReactPointerEvent) {
    pointers.current.delete(e.pointerId);
    const wasTap = gesture.current.moved <= 4 && pointers.current.size === 0;
    if (pointers.current.size) gesture.current.start = startOf();
    if (wasTap) {
      const slug = (document.elementFromPoint(e.clientX, e.clientY) as Element | null)?.closest<SVGGElement>("[data-slug]")?.dataset.slug;
      if (slug) onSelect(slug);
    }
  }
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      setFlying(false);
      setView((v) => zoomAt(local(e), Math.exp(-e.deltaY * 0.0015), v));
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  });

  const types = useMemo(() => [...new Set(data?.nodes.map((n) => n.type))].sort((a, b) => (TYPED.has(b) ? 1 : 0) - (TYPED.has(a) ? 1 : 0)), [data]);
  const manyNodes = (laid?.nodes.length ?? 0) > 60;
  const topSlugs = useMemo(() => new Set([...(laid?.nodes ?? [])].sort((a, b) => b.degree * 2 + b.entries - (a.degree * 2 + a.entries)).slice(0, 30).map((n) => n.slug)), [laid]);
  const fewEdges = (laid?.links.length ?? 0) <= 30;

  return (
    <div className="graph-wrap">
      <div className={`graph-box${lit.on ? " focusing" : ""}`} ref={box} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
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
                const cls = `edge ${l.via}${on ? " near" : ""}${isPath ? " path" : ""}`;
                const showLabel = l.via === "relation" && (on || (fewEdges && !lit.on));
                return (
                  <g key={i}>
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
                  <g key={n.slug} data-slug={n.slug} className={`node${on ? " near" : ""}${n.slug === selected ? " sel" : ""}`}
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
        <div className="graph-tools" onPointerDown={(e) => e.stopPropagation()}>
          <button type="button" className="pill-btn" onClick={() => fit()}>Fit</button>
          <button type="button" className="pill-btn" aria-label="Zoom in" onClick={() => { setFlying(true); setView((v) => zoomAt({ x: size.w / 2, y: size.h / 2 }, 1.4, v)); }}>+</button>
          <button type="button" className="pill-btn" aria-label="Zoom out" onClick={() => { setFlying(true); setView((v) => zoomAt({ x: size.w / 2, y: size.h / 2 }, 1 / 1.4, v)); }}>−</button>
          {path ? <button type="button" className="pill-btn on" onClick={onClearPath}>✕ Path</button>
            : selected && onPathTo && <button type="button" className="pill-btn" onClick={onPathTo}>Path to…</button>}
        </div>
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
