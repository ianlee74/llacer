#!/usr/bin/env node
// Takes the site's screenshots (site/img) of a fresh demo vault, in light and dark, with Chrome or
// Edge in the background. Run `npm run web:build` first; $CHROME names another browser. With Claude
// Code signed in here, the chat shows no warning; nothing is ever sent to it.
//
//   node scripts/site-screenshots.ts [only these, like "today river"]
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { makeDemo } from "./demo-vault.ts";

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "site", "img");
const SHOTS: { name: string; path: string; pane: boolean }[] = [
  { name: "today", path: "/today", pane: true },
  { name: "river", path: "/explore", pane: false },
  { name: "graph", path: "/explore/graph", pane: false },
  { name: "health", path: "/health", pane: false },
];
const only = process.argv.slice(2);
const browser = [process.env.CHROME, "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p && existsSync(p));
if (!browser) throw new Error("No Chrome or Edge found. Set $CHROME to one.");

const scratch = mkdtempSync(path.join(os.tmpdir(), "llacer-shots-"));
await makeDemo(path.join(scratch, "demo")); // points LLACER_DATA there, too
const { startServing } = await import("../src/server/run.ts");
const lines: string[] = [];
const serving = await startServing({ port: 4891, notifier: () => null, write: (l) => { lines.push(l); } });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const chrome = spawn(browser, ["--headless=new", "--remote-debugging-port=4892", `--user-data-dir=${path.join(scratch, "profile")}`, "--no-first-run", "--hide-scrollbars", "about:blank"], { stdio: "ignore" });
try {
  let page: { webSocketDebuggerUrl: string } | undefined;
  for (let i = 0; i < 60 && !page; i++, await wait(500)) {
    page = await fetch("http://127.0.0.1:4892/json").then((r) => r.json() as Promise<any[]>).then((all) => all.find((t) => t.type === "page"), () => undefined);
  }
  if (!page) throw new Error("The browser didn't start.");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let n = 0;
  const waiting = new Map<number, (r: any) => void>();
  ws.onmessage = (e) => { const m = JSON.parse(String(e.data)); if (m.id) waiting.get(m.id)?.(m.result ?? m.error); };
  const cdp = (method: string, params: object = {}) => new Promise<any>((resolve) => { waiting.set(++n, resolve); ws.send(JSON.stringify({ id: n, method, params })); });
  await cdp("Page.enable");
  await cdp("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1.5, mobile: false });
  await cdp("Page.navigate", { url: serving.server.launchUrl });
  await wait(4000);
  for (const theme of ["light", "dark"]) {
    await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }, { name: "prefers-reduced-motion", value: "reduce" }] });
    for (const shot of SHOTS.filter((s) => !only.length || only.includes(s.name))) {
      await cdp("Runtime.evaluate", { expression: `localStorage.setItem("llacer.pane", ${JSON.stringify(JSON.stringify({ open: shot.pane, width: 440 }))})` });
      await cdp("Page.navigate", { url: `${serving.server.browserOrigin}${shot.path}` });
      await wait(5000);
      if (shot.pane) { // the demo's chat, from the history
        await cdp("Runtime.evaluate", { expression: `(async () => {
          const open = (re) => [...document.querySelectorAll(".assistant button, .assistant [role=button]")].find((b) => re.test(b.getAttribute("aria-label") + b.title + b.textContent));
          open(/earlier|history|conversations/i)?.click();
          await new Promise((r) => setTimeout(r, 1200));
          open(/first coat/i)?.click();
        })()`, awaitPromise: true });
        await wait(2500);
      }
      const { data } = await cdp("Page.captureScreenshot", { format: "webp", quality: 88 });
      writeFileSync(path.join(OUT, `${shot.name}-${theme}.webp`), Buffer.from(data, "base64"));
      console.log(`${shot.name}-${theme}.webp`);
    }
  }
  ws.close();
} finally {
  chrome.kill();
  await serving.stop();
  await wait(1000);
  rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
}
process.exit(0);
