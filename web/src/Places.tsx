// Places: place topics on a map, and the history of each role (which place was "home" when).
// The map needs nothing from elsewhere: without a tile server it draws the coordinates on a
// plain grid of latitude and longitude. Tiles from an external server are a privacy choice
// (each one tells that server this device's address and where it's looking), so they show only
// when `map_tiles` is set, and each device can still turn them off. The list has everything too.
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { api, type PlaceInfo, type PlacesResponse, type RoleHistory } from "./api.ts";
import { useWidth } from "./River.tsx";
import { inside, layersFor, pathIn, SHOW, type Level } from "./borders.ts";

const TILE = 256;
const TYPED = new Set(["people", "places", "orgs", "projects", "pets"]);
const typeColor = (t: string) => (TYPED.has(t) ? `var(--t-${t})` : "var(--t-other)");
const TILES_KEY = "llacer.mapTiles";

/** Web Mercator, in world pixels at zoom 0 (0–256 across). */
const project = (c: { lat: number; lon: number }) => {
  const lat = Math.max(-85.05, Math.min(85.05, c.lat)) * Math.PI / 180;
  return { x: ((c.lon + 180) / 360) * TILE, y: ((1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2) * TILE };
};
const unproject = (x: number, y: number) => ({
  lon: (x / TILE) * 360 - 180,
  lat: (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / TILE))) * 180) / Math.PI,
});

interface View { s: number; x: number; y: number }
type Box = [number, number, number, number];
/** Rough size of a border name's text, for fitting it inside its area (matches app.css). */
const LABEL_FONT: Record<Level, { w: number; h: number }> = {
  country: { w: 8.4, h: 12 }, state: { w: 7.2, h: 11 }, county: { w: 6, h: 10 },
};

export function Places({ reloadKey, selected, onSelect, onTimeline, onUnlock }: {
  reloadKey: string; selected?: string;
  onSelect(slug: string): void; onTimeline(slug: string): void; onUnlock(): void;
}) {
  const [data, setData] = useState<PlacesResponse | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    api.explore.places().then((d) => live && (setData(d), setError("")), (e) => live && setError(e.message));
    return () => { live = false; };
  }, [reloadKey]);

  if (error) return <p className="error ex-pad">{error}</p>;
  if (!data) return <div className="ex-pad"><div className="skel" /></div>;
  const mapped = data.places.filter((p) => p.coords);
  const homeNow = data.roles.find((r) => r.role.toLowerCase() === "home")?.now;
  return (
    <div className="places">
      <div className="rv-filters">
        <span className="fine mono">
          {data.places.length} place{data.places.length === 1 ? "" : "s"} · {mapped.length} with coordinates
        </span>
        {selected && data.places.some((p) => p.slug === selected) && (
          <button type="button" className="pill-btn" onClick={() => onTimeline(selected)}>Show on the timeline</button>
        )}
      </div>
      {data.hidden_private > 0 && (
        <div className="banner lock">◌ Private entries aren't counted (locked). <button type="button" className="linkbtn" onClick={onUnlock}>Unlock</button></div>
      )}
      {data.places.length === 0
        ? <p className="muted">No places yet. They appear as entries mention them, or as you add them (ask "remember the lodge on Pine Lake").</p>
        : <>
            {mapped.length > 0
              ? <PlaceMap places={mapped} tiles={data.tiles} selected={selected} homeNow={homeNow} onSelect={onSelect} />
              : <p className="muted">None of these places has coordinates yet, so there's no map. Ask llacer to look one up ("where is the Pine Lake lodge?").</p>}
            {data.roles.length > 0 && <RoleChart roles={data.roles} selected={selected} onSelect={onSelect} />}
            <PlaceList places={data.places} roles={data.roles} open={mapped.length === 0} onSelect={onSelect} onTimeline={onTimeline} />
          </>}
    </div>
  );
}

