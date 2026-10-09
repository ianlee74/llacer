#!/usr/bin/env node
// Start llacer and keep it current: `brain serve` and the web app, redeployed as they change.
//   - the server restarts when anything under src/ changes, stopping cleanly first (it closes the
//     vault's index database; a hard kill mid-write is how indexes get damaged)
//   - the web app rebuilds into web/dist when anything under web/ changes (vite build --watch);
//     brain serve reads web/dist on each request, so a reload in the browser picks it up
//   - every minute it fetches the checkout's upstream branch and fast-forwards when it's behind
//     and has no local changes, so merged pull requests go live on their own (--no-pull to skip)
//   - after a change to package-lock.json, it reinstalls and restarts everything
//
//   node scripts/start.ts [--no-pull] [--no-open] [brain serve options: --port N, --vault P, ...]
//   npm start, or double-click "Start llacer.cmd"
//
// Ctrl+C or closing the window stops everything, the server cleanly.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, readdirSync, statSync, watch } from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defaultVaultPath } from "../src/core/vault.ts";
import { STOP_MESSAGE } from "../src/core/shutdown.ts";
import { appConfigPath } from "../src/core/app-config.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WEB = path.join(REPO, "web");
const WIN = process.platform === "win32";
const PULL_SECONDS = 60;
/** How long the server gets to stop on its own before it's killed. */
const GRACE_MS = 10_000;

const argv = process.argv.slice(2);
const noPull = argv.includes("--no-pull");
const noOpen = argv.includes("--no-open");
const serveArgs = argv.filter((a) => a !== "--no-pull" && a !== "--no-open");
const portAt = serveArgs.indexOf("--port");
const port = Number(portAt >= 0 ? serveArgs[portAt + 1] : process.env.PORT) || 4823;

const color = (code: number, s: string) => (process.stdout.isTTY ? `\x1b[${code}m${s}\x1b[0m` : s);
const say = (msg: string) => console.log(`${color(35, "[start]")} ${msg}`);

// ── dependencies ────────────────────────────────────────────────────────────

/** npm ci in `dir` when node_modules is missing or older than package-lock.json. */
function ensureDeps(dir: string): void {
  const lock = path.join(dir, "package-lock.json");
  const installed = path.join(dir, "node_modules", ".package-lock.json");
  if (existsSync(installed) && statSync(installed).mtimeMs >= statSync(lock).mtimeMs) return;
  say(`Installing dependencies in ${path.relative(REPO, dir) || "."}…`);
  const r = spawnSync("npm", ["ci", "--no-audit", "--no-fund"], { cwd: dir, stdio: "inherit", shell: WIN });
  if (r.status !== 0) throw new Error(`npm ci failed in ${dir}`);
}

// ── child processes ─────────────────────────────────────────────────────────

interface Child {
  name: string;
  tag: string;
  start: () => ChildProcess;
  /** Output lines not worth showing. */
  quiet?: RegExp;
  proc?: ChildProcess;
  /** Set when the child can be asked to stop over IPC (see src/core/shutdown.ts). */
  graceful?: boolean;
  startedAt?: number;
}

let stopping = false;
let opened = noOpen;

/** Prints a child's output line by line under its tag, and watches it for the sign-in link. */
function pipe(child: Child, stream: NodeJS.ReadableStream | null): void {
  let buf = "";
  stream?.setEncoding("utf8");
  stream?.on("data", (chunk: string) => {
    buf += chunk;
    const lines = buf.split(/\r?\n/);
    buf = lines.pop()!;
    for (const line of lines) {
      if (child.quiet?.test(line.replace(/\x1b\[[\d;]*m/g, ""))) continue;
      console.log(`${child.tag} ${line}`);
      const link = !opened && /llacer: (https?:\/\/\S+\/signin\?t=\S+)/.exec(line)?.[1];
      if (link) {
        opened = true;
        openBrowser(link);
      }
    }
  });
}

function run(child: Child): void {
  const p = child.start();
  child.proc = p;
  child.startedAt = Date.now();
  pipe(child, p.stdout);
  pipe(child, p.stderr);
  p.on("exit", (code, signal) => {
    if (child.proc !== p || stopping) return;
    child.proc = undefined;
    if (child === server && Date.now() - child.startedAt! < 10_000) {
      // Most likely a half-saved edit that doesn't compile: wait for the next one.
      say(`${child.name} exited (${signal ?? code}); restarting when something under src/ changes.`);
      return;
    }
    say(`${child.name} exited (${signal ?? code}); restarting in 5 seconds.`);
    setTimeout(() => !stopping && !child.proc && run(child), 5000);
  });
}

/**
 * Stops a child and everything it started (Claude Code turns, esbuild). One that listens over IPC
 * is asked first and given GRACE_MS to close the vault; killing is the fallback.
 */
function kill(child: Child): Promise<void> {
  const p = child.proc;
  child.proc = undefined;
  if (!p || p.exitCode !== null || p.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const force = () => {
      if (p.exitCode !== null || p.signalCode !== null) return;
      if (child.graceful) say(`${child.name} didn't stop within ${GRACE_MS / 1000} seconds; killing it.`);
      if (WIN) spawnSync("taskkill", ["/pid", String(p.pid), "/T", "/F"], { stdio: "ignore" });
      else p.kill("SIGTERM");
    };
    const timer = setTimeout(force, child.graceful && p.connected ? GRACE_MS : 0);
    p.once("exit", () => { clearTimeout(timer); resolve(); });
    if (child.graceful && p.connected) {
      try { p.send(STOP_MESSAGE); } catch { force(); }
    }
  });
}

