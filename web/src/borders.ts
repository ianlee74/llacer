// Boundary lines for the places map: countries, US states and US counties, with their names.
// The shapes ship with the app (world-atlas and us-atlas, from Natural Earth and the US Census)
// and load lazily as the map zooms in, so nothing is fetched from anywhere else. Only outlines
// are drawn (borders and coasts), never rivers, lakes or other features.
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
export interface Label { name: string; x: number; y: number; x0: number; y0: number; x1: number; y1: number; ring: Float64Array }
export interface Layer { lines: Line[]; labels: Label[] }
/** Countries keep the United States' outline apart: once states show, the Census outline replaces it. */
interface Countries extends Layer { us: Line[] }
/** States: the lines between them, and their outer edge (the US coast and land borders). */
interface States extends Layer { outline: Line[] }

/** Which levels show at a zoom (log2 of the map's scale), and which country data fits it. */
export const SHOW = { state: 3, county: 6, stateNames: 4, countyNames: 7.5, fineCountries: 4 };

const world = (lon: number, lat: number): [number, number] => {
  const r = Math.max(-85.05, Math.min(85.05, lat)) * Math.PI / 180;
  return [((lon + 180) / 360) * 256, ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 256];
};

/**
 * A line in world pixels, split where the data has an edge that isn't a real one: the date line
 * (where Russia, Fiji and Alaska's islands are cut in two) and the map's bottom (Antarctica).
 */
function toLines(coords: Position[]): Line[] {
  const out: Line[] = [];
  const fake = (a: Position, b: Position) =>
    (Math.abs(a[0]) > 179.9 && Math.abs(b[0]) > 179.9) || (a[1] < -84.9 && b[1] < -84.9);
  let run: Position[] = [];
  const flush = () => { if (run.length > 1) out.push(toLine(run)); run = []; };
  coords.forEach((c, i) => {
    if (i > 0 && fake(coords[i - 1], c)) flush();
    run.push(c);
  });
  flush();
  return out;
}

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
    // A ring cut at the date line (Russia's mainland reaches -180 too) is measured unwrapped,
    // east of 180, so its middle lands in the ring and not halfway round the world.
    const wraps = Math.max(...poly[0].map((c) => c[0])) - Math.min(...poly[0].map((c) => c[0])) > 180;
    const ring = poly[0].map(([lon, lat]) => world(wraps && lon < 0 ? lon + 360 : lon, lat));
    let a = 0, cx = 0, cy = 0, x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      const k = xj * yi - xi * yj;
      a += k; cx += (xi + xj) * k; cy += (yi + yj) * k;
      x0 = Math.min(x0, xi); x1 = Math.max(x1, xi); y0 = Math.min(y0, yi); y1 = Math.max(y1, yi);
    }
    if (Math.abs(a) > bestArea && a !== 0) {
      bestArea = Math.abs(a);
      const shift = wraps && cx / (3 * a) > 256 ? 256 : 0;
      best = { name, x: cx / (3 * a) - shift, y: cy / (3 * a), x0: x0 - shift, y0, x1: x1 - shift, y1, ring: Float64Array.from(ring.flatMap(([x, y]) => [x - shift, y])) };
    }
  }
  return best;
}

type Filter = (a: any, b: any) => boolean;
const linesOf = (topo: Topology, obj: GeometryCollection, keep: Filter) => mesh(topo, obj, keep).coordinates.flatMap(toLines);
const labelsOf = (topo: Topology, obj: GeometryCollection<{ name?: string }>) =>
  feature(topo, obj).features.map(toLabel).filter((l): l is Label => !!l);

const US = "840";
/** Countries: every outline, the United States' (coast and land borders) kept apart. */
function countries(topo: Topology): Countries {
  const obj = topo.objects.countries as GeometryCollection<{ name?: string }>;
  const isUS = (g: any) => String(g.id) === US;
  return {
    lines: linesOf(topo, obj, (a, b) => !isUS(a) && !isUS(b)),
    us: linesOf(topo, obj, (a, b) => isUS(a) || isUS(b)),
    labels: labelsOf(topo, obj),
  };
}
/** States: the lines between two states, and the outer edge, which is the country's outline. */
function states(topo: Topology): States {
  const obj = topo.objects.states as GeometryCollection<{ name?: string }>;
  return { lines: linesOf(topo, obj, (a, b) => a !== b), outline: linesOf(topo, obj, (a, b) => a === b), labels: labelsOf(topo, obj) };
}
/** Counties: only lines between two counties of one state (the rest is a state's line or the coast). */
function counties(topo: Topology): Layer {
  const obj = topo.objects.counties as GeometryCollection<{ name?: string }>;
  return { lines: linesOf(topo, obj, (a, b) => a !== b && String(a.id).slice(0, 2) === String(b.id).slice(0, 2)), labels: labelsOf(topo, obj) };
}

const get = (url: string) => fetch(url).then((r) => (r.ok ? r.json() as Promise<Topology> : Promise.reject(new Error(r.statusText))));
const sources = {
  countries110: () => get(countries110Url).then(countries),
  countries50: () => get(countries50Url).then(countries),
  states: () => get(statesUrl).then(states),
  counties: () => get(countiesUrl).then(counties),
};
export type Source = keyof typeof sources;

type Loaded<S extends Source> = Awaited<ReturnType<(typeof sources)[S]>>;
const loaded = new Map<Source, Layer>();
const loading = new Map<Source, Promise<Layer>>();

/** A layer if it's ready; otherwise starts loading it and calls `done` when it is. */
function layer<S extends Source>(src: S, done: () => void): Loaded<S> | undefined {
  const have = loaded.get(src) as Loaded<S> | undefined;
  if (have) return have;
  if (!loading.has(src)) {
    loading.set(src, sources[src]().then((l) => { loaded.set(src, l); return l; }));
  }
  loading.get(src)!.then(done, () => { /* offline: no borders */ });
  return undefined;
}

/** Whether a point (world pixels) is inside a label's area (its largest part). */
export function inside(l: Label, x: number, y: number): boolean {
  const r = l.ring;
  let hit = false;
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
    if ((r[i + 1] > y) !== (r[j + 1] > y) && x < ((r[j] - r[i]) * (y - r[i + 1])) / (r[j + 1] - r[i + 1]) + r[i]) hit = !hit;
  }
  return hit;
}

/** Country lines with the US outline from whichever data is drawn (the same object while unchanged). */
const outlines = new WeakMap<Line[], WeakMap<Line[], Line[]>>();
function withOutline(rest: Line[], us: Line[]): Line[] {
  let m = outlines.get(rest);
  if (!m) outlines.set(rest, (m = new WeakMap()));
  let all = m.get(us);
  if (!all) m.set(us, (all = [...rest, ...us]));
  return all;
}

/**
 * The layers a zoom shows, finest last. Countries use the coarse data until the fine data is in.
 * Once states show, the US outline is the Census one the states and counties are cut from, so
 * their lines meet the coast and the borders exactly.
 */
export function layersFor(z: number, done: () => void): { level: Level; layer: Layer }[] {
  const coarse = layer("countries110", done);
  const c = z >= SHOW.fineCountries ? layer("countries50", done) ?? coarse : coarse;
  const st = z >= SHOW.state ? layer("states", done) : undefined;
  const out: { level: Level; layer: Layer }[] = [];
  if (c) out.push({ level: "country", layer: { lines: withOutline(c.lines, st ? st.outline : c.us), labels: c.labels } });
  else if (st) out.push({ level: "country", layer: { lines: st.outline, labels: [] } });
  if (st) out.push({ level: "state", layer: st });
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