function PlaceMap({ places, tiles, selected, homeNow, onSelect }: {
  places: PlaceInfo[]; tiles: PlacesResponse["tiles"]; selected?: string; homeNow?: string; onSelect(slug: string): void;
}) {
  const [box, width] = useWidth<HTMLDivElement>();
  const W = Math.max(280, width), H = W < 560 ? 300 : 380;
  const [view, setView] = useState<View | null>(null);
  const [showTiles, setShowTiles] = useState(() => {
    try { return localStorage.getItem(TILES_KEY) !== "off"; } catch { return true; }
  });
  // Keyed on what's mapped, not the array: the app re-renders on every context poll, and a new
  // array each time would refit the map and throw away the user's pan and zoom.
  const placesKey = places.map((p) => `${p.slug}@${p.coords!.lat},${p.coords!.lon}:${p.entries}:${p.title}`).join("|");
  const pts = useMemo(() => places.map((p) => ({ p, ...project(p.coords!) })), [placesKey]);
  // Bumped when a border layer finishes loading, so the map redraws with it.
  const [bordersIn, setBordersIn] = useState(0);

  function fit(): View {
    const xs = pts.map((q) => q.x), ys = pts.map((q) => q.y);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    // One place (or places on one street): about a town's width around it.
    const s = Math.min(2 ** 13, Math.max(1, Math.min((W - 120) / Math.max(x1 - x0, 1e-6), (H - 100) / Math.max(y1 - y0, 1e-6))));
    return { s, x: W / 2 - ((x0 + x1) / 2) * s, y: H / 2 - ((y0 + y1) / 2) * s };
  }
  // Fitted on its own until the user pans or zooms; after that only when the places themselves
  // change (a load settling, the width changing or an entry count changing leave the view alone).
  const moved = useRef(false);
  const fitKey = places.map((p) => `${p.slug}@${p.coords!.lat},${p.coords!.lon}`).join("|");
  useEffect(() => { moved.current = false; }, [fitKey]);
  useEffect(() => { if (width && !moved.current) setView(fit()); }, [pts, width]);
  // A place picked elsewhere (the list, the record panel): bring it into view.
  useEffect(() => {
    if (!view || !selected) return;
    const q = pts.find((x) => x.p.slug === selected);
    if (!q) return;
    const sx = q.x * view.s + view.x, sy = q.y * view.s + view.y;
    if (sx < 30 || sx > W - 30 || sy < 30 || sy > H - 30) setView({ ...view, x: W / 2 - q.x * view.s, y: H / 2 - q.y * view.s });
  }, [selected]);

  const zoomAt = (px: number, py: number, f: number, from = view!) => {
    const s = Math.max(0.6, Math.min(2 ** 18, from.s * f));
    return { s, x: px - ((px - from.x) / from.s) * s, y: py - ((py - from.y) / from.s) * s };
  };
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (!view) return;
      e.preventDefault();
      moved.current = true;
      const r = el.getBoundingClientRect();
      setView((v) => v && zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * 0.002), v));
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  });
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const g = useRef<{ view: View; mid: { x: number; y: number }; dist: number; moved: number } | null>(null);
  const local = (e: { clientX: number; clientY: number }) => {
    const r = box.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const start = () => {
    const ps = [...pointers.current.values()];
    g.current = {
      view: view!, moved: g.current?.moved ?? 0,
      mid: ps.length > 1 ? { x: (ps[0].x + ps[1].x) / 2, y: (ps[0].y + ps[1].y) / 2 } : ps[0],
      dist: ps.length > 1 ? Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y) : 0,
    };
  };
  function down(e: ReactPointerEvent) {
    if (!view) return;
    pointers.current.set(e.pointerId, local(e));
    g.current = null;
    start();
  }
  function move(e: ReactPointerEvent) {
    if (!pointers.current.has(e.pointerId) || !g.current) return;
    pointers.current.set(e.pointerId, local(e));
    const s = g.current, ps = [...pointers.current.values()];
    if (ps.length > 1 && s.dist) {
      const mid = { x: (ps[0].x + ps[1].x) / 2, y: (ps[0].y + ps[1].y) / 2 };
      const z = zoomAt(s.mid.x, s.mid.y, Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y) / s.dist, s.view);
      moved.current = true;
      setView({ ...z, x: z.x + mid.x - s.mid.x, y: z.y + mid.y - s.mid.y });
      s.moved = 99;
    } else if (ps.length === 1) {
      const dx = ps[0].x - s.mid.x, dy = ps[0].y - s.mid.y;
      s.moved = Math.max(s.moved, Math.hypot(dx, dy));
      if (s.moved > 4) {
        if (!(e.currentTarget as Element).hasPointerCapture(e.pointerId)) (e.currentTarget as Element).setPointerCapture(e.pointerId);
        moved.current = true;
        setView({ ...s.view, x: s.view.x + dx, y: s.view.y + dy });
      }
    }
  }
  function up(e: ReactPointerEvent) {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size) start();
    else setTimeout(() => { g.current = null; }, 0);
  }
  const dragged = () => (g.current?.moved ?? 0) > 4;
  const toggleTiles = () => setShowTiles((on) => {
    try { localStorage.setItem(TILES_KEY, on ? "off" : "on"); } catch { /* private window */ }
    return !on;
  });

  const grid = useMemo(() => {
    if (!view) return { lons: [], lats: [] };
    const tl = unproject(-view.x / view.s, -view.y / view.s), br = unproject((W - view.x) / view.s, (H - view.y) / view.s);
    const perDeg = (view.s * TILE) / 360;
    const step = [0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 30, 60].find((d) => d * perDeg >= 90) ?? 60;
    const range = (a: number, b: number) => {
      const out: number[] = [];
      for (let v = Math.ceil(a / step) * step; v <= b && out.length < 80; v += step) out.push(Number(v.toFixed(4)));
      return out;
    };
    return { lons: range(tl.lon, br.lon), lats: range(br.lat, Math.min(85, tl.lat)), step };
  }, [view, W, H]);

  const tileLayer = useMemo(() => {
    if (!tiles || !showTiles || !view) return [];
    const z = Math.max(0, Math.min(tiles.max_zoom, Math.round(Math.log2(view.s))));
    const n = 2 ** z, size = (TILE * view.s) / n;
    const out: { key: string; src: string; left: number; top: number; size: number }[] = [];
    const tx0 = Math.floor(-view.x / size), tx1 = Math.floor((W - view.x) / size), ty0 = Math.max(0, Math.floor(-view.y / size)), ty1 = Math.min(n - 1, Math.floor((H - view.y) / size));
    for (let tx = tx0; tx <= tx1 && out.length < 64; tx++) {
      for (let ty = ty0; ty <= ty1 && out.length < 64; ty++) {
        const wx = ((tx % n) + n) % n;
        out.push({ key: `${z}/${tx}/${ty}`, src: tiles.url.replace("{z}", String(z)).replace("{x}", String(wx)).replace("{y}", String(ty)), left: view.x + tx * size, top: view.y + ty * size, size });
      }
    }
    return out;
  }, [tiles, showTiles, view, W, H]);

  const at = (q: { x: number; y: number }) => (view ? { x: q.x * view.s + view.x, y: q.y * view.s + view.y } : { x: 0, y: 0 });
  // Bigger pins underneath, home and the selection on top; each label only where it has room
  // (below its pin, else above), the selection's and home's first.
  const drawn = useMemo(() => {
    if (!view) return { pins: [], boxes: [] };
    const rank = (p: PlaceInfo) => (p.slug === selected ? 2 : p.slug === homeNow ? 1 : 0);
    const list = pts.map(({ p, ...q }) => ({ p, ...at(q), r: Math.min(14, 5 + Math.sqrt(p.entries) * 1.6), label: 0 as 0 | 1 | -1 }))
      .filter((d) => d.x > -40 && d.x < W + 40 && d.y > -40 && d.y < H + 40);
    const boxes: Box[] = [];
    const free = (b: Box) => !boxes.some((o) => b[0] < o[2] && o[0] < b[2] && b[1] < o[3] && o[1] < b[3]);
    for (const d of [...list].sort((a, b) => rank(b.p) - rank(a.p) || b.p.entries - a.p.entries)) {
      const w = d.p.title.length * 6.6;
      const below: Box = [d.x - w / 2, d.y + d.r + 3, d.x + w / 2, d.y + d.r + 17];
      const above: Box = [d.x - w / 2, d.y - d.r - 17, d.x + w / 2, d.y - d.r - 3];
      if (free(below)) { boxes.push(below); d.label = 1; }
      else if (free(above)) { boxes.push(above); d.label = -1; }
    }
    // The pins themselves too, so a border's name doesn't sit under one.
    for (const d of list) boxes.push([d.x - d.r, d.y - d.r, d.x + d.r, d.y + d.r]);
    return { pins: list.sort((a, b) => rank(a.p) - rank(b.p) || b.p.entries - a.p.entries), boxes };
  }, [pts, view, W, H, selected, homeNow]);

  // Borders: countries always, US states from zoom 3, counties from zoom 6. Names go where
  // they fit, behind the pins' labels: bigger areas first, and only an area wide enough on
  // screen to hold its name.
  const borders = useMemo(() => {
    if (!view) return { paths: [], labels: [] };
    const z = Math.log2(view.s);
    const layers = layersFor(z, () => setBordersIn((n) => n + 1));
    const paths = layers.map(({ level, layer }) => ({ level, d: pathIn(layer.lines, view, W, H) }));
    // Clear of the pins and their names, and of the zoom buttons (bottom left).
    const boxes: Box[] = [...drawn.boxes, [0, H - 48, 132, H]];
    const free = (b: Box) => !boxes.some((o) => b[0] < o[2] && o[0] < b[2] && b[1] < o[3] && o[1] < b[3]);
    // Each level's names over a range of zooms: past it, the area fills the map and its name
    // would only crowd the finer names out.
    const shown = { country: z >= 1 && z < SHOW.countyNames - 1, state: z >= SHOW.stateNames && z < SHOW.countyNames + 2, county: z >= SHOW.countyNames };
    const labels: { level: Level; name: string; x: number; y: number }[] = [];
    for (const { level, layer } of layers) {
      if (!shown[level]) continue;
      const font = LABEL_FONT[level];
      // At the area's middle; or, when that's off screen, the middle of the part that's on it
      // (if that spot is in the area: Canada's bounds reach well into the United States).
      const fits = layer.labels.flatMap((l) => {
        const x0 = Math.max(0, l.x0 * view.s + view.x), x1 = Math.min(W, l.x1 * view.s + view.x);
        const y0 = Math.max(0, l.y0 * view.s + view.y), y1 = Math.min(H, l.y1 * view.s + view.y);
        if (x1 <= x0 || y1 <= y0) return [];
        let x = l.x * view.s + view.x, y = l.y * view.s + view.y;
        if (x < 0 || x > W || y < 0 || y > H) {
          x = (x0 + x1) / 2; y = (y0 + y1) / 2;
          if (!inside(l, (x - view.x) / view.s, (y - view.y) / view.s)) return [];
        }
        return [{ name: l.name, x, y, sw: x1 - x0, sh: y1 - y0 }];
      }).sort((a, b) => b.sw * b.sh - a.sw * a.sh);
      for (const l of fits) {
        const tw = l.name.length * font.w + 8;
        if (l.sw < tw || l.sh < font.h * 2 || labels.length >= 80) continue;
        const b: Box = [l.x - tw / 2, l.y - font.h / 2, l.x + tw / 2, l.y + font.h / 2];
        if (b[0] < 2 || b[2] > W - 2 || b[1] < 2 || b[3] > H - 2 || !free(b)) continue;
        boxes.push(b);
        labels.push({ level, name: l.name, x: l.x, y: l.y });
      }
    }
    return { paths, labels };
  }, [view, W, H, drawn, bordersIn]);
  const fmt = (v: number) => `${Math.abs(v).toFixed(grid.step && grid.step < 0.01 ? 3 : grid.step && grid.step < 1 ? 2 : 0)}°`;

  return (
    <div className="map-wrap">
      <div className={`map-box${tileLayer.length ? " tiled" : ""}`} ref={box} style={{ height: H }} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
        {tileLayer.map((t) => (
          <img key={t.key} className="map-tile" src={t.src} alt="" draggable={false} referrerPolicy="no-referrer" loading="lazy" decoding="async"
            style={{ left: t.left, top: t.top, width: t.size + 0.5, height: t.size + 0.5 }} />
        ))}
        {view && (
          <svg width={W} height={H} role="group" aria-label={`Map of ${pts.length} place${pts.length === 1 ? "" : "s"}. Drag to move, scroll or pinch to zoom. The list below has the same places.`}>
            {!tileLayer.length && (
              <g className="map-grid" aria-hidden="true">
                {grid.lons.map((lon) => {
                  const x = project({ lat: 0, lon }).x * view.s + view.x;
                  return <g key={`o${lon}`}><line x1={x} x2={x} y1={0} y2={H} /><text x={x + 3} y={H - 6}>{fmt(lon)}{lon < 0 ? "W" : lon > 0 ? "E" : ""}</text></g>;
                })}
                {grid.lats.map((lat) => {
                  const y = project({ lat, lon: 0 }).y * view.s + view.y;
                  return <g key={`a${lat}`}><line x1={0} x2={W} y1={y} y2={y} /><text x={4} y={y - 3}>{fmt(lat)}{lat < 0 ? "S" : lat > 0 ? "N" : ""}</text></g>;
                })}
              </g>
            )}
            <g className="map-borders" aria-hidden="true">
              {borders.paths.map(({ level, d }) => d && <path key={level} className={level} d={d} />)}
              {borders.labels.map(({ level, name, x, y }) => (
                <text key={`${level}/${name}/${Math.round(x)}`} className={level} x={x} y={y} dy="0.35em" textAnchor="middle">{level === "county" ? name : name.toUpperCase()}</text>
              ))}
            </g>
            {drawn.pins.map(({ p, x, y, r, label }) => {
              const on = p.slug === selected;
              return (
                <g key={p.slug} className={`map-pin${on ? " sel" : ""}${p.slug === homeNow ? " home" : ""}`} transform={`translate(${x},${y})`}
                  role="button" tabIndex={0} aria-pressed={on}
                  aria-label={`${p.title}${p.address ? `, ${p.address}` : ""}, ${p.entries} entr${p.entries === 1 ? "y" : "ies"}${p.slug === homeNow ? ", home now" : ""}`}
                  onClick={() => !dragged() && onSelect(p.slug)}
                  onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(p.slug); } }}>
                  <circle className="aura" r={r + 6} />
                  <circle className="body" r={r} />
                  {p.slug === homeNow && <text className="badge" y={4} textAnchor="middle" aria-hidden="true">⌂</text>}
                  {label !== 0 && <text className="name" y={label > 0 ? r + 14 : -r - 6} textAnchor="middle">{p.title}</text>}
                </g>
              );
            })}
          </svg>
        )}
        <div className="graph-tools" onPointerDown={(e) => e.stopPropagation()}>
          <button type="button" className="pill-btn" onClick={() => { moved.current = false; setView(fit()); }}>Fit</button>
          <button type="button" className="pill-btn" aria-label="Zoom in" onClick={() => { moved.current = true; setView((v) => v && zoomAt(W / 2, H / 2, 1.6, v)); }}>+</button>
          <button type="button" className="pill-btn" aria-label="Zoom out" onClick={() => { moved.current = true; setView((v) => v && zoomAt(W / 2, H / 2, 1 / 1.6, v)); }}>−</button>
          {tiles && <button type="button" className={`pill-btn${showTiles ? " on" : ""}`} aria-pressed={showTiles} onClick={toggleTiles}>Map tiles</button>}
        </div>
        {tileLayer.length > 0 && <span className="map-attrib">{tiles!.attribution}</span>}
      </div>
      <p className="fine">
        {tiles
          ? showTiles
            ? <>Map images come from <span className="mono">{new URL(tiles.url.replace(/[{}]/g, "")).hostname}</span>, which sees this device's address and the area shown. Turn <b>Map tiles</b> off to draw a plain grid instead.</>
            : <>Map tiles are off on this device: nothing is fetched from elsewhere.</>
          : <>A plain grid of latitude and longitude: no map images are fetched from anywhere. A tile server can be set with <span className="mono">map_tiles</span> (see the configuration docs).</>}
      </p>
    </div>
  );
}

