// Which version this copy of llacer is, whether a newer one is out, and (the installed Windows app)
// updating to it. Releases are on GitHub. They're asked for without an account first; if GitHub won't
// answer that (too many requests from this address, or a private fork), the GitHub CLI (`gh`) asks
// with its own sign-in, where there is one.
// The update check never sees or keeps a GitHub token (research may have one: core/git-hosts.ts).
//
// The installer isn't code-signed yet, so what's downloaded is checked against the SHA-256 GitHub
// lists for it before it runs.
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, open, rename, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { appDataDir, readAppConfig } from "../core/app-config.ts";
import type { AboutResponse } from "../shared/api.ts";

const REPO = "ianlee74/llacer";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const FIRST_CHECK_MS = 60_000;
const CHECK_EVERY_MS = 24 * 3_600_000;
const NO_ANSWER = "GitHub isn't showing llacer's releases right now. Try again in an hour, or sign in with the GitHub CLI (`gh auth login`), which llacer then asks through.";

/** Reads the releases' API: `latest` as JSON, and an asset's bytes. Tests pass a fake. */
export interface ReleaseSource {
  latest(signal: AbortSignal): Promise<any>;
  asset(id: number, signal: AbortSignal): AsyncIterable<Uint8Array>;
}

export interface UpdatesOptions {
  /** The installed app's version. Default: what git says about the checkout. */
  version?: string;
  build?: AboutResponse["build"];
  /** Whose installer counts as a release. Default: this system's. */
  platform?: NodeJS.Platform;
  /** Runs a downloaded, checked installer; llacer stops for it. Only where that works. */
  install?: (file: string) => Promise<void>;
  /** Where the installer is downloaded to (default: the app folder's `updates`). Emptied first. */
  dir?: string;
  source?: ReleaseSource;
  log?: (msg: string) => void;
}

interface Release { version: string; published?: string; url: string; mac: boolean; installer?: { id: number; name: string; size: number; sha256: string } }

const parts = (v: string) => /^v?(\d+)\.(\d+)\.(\d+)(?:-|$)/.exec(v)?.slice(1).map(Number);

/** Whether release `a` is newer than `b` ("0.1.9-3-g5178729", three commits after 0.1.9, counts as 0.1.9). */
export function isNewer(a: string, b: string): boolean {
  const x = parts(a), y = parts(b);
  if (!x || !y) return false;
  const i = x.findIndex((n, k) => n !== y[k]);
  return i >= 0 && x[i] > y[i];
}

/** What llacer needs of GitHub's answer. The installer counts only with its exact name and a checksum. */
export function parseRelease(raw: any): Release {
  const version = /^v(\d+\.\d+\.\d+)$/.exec(String(raw?.tag_name))?.[1];
  if (!version) throw new Error("GitHub's answer has no llacer version in it.");
  const name = `llacer-Setup-${version}.exe`;
  const a = (Array.isArray(raw.assets) ? raw.assets : []).find((x: any) => x?.name === name);
  const sha256 = /^sha256:([0-9a-f]{64})$/.exec(String(a?.digest))?.[1];
  return {
    version,
    published: typeof raw.published_at === "string" ? raw.published_at : undefined,
    url: `https://github.com/${REPO}/releases/tag/v${version}`,
    mac: (Array.isArray(raw.assets) ? raw.assets : []).some((x: any) => x?.name === `llacer-${version}-mac.dmg`),
    ...(sha256 && Number.isSafeInteger(a.id) && a.size > 0 ? { installer: { id: a.id, name, size: a.size, sha256 } } : {}),
  };
}

export class Updates {
  private opts: UpdatesOptions;
  private version: string | undefined;
  private latest: Release | undefined;
  private phase: AboutResponse["phase"] = "idle";
  private received = 0;
  private checkedAt: string | undefined;
  private error: string | undefined;
  private checking: Promise<void> | undefined;
  private timers: NodeJS.Timeout[] = [];
  private stopped = new AbortController();
  private source: ReleaseSource;

  constructor(opts: UpdatesOptions = {}) {
    this.opts = opts;
    this.source = opts.source ?? github();
    this.version = opts.version;
    if (!opts.version) {
      execFile("git", ["describe", "--tags", "--match", "v*", "--always"], { cwd: ROOT, windowsHide: true }, (err, out) => {
        if (!err && out.trim()) this.version = out.trim().replace(/^v(?=\d)/, "");
      });
    }
  }

  /** The newer version that's out, if one was found. */
  get available(): string | undefined {
    // The Mac app joins a release up to a day after the Windows one: until then there's nothing to get.
    if (this.opts.build === "app" && (this.opts.platform ?? process.platform) === "darwin" && !this.latest?.mac) return undefined;
    return this.latest && this.version && isNewer(this.latest.version, this.version) ? this.latest.version : undefined;
  }

  about(): Omit<AboutResponse, "editable"> {
    const { installer, mac: _mac, ...latest } = this.latest ?? ({} as Partial<Release>);
    return {
      version: this.version,
      build: this.opts.build ?? "source",
      ...(this.latest ? { latest: latest as AboutResponse["latest"] } : {}),
      newer: !!this.available,
      can_install: !!this.opts.install && !!installer,
      phase: this.phase,
      ...(this.phase === "downloading" && installer ? { progress: Math.min(1, this.received / installer.size) } : {}),
      checked_at: this.checkedAt,
      error: this.error,
      auto_check: readAppConfig().update_check !== false,
    };
  }

