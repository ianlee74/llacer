import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { daySoFar, healthSummary } from "../src/core/health.ts";
import { goalProgress } from "../src/core/goals.ts";
import { today } from "../src/core/time.ts";
import { mlToFlOz, parseVolume } from "../src/shared/units.ts";
import { tempVault } from "./helpers.ts";

test("water: amounts as said", () => {
  assert.equal(Math.round(parseVolume("16 oz")!), 473, "ounces of a drink are fluid ounces");
  assert.equal(parseVolume("500 ml"), 500);
  assert.equal(parseVolume("500ml"), 500);
  assert.equal(parseVolume("1.5 l"), 1500);
  assert.equal(Math.round(parseVolume("a glass")!), 237);
  assert.equal(Math.round(parseVolume("2 cups")!), 473);
  assert.equal(parseVolume("2 bottles"), 1000);
  assert.equal(Math.round(parseVolume(12)!), 355, "a bare number is in fl oz");
  assert.equal(parseVolume(330, "ml"), 330);
  assert.equal(parseVolume("lots"), undefined);
  assert.equal(parseVolume("a"), undefined);
  assert.equal(parseVolume("3 lb"), undefined, "not a volume");
  assert.equal(Math.round(mlToFlOz(473.176473)), 16);
});

test("water: drinks by day count toward the day, its line and a water goal", async () => {
  const v = await tempVault();
  await assert.rejects(v.water.add({ amount: "lots" }), /isn't an amount of water/);
  await assert.rejects(v.water.add({ amount: "40 l" }), /isn't an amount of water/);
  const a = await v.water.add({ amount: "16 oz", at: "2026-10-11T09:00:00-05:00" });
  await v.water.add({ amount: "500 ml", at: "2026-10-11T13:00:00-05:00" });
  const past = await v.water.add({ amount: "a glass", day: "2026-10-12" });
  assert.match(past.at, /^2026-10-12T12:00:00/, "a past day's drink is put at noon");
  assert.equal(a.entered, "16 oz");
  assert.equal(a.ml, 473);
  const file = JSON.parse(await readFile(v.p("water/2026-10.json"), "utf8"));
  assert.deepEqual(Object.keys(file), ["2026-10-11", "2026-10-12"]);
  assert.equal(v.water.on("2026-10-11").length, 2);
  assert.equal((await v.water.add({ amount: 8 })).at.slice(0, 10), today(), "default: now");

  const s = await healthSummary(v, { from: "2026-10-11", to: "2026-10-12", items: true });
  assert.deepEqual(s.days.map((d) => d.water_ml), [973, 237]);
  assert.equal(s.detail!["2026-10-11"].water.length, 2);
  assert.equal(s.averages.water_ml, 605);
  assert.equal(s.averages.days_water, 2);
  assert.equal(s.averages.days_logged, 0, "water alone isn't a day of eating");
  assert.equal((await daySoFar(v, "2026-10-11")).line, "Oct 11 so far: 0 kcal · 0 g protein · 33 fl oz water");
  assert.equal((await daySoFar(v, "2026-10-11", "metric")).line, "Oct 11 so far: 0 kcal · 0 g protein · 973 ml water");

  // A water goal is a nutrient goal on water, measured in ml against the log.
  await v.goals.set({ kind: "nutrient", nutrient: "water", min: 2000, from: "2026-10-01" });
  assert.equal((await daySoFar(v, "2026-10-11", "metric")).line, "Oct 11 so far: 0 kcal · 0 g protein · 973/2,000 ml water");
  const g = (await goalProgress(v, { date: "2026-10-11" })).goals.find((x) => x.nutrient?.nutrient === "water")!;
  assert.equal(g.nutrient!.unit, "ml");
  assert.equal(g.nutrient!.today?.value, 973);
  assert.match(g.name, /Water at least 2,000 ml/);

  assert.deepEqual(await v.water.remove(a.id), { removed: true, day: "2026-10-11" });
  assert.deepEqual(await v.water.remove(a.id), { removed: false });
  assert.equal((await healthSummary(v, { from: "2026-10-11", to: "2026-10-11" })).days[0].water_ml, 500);
});

test("Health API: water on the day, added and taken off", async () => {
  const { handleHealth } = await import("../src/server/health.ts");
  const v = await tempVault();
  const call = async (method: string, path: string, query: Record<string, string> = {}, body?: unknown) =>
    (await handleHealth(v, { method, path, query: new URLSearchParams(query), body: async () => body })) as { status: number; data: any };
  assert.equal((await call("POST", "/water", {}, {})).status, 400);
  assert.equal((await call("POST", "/water", {}, { amount: "a bucket" })).status, 400);
  const added = await call("POST", "/water", {}, { amount: "8 fl oz", day: "2026-10-11" });
  assert.equal(added.status, 200);
  assert.equal(added.data.ml, 237);
  const day = (await call("GET", "/day", { d: "2026-10-11" })).data;
  assert.equal(day.water_ml, 237);
  assert.deepEqual(day.water.map((x: any) => x.id), [added.data.id]);
  const trends = (await call("GET", "/trends", { from: "2026-10-05", to: "2026-10-11" })).data;
  assert.equal(trends.days.at(-1).water_ml, 237);
  assert.equal(trends.averages.water_ml, 237);
  assert.equal((await call("DELETE", `/water/${added.data.id}`, { d: "2026-10-11" })).status, 200);
  assert.equal((await call("DELETE", `/water/${added.data.id}`)).status, 404);
  assert.equal((await call("GET", "/day", { d: "2026-10-11" })).data.water_ml, 0);
});