const DAY_MS = 86_400_000;
const tOf = (d: string) => {
  const [y, m = 1, day = 1] = d.slice(0, 10).split("-").map(Number);
  return Date.UTC(y, m - 1, day) / DAY_MS;
};
/** How long a boundary's date could be off: "2019" a year, "2024-03" a month. */
const fuzz = (d: string) => (d.length <= 4 ? 365 : d.length <= 7 ? 30 : 7);

const fitText = (t: string, chars: number) => (t.length <= chars ? t : `${t.slice(0, Math.max(1, Math.floor(chars) - 1))}…`);

/** Each role as a band through time, one segment per holder. A fuzzy boundary fades in or out. */
function RoleChart({ roles, selected, onSelect }: { roles: RoleHistory[]; selected?: string; onSelect(slug: string): void }) {
  const [box, width] = useWidth<HTMLDivElement>();
  const W = Math.max(280, width), LABEL = W < 560 ? 64 : 96, ROW = 34, M = 8;
  const now = Date.now() / DAY_MS;
  const dated = roles.flatMap((r) => r.spans.flatMap((s) => [s.from, s.to].filter(Boolean) as string[]));
  const a = dated.length ? Math.min(...dated.map(tOf)) - 120 : now - 3650;
  const b = Math.max(now, ...dated.map(tOf)) + 60;
  const x = (t: number) => LABEL + ((t - a) / (b - a)) * (W - LABEL - M);
  const H = roles.length * ROW + 26;
  const y0 = new Date(a * DAY_MS).getUTCFullYear(), y1 = new Date(b * DAY_MS).getUTCFullYear();
  const step = Math.max(1, Math.ceil((y1 - y0 + 1) / Math.floor((W - LABEL) / 52)));
  const years: number[] = [];
  for (let y = Math.ceil(y0 / step) * step; y <= y1; y += step) if (tOf(`${y}`) >= a) years.push(y);

  return (
    <section className="roles" aria-label="Role history">
      <h3 className="section-label">Role history</h3>
      <div ref={box} className="roles-plot">
        <svg width={W} height={H} role="img" aria-label="Who held each role when. The table below has the same dates.">
          <defs>
            {roles.flatMap((r, ri) => r.spans.map((s, si) => {
              const x0 = s.from ? x(tOf(s.from)) : x(a), x1 = s.to ? x(tOf(s.to) + 1) : x(now);
              const w = Math.max(1, x1 - x0);
              const fi = s.from_fuzzy && s.from ? Math.min(0.45, (fuzz(s.from) / (b - a)) * (W - LABEL) / w) : 0;
              const fo = s.to_fuzzy && s.to ? Math.min(0.45, (fuzz(s.to) / (b - a)) * (W - LABEL) / w) : 0;
              const c = { stopColor: typeColor(s.type) };
              return (
                <linearGradient key={`${ri}-${si}`} id={`rg-${ri}-${si}`}>
                  <stop offset="0" stopOpacity={fi || !s.from ? 0.15 : 1} style={c} />
                  <stop offset={fi || (!s.from ? 0.15 : 0)} stopOpacity={1} style={c} />
                  <stop offset={1 - fo} stopOpacity={1} style={c} />
                  <stop offset="1" stopOpacity={fo ? 0.15 : 1} style={c} />
                </linearGradient>
              );
            }))}
          </defs>
          <g className="tl-axis">
            {years.map((y) => <g key={y}><line x1={x(tOf(`${y}`))} x2={x(tOf(`${y}`))} y1={0} y2={H - 18} className="faint" /><text x={x(tOf(`${y}`)) + 3} y={H - 4}>{y}</text></g>)}
          </g>
          {roles.map((r, ri) => (
            <g key={r.role} transform={`translate(0, ${ri * ROW + 4})`}>
              <text className="role-name" x={0} y={ROW / 2 + 1}>{r.role}</text>
              {r.spans.map((s, si) => {
                const x0 = s.from ? x(tOf(s.from)) : x(a), x1 = s.to ? x(tOf(s.to) + 1) : x(now);
                const on = s.slug === selected;
                return (
                  <g key={si} className={`role-seg${on ? " sel" : ""}${si % 2 ? " alt" : ""}`}
                    role="button" tabIndex={0} aria-pressed={on}
                    aria-label={`${r.role}: ${s.title}, ${s.from ? `from ${s.from_fuzzy ? "about " : ""}${s.from}` : "since before records"}${s.to ? ` to ${s.to_fuzzy ? "about " : ""}${s.to}` : " to now"}`}
                    onClick={() => onSelect(s.slug)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(s.slug); } }}>
                    <rect x={x0} width={Math.max(3, x1 - x0 - 1)} y={4} height={ROW - 10} rx={5} fill={`url(#rg-${ri}-${si})`} />
                    {x1 - x0 > 40 && <text x={x0 + 6} y={ROW / 2 + 3}>{fitText(s.title, (x1 - x0 - 12) / 6.4)}</text>}
                  </g>
                );
              })}
            </g>
          ))}
          <line className="rv-now-line" x1={x(now)} x2={x(now)} y1={0} y2={H - 18} />
        </svg>
      </div>
      <details className="rv-data">
        <summary>Show role history as a table</summary>
        <div className="scroll-x">
          <table className="rv-table">
            <thead><tr><th>Role</th><th>Held by</th><th>From</th><th>To</th></tr></thead>
            <tbody>
              {roles.flatMap((r) => r.spans.map((s, i) => (
                <tr key={`${r.role}/${i}`}>
                  <td>{r.role}</td>
                  <td><button type="button" className="linkbtn" onClick={() => onSelect(s.slug)}>{s.title}</button>{r.now === s.slug ? " (now)" : ""}</td>
                  <td className="mono">{s.from ? `${s.from_fuzzy ? "~" : ""}${s.from}` : "—"}</td>
                  <td className="mono">{s.to ? `${s.to_fuzzy ? "~" : ""}${s.to}` : "now"}</td>
                </tr>
              )))}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}