const env = { ...process.env, FORCE_COLOR: process.stdout.isTTY ? "1" : "0" };

const server: Child = {
  name: "server",
  tag: color(36, "[server]"),
  graceful: true,
  start: () => spawn(process.execPath, ["src/cli/brain.ts", "serve", "--no-open", ...serveArgs],
    { cwd: REPO, env, stdio: ["ignore", "pipe", "pipe", "ipc"] }),
};

let restarting: Promise<void> | undefined;
let restartAgain = false;
/** Restarts the server after a change under src/: a clean stop, then a fresh start. */
async function restartServer(): Promise<void> {
  if (restarting) { restartAgain = true; return restarting; } // one more after this one, for edits made meanwhile
  restarting = (async () => {
    do {
      restartAgain = false;
      say("src/ changed; restarting the server.");
      await kill(server);
      if (!stopping) run(server);
    } while (restartAgain && !stopping);
  })();
  try { await restarting; } finally { restarting = undefined; }
}

const web: Child = {
  name: "web build",
  tag: color(33, "[web]   "),
  start: () => spawn(process.execPath, [path.join(WEB, "node_modules", "vite", "bin", "vite.js"), "build", "--watch"],
    { cwd: WEB, env, stdio: ["ignore", "pipe", "pipe"] }),
  // The per-file size table and the large-chunk advice, on every rebuild.
  quiet: /^\s*$|dist\/\S+\s+[\d.]+ kB|chunks are larger|dynamic import\(\)|codeSplitting|chunkSizeWarningLimit|vite-reporter|transforming|rendering chunks|computing gzip/,
};

function openBrowser(url: string): void {
  const [cmd, args] = WIN ? ["cmd", ["/c", "start", '""', url]] : [process.platform === "darwin" ? "open" : "xdg-open", [url]];
  spawn(cmd, args, { detached: true, stdio: "ignore", windowsHide: true, windowsVerbatimArguments: true })
    .on("error", () => say("Couldn't open a browser; open the link above yourself."))
    .unref();
}

// ── git ─────────────────────────────────────────────────────────────────────

const git = (...args: string[]) => {
  const r = spawnSync("git", args, { cwd: REPO, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
};

let pulling = false;

/** Fast-forwards to the upstream branch when it's ahead and the checkout has no local changes. */
async function pull(): Promise<void> {
  if (pulling || stopping) return;
  pulling = true;
  try {
    if (git("fetch", "--quiet") === null) return;
    const behind = Number(git("rev-list", "--count", "HEAD..@{u}") ?? 0);
    if (!behind) return;
    if (git("status", "--porcelain", "--untracked-files=no")) {
      say(`${behind} new commit${behind === 1 ? "" : "s"} upstream, but this checkout has local changes; not updating.`);
      return;
    }
    const before = git("rev-parse", "HEAD")!;
    if (git("merge", "--ff-only", "--quiet", "@{u}") === null) {
      say("Upstream has diverged from this checkout; not updating.");
      return;
    }
    say(`Updated to ${git("log", "-1", "--format=%h %s")} (${behind} commit${behind === 1 ? "" : "s"}).`);
    const changed = (git("diff", "--name-only", before, "HEAD") ?? "").split("\n");
    if (changed.some((f) => /(^|\/)package(-lock)?\.json$/.test(f))) {
      say("Dependencies changed; reinstalling and restarting.");
      await Promise.all([kill(server), kill(web)]);
      ensureDeps(REPO);
      ensureDeps(WEB);
      run(web);
      run(server);
    } else if (changed.some((f) => f.startsWith("web/") && !f.startsWith("web/src/"))) {
      await restartWeb(); // vite.config.ts, index.html, sw.js: outside what --watch follows
    }
    // Anything else is picked up by the watchers.
  } catch (e) {
    say(`Update failed: ${(e as Error).message}`);
  } finally {
    pulling = false;
  }
}

async function restartWeb(): Promise<void> {
  say("Web build config changed; restarting the web build.");
  await kill(web);
  run(web);
}

// ── main ────────────────────────────────────────────────────────────────────

function portInUse(p: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ host: "127.0.0.1", port: p });
    s.once("connect", () => { s.destroy(); resolve(true); });
    s.once("error", () => resolve(false));
  });
}

