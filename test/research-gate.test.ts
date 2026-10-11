import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, utimes } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { decide, foodsWaiting, lastSessionActivity, parseTime, parseUsage, shape, type Usage } from "../scripts/research-gate.ts";

const MIN = 60_000;
const now = Date.parse("2026-10-10T16:00:00Z");
const usage = (over: Partial<{ five: number; seven: number; resetMin: number }> = {}): Usage => ({
  fiveHour: { usedPercent: over.five ?? 40, resetsAt: now + (over.resetMin ?? 20) * MIN },
  sevenDay: { usedPercent: over.seven ?? 30, resetsAt: now + 1000 * MIN },
});

test("parseTime accepts ISO, epoch seconds and epoch milliseconds", () => {
  assert.equal(parseTime("2026-10-10T17:00:00Z"), Date.parse("2026-10-10T17:00:00Z"));
  assert.equal(parseTime(1_791_651_600), 1_791_651_600_000);
  assert.equal(parseTime(1_791_651_600_000), 1_791_651_600_000);
  assert.equal(parseTime("nope"), null);
  assert.equal(parseTime(null), null);
});

test("parseUsage reads both known field spellings and rejects partial data", () => {
  const a = parseUsage({
    five_hour: { utilization: 46, resets_at: "2026-10-10T17:00:00Z" },
    seven_day: { utilization: 32, resets_at: "2026-10-11T18:00:00Z" },
  });
  assert.equal(a?.fiveHour.usedPercent, 46);
  const b = parseUsage({
    five_hour: { used_percentage: 5, resets_at: 1_791_651_600 },
    seven_day: { used_percentage: 6, resets_at: 1_792_000_000 },
  });
  assert.equal(b?.sevenDay.usedPercent, 6);
  assert.equal(parseUsage({ five_hour: { utilization: 1, resets_at: "2026-10-10T17:00:00Z" } }), null);
  assert.equal(parseUsage(null), null);
});

test("decide goes only when every condition holds", () => {
  assert.equal(decide(usage(), null, now).go, true);
  assert.equal(decide(usage({ five: 80 }), null, now).go, true);
  assert.equal(decide(usage({ resetMin: 30 }), null, now).go, true);
});

test("decide skips on each failed condition, and on doubt", () => {
  assert.match(decide(usage({ resetMin: 31 }), null, now).reason, /resets in 31 min/);
  assert.match(decide(usage({ five: 81 }), null, now).reason, /5-hour limit 81%/);
  assert.match(decide(usage({ seven: 81 }), null, now).reason, /weekly limit 81%/);
  assert.match(decide(usage({ resetMin: -5 }), null, now).reason, /in the past/);
  assert.match(decide(usage(), now - 9 * MIN, now).reason, /session was active 9 min ago/);
  assert.equal(decide(usage(), now - 10 * MIN, now).go, true);
  assert.equal(decide(null, null, now).go, false);
});

test("lastSessionActivity takes the newest transcript and ignores scratch workspaces", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "gate-"));
  const touch = async (sub: string, file: string, ageMin: number) => {
    await mkdir(path.join(dir, sub), { recursive: true });
    const f = path.join(dir, sub, file);
    await writeFile(f, "{}");
    const t = new Date(Date.now() - ageMin * MIN);
    await utimes(f, t, t);
  };
  assert.equal(lastSessionActivity(path.join(dir, "missing")), null);
  await touch("C--Code-llacer", "old.jsonl", 60);
  await touch("C--Code-llacer", "new.jsonl", 3);
  await touch("C--Code-llacer", "notes.txt", 0);
  await touch("C--Users-ian-scratch-workspaces-x", "task.jsonl", 0);
  const newest = lastSessionActivity(dir)!;
  assert.ok(Math.abs(Date.now() - newest - 3 * MIN) < 5_000);
});

test("shape never exposes string values", () => {
  const out = shape({ token: "sk-secret", five_hour: { utilization: 46, resets_at: "2026-10-10T17:00:00Z" }, name: "Ian" });
  assert.equal(JSON.stringify(out).includes("sk-secret"), false);
  assert.equal(JSON.stringify(out).includes("Ian"), false);
  assert.deepEqual((out as any).five_hour, { utilization: 46, resets_at: "2026-10-10T17:00:00Z" });
});

test("foods waiting for a web lookup are a go whenever there's headroom", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "llacer-gate-"));
  assert.equal(foodsWaiting(root), 0, "no foods folder");
  await mkdir(path.join(root, "foods"));
  await writeFile(path.join(root, "foods", "glaze.md"), "---\nname: Glaze\npending: web-lookup\n---\n");
  await writeFile(path.join(root, "foods", "rice.md"), "---\nname: Rice\n---\nNotes mention pending: web-lookup but outside the frontmatter.\n");
  assert.equal(foodsWaiting(root), 1);
  assert.deepEqual(decide(usage({ resetMin: 200 }), now - MIN, now, 1), { go: true, reason: "1 food waiting for a web lookup" }, "no need to wait for the reset or an idle machine");
  assert.equal(decide(usage({ resetMin: 200, five: 91 }), null, now, 1).go, false);
  assert.equal(decide(usage({ resetMin: 200, seven: 95 }), null, now, 3).go, false);
  assert.equal(decide(null, null, now, 3).go, false);
});