/** Every place as a list: the map's fallback, and its screen-reader view. */
function PlaceList({ places, roles, open, onSelect, onTimeline }: {
  places: PlaceInfo[]; roles: RoleHistory[]; open: boolean; onSelect(slug: string): void; onTimeline(slug: string): void;
}) {
  const now = new Map(roles.filter((r) => r.now).map((r) => [r.now!, r.role]));
  return (
    <details className="rv-data" open={open}>
      <summary>Show the places as a list</summary>
      <div className="scroll-x">
        <table className="rv-table place-table">
          <thead><tr><th>Place</th><th>Where</th><th>Entries</th><th>When</th><th>Coordinates</th><th><span className="sr-only">Timeline</span></th></tr></thead>
          <tbody>
            {places.map((p) => (
              <tr key={p.slug}>
                <td><button type="button" className="linkbtn" onClick={() => onSelect(p.slug)}>{p.title}</button>{now.has(p.slug) ? <span className="fine"> · {now.get(p.slug)} now</span> : null}</td>
                <td>{p.address ?? ""}</td>
                <td>{p.entries}</td>
                <td className="mono">{p.first ? (p.first === p.last ? p.first : `${p.first} – ${p.last}`) : ""}</td>
                <td className="mono">{p.coords ? `${p.coords.lat.toFixed(3)}, ${p.coords.lon.toFixed(3)}` : "none"}</td>
                <td>{p.entries > 0 && <button type="button" className="linkbtn" onClick={() => onTimeline(p.slug)}>Timeline</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
