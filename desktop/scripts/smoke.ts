#!/usr/bin/env node
// Starts the packaged desktop app on a throwaway vault and checks it serves, then stops cleanly:
// the release workflows' last check before an installer is published.
//
//   node desktop/scripts/smoke.ts [path to the app]   (default: the unpacked app in desktop/dist)
//
// On Linux it needs a display (CI: xvfb-run) and runs without Chromium's sandbox, which needs a
// setuid helper or user namespaces that CI runners don't allow.
//
// Never touches your own vault or app folder: LLACER_VAULT is cleared, LLACER_DATA is a scratch
// folder and the port is a free one.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DESKTOP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO = path.resolve(DESKTOP, "..");
const unpacked = { win32: ["win-unpacked", "llacer.exe"], darwin: ["mac", "llacer.app/Contents/MacOS/llacer"], linux: ["linux-unpacked", "llacer"] }[process.platform as "win32" | "darwin" | "linux"];
const exe = path.resolve(process.argv[2] ?? path.join(DESKTOP, "dist", ...(unpacked ?? ["linux-unpacked", "llacer"])));
const extra = process.platform === "linux" ? ["--no-sandbox"] : [];
if (!existsSync(exe)) throw new Error(`No packaged app at ${exe}. Build it with: npm --prefix desktop run dist -- --dir`);

const scratch = mkdtempSync(path.join(os.tmpdir(), "llacer-smoke-"));
const port = await new Promise<number>((resolve) => {
  const s = net.createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => resolve(p)); });
});
const env: NodeJS.ProcessEnv = { ...process.env, LLACER_DATA: path.join(scratch, "app"), PORT: String(port) };
delete env.LLACER_VAULT;
for (const k of Object.keys(env)) if (/^LLACER_(PUBLIC_ORIGIN|TLS_|BEHIND_PROXY|LINK_LISTEN)/.test(k)) delete env[k];
const log = path.join(scratch, "app", "desktop", "llacer.log");
const say = (msg: string) => console.log(`[smoke] ${msg}`);

function fail(msg: string): never {
  console.error(`[smoke] FAILED: ${msg}`);
  if (existsSync(log)) console.error(`--- llacer.log ---\n${readFileSync(log, "utf8").replace(/t=[0-9a-f]+/g, "t=…")}`);
  spawnSync(exe, ["--quit", ...extra], { env, timeout: 30_000 });
  process.exit(1);
}

const init = spawnSync(process.execPath, [path.join(REPO, "src", "cli", "llacer.ts"), "init", path.join(scratch, "vault"), "--name", "Smoke", "--yes"], { env, encoding: "utf8" });
if (init.status !== 0) fail(`couldn't make the demo vault:\n${init.stderr}`);
say(`demo vault ready; starting ${exe} on port ${port}`);

const app = spawn(exe, ["--hidden", ...extra], { env, stdio: "ignore" });
const exited = new Promise<number | null>((resolve) => app.once("exit", (code) => resolve(code)));

const deadline = Date.now() + 90_000;
let status = 0;
while (Date.now() < deadline) {
  status = await fetch(`http://127.0.0.1:${port}/`).then((r) => r.status, () => 0);
  if (status === 200) break;
  await new Promise((r) => setTimeout(r, 1000));
}
if (status !== 200) fail(`nothing answered on port ${port} within 90 seconds`);
const html = await fetch(`http://127.0.0.1:${port}/`).then((r) => r.text());
if (!/<title>[^<]*llacer/i.test(html)) fail("the page served isn't llacer's web app");
say("serving the web app");

spawnSync(exe, ["--quit", ...extra], { env, timeout: 30_000 });
const code = await Promise.race([exited, new Promise<"timeout">((r) => setTimeout(() => r("timeout"), 30_000))]);
if (code === "timeout") { app.kill(); fail("it didn't stop within 30 seconds of --quit"); }
const text = readFileSync(log, "utf8");
if (!text.includes("[desktop] Stopped.")) fail(`it exited (code ${code}) without stopping cleanly`);
if (code !== 0) fail(`it exited with code ${code}`);
say("stopped cleanly");
rmSync(scratch, { recursive: true, force: true });
