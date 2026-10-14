import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parseDoc } from "../src/core/frontmatter.ts";
import { formulaTdee, goalProgress, profile, weekStart } from "../src/core/goals.ts";
import { daySoFar, healthSummary } from "../src/core/health.ts";
import { addDays } from "../src/core/time.ts";
import { createMcpServer } from "../src/mcp/tools.ts";
import { tempVault } from "./helpers.ts";
import type { LocalVault } from "../src/core/vault.ts";

const SHAKE = { name: "Protein shake", serving: { label: "1 bottle" }, nutrients: { calories: 200, protein: 40, total_fat: 4, total_carbohydrate: 1 }, source: { type: "label" as const } };
const MEAL = { name: "Plain meal", serving: { label: "1 plate" }, nutrients: { calories: 500, protein: 25, total_fat: 20, total_carbohydrate: 55 }, source: { type: "label" as const } };

async function me(v: LocalVault) {
  await v.upsertTopic({ type: "people", title: "Ian", fields: { relationship: "self", gender: "male", birthday: "1980-06-15", height: 180, activity: "moderate" } });
}

/** One weigh-in a day from `from`, starting at `kg` and changing by `perDay`. */
async function weights(v: LocalVault, from: string, days: number, kg: number, perDay: number) {
  for (let i = 0; i < days; i++) await v.createEntry({ title: `w${i}`, occurred: `${addDays(from, i)}T07:00:00`, weight: { kg: Math.round((kg + perDay * i) * 100) / 100 } });
}

