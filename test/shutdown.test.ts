import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { STOP_MESSAGE } from "../src/core/shutdown.ts";
import { indexPathOf, tempVault } from "./helpers.ts";

// A clean stop closes the index database, and SQLite removes the -wal file when the last
// connection closes cleanly; a killed process leaves it behind.

const REPO = path.resolve(import.meta.dirname, "..");

async function setup() {
  const v = await tempVault();
  await v.createEntry({ title: "Lunch", occurred: "2026-09-01", body: "Tacos." });
  v.close();
  const index = indexPathOf(v);
  const data = path.join(path.dirname(v.root), "appdata");
  await mkdir(data);
  return { root: v.root, index, env: { ...process.env, LLACER_INDEX: index, LLACER_DATA: data, LLACER_VAULT: v.root } };
}

const exited = (p: ChildProcess) => new Promise<number | null>((r) => p.once("exit", (code) => r(code)));

/** Resolves once the process prints a line matching `re` (stdout or stderr). */
function waitFor(p: ChildProcess, re: RegExp): Promise<void> {
  return new Promise((resolve, reject) => {
    let out = "";
    const on = (b: Buffer) => { out += b; if (re.test(out)) resolve(); };
    p.stdout?.on("data", on);
    p.stderr?.on("data", on);
    p.once("exit", () => reject(new Error(`exited before ${re}:\n${out}`)));
  });
}

/** Starts the MCP server and makes one tool call, so the vault is open and its index in use. */
async function mcpServer() {
  const { index, env } = await setup();
  const p = spawn(process.execPath, ["src/mcp/server.ts"], { cwd: REPO, env, stdio: ["pipe", "pipe", "pipe"] });
  const send = (msg: object) => p.stdin!.write(JSON.stringify(msg) + "\n");
  const reply = waitFor(p, /"id":2/);
  send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "search", arguments: { query: "tacos" } } });
  await reply;
  assert.ok(existsSync(index + "-wal"), "a running process has a -wal file");
  return { p, index };
}

test("shutdown: the MCP server closes the index when its client closes stdin", async () => {
  const { p, index } = await mcpServer();
  p.stdin!.end();
  assert.equal(await exited(p), 0);
  assert.ok(!existsSync(index + "-wal"), "closed cleanly");
});

// Windows can't deliver a catchable signal to another process (kill() terminates it); there the
// window closing arrives as SIGHUP, handled by the same code.
for (const sig of ["SIGTERM", "SIGHUP"] as const) {
  test(`shutdown: the MCP server closes the index on ${sig}`, { skip: process.platform === "win32" && "no catchable signals between processes" }, async () => {
    const { p, index } = await mcpServer();
    p.kill(sig);
    assert.equal(await exited(p), 0);
    assert.ok(!existsSync(index + "-wal"), "closed cleanly");
  });
}

test("shutdown: llacer serve stops cleanly when asked over IPC (how scripts/start.ts asks)", async () => {
  const { index, env } = await setup();
  const port = String(20000 + Math.floor(Math.random() * 20000));
  const p = spawn(process.execPath, ["src/cli/llacer.ts", "serve", "--no-open", "--no-worker", "--port", port],
    { cwd: REPO, env, stdio: ["ignore", "pipe", "pipe", "ipc"] });
  await waitFor(p, /Ctrl\+C to stop/);
  assert.ok(existsSync(index + "-wal"));
  p.send(STOP_MESSAGE);
  assert.equal(await exited(p), 0);
  assert.ok(!existsSync(index + "-wal"), "closed cleanly");
});
