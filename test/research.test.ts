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

test("research questions live in the vault and can be answered", async () => {
  const v = await tempVault();
  const r = new Research(v);
  const rel = await r.addQuestions("r1", [{ question: "Who is Priya?", context: "36 photos", entry_ids: ["E1"] }, { question: "Which trip was this?" }]);
  assert.equal(rel, ".brain/research/questions/r1.md");
  assert.equal((await r.questions()).length, 2);
  assert.equal(await r.answerQuestion("r1", "Who is Priya", "My friend"), true);
  const open = await r.questions();
  assert.deepEqual(open.map((q) => q.question), ["Which trip was this?"]);
  assert.equal((await r.questions(true)).length, 2);
  assert.equal((await r.status()).open_questions, 1);
  v.close();
});
