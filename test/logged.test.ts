// The Logged strip on the draft card: the ~~~logged block, amounts, the "Logged changes:" text a
// save sends, and the preview the card asks the server for. Fixture foods only; no network, no model.
import { test } from "node:test";
import assert from "node:assert/strict";
import { amountText, convertQty, loggedChanges, parseLogged, qtyText, stepQty, type LoggedDraft } from "../src/shared/logged.ts";
import { systemPrompt } from "../src/agent/prompts.ts";
import { tempVault } from "./helpers.ts";

const BIG_MAC = {
  name: "Big Mac", brand: "McDonald's", serving: { label: "1 sandwich", g: 219 },
  nutrients: { calories: 563, protein: 26, total_fat: 33, total_carbohydrate: 44, dietary_fiber: 3.5 },
  source: { type: "usda-fdc" as const, ref: "fdc:170720" },
};
const FRIES = {
  name: "French fries", brand: "McDonald's", serving: { label: "1 medium", g: 111 }, portions: [{ label: "1 small", g: 71 }, { label: "1 large", g: 150 }],
  nutrients: { calories: 320, protein: 5, total_fat: 15, total_carbohydrate: 43 },
  source: { type: "usda-fdc" as const, ref: "fdc:170721" },
};
const MILK = {
  name: "Whole milk", serving: { label: "1 cup", g: 244, ml: 240 },
  nutrients: { calories: 149, protein: 8, total_fat: 8, total_carbohydrate: 12 },
  source: { type: "usda-fdc" as const, ref: "fdc:746782" },
};
const SALAD = {
  name: "Side salad", brand: "McDonald's", serving: { label: "1 salad", g: 87 },
  nutrients: { calories: 15, protein: 1, total_fat: 0, total_carbohydrate: 3 },
  source: { type: "web" as const, ref: "https://example.test/side-salad" },
};

test("logged: the block is read, checked, and anything else is refused", () => {
  const d = parseLogged('{"day":"2026-10-11","intake":[{"food":"big-mac","qty":2,"unit":"sandwich","meal":"lunch"},{"lookup":"sweet potato fries","meal":"lunch"}],"activity":[{"name":"Walk","minutes":30}],"weight":"182.4 lb"}');
  assert.deepEqual(d, {
    day: "2026-10-11",
    intake: [{ food: "big-mac", qty: 2, unit: "sandwich", meal: "lunch" }, { food: "", meal: "lunch", lookup: "sweet potato fries" }],
    activity: [{ name: "Walk", minutes: 30 }],
    weight: "182.4 lb",
  });
  assert.deepEqual(parseLogged('{"intake":[{"food":"apple","meal":"brunch"}]}'), { intake: [{ food: "apple" }] }, "an unknown meal is dropped");
  assert.equal(parseLogged('{"intake":[{"food":"apple"'), null, "half a block (still streaming)");
  assert.equal(parseLogged("[]"), null);
  assert.equal(parseLogged('{"intake":[{"qty":1}]}'), null, "an item needs a food or a lookup");
  assert.equal(parseLogged('{"intake":[{"food":"apple","qty":-1}]}'), null);
  assert.equal(parseLogged('{"activity":[{"minutes":5}]}'), null, "an activity needs a name");
});

test("logged: amounts step in quarters, halves and tens, and convert between units", () => {
  assert.equal(stepQty(1, 1), 1.5);
  assert.equal(stepQty(1, -1), 0.75);
  assert.equal(stepQty(0.75, 1), 1);
  assert.equal(stepQty(0.25, -1), 0.25, "never below the smallest step");
  assert.equal(stepQty(1.3, 1), 1.5, "an odd amount moves to the next step");
  assert.equal(stepQty(1.3, -1), 1);
  assert.equal(stepQty(2, -1), 1.5);
  assert.equal(stepQty(85, 1, "g"), 90);
  assert.equal(stepQty(100, 1, "g"), 125);
  assert.equal(stepQty(100, -1, "g"), 90);
  assert.equal(stepQty(10, -1, "ml"), 10);
  const serving = { unit: "", label: "1 medium", servings: 1 };
  const large = { unit: "1 large", label: "1 large", servings: 150 / 111 };
  const oz = { unit: "oz", label: "oz", servings: 28.349523125 / 111 };
  assert.equal(convertQty(1, serving, large), 0.75);
  assert.equal(convertQty(1, serving, oz), 4, "111 g ≈ 3.9 oz, to the half");
  assert.equal(convertQty(2, large, { unit: "g", label: "g", servings: 1 / 111 }), 300);
  assert.equal(qtyText(1.5), "1½");
  assert.equal(qtyText(0.25), "¼");
  assert.equal(qtyText(2.3), "2.3");
  assert.equal(amountText(undefined), "1 serving");
  assert.equal(amountText(2), "2 servings");
  assert.equal(amountText(0.5, "cup"), "½ cup");
  assert.equal(amountText(2, "sandwich"), "2 sandwiches");
  assert.equal(amountText(1.5, "cup"), "1½ cups");
  assert.equal(amountText(2, "1 large"), "2 large", "a portion's \"1\" isn't repeated");
  assert.equal(amountText(3, "slice"), "3 slices");
  assert.equal(amountText(12, "fl oz"), "12 fl oz");
  assert.equal(amountText(2, "1/2 cup dry"), "2 × 1/2 cup dry", "a label that starts with its own amount");
});

