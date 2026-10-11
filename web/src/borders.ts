// Boundary lines for the places map: countries, US states and US counties, with their names.
// The shapes ship with the app (world-atlas and us-atlas, from Natural Earth and the US Census)
// and load lazily as the map zooms in, so nothing is fetched from anywhere else. Only borders
// are drawn (a line shared by two areas), never coastlines or other features.
import { feature, mesh } from "topojson-client";
import type { Topology, GeometryCollection } from "topojson-specification";
import type { Feature, Geometry, Position } from "geojson";
// As URLs, not modules: same-origin files fetched when first needed (and kept out of the
// service worker's up-front cache, see vite.config.ts).
import countries110Url from "world-atlas/countries-110m.json?url";
import countries50Url from "world-atlas/countries-50m.json?url";
import statesUrl from "us-atlas/states-10m.json?url";
import countiesUrl from "us-atlas/counties-10m.json?url";

export type Level = "country" | "state" | "county";
/** A border line in world pixels (Web Mercator at zoom 0, 0–256 across), with its bounds. */
export interface Line { pts: Float64Array; x0: number; y0: number; x1: number; y1: number }
/** An area's name, at the middle of its largest part, and that part's bounds (world pixels). */
export interface Label { name: string; x: number; y: number; x0: number; y0: number; x1: number; y1: number }
export interface Layer { lines: Line[]; labels: Label[] }

/** Which levels show at a zoom (log2 of the map's scale), and which country data fits it. */
export const SHOW = { state: 3, county: 6, stateNames: 4, countyNames: 7.5, fineCountries: 4 };

const world = (lon: number, lat: number): [number, number] => {
  const r = Math.max(-85.05, Math.min(85.05, lat)) * Math.PI / 180;
  return [((lon + 180) / 360) * 256, ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 256];
};

function toLine(coords: Position[]): Line {
  const pts = new Float64Array(coords.length * 2);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  coords.forEach(([lon, lat], i) => {
    const [x, y] = world(lon, lat);
    pts[i * 2] = x; pts[i * 2 + 1] = y;
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  });
  return { pts, x0, y0, x1, y1 };
}

/** The label spot: the area-weighted middle of the largest polygon's outer ring. */
function toLabel(f: Feature<Geometry, { name?: string }>): Label | null {
  const name = f.properties?.name;
  const g = f.geometry;
  if (!name || !g) return null;
  const polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
  let best: Label | null = null, bestArea = 0;
  for (const poly of polys) {
    const ring = poly[0].map(([lon, lat]) => world(lon, lat));
    let a = 0, cx = 0, cy = 0, x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      const k = xj * yi - xi * yj;
      a += k; cx += (xi + xj) * k; cy += (yi + yj) * k;
      x0 = Math.min(x0, xi); x1 = Math.max(x1, xi); y0 = Math.min(y0, yi); y1 = Math.max(y1, yi);
    }
    if (Math.abs(a) > bestArea && a !== 0) {
      bestArea = Math.abs(a);
      best = { name, x: cx / (3 * a), y: cy / (3 * a), x0, y0, x1, y1 };
    }
  }
  return best;
}

function build(topo: Topology, key: string, shared: (a: any, b: any) => boolean): Layer {
  const obj = topo.objects[key] as GeometryCollection<{ name?: string }>;
  const lines = mesh(topo, obj, shared).coordinates.filter((c) => c.length > 1).map(toLine);
  const labels = feature(topo, obj).features.map(toLabel).filter((l): l is Label => !!l);
  return { lines, labels };
}

// Countries: any line between two different countries. States: likewise. Counties: only lines
// between two counties of one state (the state's own border is the state layer's line).
const get = (url: string) => fetch(url).then((r) => (r.ok ? r.json() as Promise<Topology> : Promise.reject(new Error(r.statusText))));
const sources = {
  countries110: () => get(countries110Url).then((t) => build(t, "countries", (a, b) => a !== b)),
  countries50: () => get(countries50Url).then((t) => build(t, "countries", (a, b) => a !== b)),
  states: () => get(statesUrl).then((t) => build(t, "states", (a, b) => a !== b)),
  counties: () => get(countiesUrl).then((t) => build(t, "counties", (a, b) => a !== b && String(a.id).slice(0, 2) === String(b.id).slice(0, 2))),
};
export type Source = keyof typeof sources;

const loaded = new Map<Source, Layer>();
const loading = new Map<Source, Promise<Layer>>();

/** A layer if it's ready; otherwise starts loading it and calls `done` when it is. */
export function layer(src: Source, done: () => void): Layer | undefined {
  const have = loaded.get(src);
  if (have) return have;
  if (!loading.has(src)) {
    loading.set(src, sources[src]().then((l) => { loaded.set(src, l); return l; }));
  }
  loading.get(src)!.then(done, () => { /* offline: no borders */ });
  return undefined;
}

/** The layers a zoom shows, finest last. Countries use the coarse data until the fine data is in. */
export function layersFor(z: number, done: () => void): { level: Level; layer: Layer }[] {
  const out: { level: Level; layer: Layer }[] = [];
  const coarse = layer("countries110", done);
  const countries = z >= SHOW.fineCountries ? layer("countries50", done) ?? coarse : coarse;
  if (countries) out.push({ level: "country", layer: countries });
  if (z >= SHOW.state) { const l = layer("states", done); if (l) out.push({ level: "state", layer: l }); }
  if (z >= SHOW.county) { const l = layer("counties", done); if (l) out.push({ level: "county", layer: l }); }
  return out;
}

/** An SVG path of the lines in view, in screen pixels, dropping points closer than half a pixel. */
export function pathIn(lines: Line[], v: { s: number; x: number; y: number }, W: number, H: number): string {
  const wx0 = -v.x / v.s, wy0 = -v.y / v.s, wx1 = (W - v.x) / v.s, wy1 = (H - v.y) / v.s;
  const parts: string[] = [];
  for (const l of lines) {
    if (l.x1 < wx0 || l.x0 > wx1 || l.y1 < wy0 || l.y0 > wy1) continue;
    const p = l.pts;
    let lx = p[0] * v.s + v.x, ly = p[1] * v.s + v.y;
    let d = `M${lx.toFixed(1)},${ly.toFixed(1)}`;
    for (let i = 2; i < p.length; i += 2) {
      const x = p[i] * v.s + v.x, y = p[i + 1] * v.s + v.y;
      if (i < p.length - 2 && Math.abs(x - lx) < 0.5 && Math.abs(y - ly) < 0.5) continue;
      d += `L${x.toFixed(1)},${y.toFixed(1)}`;
      lx = x; ly = y;
    }
    parts.push(d);
  }
  return parts.join("");
}