test("goals: a weight goal from the profile, with suggested calorie and protein goals", async () => {
  const v = await tempVault();
  await assert.rejects(v.goals.set({ kind: "weight", target_weight: "168 lb", from: "2026-10-12" }), /log a weigh-in first/);
  await v.createEntry({ title: "Weigh-in", occurred: "2026-10-12T07:00:00", weight: { kg: 83 } });

  const missing = await v.goals.set({ kind: "weight", target_weight: "168 lb", by: "2027-03-01", from: "2026-10-12", dry_run: true });
  assert.deepEqual(missing.needs, ["self", "gender", "birthday", "height", "activity"], "no calorie budget without a profile");
  assert.deepEqual(missing.suggestions!.map((s) => s.nutrient), ["protein"]);

  await me(v);
  const p = profile(v, "2026-10-12");
  assert.equal(p.age, 46);
  assert.equal(p.weight_kg, 83);
  assert.deepEqual(formulaTdee(p), { bmr: 1730, tdee: 2682 }, "Mifflin-St Jeor × 1.55");

  const r = await v.goals.set({ kind: "weight", target_weight: "168 lb", by: "2027-03-01", from: "2026-10-12", note: "I want to lose 15 lb by March" });
  assert.equal(r.created, true);
  assert.match(r.goal.name, /^Lose 15 lb by Mar 1/);
  assert.deepEqual(r.goal.target, { kg: 76.2, by: "2027-03-01", start_kg: 83 });
  assert.equal(r.needs, undefined);
  const [cal, protein] = r.suggestions!;
  assert.equal(cal.max, 2310, "2,682 less 374 a day for 0.34 kg a week, to the nearest 10");
  assert.deepEqual(cal.basis, { tdee: 2682, source: "formula", deficit: 374 });
  assert.equal(cal.derived_from, r.goal.slug);
  assert.equal(protein.min, 135, "0.8 g per lb of 168 lb, to the nearest 5");
  assert.deepEqual(r.warnings, []);
  const file = parseDoc<any>(await readFile(v.p(`goals/${r.goal.slug}.md`), "utf8"));
  assert.equal(file.meta.kind, "weight");
  assert.match(file.body, /lose 15 lb by March/);

  // Too fast: more than 1% a week, and a budget under the floor.
  const fast = await v.goals.set({ kind: "weight", target_weight: "160 lb", by: "2026-11-15", from: "2026-10-12", dry_run: true });
  assert.ok(fast.warnings.some((w) => /more than 1% of body weight/.test(w)), fast.warnings.join(" | "));
  assert.ok(fast.warnings.some((w) => /under 1,500/.test(w)), fast.warnings.join(" | "));

  // Saving the suggestions as the user agreed to them.
  const saved = await v.goals.set({ kind: "nutrient", nutrient: "calories", max: cal.max, derived_from: cal.derived_from, basis: cal.basis, from: "2026-10-12" });
  assert.equal(saved.goal.name, "Calories at most 2,310");
  assert.equal(v.goals.targetsOn("2026-10-12").calories.max, 2310);
  assert.equal(v.goals.targetsOn("2026-10-11").calories, undefined, "not before it started");
  await assert.rejects(v.goals.set({ kind: "nutrient", nutrient: "kcal", min: 1 }), /isn't one/);
  await assert.rejects(v.goals.set({ kind: "nutrient", nutrient: "protein" }), /needs min, max or both/);
});

test("goals: nutrient days scored against the target in effect, streaks, and the day-so-far line", async () => {
  const v = await tempVault();
  await v.foods.upsert(SHAKE);
  const shakes = [4, 4, 4, 4, 4, 2, 4, 4, 4, 4]; // Oct 1–10: 160 g protein a day, but 80 g on the 6th
  for (const [i, n] of shakes.entries()) await v.createEntry({ title: `Day ${i + 1}`, occurred: `${addDays("2026-10-01", i)}T12:00:00`, intake: [{ food: "protein-shake", qty: n }] });

  const g = await v.goals.set({ kind: "nutrient", nutrient: "protein", min: 150, from: "2026-10-01" });
  assert.equal(g.goal.name, "Protein at least 150 g");
  let p = (await goalProgress(v, { date: "2026-10-10" })).goals[0].nutrient!;
  assert.deepEqual(p.today, { value: 160, left: 0, hit: true });
  assert.equal(p.streak, 4, "today and the three days before the miss");
  assert.deepEqual(p.hits_7, [6, 7]);
  assert.deepEqual(p.recent.map((d) => d.hit), [true, true, false, true, true, true, true], "Oct 4–10");
  assert.equal(p.avg_7, 149);

  // Raising the target from the 8th: earlier days keep 150.
  const raised = await v.goals.set({ slug: g.goal.slug, min: 170, from: "2026-10-08" });
  assert.equal(raised.goal.name, "Protein at least 170 g", "an automatic name follows the target");
  assert.deepEqual(raised.goal.schedule, [{ from: "2026-10-01", min: 150 }, { from: "2026-10-08", min: 170 }]);
  p = (await goalProgress(v, { date: "2026-10-10" })).goals[0].nutrient!;
  assert.deepEqual(p.today, { value: 160, left: 10, hit: null }, "today isn't over yet");
  assert.equal(p.streak, 0);
  assert.deepEqual(p.hits_7, [4, 7]);
  const s = await healthSummary(v, { from: "2026-10-05", to: "2026-10-09" });
  assert.deepEqual(s.days.map((d) => d.targets?.protein.min), [150, 150, 150, 170, 170]);

  await v.goals.set({ kind: "nutrient", nutrient: "calories", max: 900, from: "2026-10-01" });
  await v.goals.set({ kind: "nutrient", nutrient: "sodium", max: 2300, from: "2026-10-01" });
  assert.equal((await daySoFar(v, "2026-10-10")).line, "Oct 10 so far: 800 of 900 kcal · 160/170 g protein · sodium 0/2,300 mg");

  // The Health view: targets on the day, and the Goals tab.
  const { handleHealth } = await import("../src/server/health.ts");
  const get = async (path: string, q: Record<string, string> = {}) => (await handleHealth(v, { method: "GET", path, query: new URLSearchParams(q), body: async () => ({}) })) as { status: number; data: any };
  const day = await get("/day", { d: "2026-10-10" });
  assert.deepEqual(day.data.targets.protein, { min: 170, goal: g.goal.slug });
  const tab = await get("/goals", { d: "2026-10-10" });
  assert.equal(tab.status, 200);
  assert.deepEqual(tab.data.goals.map((x: any) => x.nutrient?.nutrient), ["protein", "calories", "sodium"]);
  assert.deepEqual(tab.data.missing, ["self", "gender", "birthday", "height", "activity", "weight"]);
  await v.goals.close(g.goal.slug, "dropped", { on: "2026-10-10" });
  assert.deepEqual((await get("/goals", { d: "2026-10-10" })).data.past.map((x: any) => x.status), ["dropped"]);
  const trends = await get("/trends", { from: "2026-10-05", to: "2026-10-09" });
  assert.equal(trends.data.days[0].targets.calories.max, 900);

  // A per-pound target scales with the weight trend.
  await v.createEntry({ title: "Weigh-in", occurred: "2026-10-10T07:00:00", weight: "200 lb" });
  const perLb = await v.goals.set({ kind: "nutrient", nutrient: "dietary_fiber", per_lb_min: 0.15, from: "2026-10-10" });
  assert.equal(perLb.goal.name, "Dietary fiber at least 0.15 g per lb");
  assert.equal(v.goals.targetsOn("2026-10-10", 90.72).dietary_fiber.min, 30);
});

test("goals: a week's exercise, Monday to Sunday", async () => {
  const v = await tempVault();
  assert.equal(weekStart("2026-10-11"), "2026-10-05");
  assert.equal(weekStart("2026-10-05"), "2026-10-05");
  const g = await v.goals.set({ kind: "exercise", exercise: "minutes", min: 150, from: "2026-09-21" });
  assert.equal(g.goal.name, "150 active minutes a week");
  for (const [d, m] of [["2026-09-22", 90], ["2026-09-24", 70], ["2026-09-29", 60], ["2026-10-05", 30], ["2026-10-07", 45], ["2026-10-09", 20]] as const) {
    await v.createEntry({ title: `Ride ${d}`, occurred: `${d}T18:00:00`, activity: [{ name: "Bike ride", minutes: m }] });
  }
  const e = (await goalProgress(v, { date: "2026-10-10" })).goals[0].exercise!;
  assert.equal(e.week_start, "2026-10-05");
  assert.deepEqual(e.days.map((d) => d.value), [30, 0, 45, 0, 20, 0, 0]);
  assert.equal(e.total, 95);
  assert.equal(e.left, 55);
  assert.equal(e.days_left, 2);
  assert.deepEqual(e.weeks_met, [1, 2], "Sep 21 week met (160), Sep 28 week missed (60)");

  const sessions = await v.goals.set({ kind: "exercise", exercise: "sessions", min: 4, from: "2026-10-05" });
  assert.equal(sessions.goal.name, "4 workouts a week");
  assert.equal((await goalProgress(v, { date: "2026-10-10", slugs: [sessions.goal.slug] })).goals[0].exercise!.total, 3);
});

test("goals: the measured burn, a proposal filed once, and a no remembered", async () => {
  const v = await tempVault();
  await me(v);
  await v.foods.upsert(MEAL);
  // 40 days losing 0.05 kg a day on 2,000 kcal a day.
  await weights(v, "2026-09-01", 40, 85, -0.05);
  for (let i = 0; i < 40; i++) await v.createEntry({ title: `Meals ${i}`, occurred: `${addDays("2026-09-01", i)}T19:00:00`, intake: [{ food: "plain-meal", qty: 4 }] });
  const day = "2026-10-10";
  const collect = new Map<string, (args: unknown) => Promise<unknown>>();
  createMcpServer(v, { collect });
  const call = (name: string, args: any = {}) => collect.get(name)!(args) as Promise<any>;
  for (const t of ["goal_set", "goal_list", "goal_progress", "goal_close"]) assert.ok(collect.has(t), t);

  const budget = await call("goal_set", { kind: "nutrient", nutrient: "calories", max: 2200, basis: { tdee: 2700, source: "formula", deficit: 500 }, from: "2026-09-01" });
  const r = await call("goal_progress", { date: day });
  const m = r.tdee.measured;
  assert.ok(m > 2300 && m < 2450, `about 2,000 + 0.05 × 7,700: ${m}`);
  assert.equal(r.tdee.measured_detail.days_logged, 28);
  const prop = r.proposal;
  assert.equal(prop.goal, budget.goal.slug);
  assert.equal(prop.current, 2200);
  assert.equal(prop.proposed, Math.round((m - 500) / 10) * 10);
  assert.match(prop.text, /not the 2,700 the formula estimated/);
  const todos = (await v.todos.list({ todo_type: "question" })).items;
  assert.equal(todos.length, 1);
  assert.match(todos[0].title, /^Change your calorie budget from 2,200 to/);
  assert.equal((await call("goal_progress", { date: day })).proposal.todo, prop.todo, "filed once");
  assert.equal(budget.goal.basis.declined, undefined);

  // No: remembered, and not raised again unless the gap grows by another 150.
  await call("goal_set", { slug: budget.goal.slug, declined_tdee: m });
  assert.equal((await call("goal_progress", { date: day })).proposal, undefined);

  // Yes (another time): the budget follows the measured burn from today.
  const yes = await call("goal_set", { slug: budget.goal.slug, max: prop.proposed, basis: { tdee: m, source: "measured", deficit: 500 }, from: day });
  assert.equal(yes.goal.basis.declined, undefined);
  assert.equal(v.goals.targetsOn("2026-10-09").calories.max, 2200, "earlier days keep the old budget");
  assert.equal(v.goals.targetsOn(day).calories.max, prop.proposed);
  assert.equal((await call("goal_progress", { date: day })).proposal, undefined);
  assert.equal((await call("goal_list")).length, 1);
});

test("goals: weight pace, a reached goal marked achieved, and goals on the timeline", async () => {
  const v = await tempVault();
  await weights(v, "2026-09-01", 30, 85, -0.1);
  const collect = new Map<string, (args: unknown) => Promise<unknown>>();
  createMcpServer(v, { collect });
  const call = (name: string, args: any = {}) => collect.get(name)!(args) as Promise<any>;

  const far = await call("goal_set", { kind: "weight", target_weight: "70 kg", by: "2027-06-01", from: "2026-09-10" });
  const near = await call("goal_set", { kind: "weight", target_weight: "83 kg", from: "2026-09-10", rate_per_week: "0.5 kg" });
  assert.equal(near.goal.name, "Get to 183 lb, 1.1 lb a week");

  const day = "2026-09-25";
  const r = await call("goal_progress", { date: day });
  const w = r.goals.find((g: any) => g.slug === far.goal.slug).weight;
  assert.ok(w.pace_kg_week < -0.5 && w.pace_kg_week > -0.75, `about −0.6 kg a week while the trend catches up: ${w.pace_kg_week}`);
  assert.equal(w.pace, "ahead", `needs ${w.needed_kg_week} a week`);
  assert.ok(w.projected > day);
  assert.ok(w.progress > 0 && w.progress < 0.2);

  // The trend crosses 83 kg before the 30th: the near goal is marked achieved on that day.
  const done = await call("goal_progress", { date: "2026-09-30" });
  assert.deepEqual(done.reached, [near.goal.slug]);
  const g = (await call("goal_list", { status: "achieved" }))[0];
  assert.equal(g.slug, near.goal.slug);
  assert.ok(g.ended >= "2026-09-10" && g.ended <= "2026-09-30");
  const tl = v.timeline({ from: "2026-09-01", to: "2026-09-30", kinds: ["goal"] });
  assert.deepEqual(tl.map((i) => i.title).sort(), [`Goal reached: ${near.goal.name}`, `Goal set: ${far.goal.name}`, `Goal set: ${near.goal.name}`].sort());

  // Dropped goals stay, with the date.
  await call("goal_close", { slug: far.goal.slug, status: "dropped", note: "Changed plans", on: "2026-09-30" });
  assert.equal((await call("goal_list")).length, 0);
  assert.equal((await call("goal_list", { status: "all" })).length, 2);
  assert.match((await call("goal_list", { status: "dropped" }))[0].text, /2026-09-30: Changed plans/);
});
