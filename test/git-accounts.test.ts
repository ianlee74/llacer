// The GitHub accounts research reads through (src/server/git-accounts.ts), against a stand-in for GitHub.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { readCredential } from "../src/core/credentials.ts";
import { walk } from "../src/core/util.ts";
import { GitAccounts, type GitConnection, type Store } from "../src/server/git-accounts.ts";
import { FakeGitHub, fakeToken, sha, type FakeCommit } from "./fixtures/fake-github.ts";

const DAY = 86_400_000;
const gh = new FakeGitHub();
const TOKEN = fakeToken("SECRET");
let now = Date.parse("2026-06-01T12:00:00Z");
before(() => gh.start());
after(() => gh.stop());
const commit = (n: number, date: string, over: Partial<FakeCommit> = {}): FakeCommit => ({ sha: sha(n), date: `${date}T10:00:00Z`, message: `change ${n}`, ...over });
beforeEach(() => {
  now = Date.parse("2026-06-01T12:00:00Z");
  gh.tokens = new Map([[TOKEN, { login: "maya-ortiz" }]]);
  Object.assign(gh, { faults: [], asked: [], expires: undefined });
  gh.repos = [
    { id: 1, owner: "maya-ortiz", name: "robot-arm", commits: [commit(1, "2026-01-03"), commit(2, "2026-05-30")] },
    { id: 2, owner: "northwind-labs", name: "billing-api", private: true, commits: [commit(3, "2026-02-03")] },
    { id: 3, owner: "maya-ortiz", name: "garden-notes", commits: [commit(4, "2026-03-03")] },
  ];
});

async function setup() {
  const data = process.env.LLACER_DATA = await mkdtemp(path.join(os.tmpdir(), "llacer-data-"));
  const dir = path.join(data, "research-git");
  let all: GitConnection[] = [];
  const store: Store = { read: async () => structuredClone(all), edit: async (change) => { const x = structuredClone(all); all = change(x) ?? x; } };
  const git = new GitAccounts({ dir: () => dir, host: (t) => gh.host(t), now: () => now });
  let runs = 0;
  const sync = async (run = `r${++runs}`) => {
    for (;;) { const s = await git.sync(store, run); if (s.finished) return s; }
  };
  /** The commits a scan gets, by repository. */
  const read = async () => Object.fromEntries((await git.forScan(store)).filter((r) => r.read !== "off").map((r) => [r.name, r.commits.map((c) => c.sha.replace(/^a+/, "")).sort()]));
  const cached = async (id: string) => (await readdir(path.join(dir, id)).catch(() => [])).sort();
  return { data, dir, git, store, sync, read, cached, connect: async (token = TOKEN) => { await git.connect(store, token); return all.at(-1)!.id; }, get all() { return all; } };
}