test("logged: changes made on the card become a 'Logged changes:' list and the block to log", () => {
  const before: LoggedDraft = { day: "2026-10-11", intake: [
    { food: "big-mac", qty: 1, meal: "lunch" },
    { food: "fries", qty: 1, meal: "lunch" },
    { food: "milk", qty: 1, unit: "cup", meal: "drink" },
  ] };
  const names = { "big-mac": "Big Mac", fries: "French fries", "side-salad": "Side salad", milk: "Whole milk" };
  assert.equal(loggedChanges(before, before, names), "", "nothing changed: plain save");

  const after: LoggedDraft = { ...before, intake: [
    { food: "big-mac", qty: 2, meal: "lunch" },
    { food: "side-salad", qty: 1, meal: "lunch" },
    { food: "milk", qty: 1, unit: "cup", meal: "drink" },
  ] };
  const msg = loggedChanges(before, after, names, new Set([2]));
  assert.equal(msg, [
    "Logged changes:",
    "- Lunch: Big Mac 1 serving → 2 servings",
    "- Lunch: French fries → Side salad (side-salad), 1 serving",
    "- Drink: remove Whole milk (1 cup)",
    "",
    "Log exactly this:",
    "~~~logged",
    JSON.stringify({ day: "2026-10-11", intake: [{ food: "big-mac", qty: 2, meal: "lunch" }, { food: "side-salad", qty: 1, meal: "lunch" }] }),
    "~~~",
  ].join("\n"));

  const lookup = loggedChanges(before, { ...before, intake: [before.intake[0], { food: "", lookup: "sweet potato fries", qty: 1, meal: "lunch" }, before.intake[2]] }, names);
  assert.match(lookup, /- Lunch: French fries → a new food, “sweet potato fries” \(look it up\), 1 serving\n/);
  assert.equal(parseLogged(lookup.split("~~~logged\n")[1].split("\n~~~")[0])!.intake[1].lookup, "sweet potato fries", "the block it sends reads back");
});

