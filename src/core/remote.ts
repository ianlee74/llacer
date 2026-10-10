// A brain that another computer's llacer serves, seen from this one. Reads use a local, read-only
// copy of its vault folder (a "mirror", in the cache folder), kept current over the link (link.ts):
// the server is asked for its file list, and waits up to half a minute to answer until something
// changes, so a change there shows up here within seconds. Everything combined views do (search,
// merged topics, the graph, the timeline) works on the copy as on any vault, and keeps working,
// as of the last sync, while the other computer is off.
//
// Changes never touch the copy: they go to the server (`forward`), which makes them in its own
// vault, and the copy is synced right after so the change reads back at once. Unlocking unlocks
// both the copy (the passphrase never leaves this computer for that) and the server (over the
// link) so it can change private data too.
//
// Several processes on this computer (`brain serve`, Claude's MCP servers) share one copy: a lock
// file lets one sync at a time, and a state file records what the copy holds.
import { existsSync } from "node:fs";
import { mkdir, open, readFile, rename, rm, stat, unlink, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { LinkClient, LinkError } from "./link.ts";

export interface MirrorStatus {
  /** connecting: never synced yet; syncing: fetching files; connected: current; offline: unreachable (the copy is as of `synced_at`); refused: the server said no. */
  state: "connecting" | "syncing" | "connected" | "offline" | "refused";
  /** When the copy last matched the server (ISO). */
  synced_at?: string;
  error?: string;
  /** While syncing: files fetched so far, of how many. */
  progress?: { done: number; total: number };
}

/** One file in a manifest: [path (posix, relative), size, mtime ms]. */
export type ManifestFile = [string, number, number];

export interface Manifest {
  version: string;
  files?: ManifestFile[];
  /** Nothing changed since `since` (a long poll that timed out). */
  unchanged?: boolean;
}

interface MirrorState {
  /** Which server, link and brain the copy is of: a different one starts afresh. */
  source: string;
  version?: string;
  synced_at?: string;
  files: Record<string, [number, number]>;
}

/** A batch of files to fetch: at most this many bytes or files. */
const BATCH_BYTES = 4 * 1024 * 1024;
const BATCH_FILES = 400;
/** A lock file older than this was left by a process that died. */
const STALE_LOCK_MS = 2 * 60_000;
const BACKOFF_MS = [2_000, 5_000, 15_000, 30_000, 60_000];

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve) => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true });
});

/** A path the server sent, checked: relative, posix, inside the copy. */
function safeRel(dir: string, rel: string): string {
  if (typeof rel !== "string" || !rel || rel.includes("\\") || rel.includes("\0") || path.posix.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel)) {
    throw new Error(`Refused a file path from the server: ${JSON.stringify(rel)}.`);
  }
  const norm = path.posix.normalize(rel);
  if (norm.startsWith("../") || norm === ".." || norm !== rel) throw new Error(`Refused a file path from the server: ${JSON.stringify(rel)}.`);
  const full = path.resolve(dir, ...norm.split("/"));
  if (!full.startsWith(path.resolve(dir) + path.sep)) throw new Error(`Refused a file path from the server: ${JSON.stringify(rel)}.`);
  return full;
}

export class Mirror {
  readonly dir: string;
  readonly client: LinkClient;
  status: MirrorStatus = { state: "connecting" };
  /** Told which files changed after each sync that changed any. */
  onChange: ((paths: string[]) => Promise<void> | void) | null = null;
  private source: string;
  private version: string | undefined;
  private running: AbortController | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private log: (msg: string) => void;

  constructor(dir: string, client: LinkClient, opts: { log?: (msg: string) => void } = {}) {
    this.dir = path.resolve(dir);
    this.client = client;
    this.source = `${client.url}#${client.linkId}`;
    this.log = opts.log ?? ((msg) => console.error(msg));
  }

  private get statePath() { return `${this.dir}.state.json`; }
  private get lockPath() { return `${this.dir}.lock`; }

  /** The copy has a vault in it (it has synced at least once). */
  get hasCopy(): boolean {
    return existsSync(path.join(this.dir, ".brain", "config.json"));
  }

  /** Brings the copy up to date now; returns the files that changed. Throws when the server can't be reached. */
  syncNow(): Promise<string[]> {
    return this.serial(async () => {
      try {
        const m = await this.client.call<Manifest>("manifest", {}, { timeoutMs: 30_000 });
        return await this.apply(m);
      } catch (err) {
        this.failed(err);
        throw err;
      }
    });
  }

  /** Keeps the copy current until stop(): a long poll for changes, retried with backoff while the server is away. */
  start(): void {
    if (this.running) return;
    const ctl = (this.running = new AbortController());
    void (async () => {
      let tries = 0;
      while (!ctl.signal.aborted) {
        try {
          const m = await this.client.call<Manifest>("manifest", { since: this.version, wait: 25 }, { timeoutMs: 45_000, signal: ctl.signal });
          if (ctl.signal.aborted) break;
          await this.serial(() => this.apply(m));
          tries = 0;
        } catch (err) {
          if (ctl.signal.aborted) break;
          this.failed(err);
          await sleep(BACKOFF_MS[Math.min(tries++, BACKOFF_MS.length - 1)], ctl.signal);
        }
      }
    })();
  }

