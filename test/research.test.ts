import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFile, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import YAML from "yaml";
import { batchMessage } from "../src/agent/research-prompt.ts";
import { gitDirOf, parseRemote, remoteOf } from "../src/core/git-remotes.ts";
import { Research, dateFromName, type AccountRepo, type Candidate } from "../src/core/research.ts";
import { localIso } from "../src/core/time.ts";
import { toPosix } from "../src/core/util.ts";
import { ResearchBatch } from "../src/server/research-mcp.ts";
import { tempVault } from "./helpers.ts";

test("photo dates from file names", () => {
  assert.equal(dateFromName("20240512_143000.jpg"), "2024-05-12T14:30:00");
  assert.equal(dateFromName("IMG_20240512_143000123.jpg"), "2024-05-12T14:30:00");
  assert.equal(dateFromName("2023-10-08 Beach Day.jpg"), "2023-10-08T12:00:00");
  assert.equal(dateFromName("Garden Bench.jpg"), undefined);
});

test("research: git scan, ledger dedupe, lock, resume from checkpoint", async () => {
  const v = await tempVault();
  const r = new Research(v);
  await r.ensureFiles();

  // A throwaway repo with commits on two days.
  const reposRoot = await mkdtemp(path.join(os.tmpdir(), "llacer-repos-"));
  const repo = path.join(reposRoot, "hobby-bot");
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { env: { ...process.env, GIT_AUTHOR_NAME: "Test Author", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test Author", GIT_COMMITTER_EMAIL: "test@example.com" } });
  execFileSync("git", ["init", "-q", repo]);
  const day1 = new Date(Date.now() - 3 * 86400_000).toISOString();
  const day2 = new Date(Date.now() - 1 * 86400_000).toISOString();
  for (const [i, when] of [[1, day1], [2, day1], [3, day2]] as const) {
    await writeFile(path.join(repo, `f${i}.txt`), String(i));
    git("add", ".");
    execFileSync("git", ["-C", repo, "commit", "-qm", `change ${i}`, `--date=${when}`], { env: { ...process.env, GIT_AUTHOR_NAME: "Test Author", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test Author", GIT_COMMITTER_EMAIL: "test@example.com", GIT_COMMITTER_DATE: when } });
  }
  const cfg = await r.sources();
  cfg.git.roots = [reposRoot];
  cfg.git.work_paths = [];
  cfg.git.author_patterns = ["Test Author"];
  await writeFile(path.join(r.dir, "sources.yaml"), YAML.stringify(cfg));

  const run1 = await r.begin();
  await assert.rejects(r.begin(), /still active/);
  // Backfill walks backward from the run start.
  const scan: any = await r.scan("git", { direction: "backfill", budget: 1 });
  assert.equal(scan.candidates.length, 1, "budget respected");
  assert.equal(scan.truncated, true);
  assert.equal(scan.candidates[0].commits, 1, "newest day first while backfilling");
  await r.record(run1.run_id, "git", scan.candidates.map((c: any) => ({ ref: c.ref, outcome: "recorded" })));
  await r.checkpoint("git", scan.checkpoint_after_recording!);
  await r.end(run1.run_id, { note: "simulated crash after one item" });

  // A new run resumes: the reviewed day is not offered again.
  const run2 = await r.begin();
  const scan2: any = await r.scan("git", { direction: "backfill", budget: 10 });
  assert.equal(scan2.candidates.length, 1);
  assert.equal(scan2.candidates[0].commits, 2);
  await r.record(run2.run_id, "git", scan2.candidates.map((c: any) => ({ ref: c.ref, outcome: "skipped" })));
  const again: any = await r.scan("git", { direction: "backfill", budget: 10 });
  assert.equal(again.candidates.length, 0);
  assert.equal(again.already_reviewed, 2);
  await r.end(run2.run_id, {});
  const status = await r.status();
  assert.equal(status.reviewed_items.git, 2);
  assert.equal(status.lock, null);
});

test("research: backfill has no lower date limit and walks newest to oldest", async () => {
  const v = await tempVault();
  const r = new Research(v);
  await r.ensureFiles();
  const reposRoot = await mkdtemp(path.join(os.tmpdir(), "llacer-repos-"));
  const repo = path.join(reposRoot, "old-project");
  execFileSync("git", ["init", "-q", repo]);
  const env = { ...process.env, GIT_AUTHOR_NAME: "Test Author", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test Author", GIT_COMMITTER_EMAIL: "test@example.com" };
  const ages = [3 * 365, 2 * 365, 10]; // days ago, oldest first
  for (const [i, days] of ages.entries()) {
    const when = new Date(Date.now() - days * 86400_000).toISOString();
    await writeFile(path.join(repo, `f${i}.txt`), String(i));
    execFileSync("git", ["-C", repo, "add", "."]);
    execFileSync("git", ["-C", repo, "commit", "-qm", `change ${i}`, `--date=${when}`], { env: { ...env, GIT_COMMITTER_DATE: when } });
  }
  const cfg = await r.sources();
  cfg.git.roots = [reposRoot];
  cfg.git.author_patterns = ["Test Author"];
  await writeFile(path.join(r.dir, "sources.yaml"), YAML.stringify({ ...cfg, backfill_days: 365 }));

  const run = await r.begin();
  assert.equal("backfill_days" in run.sources, false, "the old one-year setting is ignored");
  assert.equal(run.windows.git.backfill.done, false);
  assert.equal(run.windows.git.backfill.newest_first, true);
  assert.equal(run.windows.gmail.backfill.done, false);

  const first: any = await r.scan("git", { direction: "backfill", budget: 2 });
  assert.equal(first.window.from, null, "no lower limit");
  assert.equal(first.candidates.length, 2);
  assert.ok(first.candidates[0].date > first.candidates[1].date, "newest first");
  assert.equal(first.done, false);
  assert.equal(first.remaining, 1);
  await r.record(run.run_id, "git", first.candidates.map((c: any) => ({ ref: c.ref, outcome: "skipped" })));
  await r.checkpoint("git", first.checkpoint_after_recording);

  const last: any = await r.scan("git", { direction: "backfill", budget: 2 });
  assert.equal(last.candidates.length, 1, "the three-year-old commit is still found");
  assert.equal(last.done, true);
  await r.record(run.run_id, "git", last.candidates.map((c: any) => ({ ref: c.ref, outcome: "skipped" })));
  await r.checkpoint("git", last.checkpoint_after_recording);
  assert.equal((await r.cursors()).git.backfill!.slice(0, 10), last.candidates[0].date.slice(0, 10), "cursor reports the oldest day reached");

  // Connector sources finish when the agent says nothing older is left.
  await r.checkpoint("gmail", { backfill_done: true });
  await r.end(run.run_id, {});
  const run2 = await r.begin();
  assert.equal(run2.windows.gmail.backfill.done, true);
  await r.end(run2.run_id, {});
});

// --- One item for a repository's day, however it's seen -------------------------------------------

const DAY = 86400_000;
const ME = { GIT_AUTHOR_NAME: "Maya Ortiz", GIT_AUTHOR_EMAIL: "maya@example.com", GIT_COMMITTER_NAME: "Maya Ortiz", GIT_COMMITTER_EMAIL: "maya@example.com" };
/** Noon, some days ago, so a day's commits stay on one day. */
const noon = (ago: number) => { const d = new Date(Date.now() - ago * DAY); d.setHours(12, 0, 0, 0); return d; };
const dayOf = (d: Date) => localIso(d).slice(0, 10);
type Made = AccountRepo["commits"][number];

/** A checkout with these commits (oldest first), each empty; returns what the account would say of them. */
function checkout(dir: string, commits: [string, Date][], remote?: string): Made[] {
  execFileSync("git", ["init", "-q", dir]);
  if (remote) execFileSync("git", ["-C", dir, "remote", "add", "origin", remote]);
  return commits.map(([subject, at]) => {
    const when = at.toISOString();
    execFileSync("git", ["-C", dir, "commit", "-q", "--allow-empty", "-m", subject], { env: { ...process.env, ...ME, GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when } });
    return { sha: execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(), date: when, subject };
  });
}
const listed = (id: number, name: string, commits: Made[], over: Partial<AccountRepo> = {}): AccountRepo =>
  ({ id: `github.com#${id}`, names: [`github.com/${name}`], name: name.split("/")[1], fork: false, read: "include", picked: false, commits, ...over });
const extra = (sha: string, ago: number, subject = "pushed elsewhere"): Made => ({ sha: sha.padStart(40, "b"), date: noon(ago).toISOString(), subject });

async function desk() {
  const v = await tempVault();
  const r = new Research(v);
  await r.startCursor("git");
  await r.checkpoint("git", { forward: localIso(new Date(Date.now() + 1000)) });
  const base = await r.sources();
  const root = await mkdtemp(path.join(os.tmpdir(), "llacer-repos-"));
  return {
    v, r, root,
    scan: async (accountRepos: AccountRepo[] = [], roots = [root], work_paths: string[] = [], research = r): Promise<Candidate[]> =>
      (await research.scan("git", { direction: "backfill", accountRepos, config: { ...base, git: { ...base.git, roots, author_patterns: ["Maya Ortiz"], work_paths } } }) as any).candidates,
    review: (items: Candidate[]) => r.record("run", "git", items.map((c) => ({ ref: c.ref, also: c.also, outcome: "skipped" }))),
    /** As llacer noted it before accounts: the path only. */
    reviewedBefore: (dir: string, ago: number) => appendFile(path.join(r.dir, "ledger", "git.jsonl"), JSON.stringify({ ref: `git:${toPosix(dir)}:${dayOf(noon(ago))}`, outcome: "skipped" }) + "\n"),
  };
}

test("remotes: every form of a GitHub address, and nothing of a token in one", () => {
  const name = "github.com/maya-ortiz/robot-arm";
  for (const url of ["https://github.com/maya-ortiz/robot-arm", "https://github.com/Maya-Ortiz/Robot-Arm.git", "https://maya:ghp_x@github.com/maya-ortiz/robot-arm.git/", "http://www.github.com/maya-ortiz/robot-arm",
    "git@github.com:maya-ortiz/robot-arm.git", "github.com:maya-ortiz/robot-arm", "ssh://git@github.com/maya-ortiz/robot-arm.git", "ssh://git@ssh.github.com:443/maya-ortiz/robot-arm.git", "git://github.com/maya-ortiz/robot-arm"]) {
    assert.deepEqual(parseRemote(url), { name }, url);
  }
  assert.deepEqual(parseRemote("git@github-work:maya-ortiz/robot-arm.git"), { alias: name });
  for (const url of ["https://gitlab.com/maya-ortiz/robot-arm", "https://github.com.example.com/a/b", "C:\\Demo\\robot-arm", "C:/Demo/robot-arm", "/srv/git/robot-arm", "../robot-arm", "file:///C:/Demo/robot-arm", ""]) {
    assert.deepEqual(parseRemote(url), {}, url);
  }
});

test("remotes: which one counts, with insteadOf, and worktrees", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "llacer-repos-"));
  const dir = path.join(root, "a");
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { env: { ...process.env, ...ME } });
  checkout(dir, [["x", noon(1)]]);
  assert.deepEqual(await remoteOf(dir), {});
  git("remote", "add", "mirror", "https://github.com/maya-ortiz/mirror");
  assert.deepEqual(await remoteOf(dir), { name: "github.com/maya-ortiz/mirror" }, "the only one");
  git("remote", "add", "other", "https://github.com/maya-ortiz/other");
  assert.deepEqual(await remoteOf(dir), {}, "neither says");
  git("remote", "add", "upstream", "https://github.com/northwind-labs/a");
  assert.deepEqual(await remoteOf(dir), { name: "github.com/northwind-labs/a" });
  git("remote", "add", "origin", "work:maya-ortiz/a.git");
  assert.deepEqual(await remoteOf(dir), { alias: "github.com/maya-ortiz/a" });
  git("config", "url.git@github.com:.insteadOf", "work:");
  assert.deepEqual(await remoteOf(dir), { name: "github.com/maya-ortiz/a" });
  assert.deepEqual(await remoteOf(root), {});
  git("worktree", "add", "-q", "--detach", path.join(root, "b"));
  assert.equal(await gitDirOf(path.join(root, "b")), await gitDirOf(dir));
});

test("git days: a checkout and the account are one item, with the commits of both", async () => {
  const { r, root, scan, review } = await desk();
  const dir = path.join(root, "arm");
  const mine = checkout(dir, [["Add a gripper", noon(3)], ["Not pushed", noon(2)]], "git@github.com:Maya-Ortiz/Robot-Arm.git");
  const repo = listed(7, "maya-ortiz/robot-arm", [mine[0], extra("1", 3), extra("2", 9)]);
  const found = await scan([repo]);
  assert.deepEqual(found.map((c) => [c.ref, c.commits, c.title]), [
    [`git:${toPosix(dir)}:${dayOf(noon(2))}`, 1, "1 commit to arm"], [`git:${toPosix(dir)}:${dayOf(noon(3))}`, 2, "2 commits to arm"], [`git:${toPosix(dir)}:${dayOf(noon(9))}`, 1, "1 commit to arm"],
  ]);
  assert.deepEqual(found[0].also, [`git:github.com/maya-ortiz/robot-arm:${dayOf(noon(2))}`, `git:github.com#7:${dayOf(noon(2))}`]);
  await review(found);
  assert.equal((await r.status()).reviewed_items.git, 3, "items, not references");
  assert.deepEqual([await scan([repo]), await scan([repo], []), await scan()], [[], [], []], "seen both ways, through the account only, and in the folder only");
  // Renamed, and nothing here: the id is the same.
  assert.deepEqual(await scan([{ ...repo, names: ["github.com/maya-ortiz/arm-2"] }], []), []);
  // Another process reads the same ledger; an older llacer reads each line's ref.
  assert.deepEqual(await scan([repo], [], [], new Research((await r as any).vault)), []);
});

test("git days: reviewed through the account, then cloned, then disconnected", async () => {
  const { root, scan, review } = await desk();
  const dir = path.join(root, "robot-arm");
  const mine = checkout(dir, [["Add a gripper", noon(3)]], "https://github.com/maya-ortiz/robot-arm");
  const repo = listed(7, "maya-ortiz/robot-arm", mine);
  const [c, ...rest] = await scan([repo], []);
  assert.deepEqual([rest.length, c.ref, c.title, c.path], [0, `git:github.com/maya-ortiz/robot-arm:${dayOf(noon(3))}`, "1 commit to robot-arm", undefined]);
  await review([c]);
  assert.deepEqual([await scan([repo]), await scan()], [[], []]);
});

test("git days: what was reviewed before accounts isn't offered again", async () => {
  const { r, root, scan, reviewedBefore } = await desk();
  const dir = path.join(root, "arm");
  const mine = checkout(dir, [["One", noon(5)], ["Two", noon(4)]], "https://github.com/maya-ortiz/robot-arm");
  const repo = listed(7, "maya-ortiz/robot-arm", mine);
  await reviewedBefore(dir, 5);
  assert.deepEqual((await scan([repo])).map((c) => c.subjects), [["Two"]]);
  assert.deepEqual((await scan([repo], [])).map((c) => c.subjects), [["Two"]], "and it stays so without the folder, which has another name");
  const lines = (await readFile(path.join(r.dir, "ledger", "git.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(lines.slice(1).map((l) => Object.keys(l)), [["ref", "same_as"], ["ref", "same_as"]], "noted once");
  assert.equal((await r.status()).reviewed_items.git, 1);
});

test("git days: a folder that's gone counts for the repository of its name, if only one has it", async () => {
  const gone = path.join(os.tmpdir(), "llacer-gone", "robot-arm");
  const repo = listed(7, "maya-ortiz/Robot-Arm", [extra("1", 5), extra("2", 4)]);
  const reviewed = async (others: AccountRepo[], more?: (d: Awaited<ReturnType<typeof desk>>) => unknown) => {
    const d = await desk();
    await d.reviewedBefore(gone, 5);
    await more?.(d);
    return (await d.scan([repo, ...others])).filter((c) => c.repo === "Robot-Arm" && c.date.slice(0, 10) === dayOf(noon(5))).length === 0;
  };
  assert.equal(await reviewed([]), true);
  assert.equal(await reviewed([listed(8, "maya-ortiz/other", [])]), true);
  assert.equal(await reviewed([listed(8, "northwind-labs/robot-arm", [], { read: "off" })]), false, "another repository has the name, though it's left out");
  assert.equal(await reviewed([], (d) => checkout(path.join(d.root, "robot-arm"), [["x", noon(1)]])), false, "another checkout has it");
  assert.equal(await reviewed([], (d) => d.reviewedBefore(path.join(os.tmpdir(), "llacer-gone", "2", "robot-arm"), 4)), false, "two folders had it");
});

test("git days: two clones and a worktree are one item each day", async () => {
  const { root, scan } = await desk();
  const a = path.join(root, "a"), b = path.join(root, "b"), c = path.join(root, "c"), lone = path.join(root, "lone");
  checkout(a, [["One", noon(3)]], "https://github.com/maya-ortiz/robot-arm");
  execFileSync("git", ["clone", "-q", a, b]);
  execFileSync("git", ["-C", b, "remote", "set-url", "origin", "git@github.com:maya-ortiz/robot-arm.git"]);
  execFileSync("git", ["-C", a, "worktree", "add", "-q", "--detach", c]);
  checkout(lone, [["Local only", noon(2)]]);
  execFileSync("git", ["-C", lone, "worktree", "add", "-q", "--detach", path.join(root, "lone-2")]);
  const day = dayOf(noon(3));
  const found = await scan();
  assert.deepEqual(found.map((x) => [x.commits, x.ref, x.also]), [
    [1, `git:${toPosix(lone)}:${dayOf(noon(2))}`, [`git:${toPosix(path.join(root, "lone-2"))}:${dayOf(noon(2))}`]],
    [1, `git:${toPosix(a)}:${day}`, [`git:${toPosix(b)}:${day}`, `git:${toPosix(c)}:${day}`, `git:github.com/maya-ortiz/robot-arm:${day}`]],
  ]);
});

test("git days: a checkout the account knows by another address is found by its commits", async () => {
  const { root, scan } = await desk();
  const dir = path.join(root, "arm");
  const mine = checkout(dir, [["One", noon(3)]]);
  const repo = listed(7, "maya-ortiz/robot-arm", mine);
  const one = async (accounts: AccountRepo[], remote?: string) => {
    if (remote) execFileSync("git", ["-C", dir, "config", "remote.origin.url", remote]);
    return (await scan(accounts)).map((c) => (c.also ?? []).some((x) => x.startsWith("git:github.com#7:")));
  };
  assert.deepEqual(await one([repo]), [true], "no remote");
  assert.deepEqual(await one([repo], "git@gh:theirs/thing.git"), [true], "an alias for something else");
  assert.deepEqual(await one([repo], "https://github.com/maya-ortiz/old-name.git"), [true], "renamed before the account was connected");
  assert.deepEqual(await one([listed(7, "maya-ortiz/robot-arm", [])], "git@gh:maya-ortiz/robot-arm.git"), [true], "an alias with a name the account has");
  assert.deepEqual(await one([listed(7, "maya-ortiz/robot-arm", [])], "git@gh:theirs/thing.git"), [false], "nothing in common: as it was before");
  // The parent of a fork isn't the fork, and its commits still count once.
  assert.deepEqual(await one([{ ...repo, fork: true }], "https://github.com/northwind-labs/robot-arm"), [false]);
});

test("git days: a commit in a fork and its parent counts once, in the parent", async () => {
  const { scan } = await desk();
  const both = [extra("1", 5)];
  const fork = listed(1, "maya-ortiz/lib", [...both, extra("2", 4)], { fork: true }), parent = listed(2, "northwind-labs/lib", both);
  const found = await scan([fork, parent], []);
  assert.deepEqual(found.map((c) => [c.ref, c.commits]), [[`git:github.com/maya-ortiz/lib:${dayOf(noon(4))}`, 1], [`git:github.com/northwind-labs/lib:${dayOf(noon(5))}`, 1]]);
  assert.deepEqual((await scan([fork], [])).length, 2, "alone it has them all");
});

test("git days: the stricter of folder and account wins, and leaving out covers a folder only when it was picked", async () => {
  const { root, scan } = await desk();
  const dir = path.join(root, "billing-api");
  const mine = checkout(dir, [["One", noon(3)]], "https://github.com/northwind-labs/billing-api");
  const repo = (over: Partial<AccountRepo>) => [listed(7, "northwind-labs/billing-api", over.read === "off" ? [] : mine, over)];
  assert.equal((await scan(repo({})))[0].work, false);
  const [high] = await scan(repo({ read: "high", picked: true }));
  assert.equal(high.work, true);
  assert.match(high.note, /high level only/);
  assert.equal((await scan(repo({ picked: true }), [root], [dir]))[0].work, true);
  assert.equal((await scan(repo({ read: "off" }))).length, 1, "left out by default: the folder was added by hand");
  assert.equal((await scan(repo({ read: "off", picked: true }))).length, 0);
});

test("git days: the day is this computer's, in both", async () => {
  const { root, scan } = await desk();
  const late = noon(3), early = noon(2);
  late.setHours(23, 40);
  early.setHours(0, 20);
  const mine = checkout(path.join(root, "arm"), [["Late", late], ["Early", early]], "https://github.com/maya-ortiz/robot-arm");
  const repo = listed(7, "maya-ortiz/robot-arm", mine);
  for (const found of [await scan([repo]), await scan([repo], []), await scan()]) {
    assert.deepEqual(found.map((c) => [c.date.slice(0, 16), c.subjects]), [[`${dayOf(early)}T00:20`, ["Early"]], [`${dayOf(late)}T23:40`, ["Late"]]]);
  }
});

test("git days: an entry saved under another reference, just before a crash, isn't added again", async () => {
  const { v, r, root, scan } = await desk();
  const mine = checkout(path.join(root, "arm"), [["One", noon(3)]], "https://github.com/maya-ortiz/robot-arm");
  const repo = listed(7, "maya-ortiz/robot-arm", mine);
  const [through] = await scan([repo], []);
  await v.createEntry({ title: "Built it", body: "x", occurred: dayOf(noon(3)), author: "agent", sources: [{ type: "git", ref: through.ref }] });
  const [c] = await scan([repo]);
  const batch = new ResearchBatch({ vault: v, research: r, runId: "R", source: "git", items: new Map([[c.ref, c]]) });
  assert.deepEqual(await batch.add({ refs: [c.ref], title: "Built it", body: "x", occurred: dayOf(noon(3)), confidence: 95 }), { already: "This is in the journal." });
  assert.deepEqual(await scan([repo], []), [], "and it's noted under all of them");
  assert.doesNotMatch(batchMessage([c]), /also|github\.com/);
  assert.match(batchMessage([c]), /One/);
});

/** A small JPEG with an EXIF date and place, and `extra` bytes of picture after it. */
function jpeg(when: string, extra = 0): Buffer {
  const tiff = Buffer.alloc(220);
  tiff.write("II*\0", 0, "latin1");
  tiff.writeUInt32LE(8, 4);
  const entry = (at: number, tag: number, type: number, count: number, value: number | string) => {
    tiff.writeUInt16LE(tag, at); tiff.writeUInt16LE(type, at + 2); tiff.writeUInt32LE(count, at + 4);
    if (typeof value === "string") tiff.write(value, at + 8, "latin1"); else tiff.writeUInt32LE(value, at + 8);
  };
  tiff.writeUInt16LE(2, 8);
  entry(10, 0x8769, 4, 1, 40); // the EXIF part
  entry(22, 0x8825, 4, 1, 80); // the GPS part
  tiff.writeUInt16LE(1, 40);
  entry(42, 0x9003, 2, 20, 60);
  tiff.write(`${when}\0`, 60, "latin1");
  tiff.writeUInt16LE(4, 80);
  entry(82, 1, 2, 2, "N\0"); entry(94, 2, 5, 3, 140); entry(106, 3, 2, 2, "W\0"); entry(118, 4, 5, 3, 164);
  for (const [at, parts] of [[140, [47, 45, 0]], [164, [90, 20, 0]]] as const) parts.forEach((n, i) => { tiff.writeUInt32LE(n, at + i * 8); tiff.writeUInt32LE(1, at + i * 8 + 4); });
  const app1 = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff]);
  const head = Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0, 0]);
  head.writeUInt16BE(app1.length + 2, 4);
  return Buffer.concat([head, app1, Buffer.from([0xff, 0xda, 0, 2]), Buffer.alloc(extra), Buffer.from([0xff, 0xd9])]);
}

test("photos: dates and places come from the metadata, and no file is left open", { skip: process.platform !== "win32" && "local file scanning is Windows only" }, async () => {
  // In a process of its own: Node ends it when a file left open is collected.
  const dir = await mkdtemp(path.join(os.tmpdir(), "llacer-photos-"));
  for (let i = 0; i < 6; i++) await writeFile(path.join(dir, `p${i}.jpg`), jpeg(`2026:07:1${i} 10:15:00`, i * 200_000));
  const code = `
    import { indexPhotos } from ${JSON.stringify(new URL("../src/core/research.ts", import.meta.url).href)};
    const r = await indexPhotos({ roots: [${JSON.stringify(dir)}], takeout_roots: [], extensions: ["jpg"], exclude: [] }, 3000, undefined, ${JSON.stringify(path.join(dir, "cache.json"))});
    for (let i = 0; i < 5; i++) { gc(); await new Promise((r) => setTimeout(r, 30)); }
    console.log(JSON.stringify(Object.values(r.cache)));`;
  const out = execFileSync(process.execPath, ["--expose-gc", "--input-type=module", "-e", code], { encoding: "utf8" });
  const photos = JSON.parse(out.trim().split("\n").at(-1)!);
  assert.equal(photos.length, 6);
  assert.ok(photos.every((p: any) => p.src === "exif" && Math.abs(p.lat - 47.75) < 0.001 && Math.abs(p.lon + 90.333) < 0.001), out);
});
