// Research through an account connected in llacer (src/server/research.ts): the same account with a
// fake Claude Code and with a fake API client, and a made-up Google behind both.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import { tempVault } from "./helpers.ts";
import { FakeAnthropic } from "./fixtures/fake-anthropic.ts";
import { ALL, box, CLIENT, FakeGoogle } from "./fixtures/fake-google.ts";
import { ApiEngine } from "../src/agent/api.ts";
import { ClaudeCodeEngine } from "../src/agent/claude-code.ts";
import { CONNECTORS } from "../src/agent/connectors.ts";
import { EngineRouter } from "../src/agent/router.ts";
import { Worker } from "../src/agent/worker.ts";
import { accountKey } from "../src/core/accounts.ts";
import type { Usage } from "../src/core/claude-usage.ts";
import { Research } from "../src/core/research.ts";
import { localIso } from "../src/core/time.ts";
import { MAX_OPENS, ResearchBatch } from "../src/server/research-mcp.ts";
import { LlacerServer } from "../src/server/server.ts";
import type { ResearchView } from "../src/shared/api.ts";

const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude.mjs", import.meta.url));
const DAY = 86_400_000;
const FREE = { fiveHour: { usedPercent: 10, resetsAt: Date.now() + 3_600_000 }, sevenDay: { usedPercent: 10, resetsAt: Date.now() + DAY } } as Usage;
const KEY = accountKey("google", "1001");
const ago = (days: number) => Date.now() - days * DAY;

async function until(what: string, ok: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 1000; i++) {
    if (await ok()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`never happened: ${what}`);
}

/** The model over the API: opens what says "open", adds what says "sure N", skips the rest, a call at a time. */
function apiModel() {
  return new FakeAnthropic((params) => {
    const text = (m: any) => (typeof m.content === "string" ? m.content : m.content.map((b: any) => b.text ?? "").join(""));
    const items: any[] = JSON.parse(text(params.messages[0]).slice(text(params.messages[0]).indexOf("\n[")));
    const did = params.messages.flatMap((m: any) => (Array.isArray(m.content) ? m.content : [])).filter((b: any) => b.type === "tool_use");
    const read = new Map(did.filter((b: any) => b.name === "research_open").map((b: any) => [b.input.ref, JSON.stringify(params.messages.flatMap((m: any) => (Array.isArray(m.content) ? m.content : [])).find((r: any) => r.tool_use_id === b.id)?.content)]));
    const use = (name: string, input: object) => ({ content: [{ type: "tool_use", id: `toolu_${did.length}`, name, input }], stop_reason: "tool_use" as const });
    for (const item of items) {
      if (did.some((b: any) => b.name !== "research_open" && b.input.refs.includes(item.ref))) continue;
      if (/open/.test(item.title) && !read.has(item.ref)) return use("research_open", { ref: item.ref });
      const sure = /sure (\d+)/.exec(JSON.stringify(item) + (read.get(item.ref) ?? ""))?.[1];
      return sure ? use("research_add", { refs: [item.ref], title: item.title, body: "x", occurred: item.date.slice(0, 10), confidence: Number(sure), question: "Did it?" }) : use("research_skip", { refs: [item.ref], note: "routine" });
    }
    return { content: [{ type: "text", text: "Done." }], stop_reason: "end_turn" };
  });
}

