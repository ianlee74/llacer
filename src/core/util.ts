import { randomBytes } from "node:crypto";
import { mkdir, readdir, rename, writeFile, rm } from "node:fs/promises";
import path from "node:path";

// --- ULID (time-sortable unique id) ---------------------------------------
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
let lastTime = -1;
let lastRandom: number[] = [];

export function ulid(now = Date.now()): string {
  let time = now;
  let rand: number[];
  if (time === lastTime) {
    // Monotonic within the same millisecond: increment the random part.
    rand = lastRandom.slice();
    for (let i = rand.length - 1; i >= 0; i--) {
      if (rand[i] < 31) { rand[i]++; break; }
      rand[i] = 0;
    }
  } else {
    const bytes = randomBytes(16);
    rand = Array.from({ length: 16 }, (_, i) => bytes[i] % 32);
  }
  lastTime = now;
  lastRandom = rand;
  let timePart = "";
  for (let i = 0; i < 10; i++) {
    timePart = CROCKFORD[time % 32] + timePart;
    time = Math.floor(time / 32);
  }
  return timePart + rand.map((n) => CROCKFORD[n]).join("");
}

// --- Strings ----------------------------------------------------------------
export function slugify(text: string, max = 60): string {
  const slug = text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug.slice(0, max).replace(/-+$/g, "") || "untitled";
}

/** Normalizes a free-text name for loose matching ("Mom's House" == "moms house"). */
export function normName(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
}

/** 0..1 similarity between two names after normalization. */
export function similarity(a: string, b: string): number {
  const x = normName(a).replace(/ /g, "");
  const y = normName(b).replace(/ /g, "");
  if (!x || !y) return 0;
  if (x === y) return 1;
  if (x.length >= 3 && y.length >= 3 && (x.includes(y) || y.includes(x))) return 0.85;
  return 1 - levenshtein(x, y) / Math.max(x.length, y.length);
}

export function uniq<T>(items: Iterable<T>): T[] {
  return [...new Set(items)];
}

// --- Files ------------------------------------------------------------------
/** Writes via temp file + rename so sync clients (OneDrive) never see a partial file. `mode`: who may read it, where the system has file modes. */
export async function atomicWrite(file: string, data: string | Uint8Array, mode?: number): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`);
  await writeFile(tmp, data, { mode });
  // Sync clients and antivirus briefly lock files they are reading (EPERM/EBUSY on
  // Windows), especially right after a file is created. Retry with backoff.
  for (let attempt = 1; ; attempt++) {
    try {
      await rename(tmp, file);
      return;
    } catch (err: any) {
      if ((err.code === "EPERM" || err.code === "EBUSY" || err.code === "EACCES") && attempt < 10) {
        await new Promise((r) => setTimeout(r, 50 * attempt));
        continue;
      }
      await rm(tmp, { force: true });
      throw err;
    }
  }
}

/**
 * The vault's guide and index files (docs/brain-vault-spec.md §8-9): AGENTS.md, CLAUDE.md and
 * _index.md (or an index page, _index-<part>.md), in any case. They describe a folder for people
 * and AI tools and are never records, so every scan of a record folder skips them.
 */
export function isGuideFile(name: string): boolean {
  return /^(agents|claude)\.md$|^_index(-[a-z0-9-]+)?\.md$/i.test(name);
}

/** Names that would collide with a guide or index file once ".md" is added. */
export function isReservedName(slug: string): boolean {
  return isGuideFile(`${slug}.md`);
}

/** Text squeezed onto one line (a record's `summary`): whitespace runs become one space, cut at `max`. */
export function oneLine(text: string, max = 160): string {
  const s = text.replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

/** A record's file slug, steered off the guide names: a topic called "Claude" is stored as claude-1.md. */
export function safeSlug(slug: string): string {
  return isReservedName(slug) ? `${slug}-1` : slug;
}

/** Recursively lists files under dir whose names match the predicate, skipping guide and index files. Missing dir → []. */
export async function walk(dir: string, match: (name: string) => boolean): Promise<string[]> {
  const out: string[] = [];
  let items;
  try {
    items = await readdir(dir, { withFileTypes: true });
  } catch (err: any) {
    if (err.code === "ENOENT") return out;
    throw err;
  }
  for (const item of items) {
    if (item.name.startsWith(".")) continue;
    const full = path.join(dir, item.name);
    if (item.isDirectory()) out.push(...(await walk(full, match)));
    else if (item.isFile() && !isGuideFile(item.name) && match(item.name)) out.push(full);
  }
  return out;
}

export function toPosix(p: string): string {
  return p.split(path.sep).join("/");
}

// --- Geo --------------------------------------------------------------------
export interface Coords { lat: number; lon: number }

export function distanceKm(a: Coords, b: Coords): number {
  const R = 6371;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// --- Paging -----------------------------------------------------------------
export interface Page<T> {
  items: T[];
  total: number;
  offset: number;
  truncated: boolean;
  next_offset?: number;
}

export function page<T>(all: T[], offset = 0, limit?: number): Page<T> {
  const items = limit ? all.slice(offset, offset + limit) : all.slice(offset);
  const truncated = offset + items.length < all.length;
  return { items, total: all.length, offset, truncated, next_offset: truncated ? offset + items.length : undefined };
}
