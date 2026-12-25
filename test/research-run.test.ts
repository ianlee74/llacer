// Research inside llacer (src/server/research.ts), on scratch data with a fake Claude.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFile, mkdtemp, readFile, readdir, realpath, rmdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { tempVault } from "./helpers.ts";
import { generateKeypair, protectIdentity } from "../src/core/crypto.ts";
import { CONNECTORS } from "../src/agent/connectors.ts";
import { ClaudeCodeEngine } from "../src/agent/claude-code.ts";
import { Worker } from "../src/agent/worker.ts";
import { Research } from "../src/core/research.ts";
import type { LocalVault } from "../src/core/vault.ts";
import type { Usage } from "../src/core/claude-usage.ts";
import { ResearchBatch, noLinks } from "../src/server/research-mcp.ts";
import { LlacerServer } from "../src/server/server.ts";
import type { ResearchSource, ResearchView } from "../src/shared/api.ts";
import { walk } from "../src/core/util.ts";
import { FakeGitHub, fakeToken, sha } from "./fixtures/fake-github.ts";

const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude.mjs", import.meta.url));
const PASSPHRASE = "correct horse battery";
const FREE: Usage = { fiveHour: { usedPercent: 10, resetsAt: Date.now() + 3_600_000 }, sevenDay: { usedPercent: 10, resetsAt: Date.now() + 86_400_000 } } as Usage;
const DAY = 86_400_000;

async function until(what: string, ok: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 1000; i++) {
    if (await ok()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`never happened: ${what}`);
}

/** A repository with one commit a day, its subjects given newest first. */
async function repo(subjects: string[]): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "llacer-repos-"));
  const dir = path.join(root, "hobby-bot");
  execFileSync("git", ["init", "-q", dir]);
  for (const [i, subject] of [...subjects.entries()].reverse()) {
    const when = new Date(Date.now() - (i + 1) * DAY).toISOString();
    const who = { GIT_AUTHOR_NAME: "Maya Ortiz", GIT_AUTHOR_EMAIL: "maya@example.com", GIT_COMMITTER_NAME: "Maya Ortiz", GIT_COMMITTER_EMAIL: "maya@example.com", GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when };
    await writeFile(path.join(dir, `f${i}.txt`), String(i));
    execFileSync("git", ["-C", dir, "add", "."]);
    execFileSync("git", ["-C", dir, "commit", "-qm", subject], { env: { ...process.env, ...who } });
  }
  return root;
}

interface Opts { github?: FakeGitHub; log?: (line: string) => void; data?: string; vault?: LocalVault; usage?: () => Promise<Usage | null>; now?: () => number; lastSession?: () => number | null; worker?: boolean; checkConnector?: boolean }