async function setup(google = new FakeGoogle()) {
  const data = process.env.LLACER_DATA = await mkdtemp(path.join(os.tmpdir(), "llacer-data-"));
  const v = await tempVault();
  await new Research(v).ensureFiles();
  const dir = path.join(v.root, ".llacer", "research");
  let worker: Worker | undefined;
  const claude = new ClaudeCodeEngine({ claude: [process.execPath, FAKE_CLAUDE], onClose: (c) => worker?.conversationClosed(c) });
  const server = new LlacerServer(v, {
    webRoot: path.join(data, "no-web"), accounts: { fetch: google.fetch, box, sleep: async () => {} },
    research: { usage: async () => FREE, lastSession: () => null, checkConnector: (id) => claude.checkConnector(id) },
  });
  await server.start(0);
  const cookie = (await fetch(server.launchUrl, { redirect: "manual" })).headers.get("set-cookie")!.split(";")[0];
  const api = async (method: string, p: string, body?: unknown): Promise<{ status: number; data: any }> => {
    const res = await fetch(`${server.origin}/api${p}`, { method, headers: { cookie, "Content-Type": "application/json", "x-llacer": "1" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  const view = async (): Promise<ResearchView> => (await api("GET", "/research")).data;
  const source = async (id: string) => (await view()).sources.find((x) => x.id === id)!;
  /** What answers from now on: Claude Code, or only an API key. */
  const engine = async (which: "claude" | ApiEngine) => {
    worker?.stop();
    worker = new Worker({ url: server.origin, token: server.workerToken, engine: which === "claude" ? claude : new EngineRouter({ claudeCode: new ClaudeCodeEngine({ claude: path.join(data, "no-such-claude") }), api: which }) });
    void worker.run();
    await until("the worker is there", () => server.jobs.workerOnline && (which === "claude" ? server.jobs.engine.ok : !!server.jobs.engine.api && !server.jobs.engine.ok));
  };
  const connect = async (services: string[], more: object = {}) => {
    await api("PUT", "/accounts/client/google", CLIENT);
    const { url } = (await api("POST", "/accounts/connect", { provider: "google", services, ...more })).data;
    assert.equal((await fetch(google.signIn(url))).status, 200);
    return (await api("GET", "/accounts")).data.accounts[0];
  };
  const run = async () => {
    const { status, data: r } = await api("POST", "/research/run");
    assert.equal(status, 200, r?.error);
    await until("the run ends", async () => !(await view()).run && !!(await view()).last);
    return (await view()).last!;
  };
  const read = (name: string) => readFile(path.join(dir, name), "utf8");
  const ledger = async (name: string): Promise<any[]> => (await read(`ledger/${name}.jsonl`).catch(() => "")).split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const cursors = async () => JSON.parse(await read("cursors.json"));
  /** As if research had been here before. */
  const before = async (name: string, refs: string[], cursor: object) => {
    await mkdir(path.join(dir, "ledger"), { recursive: true });
    await writeFile(path.join(dir, "ledger", `${name}.jsonl`), refs.map((ref) => JSON.stringify({ ref, outcome: "skipped" })).join("\n") + (refs.length ? "\n" : ""));
    await writeFile(path.join(dir, "cursors.json"), JSON.stringify({ ...await cursors(), [name]: cursor }));
  };
  const jobs = () => (server.jobs as any).jobs.size as number;
  return { data, v, google, server, api, view, source, engine, connect, run, ledger, cursors, before, jobs, close: async () => { await server.research.stop(); worker?.stop(); await server.stop(); v.close(); } };
}
type Setup = Awaited<ReturnType<typeof setup>>;
const titles = (s: Setup) => s.v.allEntries(false).map((e) => e.meta.title).sort();

test("research accounts: one connected account, with Claude Code and then with only an API key", async () => {
  const s = await setup();
  const log = path.join(s.data, "argv.jsonl");
  const gmail = { name: "claude.ai Gmail", status: "connected", tools: [...CONNECTORS.gmail.allow] };
  Object.assign(process.env, { FAKE_ARGV_LOG: log, FAKE_CONNECTORS: JSON.stringify([gmail]) });
  try {
    s.google.mail = [
      { id: "thread-a", at: ago(2), subject: "Signed the lease, sure 95" }, { id: "thread-b", at: ago(3), subject: "Newsletter" },
      { id: "thread-c", at: ago(4), subject: "Please open", text: "It's booked, sure 60. See https://example.com/reset?t=secret" },
    ];
    s.google.events = [{ id: "dinner", summary: "Dinner, sure 91", start: { dateTime: localIso(new Date(ago(5))) } }];
    await s.engine("claude");
    await s.connect(["gmail", "calendar"]);
    const first = await s.run();
    assert.deepEqual([first.added, first.asked, first.skipped, first.stopped], [2, 1, 1, undefined]);
    assert.deepEqual(titles(s), ["Dinner, sure 91", "Please open", "Signed the lease, sure 95"]);
    const sources = s.v.allEntries(false).flatMap((e) => e.meta.sources!);
    assert.deepEqual(sources.filter((x) => x.type === "gmail").map((x) => x.title), [undefined, undefined], "no subject in a public entry's sources");
    assert.equal(sources.find((x) => x.type === "calendar")!.title, "Dinner, sure 91");
    const runs = (await readFile(log, "utf8")).trim().split("\n").map((l) => JSON.parse(l));
    assert.ok(runs.every((r) => r.args.includes("--strict-mcp-config")), "never through the Claude account's connectors");
    assert.deepEqual(runs.map((r) => /research_open/.test(r.args.join(" "))), [true, false], "only for email");
    assert.ok(!(await s.source("gmail")).connector && (await s.source("gmail")).finished);
    assert.deepEqual((await s.cursors()).gmail.account, KEY);

    // The same sign-in, with nothing changed but the engine, a week later: one email is new.
    const fake = apiModel();
    s.google.mail.push({ id: "thread-d", at: ago(1), subject: "Got the job, please open", text: "Truly, sure 97. https://example.com/token" });
    await s.api("PATCH", "/research", { use_api: true });
    const c = await s.cursors();
    await writeFile(path.join(s.v.root, ".llacer", "research", "cursors.json"), JSON.stringify({ ...c, gmail: { ...c.gmail, forward: localIso(new Date(ago(6))) } }));
    await s.engine(new ApiEngine({ client: fake }));
    const second = await s.run();
    assert.deepEqual([second.added, second.asked, second.skipped, second.stopped], [1, 0, 0, undefined]);
    assert.ok(titles(s).includes("Got the job, please open"));
    assert.equal(s.google.asked.filter((a) => a.form?.get("grant_type") === "authorization_code").length, 1, "no signing in again");
    const sent = JSON.stringify(fake.calls);
    assert.ok(sent.includes("Truly, sure 97") && !sent.includes("example.com/token"), "no link reaches the model");
    assert.ok(!/access-\d|refresh-\d|maya@example\.com's/.test(sent));
    assert.equal((await s.ledger("gmail")).length, 4, "nothing twice");
  } finally {
    delete process.env.FAKE_ARGV_LOG;
    delete process.env.FAKE_CONNECTORS;
    await s.close();
  }
});

test("research accounts: more than 40 in a week take more jobs, and empty weeks take none", async () => {
  const s = await setup();
  try {
    s.google.mail = Array.from({ length: 95 }, (_, i) => ({ id: `mail${i}`, at: ago(10) - i * 60_000, subject: `No ${i}${i === 50 ? " leave" : ""}` }));
    s.google.mail.push({ id: "long-ago", at: ago(100), subject: "x" });
    await s.engine("claude");
    await s.connect(["gmail"]);
    await s.run();
    const ledger = await s.ledger("gmail");
    assert.equal(ledger.length, 96);
    assert.deepEqual(ledger.filter((l) => l.outcome === "deferred").map((l) => l.ref), ["gmail:mail50"], "what's passed over twice is set aside");
    assert.deepEqual(ledger.slice(0, 40).map((l) => l.ref), Array.from({ length: 40 }, (_, i) => `gmail:mail${i}`), "the newest first");
    assert.equal(s.jobs(), 5, "three batches, one again for what was left out, one for the old one");
    assert.equal((await s.cursors()).gmail.backfill_done, true);
    // Again: the server sees that nothing is new.
    await s.run();
    assert.equal(s.jobs(), 5);
  } finally { await s.close(); }
});

test("research accounts: stopped in the middle, the cursor stays", async () => {
  const s = await setup();
  try {
    s.google.mail = [{ id: "one", at: ago(2), subject: "fine" }, { id: "two", at: ago(3), subject: "hang" }];
    await s.engine("claude");
    await s.connect(["gmail"]);
    await s.api("POST", "/research/run");
    await until("it hangs", async () => (await s.ledger("gmail")).length === 1);
    const { backfill } = (await s.cursors()).gmail;
    await s.api("POST", "/research/stop");
    assert.equal((await s.cursors()).gmail.backfill, backfill);
    assert.ok(!(await s.cursors()).gmail.backfill_done);
    s.google.mail[1].subject = "fine too";
    await s.run();
    assert.deepEqual((await s.ledger("gmail")).map((l) => l.ref), ["gmail:one", "gmail:two"], "and goes on from there");
  } finally { await s.close(); }
});

test("research accounts: the mailbox the Claude connector read goes on where it was", async () => {
  const s = await setup();
  try {
    s.google.mail = [{ id: "seen1", at: ago(20), subject: "x" }, { id: "fresh", at: ago(40), subject: "x" }];
    s.google.events = [{ id: "series_1", recurringEventId: "series", summary: "Chess", start: { dateTime: localIso(new Date(ago(9))) } }, { id: "party", summary: "Party", start: { dateTime: localIso(new Date(ago(12))) } }];
    const now = localIso(), back = localIso(new Date(ago(30)));
    await s.before("gmail", ["gmail:deleted", "gmail:seen1"], { forward: now, backfill: back });
    await s.before("calendar", [`calendar:series:${localIso(new Date(ago(9))).slice(0, 10)}`], { forward: now, backfill: now });
    await s.engine("claude");
    await s.connect(["gmail", "calendar"]);
    await s.run();
    const c = await s.cursors();
    assert.deepEqual([c.gmail.account, c.calendar.account, c[`gmail-${KEY}`]], [KEY, KEY, undefined]);
    assert.deepEqual((await s.ledger("gmail")).map((l) => l.ref), ["gmail:deleted", "gmail:seen1", "gmail:fresh"]);
    assert.ok(!s.google.reads("/threads").some((u) => Number(/before:(\d+)/.exec(u.searchParams.get("q") ?? "")?.[1]) * 1000 > ago(29)), "the last month isn't gone through again");
    assert.deepEqual((await s.ledger("calendar")).slice(1).map((l) => l.ref.split(":")[1]), ["party"], "a repeating event noted as its series was seen");
    assert.equal((await s.source("gmail")).reviewed, 3);
  } finally { await s.close(); }
});

test("research accounts: another mailbox gets a ledger of its own", async () => {
  const s = await setup();
  try {
    s.google.mail = [{ id: "mine", at: ago(3), subject: "Moved in, sure 95" }];
    const now = localIso();
    await s.before("gmail", ["gmail:theirs1", "gmail:theirs2"], { forward: now, backfill: "2020-01-01T00:00:00Z", backfill_done: true });
    await s.engine("claude");
    await s.connect(["gmail"]);
    // Not being able to look isn't a no: it's skipped until it can.
    s.google.fail = () => 503;
    await s.run();
    assert.match((await s.source("gmail")).problem!, /too busy/);
    assert.deepEqual(Object.keys(await s.cursors()).filter((k) => k.startsWith("gmail")), ["gmail"]);
    s.google.fail = () => undefined;
    await s.run();
    assert.deepEqual((await s.ledger(`gmail-${KEY}`)).map((l) => l.ref), [`gmail:${KEY}.mine`]);
    assert.equal((await s.ledger("gmail")).length, 2);
    const c = await s.cursors();
    assert.deepEqual([c.gmail.account, c[`gmail-${KEY}`].backfill_done], [undefined, true]);
    assert.deepEqual([(await s.source("gmail")).reviewed, (await s.source("gmail")).finished], [1, true], "Settings counts this one's");
    assert.deepEqual(s.v.allEntries(false)[0].meta.sources!.map((x) => x.ref), [`gmail:${KEY}.mine`]);
  } finally { await s.close(); }
});

test("research accounts: an expired sign-in skips its sources only, and never falls back to Claude's connectors", async () => {
  const s = await setup();
  const gmail = { name: "claude.ai Gmail", status: "connected", tools: [...CONNECTORS.gmail.allow, ...CONNECTORS.gmail.refuse] };
  process.env.FAKE_CONNECTORS = JSON.stringify([gmail]);
  try {
    await s.engine("claude");
    const a = await s.connect(["gmail"]);
    // A repository, not documents: those are read on Windows only.
    const repos = await mkdtemp(path.join(os.tmpdir(), "llacer-repos-")), repo = path.join(repos, "hobby-bot");
    const when = new Date(ago(2)).toISOString();
    const who = { GIT_AUTHOR_NAME: "Maya Ortiz", GIT_AUTHOR_EMAIL: "maya@example.com", GIT_COMMITTER_NAME: "Maya Ortiz", GIT_COMMITTER_EMAIL: "maya@example.com", GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when };
    execFileSync("git", ["init", "-q", repo]);
    execFileSync("git", ["-C", repo, "commit", "-q", "--allow-empty", "-m", "fix typo"], { env: { ...process.env, ...who } });
    const research = new Research(s.v), cfg = await research.sources();
    cfg.git.author_patterns = ["Maya Ortiz"]; // not whoever runs the tests
    await writeFile(path.join(research.dir, "sources.yaml"), YAML.stringify(cfg));
    await s.api("PATCH", "/research", { sources: { git: { folders: [repos] }, calendar: { on: true } } });
    s.google.fail = () => 401;
    s.google.tokenError = "invalid_grant";
    const last = await s.run();
    assert.equal(last.stopped, undefined, "the run went on");
    assert.deepEqual([(await s.source("gmail")).problem, (await s.source("gmail")).account!.state], ["Google sign-in has expired.", "expired"]);
    assert.equal((await s.source("calendar")).problem, "Not allowed. Reconnect to allow it.");
    assert.equal((await s.source("git")).problem, undefined);
    assert.equal((await s.ledger("git")).length, 1, "the others were read");
    await s.run();
    assert.ok(!(await s.ledger("gmail")).some((l) => l.ref === "gmail:thread0001"), "the connector's fake thread never shows");

    // Connected again: it goes on. Disconnected: off, until the user turns it on, and then through Claude.
    s.google.fail = () => undefined;
    s.google.tokenError = null;
    s.google.mail = [{ id: "back", at: ago(1), subject: "x" }];
    await s.connect(["gmail"], { reconnect: a.id });
    assert.equal((await s.source("gmail")).problem, undefined);
    await s.run();
    assert.deepEqual((await s.ledger("gmail")).map((l) => l.ref), ["gmail:back"]);
    await s.api("DELETE", `/accounts/${a.id}`);
    assert.deepEqual([(await s.source("gmail")).on, (await s.source("gmail")).connector], [false, true]);
  } finally {
    delete process.env.FAKE_CONNECTORS;
    await s.close();
  }
});

test("research accounts: disconnecting during a run ends that source, and the run goes on", async () => {
  const s = await setup();
  process.env.FAKE_CONNECTORS = JSON.stringify([{ name: "claude.ai Gmail", status: "connected", tools: [...CONNECTORS.gmail.allow, ...CONNECTORS.gmail.refuse] }]);
  try {
    await s.engine("claude");
    const a = await s.connect(["gmail"]);
    let gone: Promise<unknown> | undefined;
    s.google.mail = [{ id: "one", at: ago(2), subject: "x" }];
    s.google.fail = (url) => { if (url.pathname.endsWith("/threads/one")) gone ??= s.api("DELETE", `/accounts/${a.id}`); return undefined; };
    const last = await s.run();
    await gone;
    assert.ok(gone);
    assert.equal(last.failed, undefined);
    assert.ok(!(await s.ledger("gmail")).some((l) => l.ref === "gmail:thread0001"), "it isn't read through Claude instead");
    assert.equal((await s.source("gmail")).on, false);
  } finally {
    delete process.env.FAKE_CONNECTORS;
    await s.close();
  }
});

test("research accounts: Google Contacts go into the records without a model, whole when one changed", async () => {
  const s = await setup();
  try {
    const priya = { names: [{ displayName: "Priya Raman", givenName: "Priya", familyName: "Raman" }], emailAddresses: [{ value: "priya@example.com" }] };
    s.google.people = [priya, { names: [{ displayName: "Theo Marsh", givenName: "Theo", familyName: "Marsh" }] }];
    await s.engine("claude");
    await s.connect(["google_contacts"]);
    assert.equal((await s.run()).stopped, undefined);
    assert.equal(s.jobs(), 0, "no model reads them");
    assert.deepEqual(s.v.getTopic("priya-raman")!.meta.emails, [{ value: "priya@example.com" }]);
    assert.equal((await s.ledger("google_contacts")).length, 2);
    await s.run();
    assert.equal((await s.ledger("google_contacts")).length, 2, "nothing changed");
    priya.emailAddresses[0].value = "priya.raman@example.com";
    await s.run();
    assert.deepEqual(s.v.getTopic("priya-raman")!.meta.emails, [{ value: "priya.raman@example.com" }]);
    assert.ok(s.v.getTopic("theo-marsh"));
    priya.emailAddresses[0].value = "priya@example.com";
    await s.run();
    assert.deepEqual(s.v.getTopic("priya-raman")!.meta.emails, [{ value: "priya@example.com" }], "changed back is a change too");
    assert.equal((await s.ledger("google_contacts")).length, 4);
    assert.equal((await s.source("google_contacts")).problem, undefined);
  } finally { await s.close(); }
});

test("research accounts: research_open reads only the batch's own emails, 20 at most", async () => {
  const v = await tempVault();
  const items = new Map([["gmail:one", { ref: "gmail:one", date: "2026-03-01", title: "x" }]]);
  const opened: string[] = [];
  const batch = new ResearchBatch({ vault: v, research: new Research(v), runId: "R", source: "gmail", items, open: async (ref) => { opened.push(ref); return "text"; } });
  await assert.rejects(batch.read("gmail:two"), /Not a ref of this batch/);
  for (let i = 0; i < MAX_OPENS; i++) assert.equal(await batch.read("gmail:one"), "text");
  await assert.rejects(batch.read("gmail:one"), /20 emails opened/);
  assert.equal(opened.length, 20);
  await batch.close();
  await assert.rejects(batch.read("gmail:one"), /over/);
  assert.equal(ALL.length, 3);
  v.close();
});
