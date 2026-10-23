import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { generateKeypair } from "../src/core/crypto.ts";
import { daySoFar, healthSummary } from "../src/core/health.ts";
import { today } from "../src/core/time.ts";
import { normalizeDays, normalizeTime, weekday } from "../src/core/plans.ts";
import { tempVault } from "./helpers.ts";

const OATS = { name: "Rolled oats", serving: { label: "1/2 cup", g: 40 }, nutrients: { calories: 150, protein: 5, total_fat: 3, total_carbohydrate: 27 }, source: { type: "label" as const } };
const D3 = { name: "Vitamin D3", kind: "supplement" as const, serving: { label: "1 softgel" }, nutrients: { vitamin_d: 50 }, source: { type: "label" as const } };

test("plans: times and days as said", () => {
  assert.equal(normalizeTime("8:00"), "08:00");
  assert.equal(normalizeTime("7:30 pm"), "19:30");
  assert.equal(normalizeTime("12am"), "00:00");
  assert.throws(() => normalizeTime("25:00"), /isn't a time/);
  assert.deepEqual(normalizeDays("weekdays"), ["mon", "tue", "wed", "thu", "fri"]);
  assert.deepEqual(normalizeDays(["Friday", "mon", "Wednesday"]), ["mon", "wed", "fri"]);
  assert.equal(normalizeDays("daily"), undefined);
  assert.equal(weekday("2026-10-23"), "fri");
});

test("plans: a meal due on weekdays, checked off, counts toward the day", async () => {
  const v = await tempVault();
  await v.foods.upsert(OATS);
  await assert.rejects(v.plans.set({ kind: "meal", name: "Oatmeal", times: ["07:30"], intake: [{ food: "nope" }] }), /Unknown food|nope/);
  const { plan, created } = await v.plans.set({ kind: "meal", name: "Oatmeal", times: [{ at: "7:30", days: "weekdays" }], from: "2026-10-01", intake: [{ food: "rolled-oats", qty: 2 }], notes: "With cinnamon" });
  assert.equal(created, true);
  assert.equal(plan.meal, "breakfast", "the slot comes from the time");
  assert.deepEqual(plan.times, [{ at: "07:30", days: ["mon", "tue", "wed", "thu", "fri"] }]);
  assert.match(await readFile(v.p("plans/oatmeal.md"), "utf8"), /With cinnamon/);

  assert.deepEqual(await v.plans.due("2026-10-24"), [], "Saturday: not due");
  assert.deepEqual(await v.plans.due("2026-09-30"), [], "not before it starts");
  assert.equal((await v.plans.set({ kind: "meal", name: "Later", times: ["12:00"] })).plan.from, today(), "a new plan starts today");
  assert.deepEqual(await v.plans.remove("later"), { removed: "later" });
  const [due] = await v.plans.due("2026-10-23");
  assert.equal(due.plan, "oatmeal");
  assert.equal(due.slot, "07:30");
  assert.equal(due.status, undefined);

  const r = await v.plans.check({ plan: "oatmeal", day: "2026-10-23" });
  assert.equal(r.check!.status, "done");
  assert.deepEqual(r.check!.intake, [{ food: "rolled-oats", qty: 2, meal: "breakfast" }]);
  assert.equal((await v.plans.due("2026-10-23"))[0].status, "done");

  const s = await healthSummary(v, { from: "2026-10-23", to: "2026-10-23", items: true });
  assert.equal(s.days[0].calories_in, 300);
  const item = s.detail!["2026-10-23"].items[0];
  assert.equal(item.entry, "plan:oatmeal");
  assert.equal(item.meal, "breakfast");
  assert.match(item.at, /^2026-10-23T07:30/);
  assert.match((await daySoFar(v, "2026-10-23")).line, /300 kcal/);

  // A later change to the plan doesn't rewrite a day already done.
  await v.plans.set({ slug: "oatmeal", intake: [{ food: "rolled-oats", qty: 1 }] });
  assert.equal((await healthSummary(v, { from: "2026-10-23", to: "2026-10-23" })).days[0].calories_in, 300);

  // Skipped counts nothing; undo clears it.
  await v.plans.check({ plan: "oatmeal", day: "2026-10-23", slot: "07:30", status: "skipped" });
  assert.equal((await healthSummary(v, { from: "2026-10-23", to: "2026-10-23" })).days.length, 0);
  assert.deepEqual(await v.plans.check({ plan: "oatmeal", day: "2026-10-23", slot: "07:30", status: null }), { undone: true });
  assert.equal((await v.plans.due("2026-10-23"))[0].status, undefined);

  // Paused: not due.
  await v.plans.set({ slug: "oatmeal", status: "paused" });
  assert.deepEqual(await v.plans.due("2026-10-23"), []);
});

test("plans: a supplement twice a day, and a weekly workout", async () => {
  const v = await tempVault();
  await v.foods.upsert(D3);
  await v.plans.set({ kind: "supplement", name: "Vitamin D", times: ["08:00", "20:00"], from: "2026-10-01", intake: [{ food: "vitamin-d3" }], dose: "1 softgel" });
  await v.plans.set({ kind: "exercise", name: "Upper body", times: [{ at: "06:00", days: ["mon", "thu"] }], from: "2026-10-01", activity: { name: "weight lifting", minutes: 45 }, notes: "Bench 3x8" });
  await v.plans.set({ kind: "exercise", name: "Run", times: [{ at: "06:00", days: "tue,sat" }], from: "2026-10-01", activity: { name: "running", minutes: 30 } });

  const thu = await v.plans.due("2026-10-22");
  assert.deepEqual(thu.map((d) => `${d.slot} ${d.plan}`), ["06:00 upper-body", "08:00 vitamin-d", "20:00 vitamin-d"]);
  assert.equal(thu[1].detail, "1 softgel · Vitamin D3");

  await v.plans.check({ plan: "vitamin-d", day: "2026-10-22" });
  await v.plans.check({ plan: "vitamin-d", day: "2026-10-22" });
  assert.deepEqual((await v.plans.due("2026-10-22")).filter((d) => d.status === "done").map((d) => d.slot), ["08:00", "20:00"], "each check-off takes the next time");
  const up = await v.plans.check({ plan: "upper-body", day: "2026-10-22" });
  assert.equal(up.check!.activity![0].minutes, 45);
  assert.ok(up.check!.activity![0].kcal! > 0, "calories from METs");

  const s = await healthSummary(v, { from: "2026-10-22", to: "2026-10-22" });
  assert.equal(s.days[0].exercise_minutes, 45);
  assert.equal(s.days[0].nutrients.vitamin_d, 100);
});

test("plans: a medication's name and dose are sealed", async () => {
  const { identity, recipient } = await generateKeypair();
  const v = await tempVault({ recipient });
  const { plan } = await v.plans.set({ kind: "medication", name: "Metformin", dose: "500 mg", times: ["08:00"], from: "2026-10-01", notes: "with food" });
  assert.equal(plan.locked, true, "locked: can't be shown");
  const text = await readFile(v.p(`plans/${plan.slug}.md`), "utf8");
  assert.doesNotMatch(text, /Metformin|500 mg|with food/i);
  assert.match(text, /sealed:/);

  const [due] = await v.plans.due("2026-10-23");
  assert.equal(due.name, undefined);
  assert.equal(due.locked, true);
  await v.plans.check({ plan: plan.slug, day: "2026-10-23" });
  assert.equal((await v.plans.due("2026-10-23"))[0].status, "done", "checked off while locked");
  const log = await readFile(v.p("plans/log/2026-10.json"), "utf8");
  assert.doesNotMatch(log, /Metformin/i);

  await assert.rejects(v.plans.set({ slug: plan.slug, dose: "1000 mg" }), /unlock/);
  v.session.unlock(identity, 5);
  const [shown] = await v.plans.list({ kind: "medication" });
  assert.equal(shown.name, "Metformin");
  assert.equal(shown.dose, "500 mg");
  assert.equal(shown.notes, "with food");
  await v.plans.set({ slug: plan.slug, dose: "1000 mg" });
  assert.equal((await v.plans.list({ kind: "medication" }))[0].dose, "1000 mg");
  assert.equal((await v.plans.list({ kind: "medication" }))[0].name, "Metformin", "the rest is kept");
});
