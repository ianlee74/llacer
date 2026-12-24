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
