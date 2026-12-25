#!/usr/bin/env node
// Goes through the packaged desktop app's first run (the setup window, clicked over the DevTools
// protocol), checks it serves and stops cleanly, then starts it again on the vault it made: the
// release workflows' last check before an installer is published.
//
//   node desktop/scripts/smoke.ts [path to the app]   (default: the unpacked app in desktop/dist)
//
// On Linux it needs a display (CI: xvfb-run) and runs without Chromium's sandbox, which needs a
// setuid helper or user namespaces that CI runners don't allow.
//
// Never touches your own vault or app folder: LLACER_VAULT is cleared, LLACER_DATA and the home
// folder (where the vault goes) are scratch folders and the ports are free ones.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DESKTOP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(DESKTOP, "dist");
/** The unpacked app in desktop/dist; a Mac's folder is named for what it was built for (mac, mac-arm64, mac-universal). */
function unpacked(): string {
  if (process.platform === "win32") return path.join(DIST, "win-unpacked", "llacer.exe");
  if (process.platform !== "darwin") return path.join(DIST, "linux-unpacked", "llacer");
  const dir = existsSync(DIST) ? readdirSync(DIST).find((d) => existsSync(path.join(DIST, d, "llacer.app"))) : undefined;
  return path.join(DIST, dir ?? "mac", "llacer.app", "Contents", "MacOS", "llacer");
}
const exe = path.resolve(process.argv[2] ?? unpacked());
const extra = process.platform === "linux" ? ["--no-sandbox"] : [];
if (!existsSync(exe)) throw new Error(`No packaged app at ${exe}. Build it with: npm --prefix desktop run dist -- --dir`);

const scratch = mkdtempSync(path.join(os.tmpdir(), "llacer-smoke-"));
const home = path.join(scratch, "home");
mkdirSync(home);
const freePort = () => new Promise<number>((resolve) => {
  const s = net.createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => resolve(p)); });
});
const port = await freePort(), debugPort = await freePort();
const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home, LLACER_DATA: path.join(scratch, "app"), PORT: String(port) };
delete env.LLACER_VAULT;
for (const k of Object.keys(env)) if (/^LLACER_(PUBLIC_ORIGIN|TLS_|BEHIND_PROXY|LINK_LISTEN)/.test(k)) delete env[k];
const log = path.join(scratch, "app", "desktop", "llacer.log");
const say = (msg: string) => console.log(`[smoke] ${msg}`);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function fail(msg: string): never {
  console.error(`[smoke] FAILED: ${msg}`);
  if (existsSync(log)) console.error(`--- llacer.log ---\n${readFileSync(log, "utf8").replace(/t=[0-9a-f]+/g, "t=…")}`);
  spawnSync(exe, ["--quit", ...extra], { env, timeout: 30_000 });
  process.exit(1);
}

/** Runs the app, does `during` with it, then has it quit and checks that it stopped cleanly. */
async function run(args: string[], during: () => Promise<void>): Promise<void> {
  const app = spawn(exe, [...args, ...extra], { env, stdio: "ignore" });
  const exited = new Promise<number | null>((resolve) => app.once("exit", (code) => resolve(code)));
  await during();
  spawnSync(exe, ["--quit", ...extra], { env, timeout: 30_000 });
  const code = await Promise.race([exited, wait(30_000).then(() => "timeout" as const)]);
  if (code === "timeout") { app.kill(); fail("it didn't stop within 30 seconds of --quit"); }
  if (!readFileSync(log, "utf8").includes("[desktop] Stopped.")) fail(`it exited (code ${code}) without stopping cleanly`);
  if (code !== 0) fail(`it exited with code ${code}`);
  say("stopped cleanly");
}

/** Waits up to 90 seconds for `check` to give something. */
async function until<T>(what: string, check: () => Promise<T | false | undefined | null>): Promise<T> {
  for (const end = Date.now() + 90_000; Date.now() < end; await wait(500)) {
    const got = await check().catch(() => null);
    if (got) return got;
  }
  fail(`${what} within 90 seconds`);
}

async function serves(): Promise<void> {
  const html = await until(`nothing answered on port ${port}`, () => fetch(`http://127.0.0.1:${port}/`).then((r) => (r.ok ? r.text() : null)));
  if (!/<title>[^<]*llacer/i.test(html)) fail("the page served isn't llacer's web app");
  say("serving the web app");
}

/** Runs an expression in the app's page whose address ends in `page`. */
async function inPage(page: string, expression: string): Promise<unknown> {
  const target = await until(`no window showed ${page}`, async () => {
    const all = await fetch(`http://127.0.0.1:${debugPort}/json`).then((r) => r.json()) as { url: string; webSocketDebuggerUrl: string }[];
    return all.find((t) => t.url.endsWith(page));
  });
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  try {
    return await new Promise((resolve, reject) => {
      ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
      ws.onmessage = (e) => {
        const { result, error } = JSON.parse(String(e.data));
        if (error) reject(new Error(error.message)); // the page went away, or was still being replaced
        else if (result?.exceptionDetails) reject(new Error(result.exceptionDetails.exception?.description ?? "the page threw"));
        else resolve(result?.result?.value);
      };
      ws.onerror = () => reject(new Error("the page's DevTools connection failed"));
    });
  } finally {
    ws.close();
  }
}

say(`starting ${exe} on port ${port}, with nothing set up`);
const vault = path.join(home, "llacer");
await run([`--remote-debugging-port=${debugPort}`], async () => {
  // The window can be listed before its page has replaced the empty one it opens with.
  await until("setup didn't suggest a folder", async () => await inPage("/setup/index.html", `document.readyState === "complete" && document.getElementById("folder").textContent !== "…"`) as boolean);
  const phrase = await inPage("/setup/index.html", `(async () => {
    const $ = (id) => document.getElementById(id), until = async (f) => { for (let i = 0; i < 100 && !f(); i++) await new Promise((r) => setTimeout(r, 100)); };
    $("next").click();
    await until(() => $("phrase").textContent);
    return $("phrase").textContent;
  })()`).catch((err) => fail(`setup: ${err.message}`));
  if (!/^([0-9A-Z]{4}-){5}[0-9A-Z]{4}$/.test(String(phrase))) fail("setup showed no recovery passphrase");
  if (existsSync(vault)) fail("setup made the vault before the passphrase was saved");
  // Not waited for: the window closes itself once it's done.
  await inPage("/setup/index.html", `document.getElementById("saved").click(); setTimeout(() => document.getElementById("create").click(), 100); 0`);
  await serves();
  if (!existsSync(path.join(vault, ".llacer", "identity.age"))) fail(`setup didn't make a vault with a private tier in ${vault}`);
  say("first run: made the vault");
});
await run(["--hidden"], serves);
rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
