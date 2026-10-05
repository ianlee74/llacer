import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import YAML from "yaml";
import { Research, dateFromName } from "../src/core/research.ts";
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
