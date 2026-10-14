import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { parseDoc } from "../src/core/frontmatter.ts";
import { checkNutrients } from "../src/core/foods.ts";
import { FoodLookup } from "../src/core/food-lookup.ts";
import { daySoFar, healthSummary, weightTrend } from "../src/core/health.ts";
import { createMcpServer } from "../src/mcp/tools.ts";
import { metFor } from "../src/shared/met.ts";
import { tempVault } from "./helpers.ts";

// A Big Mac as USDA lists it (values per sandwich), with one estimated nutrient.
const BIG_MAC = {
  name: "Big Mac", brand: "McDonald's", serving: { label: "1 sandwich", g: 219 },
  nutrients: { calories: 563, protein: 26, total_fat: 33, saturated_fat: 10.5, total_carbohydrate: 44, dietary_fiber: 3.5, total_sugars: 8.7, sodium: 1007, vitamin_k: 9 },
  source: { type: "usda-fdc" as const, ref: "fdc:170720", title: "USDA FoodData Central (SR Legacy)" },
  estimated: ["vitamin_k"],
};

test("foods: saved once with sources, found by name or alias, corrected with history", async () => {
  const v = await tempVault();
  const { food, created, basis } = await v.foods.upsert({ ...BIG_MAC, aliases: ["bigmac"] });
  assert.equal(created, true);
  assert.equal(food.slug, "mcdonalds-big-mac");
  assert.equal(basis, "exact", "vitamin K isn't a label nutrient, so an estimate there doesn't make it an estimate");
  const file = parseDoc<any>(await readFile(v.p("foods/mcdonalds-big-mac.md"), "utf8"));
  assert.equal(file.meta.nutrients.calories, 563);
  assert.deepEqual(file.meta.nutrient_sources, { vitamin_k: "estimate" }, "only nutrients not from the first source are listed");
  assert.deepEqual(file.meta.sources.map((s: any) => s.key), ["usda", "estimate"]);

  assert.equal((await v.foods.find("bigmac"))[0].food.meta.slug, "mcdonalds-big-mac");
  assert.equal((await v.foods.find("mcdonalds big mac"))[0].food.meta.slug, "mcdonalds-big-mac");
  assert.equal((await v.foods.find("Big Mac McDonald's"))[0].food.meta.slug, "mcdonalds-big-mac");
  assert.deepEqual(await v.foods.find("salmon"), []);

  // A label photo corrects sodium: a new revision, the old one kept.
  const fixed = await v.foods.upsert({ slug: "mcdonalds-big-mac", nutrients: { sodium: 1010 }, source: { type: "label", note: "Photo of the wrapper" } });
  assert.equal(fixed.food.revision, 2);
  const read = await v.foods.read("mcdonalds-big-mac");
  assert.equal(read.nutrients.sodium, 1010);
  assert.equal(read.nutrient_sources.sodium, "label");
  assert.equal(read.nutrient_sources.protein, "usda");
  assert.equal(read.revisions.length, 1);
  const old = await v.foods.revision("mcdonalds-big-mac", read.revisions[0].file);
  assert.equal(old.meta.nutrients!.sodium, 1007);

  // Values that can't be right are refused, unless the caller says why they are.
  await assert.rejects(v.foods.upsert({ slug: "mcdonalds-big-mac", nutrients: { calories: 120 } }), /don't match/);
  await assert.rejects(v.foods.upsert({ name: "Mystery", serving: { label: "1 cup", g: 30 }, nutrients: { calories: 100, protein: 40 } }), /weighs more than the serving/);
  await assert.rejects(v.foods.upsert({ name: "Bad", serving: { label: "1" }, nutrients: { kcal: 5 } as any }), /Unknown nutrients: kcal/);
  const forced = await v.foods.upsert({ name: "Diet soda", serving: { label: "1 can", ml: 355 }, nutrients: { calories: 0, protein: 0, total_fat: 0, total_carbohydrate: 0, sodium: 40 }, source: { type: "label" } });
  assert.equal(forced.basis, "exact");
});

test("foods: amounts in servings, portions, weights and volumes", async () => {
  const v = await tempVault();
  await v.foods.upsert({ ...BIG_MAC });
  await v.foods.upsert({ name: "French fries", brand: "McDonald's", serving: { label: "medium", g: 111 }, portions: [{ label: "small", g: 71 }, { label: "large", g: 150 }], nutrients: { calories: 320, protein: 5, total_fat: 15, total_carbohydrate: 43, dietary_fiber: 4 }, source: { type: "web", ref: "https://example.com/fries" } });
  await v.foods.upsert({ name: "Oat milk", serving: { label: "1 cup", ml: 240, g: 245 }, nutrients: { calories: 120, protein: 3, total_fat: 5, total_carbohydrate: 16 } });

  assert.deepEqual(await v.foods.amount("mcdonalds-big-mac", 2), { servings: 2, grams: 438 });
  assert.equal((await v.foods.amount("mcdonalds-big-mac", 1, "sandwich")).servings, 1, "the unit can name the serving");
  assert.ok(Math.abs((await v.foods.amount("mcdonalds-french-fries", 1, "large")).servings - 150 / 111) < 1e-9);
  assert.ok(Math.abs((await v.foods.amount("mcdonalds-big-mac", 4, "oz")).grams! - 113.398) < 0.01);
  assert.equal((await v.foods.amount("oat-milk", 12, "fl oz")).servings.toFixed(3), (354.88 / 240).toFixed(3));
  await assert.rejects(v.foods.amount("mcdonalds-big-mac", 1, "cup"), /has no volume/);
  await assert.rejects(v.foods.amount("mcdonalds-french-fries", 1, "bucket"), /isn't a known amount.*medium, small, large/);
  const n = await v.foods.nutrientsOf("mcdonalds-french-fries", 1, "small");
  assert.ok(Math.abs(n.nutrients.calories - 320 * 71 / 111) < 1e-9);
});

test("foods: a recipe sums its parts; entries pin its version; corrections to a part reach history", async () => {
  const v = await tempVault();
  await v.foods.upsert({ name: "Whey isolate, vanilla", serving: { label: "1 scoop", g: 31 }, nutrients: { calories: 110, protein: 25, total_fat: 0.5, total_carbohydrate: 2 }, source: { type: "label" } });
  await v.foods.upsert({ name: "Banana", serving: { label: "1 medium", g: 118 }, nutrients: { calories: 105, protein: 1.3, total_fat: 0.4, total_carbohydrate: 27, dietary_fiber: 3.1 }, source: { type: "usda-fdc", ref: "fdc:173944" } });
  await v.foods.upsert({ name: "Oat milk", serving: { label: "1 cup", ml: 240 }, nutrients: { calories: 120, protein: 3, total_fat: 5, total_carbohydrate: 16 }, source: { type: "label" } });
  const shake = await v.foods.upsert({ name: "My protein shake", aliases: ["the shake", "my shake"], components: [{ food: "whey-isolate-vanilla", qty: 1 }, { food: "oat-milk", qty: 12, unit: "fl oz" }, { food: "banana", qty: 1 }] });
  assert.equal(shake.food.kind, "composite");
  const one = await v.foods.nutrientsOf("my-protein-shake");
  assert.equal(Math.round(one.nutrients.calories), Math.round(110 + 120 * (12 * 29.5735295625) / 240 + 105));
  assert.equal((await v.foods.find("the shake"))[0].food.meta.slug, "my-protein-shake");

  const e = await v.createEntry({ title: "Breakfast", occurred: "2026-10-10T07:40:00-05:00", intake: [{ food: "my-protein-shake", meal: "breakfast" }] });
  assert.equal(v.getEntry(e.id)!.meta.intake![0].food, "my-protein-shake@1", "a recipe is pinned to the version eaten");
  const before = (await healthSummary(v, { from: "2026-10-10", to: "2026-10-10" })).days[0].calories_in;

  // The recipe changes: the old day keeps the old shake.
  await assert.rejects(v.foods.upsert({ slug: "banana", new_version: true }), /Only a recipe/);
  await v.foods.upsert({ slug: "my-protein-shake", new_version: true, components: [{ food: "whey-isolate-vanilla", qty: 2 }, { food: "oat-milk", qty: 12, unit: "fl oz" }] });
  assert.equal((await healthSummary(v, { from: "2026-10-10", to: "2026-10-10" })).days[0].calories_in, before);
  const e2 = await v.createEntry({ title: "Breakfast again", occurred: "2026-10-11T07:40:00-05:00", intake: [{ food: "my-protein-shake" }] });
  assert.equal(v.getEntry(e2.id)!.meta.intake![0].food, "my-protein-shake@2");

  // Better data about a part is a correction: it reaches the old day too.
  await v.foods.upsert({ slug: "whey-isolate-vanilla", nutrients: { calories: 120, protein: 27.5 }, source: { type: "label" } });
  assert.equal((await healthSummary(v, { from: "2026-10-10", to: "2026-10-10" })).days[0].calories_in, before + 10);
});

test("entries: intake, activity and weight are checked, rendered and added up by day", async () => {
  const v = await tempVault();
  await v.foods.upsert({ ...BIG_MAC });
  await v.foods.upsert({ name: "Grilled salmon", serving: { label: "6 oz", g: 170 }, nutrients: { calories: 350, protein: 40, total_fat: 20, total_carbohydrate: 0 }, source: { type: "ai-estimate" }, estimated: ["calories", "protein", "total_fat", "total_carbohydrate"] });
  await v.foods.upsert({ name: "Sweet chili glaze", brand: "Northwind Grill", serving: { label: "1 serving" }, nutrients: { calories: 60, total_carbohydrate: 14, protein: 0, total_fat: 0 }, estimated: ["calories", "total_carbohydrate", "protein", "total_fat"], source: { type: "ai-estimate" }, pending: "web-lookup", pending_note: "Restaurant panel not in USDA" });

  await assert.rejects(v.createEntry({ title: "Lunch", intake: [{ food: "whopper" }] }), /Unknown food "whopper"/);
  await assert.rejects(v.createEntry({ title: "Lunch", intake: [{ food: "mcdonalds-big-mac", qty: 1, unit: "cup" }] }), /no volume/);

  const morning = await v.createEntry({ title: "Weigh-in and ride", occurred: "2026-10-11T07:05:00-05:00", weight: "182.4 lb", activity: [{ name: "Hilly bike ride", minutes: 45 }] });
  assert.match(morning.day_so_far!, /^Oct 11 so far: 0 kcal · 0 g protein · \d+ kcal exercise · 182\.4 lb$/);
  const ride = v.getEntry(morning.id)!.meta.activity![0];
  assert.equal(ride.met, metFor("Hilly bike ride")!.met);
  assert.equal(ride.kcal, Math.round(ride.met! * 82.74 * 0.75), "MET × the day's weight × hours");
  assert.equal(ride.kcal_basis, "met");

  const lunch = await v.createEntry({ title: "Lunch run", occurred: "2026-10-11T12:30:00-05:00", body: "Big Mac at the drive-through.", intake: [{ food: "mcdonalds-big-mac", meal: "lunch" }] });
  assert.match(lunch.day_so_far!, /^Oct 11 so far: 563 kcal · 26 g protein · 3\.5 g fiber · \d+ kcal exercise · 182\.4 lb$/);
  const text = await readFile(v.p(lunch.path), "utf8");
  assert.match(text, /## Logged\n- Lunch: \[\[mcdonalds-big-mac\|Big Mac\]\] \(1 serving\)/);
  assert.equal(parseDoc<any>(text).meta.intake[0].food, "mcdonalds-big-mac");

  // Last night's dinner, written the next morning, counts for the day it was eaten.
  const next = await v.createEntry({ title: "Catching up", occurred: "2026-10-12T08:00:00-05:00", intake: [
    { food: "grilled-salmon", meal: "dinner", at: "2026-10-11T18:45", estimated: true },
    { food: "northwind-grill-sweet-chili-glaze", meal: "dinner", at: "2026-10-11T18:45" },
  ] });
  assert.match(next.day_so_far!, /^Oct 11 so far: 973 kcal/);

  const s = await healthSummary(v, { from: "2026-10-11", to: "2026-10-12", items: true });
  assert.equal(s.days.length, 1);
  const d = s.days[0];
  assert.equal(d.calories_in, 563 + 350 + 60);
  assert.equal(d.nutrients.protein, 66);
  assert.equal(d.exercise_minutes, 45);
  assert.equal(d.net, d.calories_in - d.exercise_kcal);
  assert.equal(d.estimated_share, Math.round(410 / 973 * 100) / 100);
  assert.equal(d.pending, 1);
  assert.equal(d.weight_kg, 82.74);
  assert.deepEqual(s.detail!["2026-10-11"].items.map((i) => [i.name, i.meal, i.estimated, i.pending]), [
    ["Big Mac", "lunch", false, false], ["Grilled salmon", "dinner", true, false], ["Sweet chili glaze", "dinner", true, true],
  ]);
  assert.equal(s.averages.calories_in, 973);

  // Update: add a snack, clear the weight.
  const upd = await v.updateEntryMeta(lunch.id, { add_intake: [{ food: "mcdonalds-big-mac", qty: 0.5, meal: "snack" }] });
  assert.match(upd.day_so_far!, /^Oct 11 so far: 1,255 kcal/);
  await v.updateEntryMeta(morning.id, { weight: null });
  assert.equal(v.getEntry(morning.id)!.meta.weight, undefined);
  assert.equal((await daySoFar(v, "2026-10-13")).line, "Oct 13: nothing logged yet.");
});

test("health: the weight trend smooths daily swings", async () => {
  const v = await tempVault();
  await v.createEntry({ title: "w1", occurred: "2026-10-01T07:00:00-05:00", weight: { value: 82, unit: "kg" } });
  await v.createEntry({ title: "w2", occurred: "2026-10-03T07:00:00-05:00", weight: { value: 84, unit: "kg" } });
  await v.createEntry({ title: "w2b", occurred: "2026-10-03T21:00:00-05:00", weight: { value: 90, unit: "kg" } });
  const t = weightTrend(v, "2026-10-04");
  assert.deepEqual(t.map((x) => x.day), ["2026-10-01", "2026-10-02", "2026-10-03", "2026-10-04"]);
  assert.equal(t[0].trend, 82);
  assert.equal(t[1].trend, 82, "a day without a weigh-in keeps the trend");
  assert.equal(t[2].trend, 82.2, "the morning weigh-in counts, 10% of the way");
  assert.equal(t[2].kg, 84);
  await assert.rejects(v.createEntry({ title: "bad", weight: "heavy" }), /isn't a body weight/);
});

test("foods: a merge folds a duplicate in and re-points entries", async () => {
  const v = await tempVault();
  await v.foods.upsert({ ...BIG_MAC });
  await v.foods.upsert({ name: "Bigmac burger", serving: { label: "1" }, nutrients: { calories: 550 }, source: { type: "ai-estimate" }, estimated: ["calories"] });
  const e = await v.createEntry({ title: "Lunch", occurred: "2026-10-01T12:00:00-05:00", intake: [{ food: "bigmac-burger" }] });
  const dry = await v.foods.merge("bigmac-burger", "mcdonalds-big-mac", { dry_run: true });
  assert.equal(dry.entries, 1);
  assert.ok(existsSync(v.p("foods/bigmac-burger.md")));
  const res = await v.foods.merge("bigmac-burger", "mcdonalds-big-mac");
  assert.match(res.trashed!, /^\.llacer\/trash\/foods\/bigmac-burger/);
  assert.equal(v.getEntry(e.id)!.meta.intake![0].food, "mcdonalds-big-mac");
  assert.ok((await v.foods.get("mcdonalds-big-mac"))!.meta.aliases!.includes("Bigmac burger"));
  assert.equal((await v.foods.get("bigmac-burger"))!.meta.slug, "mcdonalds-big-mac", "old references follow the redirect");
});

test("foods: edits made in Obsidian are read back", async () => {
  const v = await tempVault();
  await v.foods.upsert({ ...BIG_MAC });
  const file = v.p("foods/mcdonalds-big-mac.md");
  await writeFile(file, (await readFile(file, "utf8")).replace("calories: 563", "calories: 570"));
  await new Promise((r) => setTimeout(r, 1100)); // past the read cache's second
  assert.equal((await v.foods.get("mcdonalds-big-mac"))!.meta.nutrients!.calories, 570);
});

test("checks: impossible values and calories that don't match the macros", () => {
  assert.deepEqual(checkNutrients({ calories: 563, protein: 26, total_fat: 33, total_carbohydrate: 44, dietary_fiber: 3.5 }, { label: "1", g: 219 }), []);
  assert.match(checkNutrients({ calories: -1 }, { label: "1" })[0], /negative/);
  assert.match(checkNutrients({ calories: 900, protein: 10, total_fat: 1, total_carbohydrate: 10 }, { label: "1" })[0], /don't match/);
  assert.match(checkNutrients({ sodium: 50_000 }, { label: "1", g: 20 })[0], /Sodium .* weighs more/);
  assert.deepEqual(checkNutrients({ calories: 0, protein: 0, total_fat: 0, total_carbohydrate: 0 }, { label: "1 can", ml: 355 }), [], "a diet soda is fine");
});

// --- Lookup ---------------------------------------------------------------------------------

const FDC_SEARCH = {
  foods: [
    {
      fdcId: 170720, description: "McDONALD'S, BIG MAC", dataType: "SR Legacy",
      foodNutrients: [
        { nutrientId: 1008, unitName: "KCAL", value: 257 }, { nutrientId: 1003, unitName: "G", value: 11.82 }, { nutrientId: 1004, unitName: "G", value: 15.01 },
        { nutrientId: 1005, unitName: "G", value: 20.19 }, { nutrientId: 1079, unitName: "G", value: 1.6 }, { nutrientId: 1093, unitName: "MG", value: 460 },
        { nutrientId: 1114, unitName: "UG", value: 0.1 }, { nutrientId: 1110, unitName: "IU", value: 4 }, { nutrientId: 1007, unitName: "G", value: 1.9 },
      ],
    },
    {
      fdcId: 999, description: "Big Mac sauce", dataType: "Branded", brandName: "SOMEBRAND", servingSize: 15, servingSizeUnit: "MLT", householdServingFullText: "1 Tbsp", gtinUpc: "000111",
      foodNutrients: [{ nutrientId: 1008, unitName: "KCAL", value: 400 }, { nutrientId: 1004, unitName: "G", value: 40 }, { nutrientId: 1003, unitName: "G", value: 1 }, { nutrientId: 1005, unitName: "G", value: 8 }],
    },
    { fdcId: 1000, description: "No energy here", dataType: "Branded", foodNutrients: [{ nutrientId: 1003, unitName: "G", value: 3 }] },
  ],
};
const FDC_DETAILS = { fdcId: 170720, foodPortions: [{ amount: 1, modifier: "item", gramWeight: 219, measureUnit: { name: "undetermined" } }] };
const OFF_SEARCH = {
  hits: [
    { code: "3017620422003", product_name: "Hazelnut spread", brands: ["Northwind"], serving_size: "15 g", serving_quantity: 15, nutriments: { "energy-kcal_100g": 539, proteins_100g: 6.3, fat_100g: 30.9, carbohydrates_100g: 57.5, sugars_100g: 56.3, "saturated-fat_100g": 10.6, salt_100g: 0.1075 } },
  ],
};

function fakeFetch(calls: string[], opts: { usdaStatus?: number } = {}) {
  return async (url: string, init?: RequestInit): Promise<Response> => {
    calls.push(`${init?.method ?? "GET"} ${url.replace(/api_key=[^&]+/, "api_key=…")}`);
    const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
    if (url.includes("api.nal.usda.gov")) {
      if (opts.usdaStatus) return json({ error: "OVER_RATE_LIMIT" }, opts.usdaStatus);
      if (url.includes("/foods/search")) return json(FDC_SEARCH);
      if (url.includes("/food/170720")) return json(FDC_DETAILS);
    }
    if (url.includes("search.openfoodfacts.org")) {
      assert.match(String((init?.headers as any)?.["User-Agent"]), /llacer/, "Open Food Facts asks clients to name themselves");
      return json(OFF_SEARCH);
    }
    if (url.includes("world.openfoodfacts.org/api/v2/product/404")) return json({ status: 0 }, 404);
    return json({}, 500);
  };
}

test("lookup: USDA and Open Food Facts become per-serving candidates", async () => {
  const calls: string[] = [];
  const lookup = new FoodLookup({ fetch: fakeFetch(calls), usdaKey: "test-key" });
  const r = await lookup.lookup({ query: "big mac", brand: "McDonald's" });
  assert.deepEqual(r.errors, []);
  const mac = r.candidates[0];
  assert.equal(mac.name, "Big Mac");
  assert.equal(mac.brand, "McDonald's");
  assert.equal(mac.kind, "branded");
  assert.deepEqual(mac.serving, { label: "1 item", g: 219 }, "SR Legacy portions come from the food's details");
  assert.equal(mac.nutrients.calories, Math.round(257 * 2.19));
  assert.equal(mac.nutrients.sodium, Math.round(460 * 2.19));
  assert.equal(mac.nutrients.vitamin_d, 0.22, "µg kept; IU ignored");
  assert.equal(mac.source.ref, "fdc:170720");
  assert.ok(mac.portions.some((p) => p.label === "100 g"));
  assert.ok(!r.candidates.some((c) => c.name === "No energy here"), "no calories, no candidate");
  const sauce = r.candidates.find((c) => c.name === "Big Mac sauce")!;
  assert.deepEqual(sauce.serving, { label: "1 Tbsp", ml: 15 });
  assert.equal(sauce.brand, "Somebrand");
  const spread = r.candidates.find((c) => c.dataset === "Open Food Facts")!;
  assert.equal(spread.nutrients.calories, 81);
  assert.ok(Math.abs(spread.nutrients.sodium - 6.45) < 0.06, "sodium from salt ÷ 2.5");
  assert.ok(calls.some((c) => c.startsWith("POST https://api.nal.usda.gov/fdc/v1/foods/search?api_key=…")));

  const limited = await new FoodLookup({ fetch: fakeFetch([], { usdaStatus: 429 }) }).lookup({ query: "big mac" });
  assert.match(limited.errors[0].error, /HTTP 429.*LLACER_USDA_API_KEY/);
  assert.equal(limited.candidates[0].dataset, "Open Food Facts", "one source down, the other still answers");
});

test("MCP: food tools and entry intake round-trip", async () => {
  const v = await tempVault();
  const collect = new Map<string, (args: unknown) => Promise<unknown>>();
  createMcpServer(v, { collect, foodLookup: new FoodLookup({ fetch: fakeFetch([]) }) });
  const call = (name: string, args: any = {}) => collect.get(name)!(args) as Promise<any>;
  for (const t of ["food_find", "food_lookup", "food_upsert", "food_read", "food_merge", "food_queue", "health_summary"]) assert.ok(collect.has(t), t);

  assert.deepEqual((await call("food_find", { query: "big mac" })).matches, []);
  const found = await call("food_lookup", { query: "big mac", brand: "McDonald's" });
  const c = found.candidates[0];
  const saved = await call("food_upsert", { name: c.name, brand: c.brand, kind: c.kind, serving: c.serving, portions: c.portions, nutrients: c.nutrients, source: c.source });
  assert.equal(saved.food.slug, "mcdonalds-big-mac");
  assert.equal(saved.basis, "exact");
  assert.equal((await call("food_find", { query: "Big Mac" })).matches[0].per_serving.calories, 563);

  const e = await call("create_entry", { title: "Lunch run", occurred: "2026-10-11T12:30:00-05:00", intake: [{ food: "mcdonalds-big-mac", meal: "lunch" }], weight: "182.4" });
  assert.match(e.day_so_far, /^Oct 11 so far: 563 kcal · 25.9 g protein/);
  const est = await call("food_upsert", { name: "House fries", serving: { label: "1 basket" }, nutrients: { calories: 400 }, estimated: ["calories"], source: { type: "ai-estimate" }, pending: "web-lookup", pending_note: "Menu has no nutrition" });
  assert.equal(est.basis, "estimated");
  await call("update_entry_meta", { id: e.id, add_intake: [{ food: "house-fries", meal: "lunch" }] });
  assert.deepEqual((await call("food_queue", {})).pending.map((p: any) => [p.slug, p.uses]), [["house-fries", 1]]);
  assert.deepEqual((await call("food_queue", { action: "drop", slug: "house-fries" })).pending, []);
  const sum = await call("health_summary", { from: "2026-10-11", to: "2026-10-11" });
  assert.equal(sum.days[0].calories_in, 963);
  assert.equal((await call("food_read", { slug: "mcdonalds-big-mac" })).uses.length, 1);
});

test("Health API: a day, trends, the food library and corrections", async () => {
  const { handleHealth } = await import("../src/server/health.ts");
  const v = await tempVault();
  await v.foods.upsert({ ...BIG_MAC, aliases: ["bigmac"] });
  await v.foods.upsert({ name: "Bigmac burger", serving: { label: "1" }, nutrients: { calories: 550 }, source: { type: "ai-estimate" }, estimated: ["calories"], pending: "web-lookup" });
  await v.createEntry({ title: "Weigh-in", occurred: "2026-10-10T07:00:00-05:00", weight: "184 lb" });
  await v.createEntry({ title: "Lunch run", occurred: "2026-10-11T12:30:00-05:00", intake: [{ food: "mcdonalds-big-mac", meal: "lunch" }, { food: "bigmac-burger", meal: "snack" }], activity: [{ name: "Brisk walk", minutes: 30, kcal: 150, kcal_basis: "device" }] });
  const call = async (method: string, path: string, query: Record<string, string> = {}, body?: unknown) =>
    handleHealth(v, { method, path, query: new URLSearchParams(query), body: async () => body });

  const day = await call("GET", "/day", { d: "2026-10-11" });
  assert.equal(day.status, 200);
  const d = day.data as any;
  assert.equal(d.calories_in, 1113);
  assert.equal(d.exercise_kcal, 150);
  assert.equal(d.pending, 1);
  assert.deepEqual(d.items.map((i: any) => i.name), ["Big Mac", "Bigmac burger"]);
  assert.equal(d.activity[0].kcal_basis, "device");
  assert.equal(d.trend_kg, 83.46, "the trend carries into a day without a weigh-in");
  assert.equal((await call("GET", "/day", { d: "not-a-date" })).status, 400);

  const t = (await call("GET", "/trends", { from: "2026-10-01", to: "2026-10-11" })).data as any;
  assert.deepEqual(t.days.map((x: any) => [x.day, x.items]), [["2026-10-10", 0], ["2026-10-11", 2]], "a weigh-in day counts too");
  assert.deepEqual(t.weight.map((x: any) => x.day), ["2026-10-10", "2026-10-11"]);
  assert.equal((await call("GET", "/trends", { from: "2020-01-01", to: "2026-10-11" })).status, 400, "at most three years");

  const list = (await call("GET", "/foods")).data as any;
  assert.deepEqual(list.items.map((f: any) => [f.slug, f.basis, !!f.pending, f.uses]), [["mcdonalds-big-mac", "exact", false, 1], ["bigmac-burger", "estimated", true, 1]]);
  assert.deepEqual(((await call("GET", "/foods", { filter: "pending" })).data as any).items.map((f: any) => f.slug), ["bigmac-burger"]);
  assert.equal((await call("GET", "/foods/nope")).status, 404);

  const fixed = await call("PUT", "/foods/mcdonalds-big-mac", {}, { nutrients: { saturated_fat: 10.5, vitamin_k: null } });
  assert.equal(fixed.status, 200);
  const fd = fixed.data as any;
  assert.equal(fd.nutrients.saturated_fat, 10.5, "one decimal kept");
  assert.equal(fd.nutrients.vitamin_k, undefined);
  assert.equal(fd.food.sources.find((s: any) => s.key === fd.nutrient_sources.saturated_fat).type, "user");
  assert.equal((await call("PUT", "/foods/mcdonalds-big-mac", {}, { nutrients: { calories: "lots" } })).status, 400);

  const dry = (await call("POST", "/foods/merge", {}, { from: "bigmac-burger", into: "mcdonalds-big-mac", dry_run: true })).data as any;
  assert.equal(dry.entries, 1);
  await call("POST", "/foods/merge", {}, { from: "bigmac-burger", into: "mcdonalds-big-mac" });
  assert.equal(((await call("GET", "/day", { d: "2026-10-11" })).data as any).calories_in, 1126);
});

test("health backfill: past check-ins, a batch at a time, resumable", async () => {
  const { healthBackfill } = await import("../src/core/health.ts");
  const v = await tempVault();
  await v.foods.upsert({ ...BIG_MAC });
  const old = await v.createEntry({ title: "Daily check-in: Sep 3", occurred: "2026-09-03T21:00:00-05:00", type: "reflection", tags: ["daily-check-in"], body: "## Health\nFine.\n\n## Meals\n- Lunch: Big Mac\n\n## Exercise\nWalked 30 min." });
  const untagged = await v.createEntry({ title: "Busy day", occurred: "2026-09-04T21:00:00-05:00", body: "Long day.\n\n## Meals\nOatmeal, then pizza." });
  await v.createEntry({ title: "Unrelated", occurred: "2026-09-05T10:00:00-05:00", body: "Fixed the fence." });
  await v.createEntry({ title: "Already logged", occurred: "2026-09-06T12:00:00-05:00", tags: ["daily-check-in"], intake: [{ food: "mcdonalds-big-mac" }] });

  assert.deepEqual(await healthBackfill(v, { action: "status" }), { remaining: 2, done: 0, updated: undefined });
  const batch: any = await healthBackfill(v, { action: "next", limit: 5 });
  assert.deepEqual(batch.entries.map((e: any) => e.id), [untagged.id, old.id], "newest first");
  assert.equal(batch.entries[1].sections, "## Meals\n- Lunch: Big Mac\n\n## Exercise\nWalked 30 min.", "only the food and exercise sections");

  await v.updateEntryMeta(old.id, { intake: [{ food: "mcdonalds-big-mac", meal: "lunch" }], activity: [{ name: "Walk", minutes: 30 }] });
  const res: any = await healthBackfill(v, { action: "done", ids: [old.id, untagged.id, "nope"] });
  assert.deepEqual(res, { recorded: 2, remaining: 0 });
  assert.equal(((await healthBackfill(v, { action: "status" })) as any).done, 2);
  assert.match(await readFile(v.p(v.getEntry(old.id)!.path), "utf8"), /## Meals\n- Lunch: Big Mac\n\n## Exercise\nWalked 30 min\./, "the text is unchanged");
});
