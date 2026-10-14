import { execFile, execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { appendFile, mkdir, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import YAML from "yaml";
import exifr from "exifr";
import { atomicWrite, distanceKm, toPosix, ulid, type Coords } from "./util.ts";
import { localIso } from "./time.ts";
import { scanContacts } from "./contacts.ts";
import { cacheDir } from "./app-config.ts";
import type { LocalVault } from "./vault.ts";

const run = promisify(execFile);
const LIST_FILES = fileURLToPath(new URL("./ps/list-files.ps1", import.meta.url));

export const LOCAL_SOURCES = ["git", "photos", "files", "contacts"] as const;
export type LocalSource = (typeof LOCAL_SOURCES)[number];

export interface Cursor {
  forward?: string; // everything up to here (going forward) has been reviewed
  backfill?: string; // backfill has reached back to here (it walks newest → oldest, with no lower limit)
  backfill_done?: boolean; // gmail/calendar: nothing older is left to review
  updated?: string;
}

export interface LedgerItem {
  ref: string;
  outcome: "recorded" | "skipped" | "deferred";
  entry_id?: string;
  note?: string;
}

export const DEFAULT_RULES = `# What is worth remembering

llacer's research skill reads this before every run. Edit freely. Rejected
drafts add examples to the "Learned from rejections" section.

## Always capture
- Trips, travel bookings, flights, hotels, events attended
- Meetings with people (who, what about) — summarized, not transcribed
- Milestones: new job/role, launches, moves, purchases of note, health/vet visits
- Decisions and their reasons
- Projects started/finished; first and last commits to a repo; big pushes
- Time with family and friends; pet health and training milestones; hobby activity

## Skip
- Newsletters, marketing, notifications, receipts (unless a notable purchase)
- Routine automated emails, calendar holds, recurring standups (unless something happened)
- Individual commits — summarize per repo per day instead

## Work (employer) — high-level only
- Record WHAT was worked on and WITH WHOM ("worked on billing API with X").
- Never record code, numbers, customer names, credentials or confidential details.

## Sensitive — save as encrypted private drafts
- The user's own health and finances (milestones only; never account numbers or balances)
- Health, legal, safety or relationship matters about other people (ask at review)

## Learned from rejections
`;

/** Your own git identity, so research only picks up your commits. */
function gitIdentity(): string[] {
  const out: string[] = [];
  for (const key of ["user.name", "user.email"]) {
    try {
      const v = execFileSync("git", ["config", "--global", key], { encoding: "utf8", windowsHide: true }).trim();
      if (v) out.push(v);
    } catch {}
  }
  return out;
}

/** First-run defaults. Personal settings live in the vault's .llacer/research/sources.yaml. */
function defaultSources() {
  const home = os.homedir();
  // Windows can move Documents and Pictures into OneDrive (known-folder backup).
  const oneDrive = path.join(home, "OneDrive");
  const docs = existsSync(oneDrive) ? oneDrive : home;
  const downloads = path.join(home, "Downloads");
  // Common places for git checkouts; anything else goes in sources.yaml.
  const seen = new Set<string>();
  const codeRoots = ["code", "src", "projects", path.join("source", "repos")]
    .map((d) => path.join(home, d))
    .filter((p) => existsSync(p) && !seen.has(p.toLowerCase()) && seen.add(p.toLowerCase()));
  return {
    gmail: { enabled: true },
    calendar: { enabled: true },
    git: {
      enabled: true,
      roots: codeRoots,
      author_patterns: gitIdentity(),
      work_paths: [] as string[], // repos whose summaries must stay high-level (e.g. your employer's)
    },
    photos: {
      enabled: true,
      roots: [path.join(docs, "Pictures")],
      takeout_roots: [] as string[],
      cluster_km: 5,
    },
    files: {
      enabled: true,
      roots: [path.join(docs, "Documents")],
      extensions: [".pdf", ".docx", ".doc", ".xlsx", ".pptx", ".md", ".txt", ".odt", ".pages", ".key", ".numbers"],
      exclude: ["node_modules", ".git", "AppData", "My Games", "WindowsPowerShell"],
      work_paths: [] as string[],
    },
    contacts: {
      enabled: true,
      // vCard (.vcf) exports from contacts.google.com or Google Takeout: files or folders.
      paths: existsSync(downloads) ? [downloads] : ([] as string[]),
    },
  };
}

type SourcesConfig = ReturnType<typeof defaultSources>;

export class Research {
  private ledgers = new Map<string, Set<string>>();
  private vault: LocalVault;
  constructor(vault: LocalVault) {
    this.vault = vault;
  }

  get dir() { return this.vault.p(".llacer", "research"); }
  private file(...p: string[]) { return path.join(this.dir, ...p); }

  // --- Config & state -----------------------------------------------------
  async ensureFiles(): Promise<void> {
    await mkdir(this.file("ledger"), { recursive: true });
    await mkdir(this.file("runs"), { recursive: true });
    if (!existsSync(this.file("sources.yaml"))) {
      await atomicWrite(this.file("sources.yaml"), "# Research sources. Paths are local; nothing here is uploaded.\n" + YAML.stringify(defaultSources()));
    }
    if (!existsSync(this.file("rules.md"))) await atomicWrite(this.file("rules.md"), DEFAULT_RULES);
    if (!existsSync(this.file("cursors.json"))) await atomicWrite(this.file("cursors.json"), "{}\n");
  }

  async sources(): Promise<SourcesConfig> {
    await this.ensureFiles();
    const loaded = YAML.parse(await readFile(this.file("sources.yaml"), "utf8")) ?? {};
    delete loaded.backfill_days; // retired: backfill now walks back through everything, newest first
    const d = defaultSources();
    return { ...d, ...loaded, git: { ...d.git, ...loaded.git }, photos: { ...d.photos, ...loaded.photos }, files: { ...d.files, ...loaded.files }, contacts: { ...d.contacts, ...loaded.contacts } };
  }

  async rules(): Promise<string> {
    await this.ensureFiles();
    return readFile(this.file("rules.md"), "utf8");
  }

  async addRejectionExample(example: string): Promise<void> {
    const rules = await this.rules();
    await atomicWrite(this.file("rules.md"), `${rules.trimEnd()}\n- ${example.replace(/\s+/g, " ").trim()}\n`);
  }

  async cursors(): Promise<Record<string, Cursor>> {
    await this.ensureFiles();
    return JSON.parse(await readFile(this.file("cursors.json"), "utf8"));
  }

  async checkpoint(source: string, patch: Cursor): Promise<Cursor> {
    const all = await this.cursors();
    all[source] = { ...all[source], ...patch, updated: localIso() };
    await atomicWrite(this.file("cursors.json"), JSON.stringify(all, null, 2) + "\n");
    return all[source];
  }

  private async ledger(source: string): Promise<Set<string>> {
    let set = this.ledgers.get(source);
    if (set) return set;
    set = new Set();
    try {
      for (const line of (await readFile(this.file("ledger", `${source}.jsonl`), "utf8")).split("\n")) {
        if (line.trim()) set.add(JSON.parse(line).ref);
      }
    } catch (err: any) {
      if (err.code !== "ENOENT") throw err;
    }
    this.ledgers.set(source, set);
    return set;
  }

  async seen(source: string, refs: string[]): Promise<{ unseen: string[]; seen: string[] }> {
    const l = await this.ledger(source);
    return { unseen: refs.filter((r) => !l.has(r)), seen: refs.filter((r) => l.has(r)) };
  }

  async record(runId: string, source: string, items: LedgerItem[]): Promise<number> {
    await this.ensureFiles();
    const l = await this.ledger(source);
    const lines = items.map((i) => JSON.stringify({ ...i, reviewed_at: localIso(), run: runId })).join("\n");
    if (lines) await appendFile(this.file("ledger", `${source}.jsonl`), lines + "\n");
    for (const i of items) l.add(i.ref);
    return items.length;
  }

  // --- Runs & lock ------------------------------------------------------------
  async begin(opts: { force?: boolean; mode?: "interactive" | "unattended" } = {}) {
    await this.ensureFiles();
    const lockFile = this.file("lock.json");
    if (existsSync(lockFile) && !opts.force) {
      const lock = JSON.parse(await readFile(lockFile, "utf8"));
      const ageMin = (Date.now() - Date.parse(lock.started)) / 60000;
      if (ageMin < 180) {
        throw new Error(`Another research run (${lock.run_id}) started ${Math.round(ageMin)} min ago is still active. Pass force=true only if it crashed.`);
      }
    }
    const runId = `r${ulid()}`;
    const started = localIso();
    await atomicWrite(lockFile, JSON.stringify({ run_id: runId, started, pid: process.pid }));
    await atomicWrite(this.file("runs", `${runId}.json`), JSON.stringify({ run_id: runId, started, mode: opts.mode ?? "interactive" }, null, 2));

    const cfg = await this.sources();
    const cursors = await this.cursors();
    const windows: Record<string, any> = {};
    for (const s of ["gmail", "calendar", ...LOCAL_SOURCES]) {
      if (!(cfg as any)[s]?.enabled) continue;
      if (s === "contacts") {
        // An address book is a snapshot, not a timeline: every scan rereads the exports.
        windows[s] = { snapshot: true, paths: cfg.contacts.paths };
        continue;
      }
      let c = cursors[s];
      if (!c?.forward) c = await this.checkpoint(s, { forward: started, backfill: started });
      // Backfill always walks from the most recent to the oldest, with no lower limit.
      // Local sources: scan_local returns every unreviewed item older than the forward
      // window, newest first. Connector sources (gmail, calendar): the agent reviews the
      // next 30-day chunk back from the cursor and sets backfill_done once nothing older is left.
      let backfill: Record<string, any>;
      if ((LOCAL_SOURCES as readonly string[]).includes(s)) backfill = { to: c.forward, reached: c.backfill, done: false, newest_first: true };
      else if (c.backfill_done) backfill = { reached: c.backfill, done: true };
      else backfill = { from: localIso(new Date(Date.parse(c.backfill!) - 30 * 86400_000)), to: c.backfill, done: false, newest_first: true };
      windows[s] = { forward: { from: c.forward, to: started }, backfill, cursor: c };
    }
    return { run_id: runId, started, windows, rules: await this.rules(), sources: cfg };
  }

  async end(runId: string, summary: Record<string, any>) {
    const f = this.file("runs", `${runId}.json`);
    const prev = existsSync(f) ? JSON.parse(await readFile(f, "utf8")) : { run_id: runId };
    await atomicWrite(f, JSON.stringify({ ...prev, ...summary, ended: localIso() }, null, 2));
    const lockFile = this.file("lock.json");
    if (existsSync(lockFile)) {
      const lock = JSON.parse(await readFile(lockFile, "utf8"));
      if (lock.run_id === runId) await rm(lockFile, { force: true });
    }
    return { run_id: runId, ended: true };
  }

  /** Whether this vault's research has a run with this id (so its entries belong here). */
  hasRun(runId: string): boolean {
    return /^[\w.-]+$/.test(runId) && existsSync(this.file("runs", `${runId}.json`));
  }

  async status() {
    await this.ensureFiles();
    const cursors = await this.cursors();
    const counts: Record<string, number> = {};
    for (const f of await readdir(this.file("ledger"))) {
      if (f.endsWith(".jsonl")) counts[f.replace(".jsonl", "")] = (await this.ledger(f.replace(".jsonl", ""))).size;
    }
    const runs = (await readdir(this.file("runs"))).filter((f) => f.endsWith(".json")).sort().slice(-5);
    const recent = [];
    for (const r of runs) recent.push(JSON.parse(await readFile(this.file("runs", r), "utf8")));
    const lock = existsSync(this.file("lock.json")) ? JSON.parse(await readFile(this.file("lock.json"), "utf8")) : null;
    return {
      cursors,
      reviewed_items: counts,
      lock,
      recent_runs: recent.reverse(),
      pending_review: this.vault.listEntries({ review: "pending", limit: 100000 }).length,
    };
  }

  // --- Local scanners -----------------------------------------------------------
  /**
   * Scans one local source for a window and returns compact candidates that are
   * not yet in the ledger. Raw data stays here; only summaries go to the agent.
   */
  async scan(source: LocalSource, opts: { direction?: "forward" | "backfill"; budget?: number } = {}) {
    const cfg = await this.sources();
    if (source === "contacts") return this.scanContacts(cfg.contacts, opts.budget ?? 40);
    const cursors = await this.cursors();
    const c = cursors[source];
    if (!c?.forward) throw new Error(`Call research_begin first so "${source}" has cursors.`);
    const direction = opts.direction ?? "forward";
    const budget = opts.budget ?? 40;
    let from: Date, to: Date;
    if (direction === "forward") {
      from = new Date(c.forward);
      to = new Date();
    } else {
      // Everything older than the forward window that isn't in the ledger, newest first.
      // No lower limit: the ledger, not the cursor, decides what is left, so items that
      // show up later with old dates (an imported photo library) are still found.
      from = new Date(0);
      to = new Date(c.forward);
    }

    let candidates: Candidate[];
    let extra: Record<string, any> = {};
    if (source === "git") candidates = await scanGit(cfg.git, from, to);
    else if (source === "files") candidates = await scanFiles(cfg.files, from, to);
    else {
      const res = await scanPhotos(this.vault, cfg.photos, from, to);
      if (!res.ready) {
        return { source, direction, done: false, indexing: res.indexing, candidates: [], advice: "Photo metadata index is still being built. Call scan_local again (or run `llacer index-photos`). Do not checkpoint yet." };
      }
      candidates = res.candidates;
      extra = { indexing: res.indexing };
    }

    const { unseen } = await this.seen(source, candidates.map((x) => x.ref));
    const fresh = new Set(unseen);
    let list = candidates.filter((x) => fresh.has(x.ref)).sort((a, b) => a.date.localeCompare(b.date));
    if (direction === "backfill") list.reverse(); // newest first while walking backward
    const truncated = list.length > budget;
    list = list.slice(0, budget);

    const windowFrom = localIso(from), windowTo = localIso(to);
    let checkpoint: Cursor;
    if (direction === "forward") checkpoint = { forward: truncated ? list[list.length - 1].date.slice(0, 10) + "T00:00:00" + windowTo.slice(19) : windowTo };
    else {
      // For local sources the backfill cursor only reports how far back review has reached.
      const oldest = list.length ? list[list.length - 1].date.slice(0, 10) + "T00:00:00" + windowTo.slice(19) : c.backfill!;
      checkpoint = { backfill: c.backfill && c.backfill < oldest ? c.backfill : oldest };
    }

    return {
      source, direction, window: { from: direction === "backfill" ? null : windowFrom, to: windowTo },
      candidates: list, truncated, already_reviewed: candidates.length - fresh.size,
      // Backfill is done once this batch is recorded and nothing older is left.
      ...(direction === "backfill" ? { done: !truncated, remaining: Math.max(0, fresh.size - list.length) } : {}),
      checkpoint_after_recording: checkpoint, ...extra,
    };
  }

  /** Contacts not yet reviewed in their current form, most significant first. */
  private async scanContacts(cfg: SourcesConfig["contacts"], budget: number) {
    const { files, candidates } = await scanContacts(this.vault, cfg.paths ?? []);
    if (!files.length) {
      return {
        source: "contacts", candidates: [], files,
        advice: "No vCard export found. Export from contacts.google.com (Export → vCard) or Google Takeout (Contacts), then put the .vcf under a folder listed in contacts.paths in .llacer/research/sources.yaml.",
      };
    }
    const ledger = await this.ledger("contacts");
    const reviewedKeys = new Set([...ledger].map((r) => r.split("@")[0]));
    const fresh = candidates.filter((x) => !ledger.has(x.ref));
    fresh.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
    const list = fresh.slice(0, budget).map((x) => (reviewedKeys.has(x.contact_ref) ? { ...x, changed_since_review: true } : x));
    return {
      source: "contacts", files, candidates: list, truncated: fresh.length > budget,
      remaining: fresh.length - list.length, already_reviewed: candidates.length - fresh.length,
      checkpoint_after_recording: { forward: localIso() },
      note: "Contacts become contact records (import_contacts), not entries. Notes are shown with IDs masked; the full note goes to the encrypted private notes.",
    };
  }
}

export interface Candidate {
  ref: string;
  date: string;
  title: string;
  [key: string]: any;
}

// --- git ---------------------------------------------------------------------------
async function findRepos(root: string, depth = 3): Promise<string[]> {
  const out: string[] = [];
  const visit = async (dir: string, d: number) => {
    if (existsSync(path.join(dir, ".git"))) { out.push(dir); return; }
    if (d === 0) return;
    let items;
    try { items = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const i of items) {
      if (i.isDirectory() && !i.name.startsWith(".") && i.name !== "node_modules") await visit(path.join(dir, i.name), d - 1);
    }
  };
  await visit(root, depth);
  return out;
}

const isUnder = (p: string, roots: string[]) => roots.some((r) => path.resolve(p).toLowerCase().startsWith(path.resolve(r).toLowerCase()));

async function scanGit(cfg: SourcesConfig["git"], from: Date, to: Date): Promise<Candidate[]> {
  const repos = (await Promise.all(cfg.roots.map((r) => findRepos(r)))).flat();
  const out: Candidate[] = [];
  for (const repo of repos) {
    const args = ["-C", repo, "log", "--all", "--no-merges", `--since=${from.toISOString()}`, `--until=${to.toISOString()}`, "--date=iso-strict-local", "--pretty=format:%H%x09%ad%x09%s"];
    for (const a of cfg.author_patterns ?? []) args.push(`--author=${a}`);
    let stdout = "";
    try {
      ({ stdout } = await run("git", args, { maxBuffer: 32 * 1024 * 1024, windowsHide: true }));
    } catch {
      continue;
    }
    const byDay = new Map<string, { time: string; subject: string }[]>();
    for (const line of stdout.split("\n")) {
      const [, date, subject] = line.split("\t");
      if (!date) continue;
      const day = date.slice(0, 10);
      if (!byDay.has(day)) byDay.set(day, []);
      byDay.get(day)!.push({ time: date, subject });
    }
    const name = path.basename(repo);
    const work = isUnder(repo, cfg.work_paths ?? []);
    for (const [day, commits] of byDay) {
      commits.sort((a, b) => a.time.localeCompare(b.time));
      out.push({
        ref: `git:${toPosix(repo)}:${day}`,
        date: commits[0].time,
        title: `${commits.length} commit${commits.length > 1 ? "s" : ""} to ${name}`,
        repo: name,
        path: repo,
        work,
        first: commits[0].time,
        last: commits[commits.length - 1].time,
        commits: commits.length,
        subjects: commits.slice(0, 20).map((c) => c.subject),
        note: work ? "Work repo: summarize at a high level only (what area, with whom). No code, numbers or customer names." : undefined,
      });
    }
  }
  return out;
}

// --- file listing (PowerShell on Windows; plain walk elsewhere) ---------------------
interface ListedFile { path: string; size: number; mtime: string; ctime: string; cloud: boolean }

async function listFiles(roots: string[], exts: string[]): Promise<ListedFile[]> {
  const existing = roots.filter((r) => existsSync(r));
  if (!existing.length) return [];
  if (process.platform !== "win32") throw new Error("Local file scanning is implemented for Windows.");
  const { stdout } = await run(
    "powershell.exe",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", LIST_FILES, "-RootsJoined", existing.join("|"), "-ExtensionsJoined", exts.join("|")],
    { maxBuffer: 512 * 1024 * 1024, timeout: 10 * 60_000, windowsHide: true, encoding: "utf8" },
  );
  return stdout.split(/\r?\n/).filter(Boolean).map((line) => {
    const [p, s, m, c, cloud] = line.split("\t");
    return { path: p, size: Number(s), mtime: m, ctime: c, cloud: cloud === "1" };
  });
}

async function scanFiles(cfg: SourcesConfig["files"], from: Date, to: Date): Promise<Candidate[]> {
  const files = await listFiles(cfg.roots, cfg.extensions);
  const lo = localIso(from).slice(0, 19), hi = localIso(to).slice(0, 19);
  const excluded = (p: string) => (cfg.exclude ?? []).some((x) => p.split(path.sep).includes(x));
  const groups = new Map<string, ListedFile[]>();
  for (const f of files) {
    if (excluded(f.path)) continue;
    // A document's "event" is when it was created (or first modified, if earlier).
    const when = f.ctime < f.mtime ? f.ctime : f.mtime;
    if (when < lo || when > hi) continue;
    const key = `${path.dirname(f.path)}|${when.slice(0, 10)}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(f);
  }
  const out: Candidate[] = [];
  for (const [key, list] of groups) {
    const [folder, day] = key.split("|");
    out.push({
      ref: `files:${toPosix(folder)}:${day}`,
      date: day,
      title: `${list.length} document${list.length > 1 ? "s" : ""} in ${path.basename(folder)}`,
      folder,
      work: isUnder(folder, cfg.work_paths ?? []),
      files: list.slice(0, 25).map((f) => ({ name: path.basename(f.path), path: f.path, size: f.size, created: f.ctime, modified: f.mtime })),
      note: "Link to these paths in `sources`; never copy file contents into the vault.",
    });
  }
  return out;
}

// --- photos -----------------------------------------------------------------------------
const PHOTO_EXTS = [".jpg", ".jpeg", ".heic", ".heif", ".png", ".dng", ".tif", ".tiff", ".webp"];

interface PhotoMeta { s: number; m: string; t?: string; lat?: number; lon?: number; src: "exif" | "name" | "mtime" | "takeout"; cloud?: boolean; photo?: string; v?: number }

/** Bump to re-read every file (v2: GPS was being dropped by the EXIF pick list). */
const PHOTO_INDEX_VERSION = 2;

function photoCachePath(): string {
  return path.join(cacheDir(), "photo-cache.json");
}

/** Date from names like 20240512_143000.jpg, IMG_20240512_143000, 2024-05-12 14.30.00. */
export function dateFromName(name: string): string | undefined {
  const m = /((?:19|20)\d{2})[-_.]?(\d{2})[-_.]?(\d{2})(?:[ _T-]?(\d{2})[.:_-]?(\d{2})[.:_-]?(\d{2})?)?/.exec(name);
  if (!m) return undefined;
  const [, y, mo, d, h, mi, s] = m;
  if (+mo < 1 || +mo > 12 || +d < 1 || +d > 31) return undefined;
  if (h && +h > 23) return `${y}-${mo}-${d}T00:00:00`;
  return `${y}-${mo}-${d}T${h ?? "12"}:${mi ?? "00"}:${s ?? "00"}`;
}

function localStamp(d: Date): string {
  return localIso(d).slice(0, 19);
}

let photoIndexing = false;

/** Incrementally indexes photo metadata (EXIF / Takeout sidecars) into a local cache. */
export async function indexPhotos(cfg: SourcesConfig["photos"], maxNew = 3000, onProgress?: (done: number, total: number) => void) {
  if (photoIndexing) return { total: 0, indexed: 0, remaining: -1, busy: true };
  photoIndexing = true;
  try {
    const cacheFile = photoCachePath();
    let cache: Record<string, PhotoMeta> = {};
    try { cache = JSON.parse(await readFile(cacheFile, "utf8")); } catch {}
    const photos = await listFiles(cfg.roots, PHOTO_EXTS);
    const sidecars = (cfg.takeout_roots ?? []).length ? await listFiles(cfg.takeout_roots, [".json"]) : [];
    const all = [...photos.map((f) => ({ f, kind: "photo" as const })), ...sidecars.map((f) => ({ f, kind: "sidecar" as const }))];
    const live = new Set(all.map((x) => x.f.path));
    for (const k of Object.keys(cache)) if (!live.has(k)) delete cache[k];
    // Re-read a file that was online-only when indexed and is now on disk: its size and
    // mtime don't change when OneDrive downloads it, but its EXIF (date, GPS) is now readable.
    const todo = all.filter(({ f }) => { const c = cache[f.path]; return !c || c.v !== PHOTO_INDEX_VERSION || c.s !== f.size || c.m !== f.mtime || (!!c.cloud && !f.cloud); });
    let n = 0;
    for (const { f, kind } of todo.slice(0, maxNew)) {
      let meta: PhotoMeta = { s: f.size, m: f.mtime, src: "mtime", cloud: f.cloud, v: PHOTO_INDEX_VERSION };
      try {
        if (kind === "sidecar") {
          if (f.cloud) continue;
          const j = JSON.parse(await readFile(f.path, "utf8"));
          const ts = Number(j.photoTakenTime?.timestamp);
          if (!ts) { cache[f.path] = { ...meta, src: "takeout" }; continue; }
          meta = { ...meta, src: "takeout", t: localStamp(new Date(ts * 1000)), photo: f.path.replace(/(\.supplemental-metadata)?\.json$/i, "") };
          const g = j.geoData ?? j.geoDataExif;
          if (g && (g.latitude || g.longitude)) { meta.lat = g.latitude; meta.lon = g.longitude; }
        } else if (!f.cloud) {
          // Only local files are read; cloud-only files would be downloaded by OneDrive.
          // latitude/longitude are computed from the raw GPS tags, so those must be picked too.
          const pick = ["DateTimeOriginal", "CreateDate", "GPSLatitude", "GPSLatitudeRef", "GPSLongitude", "GPSLongitudeRef"];
          const exif = await exifr.parse(f.path, { pick, gps: true, reviveValues: true });
          const taken = exif?.DateTimeOriginal ?? exif?.CreateDate;
          if (taken instanceof Date && !isNaN(+taken)) meta = { ...meta, src: "exif", t: localStamp(taken) };
          if (typeof exif?.latitude === "number" && typeof exif?.longitude === "number") { meta.lat = exif.latitude; meta.lon = exif.longitude; }
        }
      } catch {
        // unreadable / no EXIF: fall through to name/mtime
      }
      if (!meta.t) {
        const byName = dateFromName(path.basename(f.path));
        meta = byName ? { ...meta, t: byName, src: "name" } : { ...meta, t: f.mtime, src: "mtime" };
      }
      cache[f.path] = meta;
      if (++n % 250 === 0) {
        onProgress?.(n, todo.length);
        await atomicWrite(cacheFile, JSON.stringify(cache));
      }
    }
    await atomicWrite(cacheFile, JSON.stringify(cache));
    return { total: all.length, indexed: n, remaining: Math.max(0, todo.length - n), cache };
  } finally {
    photoIndexing = false;
  }
}

async function scanPhotos(vault: LocalVault, cfg: SourcesConfig["photos"], from: Date, to: Date) {
  const res = await indexPhotos(cfg, 3000);
  if (res.busy) return { ready: false, indexing: { busy: true }, candidates: [] as Candidate[] };
  const indexing = { total: res.total, indexed_now: res.indexed, remaining: res.remaining };
  if (res.remaining > 0) return { ready: false, indexing, candidates: [] as Candidate[] };
  const lo = localStamp(from), hi = localStamp(to);
  const byDay = new Map<string, { path: string; t: string; c?: Coords; src: string }[]>();
  for (const [p, m] of Object.entries(res.cache!)) {
    if (!m.t || m.t < lo || m.t > hi) continue;
    if (m.src === "mtime") continue; // modification time says nothing about when a photo was taken
    const photoPath = m.photo ?? p;
    const day = m.t.slice(0, 10);
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day)!.push({ path: photoPath, t: m.t, c: m.lat !== undefined && m.lon !== undefined ? { lat: m.lat, lon: m.lon } : undefined, src: m.src });
  }
  const out: Candidate[] = [];
  const km = cfg.cluster_km ?? 5;
  for (const [day, list] of byDay) {
    list.sort((a, b) => a.t.localeCompare(b.t));
    const clusters: { c?: Coords; items: typeof list }[] = [];
    const noGps: typeof list = [];
    for (const p of list) {
      if (!p.c) { noGps.push(p); continue; }
      const hit = clusters.find((cl) => cl.c && distanceKm(cl.c, p.c!) <= km);
      if (hit) {
        hit.items.push(p);
        const n = hit.items.length;
        hit.c = { lat: hit.c!.lat + (p.c.lat - hit.c!.lat) / n, lon: hit.c!.lon + (p.c.lon - hit.c!.lon) / n };
      } else clusters.push({ c: { ...p.c }, items: [p] });
    }
    if (noGps.length) clusters.push({ items: noGps });
    for (const cl of clusters) {
      const folders = countBy(cl.items.map((i) => path.dirname(i.path)));
      const place = cl.c ? vault.nearestPlace(cl.c, 0.3) : undefined;
      const cell = cl.c ? `${cl.c.lat.toFixed(2)},${cl.c.lon.toFixed(2)}` : "nogps";
      out.push({
        ref: `photos:${day}:${cell}`,
        date: cl.items[0].t,
        title: `${cl.items.length} photo${cl.items.length > 1 ? "s" : ""}${place ? ` at ${place.title}` : cl.c ? ` near ${cell}` : ""}`,
        count: cl.items.length,
        first: cl.items[0].t,
        last: cl.items[cl.items.length - 1].t,
        coords: cl.c ? { lat: +cl.c.lat.toFixed(5), lon: +cl.c.lon.toFixed(5) } : undefined,
        known_place: place,
        folders: folders.slice(0, 3),
        samples: cl.items.slice(0, 3).map((i) => i.path),
        date_source: [...new Set(cl.items.map((i) => i.src))],
        note: "Link to the folder/sample paths in `sources`; never copy photos. Use reverse_geocode for the city when no known place matches.",
      });
    }
  }
  return { ready: true, indexing, candidates: out };
}

function countBy(items: string[]): { folder: string; count: number }[] {
  const m = new Map<string, number>();
  for (const i of items) m.set(i, (m.get(i) ?? 0) + 1);
  return [...m].map(([folder, count]) => ({ folder, count })).sort((a, b) => b.count - a.count);
}