test("logged: the preview prices the block from the library and counts it in the day", async () => {
  const { handleHealth } = await import("../src/server/health.ts");
  const v = await tempVault();
  for (const f of [BIG_MAC, FRIES, MILK, SALAD]) await v.foods.upsert(f);
  await v.createEntry({ title: "Breakfast", occurred: "2026-10-11T08:00:00-05:00", intake: [{ food: "whole-milk", qty: 1, unit: "cup", meal: "breakfast" }], weight: "184 lb" });
  const call = async (method: string, path: string, query: Record<string, string> = {}, body?: unknown) =>
    handleHealth(v, { method, path, query: new URLSearchParams(query), body: async () => body });

  const r = await call("POST", "/preview", {}, {
    day: "2026-10-11",
    intake: [
      { food: "mcdonalds-big-mac", qty: 2, unit: "sandwich", meal: "lunch" },
      { food: "mcdonalds-french-fries", qty: 1, unit: "large", meal: "lunch" },
      { food: "whole-milk", qty: 1, unit: "tbsp", meal: "drink" },
      { food: "mcdonalds-big-mac", qty: 1, unit: "cup", meal: "snack" },
      { food: "whopper", meal: "snack" },
      { food: "", lookup: "sweet potato fries", meal: "lunch" },
    ],
    activity: [{ name: "Brisk walk", minutes: 30, kcal: 150, kcal_basis: "device" }],
    weight: "182.4 lb",
  });
  assert.equal(r.status, 200);
  const p = r.data as any;
  assert.equal(p.day, "2026-10-11");
  assert.deepEqual(p.intake.map((i: any) => [i.name, i.kcal, !!i.problem]), [
    ["Big Mac", 1126, false], ["French fries", Math.round(320 * 150 / 111), false], ["Whole milk", Math.round(149 * 14.78676478125 / 240), false],
    ["Big Mac", undefined, true], [undefined, undefined, true], ["sweet potato fries", undefined, true],
  ]);
  assert.match(p.intake[3].problem, /no volume/);
  assert.match(p.intake[4].problem, /Unknown food "whopper"/);
  assert.match(p.intake[5].problem, /looked up when you save/);
  // Units the card offers: the item's own word for the serving, the portions, then oz (US units).
  assert.deepEqual(p.intake[0].units.map((u: any) => u.unit), ["sandwich", "oz"]);
  assert.deepEqual(p.intake[1].units.map((u: any) => [u.unit, Math.round(u.servings * 100) / 100]), [["", 1], ["1 small", 0.64], ["large", 1.35], ["oz", 0.26]]);
  assert.deepEqual(p.intake[2].units.map((u: any) => u.unit), ["", "tbsp", "oz", "cup", "fl oz"], "a unit already used comes right after the serving");
  assert.deepEqual(p.intake[4].units, []);
  assert.deepEqual(p.activity, [{ name: "Brisk walk", minutes: 30, kcal: 150 }]);
  assert.deepEqual(p.weight, { kg: 82.74, label: "182.4 lb" });
  const kcal = Math.round(149 + 1126 + 320 * 150 / 111 + 149 * 14.78676478125 / 240);
  assert.match(p.line, new RegExp(`^Oct 11 with this entry: ${kcal.toLocaleString("en-US")} kcal · .* · 150 kcal exercise · 184\\.0 lb`), "the earliest weigh-in of the day counts");

  // A draft that changes an existing entry replaces it instead of counting twice.
  const lunch = await v.createEntry({ title: "Lunch", occurred: "2026-10-11T12:30:00-05:00", intake: [{ food: "mcdonalds-big-mac", meal: "lunch" }] });
  const again = (await call("POST", "/preview", {}, { day: "2026-10-11", entry: lunch.id, intake: [{ food: "mcdonalds-big-mac", qty: 2, meal: "lunch" }] })).data as any;
  assert.match(again.line, /^Oct 11 with this entry: 1,275 kcal/, "149 + 2 × 563, not 3 Big Macs");

  // Nothing was saved.
  assert.equal(v.getEntry(lunch.id)!.meta.intake!.length, 1);
  assert.equal(v.allEntries().length, 2);
  assert.equal((await call("POST", "/preview", {}, { intake: "nope" })).status, 400);
});

test("logged: recent foods are the ones logged lately, latest first", async () => {
  const { handleHealth } = await import("../src/server/health.ts");
  const v = await tempVault();
  for (const f of [BIG_MAC, FRIES, MILK, SALAD]) await v.foods.upsert(f);
  await v.createEntry({ title: "Lunch", occurred: "2026-10-09T12:00:00-05:00", intake: [{ food: "mcdonalds-big-mac" }, { food: "mcdonalds-french-fries" }] });
  await v.createEntry({ title: "Breakfast", occurred: "2026-10-10T08:00:00-05:00", intake: [{ food: "whole-milk" }] });
  await v.createEntry({ title: "Dinner", occurred: "2026-10-10T19:00:00-05:00", intake: [{ food: "mcdonalds-big-mac" }] });
  const r = await handleHealth(v, { method: "GET", path: "/foods", query: new URLSearchParams({ filter: "recent" }), body: async () => ({}) });
  assert.deepEqual((r.data as any).items.map((f: any) => f.slug), ["mcdonalds-big-mac", "whole-milk", "mcdonalds-french-fries"], "never-logged foods aren't recent; ties go to the most used");
});

test("logged: the converse prompt asks for the block and reads the changes", () => {
  const p = systemPrompt();
  assert.match(p, /### The Logged list on the card/);
  assert.match(p, /~~~logged \(three tildes, then logged\)/);
  assert.match(p, /"save" followed by "Logged changes:"/);
  assert.match(p, /An item with "lookup" instead of a food is a new food/);
  assert.match(p, /change those words to match, and nothing else in the text/);
});