if (await portInUse(port)) {
  say(`Something is already listening on port ${port}. If it's llacer's background task, stop it first`);
  say(`(Task Scheduler → "llacer" → End, or \`node src/cli/brain.ts service remove\`), or pass --port N.`);
  process.exit(1);
}

/**
 * Files a process inside a packaged app (the Claude desktop app) writes under AppData land in
 * that app's own copy (AppData\Local\Packages\<app>\LocalCache), which other programs don't
 * see. A `brain setup` run from there saves the vault choice where this terminal can't find it.
 */
function packagedConfigs(): string[] {
  const local = process.env.LOCALAPPDATA;
  if (!WIN || !local) return [];
  const packages = path.join(local, "Packages");
  const rel = path.relative(local, appConfigPath());
  if (rel.startsWith("..")) return [];
  try {
    return readdirSync(packages).map((p) => path.join(packages, p, "LocalCache", "Local", rel)).filter((f) => existsSync(f));
  } catch {
    return [];
  }
}

const vaultAt = serveArgs.indexOf("--vault");
const vault = vaultAt >= 0 ? serveArgs[vaultAt + 1] : defaultVaultPath();
if (!existsSync(path.join(vault, ".brain", "config.json"))) {
  say(`No llacer vault at ${vault}.`);
  const copies = packagedConfigs();
  if (vaultAt < 0 && copies.length) {
    say(`Your vault setting was saved inside a packaged app's private storage, where this terminal can't see it:`);
    for (const c of copies) say(`  ${c}`);
    say(`Copy it to ${appConfigPath()}, or pass --vault <path>, or set LLACER_VAULT.`);
  } else {
    say(`Pass --vault <path>, set LLACER_VAULT, or run \`node src/cli/brain.ts setup\`.`);
  }
  process.exit(1);
}

ensureDeps(REPO);
ensureDeps(WEB);
run(web);
run(server);

let srcTimer: NodeJS.Timeout | undefined;
watch(path.join(REPO, "src"), { recursive: true }, () => {
  clearTimeout(srcTimer);
  srcTimer = setTimeout(() => !stopping && void restartServer(), 300);
});

let configTimer: NodeJS.Timeout | undefined;
watch(path.join(WEB, "vite.config.ts"), () => {
  clearTimeout(configTimer);
  configTimer = setTimeout(() => void restartWeb(), 300);
});

const branch = git("rev-parse", "--abbrev-ref", "HEAD");
const upstream = git("rev-parse", "--abbrev-ref", "@{u}");
if (noPull) say("Not following upstream (--no-pull).");
else if (!upstream) say(`Branch ${branch} has no upstream; not following remote changes.`);
else {
  say(`Following ${upstream}: checking every ${PULL_SECONDS} seconds.`);
  setInterval(() => void pull(), PULL_SECONDS * 1000);
  void pull();
}

let forced = false;
const shutdown = async () => {
  if (stopping) {
    if (!forced) say("Stopping now.");
    forced = true;
    process.exit(1);
  }
  stopping = true;
  say("Stopping…");
  // Ctrl+C and closing the window reach the server too; asking it here covers a stop sent only to
  // this process. Either way it closes the vault, and is killed only if it doesn't within GRACE_MS.
  await Promise.all([kill(server), kill(web)]);
  process.exit(0);
};
// SIGHUP: the console window closing (Windows allows about five seconds). SIGBREAK: Ctrl+Break.
for (const s of ["SIGINT", "SIGTERM", "SIGHUP", ...(WIN ? ["SIGBREAK"] : [])]) process.on(s, shutdown);