  stop(): void {
    this.running?.abort();
    this.running = null;
  }

  private failed(err: unknown): void {
    const offline = err instanceof LinkError && err.offline;
    const was = this.status.state;
    this.status = { ...this.status, state: offline ? "offline" : "refused", error: (err as Error).message, progress: undefined };
    if (was !== this.status.state) this.log(`llacer: ${this.client.url}: ${(err as Error).message}`);
  }

  private serial<T>(f: () => Promise<T>): Promise<T> {
    const next = this.chain.then(f, f);
    this.chain = next.catch(() => {});
    return next;
  }

  private async readState(): Promise<MirrorState> {
    try {
      const s = JSON.parse(await readFile(this.statePath, "utf8")) as MirrorState;
      if (s.source === this.source && s.files && typeof s.files === "object") return s;
    } catch {
      // None yet, or unreadable: start afresh.
    }
    return { source: this.source, files: {} };
  }

  private async writeState(s: MirrorState): Promise<void> {
    const tmp = `${this.statePath}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(s));
    await rename(tmp, this.statePath);
  }

  /** Makes the copy match a manifest. Returns the files that changed. */
  private async apply(m: Manifest): Promise<string[]> {
    if (m.unchanged || !m.files) {
      this.status = { ...this.status, state: "connected", error: undefined, synced_at: new Date().toISOString() };
      return [];
    }
    const release = await this.lock();
    try {
      let state = await this.readState();
      if (state.source !== this.source || !Object.keys(state.files).length) {
        // A copy of something else (the brain was linked anew), or none: start from an empty folder.
        if (!Object.keys(state.files).length || state.source !== this.source) await rm(this.dir, { recursive: true, force: true });
        state = { source: this.source, files: {} };
      }
      await mkdir(this.dir, { recursive: true });
      const wanted = new Map(m.files.map(([p, size, mtime]) => [p, [size, mtime] as [number, number]]));
      const fetch = m.files.filter(([p, size, mtime]) => {
        const have = state.files[p];
        return !have || have[0] !== size || have[1] !== mtime || !existsSync(safeRel(this.dir, p));
      });
      const gone = Object.keys(state.files).filter((p) => !wanted.has(p));
      const changed: string[] = [];
      if (fetch.length) this.status = { ...this.status, state: "syncing", progress: { done: 0, total: fetch.length } };
      for (let i = 0; i < fetch.length;) {
        const batch: string[] = [];
        let bytes = 0;
        while (i < fetch.length && batch.length < BATCH_FILES && (bytes === 0 || bytes + fetch[i][1] <= BATCH_BYTES)) {
          batch.push(fetch[i][0]);
          bytes += fetch[i][1];
          i++;
        }
        const got = await this.client.call<{ files: [string, string, number, number][] }>("files", { paths: batch }, { timeoutMs: 120_000 });
        for (const [p, b64, size, mtime] of got.files) {
          const full = safeRel(this.dir, p);
          await mkdir(path.dirname(full), { recursive: true });
          const tmp = path.join(path.dirname(full), `.${path.basename(full)}.${process.pid}.sync`);
          await writeFile(tmp, Buffer.from(b64, "base64"));
          // Keep the server's time: "when was this last written" reads the same on the copy.
          await utimes(tmp, new Date(), new Date(mtime)).catch(() => {});
          await rename(tmp, full);
          state.files[p] = [size, mtime];
          changed.push(p);
        }
        // Gone on the server since its list: forget it.
        for (const p of batch) if (!got.files.some((f) => f[0] === p)) { delete state.files[p]; changed.push(p); }
        this.status = { ...this.status, progress: { done: Math.min(i, fetch.length), total: fetch.length } };
        await this.writeState(state); // a sync cut short resumes where it stopped
        await utimes(this.lockPath, new Date(), new Date()).catch(() => {});
      }
      for (const p of gone) {
        await unlink(safeRel(this.dir, p)).catch((err) => { if (err.code !== "ENOENT") throw err; });
        delete state.files[p];
        changed.push(p);
      }
      state.version = m.version;
      state.synced_at = new Date().toISOString();
      await this.writeState(state);
      this.version = m.version;
      this.status = { state: "connected", synced_at: state.synced_at };
      if (changed.length) await this.onChange?.(changed);
      return changed;
    } finally {
      await release();
    }
  }

  /** The copy's lock file, so one process at a time syncs it. Waits up to 30 s for another to finish. */
  private async lock(): Promise<() => Promise<void>> {
    await mkdir(path.dirname(this.lockPath), { recursive: true });
    const deadline = Date.now() + 30_000;
    for (;;) {
      try {
        const fh = await open(this.lockPath, "wx");
        await fh.writeFile(String(process.pid));
        await fh.close();
        return () => rm(this.lockPath, { force: true });
      } catch (err: any) {
        if (err.code !== "EEXIST") throw err;
        const age = await stat(this.lockPath).then((s) => Date.now() - s.mtimeMs, () => 0);
        if (age > STALE_LOCK_MS) { await rm(this.lockPath, { force: true }); continue; }
        if (Date.now() > deadline) throw new Error(`Another llacer process has been syncing ${this.dir} for a while; try again shortly.`);
        await sleep(150);
      }
    }
  }
}