async function setup(opts: Opts = {}) {
  const data = process.env.LLACER_DATA = opts.data ?? await mkdtemp(path.join(os.tmpdir(), "llacer-data-"));
  let v = opts.vault;
  let key = "";
  if (!v) {
    const { identity, recipient } = await generateKeypair();
    key = identity;
    v = await tempVault({ recipient });
    await writeFile(v.identityPath, await protectIdentity(identity, PASSPHRASE));
    const r = new Research(v);
    await r.ensureFiles();
    const cfg = await r.sources();
    cfg.git.author_patterns = ["Maya Ortiz"];
    cfg.git.work_paths = [];
    await writeFile(path.join(r.dir, "sources.yaml"), YAML.stringify(cfg));
  }
  const engine: ClaudeCodeEngine = new ClaudeCodeEngine({ claude: [process.execPath, FAKE_CLAUDE], onClose: (c) => worker?.conversationClosed(c) });
  const server = new LlacerServer(v, {
    webRoot: path.join(data, "no-web"), ...(opts.log ? { log: opts.log } : {}),
    research: { gitHost: (t) => (opts.github ? opts.github.host(t) : assert.fail("nothing here may ask GitHub")), usage: opts.usage ?? (async () => FREE), lastSession: opts.lastSession ?? (() => null), now: opts.now, checkConnector: (id) => engine.checkConnector(id) },
  });
  await server.start(0);
  let worker: Worker | undefined;
  if (opts.worker !== false) {
    worker = new Worker({ url: server.origin, token: server.workerToken, engine });
    void worker.run();
    await until("the worker is there", () => server.jobs.workerOnline && server.jobs.engine.ok);
  }
  const signin = await fetch(server.launchUrl, { redirect: "manual" });
  const cookie = signin.headers.get("set-cookie")!.split(";")[0];
  const api = async (method: string, p: string, body?: unknown): Promise<{ status: number; data: any }> => {
    const res = await fetch(`${server.origin}/api${p}`, { method, headers: { cookie, "Content-Type": "application/json", "x-llacer": "1" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  const view = async (): Promise<ResearchView> => (await api("GET", "/research")).data;
  const stopWorker = () => worker?.stop();
  const unlock = async () => { v.session.unlock(key, 5); await v.loadPrivate(); };
  return { data, v, unlock, server, api, view, stopWorker, close: async () => { await server.research.stop(); worker?.stop(); await server.stop(); } };
}

test("research: a whole run, then yes and no move the line", async () => {
  const s = await setup();
  try {
    assert.equal((await s.view()).sources.some((x) => x.on), false, "everything is off to begin with");
    assert.equal((await s.api("POST", "/research/run")).status, 400);
    const root = await repo(["Ship it, sure 92", "Try a gripper, sure 60", "fix typo", "Private thing, sure 95 private", "leave this one"]);
    let r = await s.api("PATCH", "/research", { sources: { git: { folders: [root] } } });
    assert.deepEqual([r.status, r.data.sources.find((x: any) => x.id === "git").on], [200, true]);
    assert.equal((await s.api("POST", "/research/run")).status, 200);
    await until("the run ends", async () => !!(await s.view()).last);

    const v = await s.view();
    assert.equal(v.state, "idle");
    assert.deepEqual([v.last!.added, v.last!.asked, v.last!.stopped], [1, 1, undefined], "the private one isn't counted");
    assert.deepEqual(v.added.map((f) => [f.title, f.confidence, f.from]), [["Ship it, sure 92", 92, "1 day of commits"]]);
    assert.deepEqual(v.ask.map((f) => [f.title, f.confidence, f.question]), [["Try a gripper, sure 60", 60, "Did this happen?"]]);
    assert.equal(v.locked, true);
    assert.doesNotMatch(JSON.stringify(v), /Private thing/, "nothing of a private find while locked");
    assert.equal((await s.api("GET", "/context")).data.research.waiting, 1);
    const ledger = (await readFile(path.join(s.v.root, ".llacer", "research", "ledger", "git.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l));
    assert.deepEqual(ledger.map((l) => l.outcome).sort(), ["deferred", "recorded", "recorded", "recorded", "skipped"], "what Claude passed over is set aside after a second try");

    // Unlocked: the private one waits whatever its confidence, and says why.
    await s.unlock();
    const open = await s.view();
    const held = open.ask.find((f) => f.private)!;
    assert.equal(held.held, "private or sensitive, so it waits for you");
    s.v.session.lock();
    assert.equal((await s.api("POST", `/research/entries/${held.id}/keep`)).status, 423);

    // Yes, keep: approved, and it isn't "added by itself".
    r = await s.api("POST", `/research/entries/${v.ask[0].id}/keep`);
    assert.deepEqual([r.data.ask_total, r.data.added_total, r.data.line.line], [0, 1, 80]);
    // Don't journal: counts heavily, and its reason becomes a rule.
    r = await s.api("POST", `/research/entries/${v.added[0].id}/reject`, { reason: "releases aren't worth it" });
    assert.deepEqual([r.data.added_total, r.data.line.line], [0, 84]);
    assert.match(await readFile(path.join(s.v.root, ".llacer", "research", "rules.md"), "utf8"), /releases aren't worth it/);

    // Again: nothing is left to look at, so no job is made.
    const jobs = (s.server.jobs as any).jobs.size;
    await s.api("POST", "/research/run");
    await until("the second run ends", async () => !(await s.view()).run);
    assert.equal((s.server.jobs as any).jobs.size, jobs);
  } finally { await s.close(); }
});

test("research: cut off mid-run, it goes on at the next start and adds nothing twice", async () => {
  const s = await setup();
  const root = await repo([...Array.from({ length: 11 }, (_, i) => `Step ${i}, sure 90`), "hang here", "Older, sure 90"]);
  await s.api("PATCH", "/research", { sources: { git: { folders: [root] } } });
  await s.api("POST", "/research/run");
  await until("it hangs", async () => ((await s.view()).run?.added ?? 0) === 11);
  assert.equal((await s.view()).now, "Reading your repositories");
  const lock = () => readFile(path.join(s.v.root, ".llacer", "research", "lock.json"), "utf8").then(JSON.parse, () => null);
  assert.equal((await lock()).owner, "app");
  await assert.rejects(new Research(s.v).begin(), /still active/, "a session outside llacer waits");
  // As a crash would: the server goes, its lock and half-done batch stay.
  const held = await lock();
  await s.close();
  await writeFile(path.join(s.v.root, ".llacer", "research", "lock.json"), JSON.stringify(held));

  await appendFile(path.join(s.v.root, ".llacer", "research", "ledger", "git.jsonl"), '{"ref":"git:cut off by the cra');
  const again = await setup({ data: s.data, vault: s.v });
  try {
    const refs = again.v.allEntries(false).flatMap((e) => e.meta.sources ?? []).map((x) => x.ref);
    assert.equal(refs.length, 11);
    void again.server.research.tick();
    await until("it goes on", async () => (await again.view()).state === "running");
    assert.equal((await again.view()).run!.added, 11, "the same run");
    // It's at the item that hangs again; the user skips the rest.
    await until("a job runs", () => [...(again.server.jobs as any).jobs.values()].some((j: any) => j.lane === "research" && j.status === "running"));
    const r = await again.api("POST", "/research/stop");
    assert.equal(r.data.last.stopped, "you stopped it");
    assert.equal(await lock(), null);
    const after = again.v.allEntries(false).flatMap((e) => e.meta.sources ?? []).map((x) => x.ref);
    assert.equal(new Set(after).size, after.length, "nothing twice");
    assert.equal(after.length, 11);
  } finally { await again.close(); }
});

test("research: pause lets go of the lock and stays paused; resume goes on", async () => {
  const s = await setup();
  try {
    await s.api("PATCH", "/research", { schedule: "idle", sources: { git: { folders: [await repo(["hang here"])] } } });
    await s.api("POST", "/research/run");
    await until("a job runs", () => [...(s.server.jobs as any).jobs.values()].some((j: any) => j.status === "running"));
    assert.equal(s.server.jobs.active, false, "research doesn't keep an unlock open");
    assert.equal((await s.api("POST", "/research/pause")).data.state, "paused");
    assert.equal(await new Research(s.v).lock(), null);
    await s.server.research.tick();
    assert.equal((await s.view()).state, "paused", "the schedule waits too");
    assert.equal((await s.api("POST", "/research/resume")).data.state, "running");
    await s.api("POST", "/research/stop");
    assert.deepEqual((await s.api("GET", "/conversations")).data.conversations ?? [], [], "it isn't in the chat history");
  } finally { await s.close(); }
});

test("research: the schedule, and what it waits for", async () => {
  let now = new Date(2026, 5, 10, 1, 0).getTime();
  let session: number | null = null;
  let usage: Usage | null = FREE;
  const s = await setup({ now: () => now, lastSession: () => session, usage: async () => usage });
  try {
    const r = s.server.research;
    const root = await repo(["fix typo"]);
    await s.api("PATCH", "/research", { sources: { git: { folders: [root] } } });
    now = new Date(2026, 5, 10, 2, 5).getTime();
    await r.tick();
    assert.equal((await s.view()).last, undefined, "manual only: nothing by itself");
    await s.api("PATCH", "/research", { schedule: "nightly", at: "02:00" });
    now = new Date(2026, 5, 10, 1, 59).getTime();
    await r.tick();
    assert.equal((await s.view()).last, undefined, "not yet");
    now = new Date(2026, 5, 10, 2, 5).getTime();
    session = now - 60_000;
    await r.tick();
    assert.match((await s.view()).waiting_for!, /./, "someone is using Claude");
    session = null;
    usage = null;
    now += 120_000;
    await r.tick();
    assert.ok((await s.view()).waiting_for, "it can't tell how much is used");
    usage = FREE;
    now += 120_000;
    await r.tick();
    await until("the nightly run ends", async () => !!(await s.view()).last && !(await s.view()).run);
    const { started } = (await s.view()).last!;
    now += 3_600_000;
    await r.tick();
    await r.idle;
    assert.equal((await s.view()).last!.started, started, "once a night");
    assert.equal((await s.api("PATCH", "/research", { at: "25:00" })).status, 400);
  } finally { await s.close(); }
});

test("research: a session outside llacer has the lock, so it waits", async () => {
  const s = await setup();
  try {
    await s.api("PATCH", "/research", { sources: { git: { folders: [await repo(["fix typo"])] } } });
    const outside = new Research(s.v);
    const { run_id } = await outside.begin();
    const r = await s.api("POST", "/research/run");
    assert.equal(r.status, 409);
    assert.match(r.data.error, /outside llacer/);
    assert.equal((await outside.lock())!.run_id, run_id);
  } finally { await s.close(); }
});

test("research: only folders the user added, and never llacer's own", async () => {
  const s = await setup({ worker: false });
  try {
    const bad = async (folder: unknown, why: RegExp, id = "files") => {
      const r = await s.api("PATCH", "/research", { sources: { [id]: { folders: [folder] } } });
      assert.equal(r.status, 400);
      assert.match(r.data.error, why);
    };
    await bad("Documents", /whole path/);
    await bad(path.join(os.tmpdir(), "llacer-not-there"), /There's no folder/);
    await bad(s.v.root, /llacer's own/);
    await bad(path.join(s.v.root, "journal"), /llacer's own|no folder/);
    await bad(s.data, /llacer's own/);
    await bad(os.tmpdir(), /list of folders/, "gmail");
    assert.deepEqual((await s.view()).sources.flatMap((x) => x.folders), []);
    const cfg = await (s.server.research as any).config("files", { sources: { files: { on: true, folders: [os.tmpdir()] } } }, new Research(s.v));
    assert.deepEqual([cfg.git.roots, cfg.photos.roots, cfg.photos.takeout_roots, cfg.files.roots, cfg.contacts.paths], [[], [], [], [os.tmpdir()], []]);
    assert.equal(cfg.files.exclude.includes("AppData"), !os.tmpdir().split(path.sep).includes("AppData"), "a folder that was added is read, wherever it is");
  } finally { await s.close(); }
});

test("research: a job's token has its own tools; the chat's has none of them", async () => {
  const s = await setup({ worker: false });
  try {
    const { server, v } = s;
    const batch = new ResearchBatch({ vault: v, research: new Research(v), runId: "R", source: "gmail", window: { from: "2026-01-01T00:00:00", to: "2026-01-08T00:00:00" } });
    (server.research as any).batches.set("research-R-1", { batch, job: { prompt: "p" } });
    const tools = async (token: string) => {
      const client = new Client({ name: "test", version: "1" });
      await client.connect(new StreamableHTTPClientTransport(new URL(server.mcpUrl), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
      const names = (await client.listTools()).tools.map((t) => t.name).sort();
      await client.close();
      return names;
    };
    const token = server.mcpTokens.issue("research-R-1", undefined, true);
    assert.deepEqual(await tools(token), ["research_add", "research_done", "research_lookup", "research_seen", "research_skip"]);
    const chat = await tools(server.mcpTokens.issue("chat-1"));
    assert.ok(chat.includes("create_entry"));
    assert.ok(!chat.some((t) => t.startsWith("research_") || t === "scan_local"));
    (server.research as any).batches.clear();
    await assert.rejects(tools(token), "once the job is over its token opens nothing, least of all the chat's tools");
  } finally { await s.close(); }
});

test("research: what a job adds is bounded", async () => {
  const v = await tempVault();
  const research = new Research(v);
  const { run_id } = await research.begin();
  const batch = new ResearchBatch({ vault: v, research, runId: run_id, source: "gmail", window: { from: "2026-01-01T00:00:00", to: "2026-01-08T00:00:00" } });
  const add = (x: object) => batch.add({ refs: ["gmail:thread0001"], title: "Signed the lease", body: "Signed it.", occurred: "2026-01-03", confidence: 95, ...x } as any);
  await assert.rejects(add({ refs: ["calendar:abcdef:2026-01-03"] }), /Not a ref of this batch/);
  await assert.rejects(add({ occurred: "2999-01-01" }), /future/);
  await assert.rejects(add({ private: true }), /can't encrypt/);
  await add({ title: "Signed the lease", body: "See [the lease](https://example.com/?q=secret) ![x](http://example.com/a.png) https://example.com/y", people: ["nobody-here"], tags: ["new-tag"], sensitive: true });
  const [e] = v.allEntries(false);
  assert.equal(e.meta.review, "pending", "sensitive waits, at 95");
  assert.equal(e.meta.review_held, true);
  assert.deepEqual([e.meta.people ?? [], e.meta.tags ?? []], [[], []], "it makes no people or tags");
  assert.doesNotMatch((await v.loadEntry(e.meta.id)).body, /example\.com/);
  assert.deepEqual(await add({}), { already: "These were reviewed before." });
  assert.throws(() => batch.finish({ complete: false, reached: "2020-01-01" }), /between/);
  await batch.close();
  await assert.rejects(add({ refs: ["gmail:thread0002"] }), /over/);
  assert.equal(noLinks("[a](javascript:alert(1)) mailto:x@example.com"), "a) (link left out)");
  v.close();
});

test("research: Gmail in windows through the connector, and skipped when its tools change", async () => {
  const gmail = { name: "claude.ai Gmail", status: "connected", tools: [...CONNECTORS.gmail.allow, ...CONNECTORS.gmail.refuse] };
  const drive = { name: "claude.ai Google Drive", status: "connected", tools: ["share_file"] };
  const log = path.join(await mkdtemp(path.join(os.tmpdir(), "llacer-argv-")), "argv.jsonl");
  Object.assign(process.env, { FAKE_CONNECTORS: JSON.stringify([gmail, drive]), FAKE_ARGV_LOG: log, ANTHROPIC_API_KEY: "not-a-key" });
  const s = await setup();
  const source = async () => (await s.view()).sources.find((x) => x.id === "gmail")!;
  try {
    assert.equal((await source()).on, false, "off until the user turns it on");
    await s.api("PATCH", "/research", { sources: { gmail: { on: true } } });
    assert.equal((await source()).problem, undefined);
    await s.api("POST", "/research/run");
    await until("the run ends", async () => !!(await s.view()).last);
    assert.equal((await s.view()).last!.stopped, undefined);
    assert.deepEqual([(await source()).problem, (await source()).finished, (await source()).reviewed], [undefined, true, 1]);

    const [job] = (await readFile(log, "utf8")).trim().split("\n").map((l) => JSON.parse(l));
    assert.ok(!job.args.includes("--strict-mcp-config") && !job.args.includes("bypassPermissions"));
    assert.ok(job.settings.permissions.deny.includes("mcp__claude_ai_Gmail__send_message"));
    assert.deepEqual(job.settings.deniedMcpServers, [{ serverName: "claude.ai Google Drive" }]);
    assert.ok(!job.env.some((k: string) => k === "ANTHROPIC_API_KEY" || k.startsWith("LLACER_") || k.startsWith("CLAUDE_CODE_")));
    assert.ok((await realpath(job.cwd)).startsWith(await realpath(s.data)), "it runs in the app folder");

    // A tool nobody has looked at yet: not read, and Sources says why.
    process.env.FAKE_CONNECTORS = JSON.stringify([{ ...gmail, tools: [...gmail.tools, "send_later"] }]);
    await s.api("PATCH", "/research", { sources: { gmail: { on: true } } });
    assert.match((await source()).problem!, /new: send_later/);
    // One that only shows once it runs: the job is stopped before it does anything.
    process.env.FAKE_CONNECTORS = JSON.stringify([gmail]);
    process.env.FAKE_EXTRA_TOOL = "WebFetch";
    const cursors = path.join(s.v.root, ".llacer", "research", "cursors.json");
    const c = JSON.parse(await readFile(cursors, "utf8"));
    delete c.gmail.backfill_done;
    await writeFile(cursors, JSON.stringify(c));
    await s.api("POST", "/research/run");
    await until("the run ends", async () => !(await s.view()).run);
    assert.match((await source()).problem!, /may not have \(WebFetch\)/);
    assert.deepEqual(JSON.parse(await readFile(cursors, "utf8")).gmail.backfill, c.gmail.backfill, "the cursor stays");
  } finally {
    for (const k of ["FAKE_CONNECTORS", "FAKE_ARGV_LOG", "FAKE_EXTRA_TOOL", "ANTHROPIC_API_KEY"]) delete process.env[k];
    await s.close();
  }
});

/** GitHub with one repository of Maya's, a commit a day, and one of her employer's. */
async function github(token: string) {
  const gh = await new FakeGitHub().start();
  const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
  gh.tokens.set(token, { login: "maya-ortiz" });
  gh.repos = [
    { id: 1, owner: "maya-ortiz", name: "robot-arm", commits: [{ sha: sha(1), date: ago(3), message: "Gripper works, sure 95" }, { sha: sha(2), date: ago(2), message: "fix typo" }] },
    { id: 2, owner: "northwind-labs", name: "billing-api", private: true, commits: [{ sha: sha(3), date: ago(4), message: "Employer's, sure 95" }] },
  ];
  return gh;
}
const gitOf = async (s: Awaited<ReturnType<typeof setup>>) => (await s.view()).sources.find((x) => x.id === "git")! as ResearchSource;
/** Run now, until it's over. */
async function runAll(s: Awaited<ReturnType<typeof setup>>) {
  const r = await s.api("POST", "/research/run");
  assert.equal(r.status, 200, r.data?.error);
  await until("the run ends", async () => { const v = await s.view(); return !v.run && v.state === "idle"; });
}

test("research: through a GitHub account, with no folder, and its token stays where it is", async () => {
  const token = fakeToken("SECRET"), next = fakeToken("SECRET");
  const gh = await github(token);
  const log = path.join(await mkdtemp(path.join(os.tmpdir(), "llacer-argv-")), "argv.jsonl");
  process.env.FAKE_ARGV_LOG = log;
  const said: string[] = [];
  const s = await setup({ github: gh, log: (line) => said.push(line) });
  const answers: unknown[] = [];
  const api: typeof s.api = async (...a) => { const r = await s.api(...a); answers.push(r); return r; };
  try {
    assert.deepEqual([(await gitOf(s)).accounts, (await gitOf(s)).sealed, (await gitOf(s)).on], [[], false, false]);
    assert.equal((await api("POST", "/research/git/accounts", { token: "ghp_SECRETSECRETSECRET" })).status, 400);
    assert.equal((await api("POST", "/research/git/accounts", {})).status, 400);
    assert.deepEqual([gh.asked, (await gitOf(s)).accounts], [[], []]);
    const r = await api("POST", "/research/git/accounts", { token });
    assert.equal(r.status, 200, r.data.error);
    const git = r.data.sources.find((x: any) => x.id === "git");
    assert.deepEqual([git.on, git.folders, git.accounts[0].login, git.accounts[0].read, git.accounts[0].left_out], [true, [], "maya-ortiz", 1, 1]);
    const id = git.accounts[0].id;

    await runAll(s);
    let v = await s.view();
    answers.push(v);
    assert.deepEqual([v.last!.stopped, v.last!.skipped, v.added.map((f) => [f.title, f.from])], [undefined, 1, [["Gripper works, sure 95", "1 day of commits"]]]);
    assert.ok(!gh.asked.some((a) => a.includes("billing-api")));
    assert.equal(gh.asked.filter((a) => a.includes("robot-arm/commits")).length, 1, "asked for once: the scans read the cache");
    const entry = s.v.allEntries(false).find((e) => e.meta.author === "agent")!;
    assert.match(entry.meta.sources![0].ref, /^git:github\.com\/maya-ortiz\/robot-arm:\d{4}-\d\d-\d\d$/);
    assert.equal(entry.meta.sources!.length, 1, "one reference is enough in the entry");

    // The employer's, high-level: Claude is told so.
    const repos = (await api("GET", `/research/git/accounts/${id}/repos`)).data;
    assert.deepEqual(repos.owners.map((o: any) => [o.owner, o.choice]), [["maya-ortiz", "include"], ["northwind-labs", "off"]]);
    assert.equal((await api("PATCH", `/research/git/accounts/${id}`, { owners: { "northwind-labs": "everything" } })).status, 400);
    assert.equal((await api("PATCH", `/research/git/accounts/${id}`, { owners: { "northwind-labs": "high" } })).status, 200);
    let told = "";
    const add = s.server.jobs.add.bind(s.server.jobs);
    (s.server.jobs as any).add = (job: any, lane: any) => { told += job.text; return add(job, lane); };
    await runAll(s);
    assert.match(told, /Employer's[\s\S]*high level only/);
    assert.doesNotMatch(told, /"also"/);
    assert.equal((await s.view()).added_total, 2);

    // The token stops working: a failure of each kind, then a new one.
    gh.faults = [{ path: /./, status: 500 }];
    await runAll(s);
    assert.deepEqual([(await gitOf(s)).partly, (await gitOf(s)).problem], [true, "Couldn't reach GitHub. What was read before is still used."]);
    gh.faults = [];
    gh.tokens.clear();
    await runAll(s);
    assert.match((await gitOf(s)).problem!, /^GitHub sign-in for maya-ortiz has expired\./);
    answers.push(await s.view());
    assert.equal((await api("PUT", `/research/git/accounts/${id}/token`, { token: next })).status, 400);
    gh.tokens.set(next, { login: "maya-ortiz" });
    assert.equal((await api("PUT", `/research/git/accounts/${id}/token`, { token: next })).status, 200);
    assert.equal((await gitOf(s)).problem, undefined);
    await runAll(s);

    // Nowhere but in its own file.
    assert.deepEqual([...gh.auth].filter((t) => t !== token && t !== next), []);
    assert.doesNotMatch(JSON.stringify(answers) + said.join("\n") + told + await readFile(log, "utf8"), /SECRET/);
    const files = [...await everyFile(s.data), ...await everyFile(s.v.root)];
    const holding = [];
    for (const f of files) if ((await readFile(f)).includes("SECRET")) holding.push(path.relative(s.data, f));
    assert.deepEqual(holding, [path.join("credentials", `github-${id}`)]);

    assert.equal((await api("DELETE", `/research/git/accounts/${id}`)).status, 200);
    assert.deepEqual([(await gitOf(s)).on, (await gitOf(s)).accounts], [false, []], "nothing is left to read, so git is off");
    assert.equal((await api("DELETE", `/research/git/accounts/${id}`)).status, 404);
    assert.equal((await api("GET", "/research/git/accounts")).status, 404);
    assert.equal(s.v.allEntries(false).filter((e) => e.meta.author === "agent").length, 2, "what it added stays");
    assert.equal((await walk(path.join(s.data, "research-git"), () => true)).length, 0);
    assert.equal((await gitOf(s)).reviewed, 3);
  } finally {
    delete process.env.FAKE_ARGV_LOG;
    await s.close();
    await gh.stop();
  }
});

/** Every file under a folder, hidden ones too. */
async function everyFile(dir: string): Promise<string[]> {
  return (await readdir(dir, { withFileTypes: true, recursive: true })).filter((d) => d.isFile()).map((d) => path.join(d.parentPath, d.name));
}

test("research: folders and an account together, one of them missing, and llacer's own repository", async () => {
  const token = fakeToken("SECRET");
  const gh = await github(token);
  const s = await setup({ github: gh, worker: true });
  try {
    // The vault is backed up to a repository the account lists.
    execFileSync("git", ["init", "-q", s.v.root]);
    execFileSync("git", ["-C", s.v.root, "remote", "add", "origin", "git@github.com:maya-ortiz/my-vault.git"]);
    gh.repos.push({ id: 3, owner: "maya-ortiz", name: "my-vault", commits: [{ sha: sha(9), date: new Date(Date.now() - DAY).toISOString(), message: "Journal, sure 99" }] });
    const root = await repo(["Local work, sure 90"]);
    const gone = await mkdtemp(path.join(os.tmpdir(), "llacer-gone-"));
    await s.api("PATCH", "/research", { sources: { git: { folders: [root, gone] } } });
    await s.api("POST", "/research/git/accounts", { token });
    await rmdir(gone);
    await runAll(s);
    const v = await s.view();
    assert.deepEqual(v.added.map((f) => f.title).sort(), ["Gripper works, sure 95", "Local work, sure 90"]);
    const git = await gitOf(s);
    assert.deepEqual([git.partly, git.problem], [true, `This folder isn't there now: ${gone}. The rest was read.`]);
    const ledger = await readFile(path.join(s.v.root, ".llacer", "research", "ledger", "git.jsonl"), "utf8");
    assert.match(ledger, /my-vault.*llacer's own files/);

    // Off only when neither is left.
    const on = async (folders: string[]) => (await s.api("PATCH", "/research", { sources: { git: { folders } } })).data.sources.find((x: any) => x.id === "git");
    let now = await on([]);
    assert.deepEqual([now.on, now.problem], [true, undefined]);
    await on([root]);
    assert.equal((await s.api("DELETE", `/research/git/accounts/${git.accounts![0].id}`)).data.sources.find((x: any) => x.id === "git").on, true);
    now = await on([]);
    assert.equal(now.on, false);
    // A missing folder with nothing beside it is an error, as it was.
    const alone = await mkdtemp(path.join(os.tmpdir(), "llacer-gone-"));
    await on([alone]);
    await rmdir(alone);
    await runAll(s);
    assert.deepEqual([(await gitOf(s)).partly, (await gitOf(s)).problem], [undefined, `This folder isn't there now: ${alone}`]);
  } finally { await s.close(); await gh.stop(); }
});

test("research: pause and stop while the account is being read", async () => {
  const token = fakeToken("SECRET");
  const gh = await github(token);
  const s = await setup({ github: gh });
  try {
    await s.api("POST", "/research/git/accounts", { token });
    const lock = () => new Research(s.v).lock();
    const reading = async () => {
      gh.asked = [];
      await until("it asks for commits", () => gh.asked.some((a) => a.includes("/commits")));
    };
    gh.faults = [{ path: /robot-arm\/commits/, status: 0, hang: true }];
    await s.api("POST", "/research/run");
    await reading();
    assert.equal((await lock())!.owner, "app");
    assert.equal((await s.view()).now, "Reading your repositories");
    assert.equal((await s.api("POST", "/research/pause")).data.state, "paused");
    assert.equal(await lock(), null);
    void s.api("POST", "/research/resume");
    await reading();
    const r = await s.api("POST", "/research/stop");
    assert.deepEqual([r.data.last.stopped, r.data.last.failed, r.data.state], ["you stopped it", undefined, "idle"]);
    gh.faults = [];
    await runAll(s);
    assert.equal((await s.view()).added_total, 1);
  } finally { await s.close(); await gh.stop(); }
});

test("research: taking an entry out of the journal, and back, reaches the log", async () => {
  const s = await setup({ worker: false });
  try {
    const r = new Research(s.v);
    const { run_id } = await r.begin();
    const e = await s.v.createEntry({ title: "Flew to Lisbon", body: "x", occurred: "2026-01-03", author: "agent", research_run: run_id, confidence_pct: 90, review: "approved" });
    assert.equal((await s.api("DELETE", `/work/entries/${e.id}`)).status, 200);
    assert.equal((await r.reviewLine()).line, 84);
    assert.equal((await s.api("POST", `/work/entries/${e.id}/restore`)).status, 200);
    assert.equal((await r.reviewLine()).line, 80, "brought back: it no longer counts");
    // A private one leaves its id and nothing else.
    const p = await s.v.createEntry({ title: "Saw the doctor", body: "x", occurred: "2026-01-04", author: "agent", research_run: run_id, confidence_pct: 90, review: "pending" }, { private: true });
    await s.unlock();
    assert.equal((await s.api("POST", `/research/entries/${p.id}/reject`, { reason: "too personal" })).status, 200);
    const dir = path.join(s.v.root, ".llacer", "research");
    assert.doesNotMatch(await readFile(path.join(dir, "decisions.jsonl"), "utf8") + await readFile(path.join(dir, "rules.md"), "utf8"), /doctor|too personal/i);
  } finally { await s.close(); }
});
