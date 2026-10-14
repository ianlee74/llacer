import { readFile } from "node:fs/promises";
import path from "node:path";
import { atomicWrite } from "./util.ts";

// OpenStreetMap Nominatim. Usage policy: max 1 request/second, identifying
// User-Agent, cache results. Only place text or coordinates are sent.
const BASE = "https://nominatim.openstreetmap.org";
const USER_AGENT = "llacer-second-brain/0.1 (personal journaling tool)";
let lastCall = 0;

export interface GeoResult {
  display_name: string;
  lat: number;
  lon: number;
  address: { street?: string; city?: string; state?: string; postal?: string; country?: string };
  category?: string;
  type?: string;
}

async function throttle(): Promise<void> {
  const wait = lastCall + 1100 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastCall = Date.now();
}

function toResult(r: any): GeoResult {
  const a = r.address ?? {};
  const street = [a.house_number, a.road].filter(Boolean).join(" ") || undefined;
  return {
    display_name: r.display_name,
    lat: Number(r.lat),
    lon: Number(r.lon),
    address: {
      street,
      city: a.city ?? a.town ?? a.village ?? a.hamlet ?? a.municipality,
      state: a.state,
      postal: a.postcode,
      country: (a.country_code ?? "").toUpperCase() || a.country,
    },
    category: r.category ?? r.class,
    type: r.type,
  };
}

export class Geocoder {
  private cache: Record<string, any> | null = null;
  private readonly cacheFile: string;

  constructor(vaultRoot: string) {
    this.cacheFile = path.join(vaultRoot, ".llacer", "geocache.json");
  }

  private async load(): Promise<Record<string, any>> {
    if (this.cache) return this.cache;
    try {
      this.cache = JSON.parse(await readFile(this.cacheFile, "utf8"));
    } catch {
      this.cache = {};
    }
    return this.cache!;
  }

  private async get(key: string, url: string): Promise<any> {
    const cache = await this.load();
    if (key in cache) return cache[key];
    await throttle();
    const res = await fetch(url, { headers: { "User-Agent": USER_AGENT, "Accept-Language": "en" } });
    if (!res.ok) throw new Error(`Nominatim error ${res.status}`);
    const data = await res.json();
    cache[key] = data;
    await atomicWrite(this.cacheFile, JSON.stringify(cache));
    return data;
  }

  async search(query: string, limit = 5): Promise<GeoResult[]> {
    const q = query.trim();
    const url = `${BASE}/search?format=jsonv2&addressdetails=1&limit=${limit}&q=${encodeURIComponent(q)}`;
    const data = await this.get(`search:${q.toLowerCase()}:${limit}`, url);
    return (data as any[]).map(toResult);
  }

  /** City-level by default (zoom 10) so only coarse places are looked up. */
  async reverse(lat: number, lon: number, zoom = 10): Promise<GeoResult | null> {
    const la = lat.toFixed(3), lo = lon.toFixed(3); // ~100 m grid keeps the cache useful
    const url = `${BASE}/reverse?format=jsonv2&addressdetails=1&zoom=${zoom}&lat=${la}&lon=${lo}`;
    const data = await this.get(`reverse:${la},${lo}:${zoom}`, url);
    return data && !data.error ? toResult(data) : null;
  }
}
