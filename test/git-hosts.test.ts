// Reading commits from GitHub (src/core/git-hosts.ts), against a stand-in on this computer.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { inspect } from "node:util";
import { HostError } from "../src/core/git-hosts.ts";
import { FakeGitHub, fakeToken, sha } from "./fixtures/fake-github.ts";

const gh = new FakeGitHub();
const TOKEN = fakeToken("SECRET");
before(() => gh.start());
after(() => gh.stop());
beforeEach(() => {
  gh.tokens = new Map([[TOKEN, { login: "maya-ortiz" }]]);
  gh.faults = [];
  gh.asked = [];
  gh.expires = undefined;
  gh.repos = [
    { id: 1, owner: "maya-ortiz", name: "robot-arm", pushed: "2026-02-01T00:00:00Z", commits: [
      { sha: sha(1), date: "2026-01-03T10:00:00Z", message: "Add a gripper\n\nWith details nobody needs." },
      { sha: sha(2), date: "2026-01-04T10:00:00Z", message: "Merge it", parents: 2 },
      { sha: sha(3), date: "2026-01-05T10:00:00Z", message: "Theo's", author: "theo-r" },
      { sha: sha(4), date: "2026-01-06T10:00:00Z", message: "Nobody's", author: null },
      { sha: sha(5), date: "2026-01-07T10:00:00Z", message: "Undated", noAuthor: true },
      { sha: sha(6), date: "2026-01-08T10:00:00Z", message: "First", parents: 0 },
    ] },
    { id: 2, owner: "northwind-labs", name: "billing-api", private: true, commits: [] },
    { id: 3, owner: "maya-ortiz", name: "fork", fork: true, archived: true, empty: true, commits: [] },
  ];
});
const robot = { owner: "maya-ortiz", name: "robot-arm" };
const fails = async (p: Promise<unknown>, kind: string) => {
  const err: any = await p.then(() => assert.fail("it worked"), (e) => e);
  assert.ok(err instanceof HostError, String(err));
  assert.equal(err.kind, kind);
  assert.doesNotMatch(inspect(err), /SECRET|127\.0\.0\.1/);
  return err as HostError;
};

test("github: every page, and only dates and first lines of the user's own commits", async () => {
  const h = gh.host(TOKEN);
  assert.equal(await h.whoAmI(), "maya-ortiz");
  const repos = await h.repos();
  assert.deepEqual(repos.map((r) => [r.id, r.owner, r.private, r.fork, r.archived, r.branch]), [[1, "maya-ortiz", false, false, false, "main"], [2, "northwind-labs", true, false, false, "main"], [3, "maya-ortiz", false, true, true, "main"]]);
  assert.deepEqual(await h.commits(robot, "maya-ortiz"), [
    { sha: sha(1), date: "2026-01-03T10:00:00Z", subject: "Add a gripper" }, { sha: sha(6), date: "2026-01-08T10:00:00Z", subject: "First" },
  ], "no merges, nobody else's, and nothing else of the answer");
  assert.deepEqual((await h.commits(robot, "maya-ortiz", new Date("2026-01-08T00:00:00Z"))).map((c) => c.sha), [sha(6)]);
  assert.deepEqual(await h.commits({ owner: "maya-ortiz", name: "fork" }, "maya-ortiz"), [], "an empty repository");
  assert.ok(gh.asked.length > 6, "pages were followed");
  for (const a of gh.asked) assert.match(a, /^GET \/(user|user\/repos\?.*|repos\/[\w-]+\/[\w-]+\/commits\?.*)$/);
  assert.doesNotMatch(inspect(h, { depth: 9, showHidden: true }) + JSON.stringify(h), /SECRET/);
});

test("github: when the token ends", async () => {
  const h = gh.host(TOKEN);
  await h.whoAmI();
  assert.equal(h.expires, undefined);
  gh.expires = "2027-03-12 14:20:00 UTC";
  await h.whoAmI();
  assert.equal(h.expires, "2027-03-12T14:20:00.000Z");
  gh.expires = "2027-03-12 14:20:00 -0500";
  await h.whoAmI();
  assert.equal(h.expires, "2027-03-12T19:20:00.000Z");
});

test("github: a redirect is followed at GitHub only, and only to what llacer reads", async () => {
  const seen: string[] = [];
  const elsewhere = createServer((req, res) => { seen.push(String(req.headers.authorization)); res.end("[]"); });
  await new Promise<void>((r) => elsewhere.listen(0, "127.0.0.1", r));
  try {
    const to = (location: string) => { gh.faults = [{ path: /robot-arm/, status: 301, headers: { location } }]; };
    to(`${gh.origin}/repositories/1/commits?author=maya-ortiz`);
    assert.equal((await gh.host(TOKEN).commits(robot, "maya-ortiz")).length, 2, "a renamed repository");
    for (const bad of [`http://127.0.0.1:${(elsewhere.address() as any).port}/repositories/1/commits`, `${gh.origin}/repos/maya-ortiz/robot-arm/contents/x`, `${gh.origin}/user/emails`, "file:///etc/hosts"]) {
      to(bad);
      gh.asked = [];
      await fails(gh.host(TOKEN).commits(robot, "maya-ortiz"), "denied");
      assert.equal(gh.asked.length, 1);
    }
    to(`${gh.origin}/repos/maya-ortiz/robot-arm/commits`);
    await fails(gh.host(TOKEN).commits(robot, "maya-ortiz"), "unreachable"); // round and round
    assert.deepEqual(seen, [], "the token went nowhere else");
  } finally { elsewhere.close(); }
});

test("github: each thing that can go wrong", async () => {
  await fails(gh.host(fakeToken("SECRET")).whoAmI(), "refused");
  const fault = (status: number, headers?: Record<string, string>, times?: number) => { gh.asked = []; gh.faults = [{ path: /commits/, status, headers, times }]; };
  const commits = (o = {}) => gh.host(TOKEN, o).commits(robot, "maya-ortiz");
  const now = () => 1_000_000_000_000;
  fault(403, { "retry-after": "90" });
  assert.equal((await fails(commits({ now }), "limited")).until, now() + 90_000);
  assert.equal(gh.asked.length, 1, "it doesn't insist");
  fault(403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(now() / 1000 + 600) });
  assert.equal((await fails(commits({ now }), "limited")).until, now() + 600_000);
  fault(429);
  assert.equal((await fails(commits({ now }), "limited")).until, now() + 60_000);
  for (const status of [403, 404, 451]) { fault(status, { "x-ratelimit-remaining": "12" }); await fails(commits(), "denied"); }
  fault(502);
  await fails(commits(), "unreachable");
  assert.equal(gh.asked.length, 2, "one retry");
  fault(502, {}, 1);
  assert.equal((await commits()).length, 2, "the retry worked");
  gh.faults = [{ path: /commits/, status: 0, hang: true }];
  await fails(commits({ timeoutMs: 40 }), "unreachable");
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 30);
  await fails(gh.host(TOKEN).commits(robot, "maya-ortiz", undefined, stop.signal), "unreachable");
  await fails(gh.host(TOKEN, { base: "http://127.0.0.1:1" }).whoAmI(), "unreachable");
});