test("accounts: a token is checked before anything is sent, and then with GitHub", async () => {
  const s = await setup();
  for (const [token, why] of [["ghp_abcdefghijklmnopqrstuvwxyz0123456789", /can usually change your repositories/], ["gho_x", /can usually change/], ["0123456789abcdef0123456789abcdef01234567", /can usually change/], ["hunter2", /isn't a GitHub token/], [undefined, /isn't a GitHub token/], [`${TOKEN}\r\nX: y`, /isn't a GitHub token/]] as const) {
    await assert.rejects(s.git.connect(s.store, token), why);
  }
  assert.deepEqual(gh.asked, [], "nothing was sent anywhere");
  await assert.rejects(s.git.connect(s.store, fakeToken("OTHER")), /doesn't accept this token/);
  gh.tokens.set(TOKEN, { login: "maya-ortiz", repos: [] });
  await assert.rejects(s.git.connect(s.store, TOKEN), /can't see any repositories/);
  gh.faults = [{ path: /./, status: 503 }];
  await assert.rejects(s.git.connect(s.store, TOKEN), /Couldn't reach GitHub\. Try again\./);
  assert.deepEqual([s.all, await walk(s.data, () => true)], [[], []], "nothing is kept");
});

test("accounts: connecting covers the user's own repositories, and lists the others", async () => {
  const s = await setup();
  gh.expires = "2027-03-12 14:20:00 UTC";
  const id = await s.connect(` ${TOKEN}\n`);
  assert.equal(await readCredential(`github-${id}`), TOKEN);
  const [before] = await s.git.view(s.all);
  assert.deepEqual(before, { id, login: "maya-ortiz", state: "ok", expires: "2027-03-12T14:20:00.000Z", owners: ["maya-ortiz", "northwind-labs"], read: 2, left_out: 1, undecided: true });
  await s.sync();
  assert.deepEqual(await s.read(), { "robot-arm": ["1", "2"], "garden-notes": ["4"] });
  assert.ok(!gh.commitsAsked().includes("northwind-labs/billing-api"), "what's left out is never asked for");
  assert.equal((await s.git.view(s.all))[0].synced, true);
  const cache = await readFile(path.join(s.dir, id, "1.json"), "utf8");
  assert.deepEqual(JSON.parse(cache).commits[0], [sha(1), "2026-01-03T10:00:00Z", "change 1"]);
  if (process.platform !== "win32") assert.equal((await stat(path.join(s.dir, id, "1.json"))).mode & 0o777, 0o600);
  for (const f of await walk(s.data, () => true)) if (!f.includes("credentials")) assert.doesNotMatch(await readFile(f, "utf8"), /SECRET/);
  assert.doesNotMatch(JSON.stringify(s.all), /SECRET/);
});

test("accounts: only what changed is asked for, and a late merge is still found", async () => {
  const s = await setup();
  await s.connect();
  await s.sync();
  gh.asked = [];
  await s.sync();
  assert.deepEqual(gh.commitsAsked(), [], "nothing was pushed");
  // An old commit comes in through a merge: it's older than the last look, by less than 90 days.
  now += 5 * DAY;
  gh.repos[0].commits.push(commit(5, "2026-04-20"), commit(6, "2026-06-05"), commit(7, "2026-01-10"));
  gh.repos[0].pushed = "2026-06-05T00:00:00Z";
  gh.repos.push({ id: 4, owner: "maya-ortiz", name: "brand-new", commits: [commit(8, "2026-06-04")] });
  await s.sync();
  assert.match(gh.asked.find((a) => a.includes("robot-arm"))!, /since=2026-03-03T12/);
  assert.deepEqual([...new Set(gh.commitsAsked())].sort(), ["maya-ortiz/brand-new", "maya-ortiz/robot-arm"]);
  assert.deepEqual(await s.read(), { "robot-arm": ["1", "2", "5", "6"], "garden-notes": ["4"], "brand-new": ["8"] }, "a new repository is there by itself");
  // Everything is read again after 30 days, so the older one turns up too.
  now += 26 * DAY;
  await s.sync();
  assert.deepEqual((await s.read())["robot-arm"], ["1", "2", "5", "6", "7"]);
  // Another default branch is another history.
  gh.asked = [];
  Object.assign(gh.repos[0], { branch: "next", commits: [commit(9, "2026-01-01")] });
  await s.sync();
  assert.deepEqual((await s.read())["robot-arm"], ["9"]);
});

test("accounts: a look that's cut off keeps what's finished, and goes on", async () => {
  const s = await setup();
  const id = await s.connect();
  gh.repos[2].commits = Array.from({ length: 5 }, (_, i) => commit(i + 10, "2026-05-01"));
  gh.faults = [{ path: /garden-notes.*page=2/, status: 500 }];
  const { problems } = await s.sync();
  assert.deepEqual(problems, ["Couldn't reach GitHub. What was read before is still used."]);
  assert.deepEqual(await s.cached(id), ["1.json", "repos.json"], "robot-arm is done; half of garden-notes isn't kept");
  gh.faults = [];
  gh.asked = [];
  await s.sync();
  assert.deepEqual([...new Set(gh.commitsAsked())], ["maya-ortiz/garden-notes"]);
  assert.equal((await s.read())["garden-notes"].length, 5);
  // Stopped by the user: it throws, and what was there stays.
  gh.repos[0].pushed = "2026-06-01T01:00:00Z";
  gh.faults = [{ path: /commits/, status: 0, hang: true }];
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 50);
  await assert.rejects(s.git.sync(s.store, "stopped", { signal: stop.signal }));
  assert.deepEqual((await s.read())["robot-arm"], ["1", "2"]);
});

test("accounts: what to read, by owner and by repository", async () => {
  const s = await setup();
  const id = await s.connect();
  const list = await s.git.repos(s.store, id);
  assert.deepEqual(list.owners.map((o) => [o.owner, o.you, o.choice, o.picked, o.repos.map((r) => [r.id, r.name, r.choice])]), [
    ["maya-ortiz", true, "include", false, [["3", "garden-notes", null], ["1", "robot-arm", null]]], ["northwind-labs", undefined, "off", false, [["2", "billing-api", null]]],
  ]);
  const choices = async () => Object.fromEntries((await s.git.forScan(s.store)).map((r) => [r.name, [r.read, r.picked]]));
  assert.deepEqual(await choices(), { "robot-arm": ["include", false], "billing-api": ["off", false], "garden-notes": ["include", false] });
  for (const bad of [{ owners: { "someone-else": "off" } }, { repos: { 99: "off" } }, { owners: { "maya-ortiz": "high" }, repos: { 1: "all" } }, { repos: [] }, { owners: null }, JSON.parse('{"owners":{"__proto__":"off"}}')]) {
    await assert.rejects(s.git.choose(s.store, id, bad as any));
  }
  assert.deepEqual([s.all[0].owners, s.all[0].repos], [undefined, undefined], "all or none");
  await s.sync();
  await s.git.choose(s.store, id, { owners: { "Northwind-Labs": "high", "maya-ortiz": "off" }, repos: { 1: "include" } });
  assert.deepEqual(await choices(), { "robot-arm": ["include", true], "billing-api": ["high", true], "garden-notes": ["off", true] }, "a repository's own choice comes first");
  assert.deepEqual(await s.cached(id), ["1.json", "repos.json"], "what's left out is forgotten");
  gh.asked = [];
  await s.sync();
  assert.deepEqual(gh.commitsAsked(), ["northwind-labs/billing-api"]);
  assert.equal((await s.git.view(s.all))[0].undecided, undefined);
  await s.git.choose(s.store, id, { owners: { "maya-ortiz": null }, repos: { 1: null } });
  assert.deepEqual((await choices())["garden-notes"], ["include", false], "back to the default");
});

test("accounts: a renamed repository keeps its history, and one that's gone is forgotten", async () => {
  const s = await setup();
  const id = await s.connect();
  await s.git.choose(s.store, id, { repos: { 1: "high" } });
  await s.sync();
  gh.repos[0].name = "arm";
  gh.repos.splice(2, 1);
  await s.sync();
  const [arm] = await s.git.forScan(s.store);
  assert.deepEqual([arm.id, arm.names, arm.read, arm.commits.length], ["github.com#1", ["github.com/maya-ortiz/arm", "github.com/maya-ortiz/robot-arm"], "high", 2]);
  assert.deepEqual(await s.cached(id), ["1.json", "repos.json"]);
  Object.assign(gh.repos[0], { owner: "northwind-labs" });
  await s.git.choose(s.store, id, { repos: { 1: null } });
  await s.sync();
  assert.equal((await s.git.forScan(s.store))[0].read, "off", "moved to another owner: that owner's choice");
});

test("accounts: a token that stops working, and a new one", async () => {
  const s = await setup();
  const id = await s.connect();
  await s.sync();
  gh.tokens.delete(TOKEN);
  gh.repos[0].pushed = "2026-06-01T02:00:00Z";
  await s.sync();
  assert.equal((await s.git.view(s.all))[0].state, "expired");
  assert.deepEqual((await s.read())["robot-arm"], ["1", "2"], "what was read before is still used");
  gh.asked = [];
  await s.sync();
  assert.deepEqual(gh.asked, [], "no more requests with it");
  // Not another account's, nor one for another owner: nothing changes.
  const theo = fakeToken("THEO"), org = fakeToken("ORG"), fresh = fakeToken("FRESH");
  gh.tokens.set(theo, { login: "theo-r" }).set(org, { login: "maya-ortiz", repos: [9] }).set(fresh, { login: "Maya-Ortiz" });
  gh.repos.push({ id: 9, owner: "acme", name: "site", commits: [] });
  await s.git.choose(s.store, id, { repos: { 3: "high" } });
  const before = structuredClone(s.all);
  await assert.rejects(s.git.reconnect(s.store, id, theo), /That's a different account: theo-r, not maya-ortiz/);
  await assert.rejects(s.git.reconnect(s.store, id, org), /doesn't reach the repositories read here before/);
  assert.deepEqual([s.all, await readCredential(`github-${id}`), await s.cached(id)], [before, TOKEN, ["1.json", "3.json", "repos.json"]]);
  await s.git.reconnect(s.store, id, fresh);
  assert.deepEqual([(await s.git.view(s.all))[0].state, await readCredential(`github-${id}`), s.all[0].repos], ["ok", fresh, { 3: "high" }]);
  // One that can't be opened here counts as expired, and its file stays.
  const file = path.join(s.data, "credentials", `github-${id}`);
  await writeFile(file, JSON.stringify({ stored: "sealed", value: "x" }));
  await s.sync();
  assert.equal((await s.git.view(s.all))[0].state, "expired");
  assert.match(await readFile(file, "utf8"), /sealed/);
  await assert.rejects(s.git.reconnect(s.store, "nope", fresh), /isn't connected/);
});

test("accounts: a limit, and repositories that refuse", async () => {
  const s = await setup();
  const id = await s.connect();
  gh.faults = [{ path: /robot-arm\/commits/, status: 404 }];
  assert.deepEqual((await s.sync()).problems, ["1 repository couldn't be read through maya-ortiz."]);
  assert.deepEqual(await s.cached(id), ["3.json", "repos.json"], "the other one was read");
  gh.faults = [{ path: /commits/, status: 403, headers: { "retry-after": "600" } }];
  await s.git.choose(s.store, id, { owners: { "northwind-labs": "include" } });
  gh.asked = [];
  const { problems } = await s.sync();
  assert.equal(problems.length, 1);
  assert.match(problems[0], /^GitHub asked llacer to wait until .+\. The other repositories are read next time\.$/);
  assert.equal(gh.commitsAsked().length, 1, "it stops there");
  gh.faults = [];
  await s.sync();
  assert.deepEqual(Object.keys(await s.read()).length, 3);
});

test("accounts: two tokens of one login, and one repository through both", async () => {
  const s = await setup();
  const mine = fakeToken("MINE"), org = fakeToken("ORG");
  gh.tokens.set(mine, { login: "maya-ortiz", repos: [1, 3] }).set(org, { login: "maya-ortiz", repos: [1, 2] });
  const a = await s.connect(mine), b = await s.connect(org);
  assert.notEqual(a, b);
  assert.deepEqual((await s.git.view(s.all)).map((x) => x.owners), [["maya-ortiz"], ["maya-ortiz", "northwind-labs"]]);
  assert.equal(await s.git.nameOf(s.all[1], s.all), "maya-ortiz · maya-ortiz, northwind-labs");
  await s.sync();
  assert.deepEqual([...new Set(gh.commitsAsked())].sort(), ["maya-ortiz/garden-notes", "maya-ortiz/robot-arm"]);
  assert.deepEqual([await s.cached(a), await s.cached(b)], [["1.json", "3.json", "repos.json"], ["repos.json"]], "read once");
  await s.git.choose(s.store, b, { repos: { 1: "high" } });
  const one = async () => (await s.git.forScan(s.store)).find((r) => r.id === "github.com#1")!;
  assert.equal((await one()).read, "high", "a choice counts wherever it was made");
  await s.git.choose(s.store, a, { repos: { 1: "include" } });
  assert.equal((await one()).read, "high", "the stricter of two");
  // Taking the first away: the second goes on with what it lists.
  await s.git.disconnect(s.store, a);
  assert.deepEqual([await s.cached(a), await readCredential(`github-${a}`), s.all.map((c) => c.id)], [[], undefined, [b]]);
  await s.sync();
  assert.deepEqual(await s.read(), { "robot-arm": ["1", "2"] });
});

test("accounts: disconnected while it's being read, nothing is written for it any more", async () => {
  const s = await setup();
  const id = await s.connect();
  gh.faults = [{ path: /robot-arm\/commits/, status: 0, hang: true }];
  const stop = new AbortController();
  const going = s.git.sync(s.store, "r", { signal: stop.signal }).catch(() => {});
  while (!gh.asked.some((a) => a.includes("robot-arm/commits"))) await new Promise((r) => setTimeout(r, 5));
  await s.git.disconnect(s.store, id);
  gh.faults = [];
  stop.abort();
  await going;
  await s.sync();
  assert.deepEqual(await walk(s.data, () => true), []);
});