  /** Looks once a day, unless that's turned off. Problems are only logged and shown in About. */
  start(): void {
    const look = () => { if (readAppConfig().update_check !== false) void this.check(); };
    this.timers.push(setTimeout(look, FIRST_CHECK_MS), setInterval(look, CHECK_EVERY_MS));
    for (const t of this.timers) t.unref();
  }

  stop(): void {
    this.timers.forEach(clearInterval);
    this.stopped.abort();
  }

  /** Asks GitHub for the latest release. Never throws: about() has the error. */
  check(): Promise<void> {
    if (this.phase === "downloading" || this.phase === "installing") return Promise.resolve();
    return this.checking ??= (async () => {
      this.phase = "checking";
      this.error = undefined;
      try {
        this.latest = parseRelease(await this.source.latest(AbortSignal.any([this.stopped.signal, AbortSignal.timeout(20_000)])));
        this.checkedAt = new Date().toISOString();
      } catch (err: any) {
        this.fail("Couldn't check for updates", err);
      } finally {
        this.phase = "idle";
        this.checking = undefined;
      }
    })();
  }

  /** Starts downloading and installing the newer version (about() follows it), or says why it can't. */
  startInstall(): string | undefined {
    const installer = this.latest?.installer;
    if (!this.opts.install) return "This copy of llacer doesn't update itself.";
    if (this.phase !== "idle") return "llacer is already checking or updating.";
    if (!this.available || !installer) return "There's no newer version to install. Check for updates first.";
    this.phase = "downloading";
    this.received = 0;
    this.error = undefined;
    void (async () => {
      try {
        const file = await this.download(installer);
        this.phase = "installing";
        this.opts.log?.(`Updating to ${this.latest!.version}.`);
        await this.opts.install!(file);
      } catch (err: any) {
        this.fail("Couldn't update", err);
        this.phase = "idle";
      }
    })();
    return undefined;
  }

  private async download(want: NonNullable<Release["installer"]>): Promise<string> {
    const dir = this.opts.dir ?? path.join(appDataDir(), "updates");
    await rm(dir, { recursive: true, force: true }); // earlier downloads
    await mkdir(dir, { recursive: true });
    const part = path.join(dir, `${want.name}.part`), file = path.join(dir, want.name);
    const hash = createHash("sha256");
    const out = await open(part, "w");
    try {
      for await (const chunk of this.source.asset(want.id, this.stopped.signal)) {
        this.received += chunk.length;
        if (this.received > want.size) break;
        hash.update(chunk);
        await out.writeFile(chunk);
      }
    } finally {
      await out.close();
    }
    if (this.received !== want.size || hash.digest("hex") !== want.sha256) {
      await rm(part, { force: true });
      throw new Error("the download doesn't match GitHub's checksum, so it wasn't run. Try again.");
    }
    await rename(part, file);
    return file;
  }

  private fail(what: string, err: Error): void {
    if (this.stopped.signal.aborted) return;
    this.error = `${what}: ${err.message}`;
    this.opts.log?.(this.error);
  }
}

/** GitHub's API: without an account, else through the GitHub CLI's sign-in. */
function github(): ReleaseSource {
  const get = async (route: string, accept: string, signal: AbortSignal): Promise<Response | null> => {
    let res: Response;
    try {
      res = await fetch(`https://api.github.com/repos/${REPO}/${route}`, { headers: { Accept: accept, "User-Agent": "llacer" }, signal });
    } catch (err: any) {
      throw new Error(err.name === "TimeoutError" ? "GitHub took too long to answer." : "can't reach GitHub.");
    }
    if (res.ok) return res;
    await res.body?.cancel();
    if ([401, 403, 404, 429].includes(res.status)) return null; // private, or too many anonymous requests
    throw new Error(`GitHub answered ${res.status}.`);
  };
  async function* gh(route: string, accept: string, signal: AbortSignal): AsyncIterable<Uint8Array> {
    const proc = spawn("gh", ["api", "--hostname", "github.com", "-H", `Accept: ${accept}`, `repos/${REPO}/${route}`],
      { windowsHide: true, stdio: ["ignore", "pipe", "pipe"], signal, env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1" } });
    let problem = "";
    proc.stderr.on("data", (d) => { problem = (problem + d).slice(-500); });
    const ended = new Promise<Error | null>((resolve) => {
      proc.once("error", (err: any) => resolve(new Error(err.code === "ENOENT" ? NO_ANSWER : err.name === "AbortError" ? "GitHub took too long to answer." : err.message)));
      proc.once("close", (code) => resolve(code === 0 ? null : new Error(/auth login|HTTP 40[134]/.test(problem) ? NO_ANSWER : problem.trim() || `gh failed (${code}).`)));
    });
    try {
      yield* proc.stdout;
    } catch {
      // `ended` says why.
    }
    const err = await ended;
    if (err) throw err;
  }
  return {
    async latest(signal) {
      const accept = "application/vnd.github+json";
      const res = await get("releases/latest", accept, signal);
      if (res) return res.json();
      const chunks: Uint8Array[] = [];
      for await (const c of gh("releases/latest", accept, signal)) chunks.push(c);
      return JSON.parse(Buffer.concat(chunks).toString("utf8"));
    },
    async *asset(id, signal) {
      const route = `releases/assets/${id}`, accept = "application/octet-stream";
      const res = await get(route, accept, signal);
      yield* res ? (res.body as unknown as AsyncIterable<Uint8Array>) : gh(route, accept, signal);
    },
  };
}
