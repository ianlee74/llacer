#!/usr/bin/env node
// Makes a demo vault full of invented people, for trying llacer and for the site's screenshots
// (scripts/site-screenshots.ts). It never touches your own vault or app folder.
//
//   node scripts/demo-vault.ts <new folder>     makes <folder>/vault and <folder>/app, and says how to open them
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { LocalVault } from "../src/core/vault.ts";

const DAY = 86_400_000;
const pad = (n: number) => String(n).padStart(2, "0");
/** `n` days before today, at a time of day, in local time. */
export function ago(n: number, time = "09:00"): string {
  const d = new Date(Date.now() - n * DAY);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${time}`;
}
const day = (n: number) => ago(n).slice(0, 10);

/** Fills an empty vault. Every date counts back from today, so it never looks old. */
export async function seedDemo(v: LocalVault): Promise<{ today: { id: string; title: string } }> {
  const topic = (type: string, slug: string, title: string, summary: string, fields: Record<string, any> = {}) => v.upsertTopic({ type, slug, title, summary, fields });
  await topic("places", "pine-lake-lodge", "Pine Lake lodge", "The house on the north shore. Home since the move.", { address: { city: "Pine Lake", country: "US" }, coords: { lat: 46.12, lon: -89.61 } });
  await topic("places", "cedar-street", "12 Cedar St", "The old apartment.", { address: { city: "Riverton", country: "US" }, coords: { lat: 43.07, lon: -89.4 } });
  await topic("places", "harbor-cafe", "Harbor Café", "Good coffee, better window seats.", { address: { city: "Pine Lake", country: "US" }, coords: { lat: 46.1, lon: -89.65 } });
  await topic("orgs", "northwind-labs", "Northwind Labs", "Makes sensors for weather stations. Maya and Priya work here.");
  await topic("people", "maya-ortiz", "Maya Ortiz", "Designer. Lives by Pine Lake.", { relations: [{ kind: "works-at", with: "northwind-labs", title: "Designer" }] });
  await topic("people", "theo-ortiz", "Theo Ortiz", "Maya's husband. Always has a boat project going.", { relations: [{ kind: "spouse", with: "maya-ortiz" }] });
  await topic("people", "elena-ortiz", "Elena Ortiz", "Maya's mother. Tells the best stories about the lake.", { relations: [{ kind: "parent", with: "maya-ortiz" }] });
  await topic("people", "priya-raman", "Priya Raman", "Engineer at Northwind Labs, and a friend since the first week.", { relations: [{ kind: "works-at", with: "northwind-labs" }, { kind: "friend", with: "maya-ortiz" }] });
  await topic("people", "aldo-ferretti", "Aldo Ferretti", "Runs the boat rental.", { relations: [{ kind: "friend", with: "theo-ortiz" }] });
  await topic("people", "sam-okafor", "Sam Okafor", "Product lead for the field app.", { relations: [{ kind: "works-at", with: "northwind-labs" }] });
  await topic("pets", "june", "June", "The dog. Loves the lake, hates the vacuum.", { relations: [{ kind: "pet-of", with: "maya-ortiz" }] });
  await topic("projects", "canoe-rebuild", "Canoe rebuild", "Bringing a 1962 cedar canoe back to the water.");
  await topic("projects", "field-app", "Field app", "Northwind's app for reading weather stations on site.");
  await topic("hobbies", "bread", "Bread baking", "Sourdough, mostly.");
  await v.setRole("cedar-street", { name: "home", from: "2019", from_precision: "year" });
  await v.setRole("pine-lake-lodge", { name: "home", from: "2024-03", from_precision: "month" });
  await v.upsertTag("family", { kind: "category" });
  await v.upsertTag("lake", { parents: ["family"] });
  await v.upsertTag("work", { kind: "category" });

  const food = (name: string, label: string, g: number, n: [number, number, number, number, number]) => v.foods.upsert({ name, serving: { label, g }, source: { type: "label" },
    nutrients: { calories: n[0], protein: n[1], total_fat: n[2], total_carbohydrate: n[3], dietary_fiber: n[4] } });
  await food("Oatmeal with blueberries", "1 bowl", 260, [290, 9, 6, 52, 8]);
  await food("Greek yogurt", "1 cup", 227, [150, 23, 4, 8, 0]);
  await food("Turkey sandwich", "1 sandwich", 240, [430, 30, 14, 45, 6]);
  await food("Lentil soup", "1 bowl", 350, [320, 18, 7, 48, 15]);
  await food("Grilled salmon", "6 oz", 170, [350, 40, 20, 0, 0]);
  await food("Roasted vegetables", "1 cup", 200, [140, 4, 6, 20, 6]);

  const entry = (title: string, occurred: string, body: string, extra: Record<string, any> = {}, priv = false) => v.createEntry({ title, occurred, body, ...extra } as any, { private: priv });
  await entry("Mom's summers at the lake", "2015-07-19", "Mom talked about the summers she spent at Pine Lake as a girl, and the green canoe her father kept there.", { people: ["elena-ortiz"], topics: ["pine-lake-lodge"], tags: ["family"] });
  await entry("Met Theo", "2012-06-16", "Met Theo at Priya's cousin's cookout. He talked about boats for an hour.", { people: ["theo-ortiz"] });
  await entry("Our wedding", "2016-09-10", "Married Theo on the north shore. It rained until ten minutes before.", { people: ["theo-ortiz", "elena-ortiz"], topics: ["pine-lake-lodge"], tags: ["family"] });
  await entry("Moved into Cedar Street", "2019-05", "Third floor, no elevator, great light.", { occurred_precision: "month", people: ["theo-ortiz"], topics: ["cedar-street"] });
  await entry("June comes home", "2021-05-18", "Nine weeks old and already in charge.", { people: ["theo-ortiz"], topics: ["june"], tags: ["family"] });
  await entry("Started at Northwind Labs", "2022-09-05", "First day. Priya showed me where the good coffee is.", { people: ["priya-raman"], topics: ["northwind-labs"], tags: ["work"] });
  await entry("Moved to Pine Lake", "2024-03", "Two trucks, one very excited dog.", { occurred_precision: "month", people: ["theo-ortiz"], topics: ["pine-lake-lodge", "june"], tags: ["family"] });

  const usual: [string, string, string[], string[], string[]][] = [
    ["Coffee with Priya", "Caught up at the Harbor Café.", ["priya-raman"], ["harbor-cafe"], []],
    ["Canoe: another rib done", "Steamed and clamped one more cedar rib.", ["theo-ortiz"], ["canoe-rebuild"], ["lake"]],
    ["Field app standup", "Offline sync is the last big piece.", ["sam-okafor", "priya-raman"], ["field-app", "northwind-labs"], ["work"]],
    ["Walk by the lake", "June found every puddle.", ["theo-ortiz"], ["june", "pine-lake-lodge"], ["lake"]],
    ["Dinner with Mom", "She brought the photo albums.", ["elena-ortiz", "theo-ortiz"], ["pine-lake-lodge"], ["family"]],
    ["Design review", "Sam liked the big-button layout for gloves.", ["sam-okafor"], ["field-app"], ["work"]],
    ["Boat day with Aldo", "Aldo lent us his spare paddles.", ["aldo-ferretti", "theo-ortiz"], ["pine-lake-lodge"], ["lake"]],
    ["New loaf", "Better crumb this time. Longer proof next.", [], ["bread"], []],
  ];
  // The years before, busier lately; nothing before it could have happened.
  const since: Record<string, string> = { june: "2021-05-18", "northwind-labs": "2022-09-05", "field-app": "2025-02-01", "canoe-rebuild": "2024-04-01", "pine-lake-lodge": "2024-03-15", "harbor-cafe": "2024-03-15" };
  for (let i = 0; i < 170; i++) {
    const [title, body, people, topics, tags] = usual[(i * 5 + Math.floor(i / 7)) % usual.length];
    const when = ago(16 + Math.round(i * 8 + (i * i) / 12) + (i % 3), `${pad(8 + (i * 3) % 12)}:${pad((i * 17) % 60)}`);
    if (topics.some((t) => since[t] && when < since[t])) {
      if (i % 3) await entry(i % 2 ? "Dinner with Mom" : "Sunday bike ride", when, i % 2 ? "Her kitchen, too much food." : "Out past the mill and back.", { people: i % 2 ? ["elena-ortiz", "theo-ortiz"] : ["theo-ortiz"], tags: ["family"] });
    } else await entry(title, when, body, { people, topics, tags }, i % 23 === 11);
  }
  // Two weeks of meals, exercise and weight.
  for (let n = 14; n >= 1; n--) {
    await entry("Morning weigh-in", ago(n, "07:05"), "", { weight: `${(158.4 + n * 0.16 + (n % 3) * 0.3).toFixed(1)} lb`, intake: [{ food: n % 2 ? "oatmeal-with-blueberries" : "greek-yogurt", meal: "breakfast" }] });
    await entry("Lunch and dinner", ago(n, "19:30"), "", { intake: [{ food: n % 3 ? "turkey-sandwich" : "lentil-soup", meal: "lunch" }, { food: "grilled-salmon", meal: "dinner" }, { food: "roasted-vegetables", meal: "dinner", qty: 1 + (n % 2) }] });
    if (n % 2) await entry("Trail run with June", ago(n, "17:15"), "Cold and clear.", { topics: ["june"], activity: [{ name: "Running", minutes: 25 + n }] });
  }
  await v.goals.set({ kind: "nutrient", nutrient: "protein", min: 90, from: day(14) });
  await v.goals.set({ kind: "nutrient", nutrient: "calories", max: 2000, from: day(14) });
  await v.goals.set({ kind: "exercise", exercise: "minutes", min: 150, from: day(14) });

  await entry("Oatmeal and a plan", ago(0, "07:20"), "Blueberries from the freezer. Today is for the canoe.", { weight: "158.2 lb", intake: [{ food: "oatmeal-with-blueberries", meal: "breakfast" }] });
  await entry("Field app: sync works offline", ago(0, "09:40"), "Priya got the offline sync working. Sam wants to try it at the hill station next week.", { people: ["priya-raman", "sam-okafor"], topics: ["northwind-labs"], project: "field-app", tags: ["work"] });
  await entry("Soup with Aldo", ago(0, "12:15"), "Lentil soup at the Harbor Café. Aldo knows someone with old brass fittings.", { people: ["aldo-ferretti"], topics: ["harbor-cafe", "canoe-rebuild"], intake: [{ food: "lentil-soup", meal: "lunch" }] });
  await entry("Something for Theo", ago(0, "13:00"), "A surprise.", { people: ["theo-ortiz"] }, true);
  const title = "First coat of varnish on the canoe";
  const last = await entry(title, ago(0, "15:30"), "Theo and I put the first coat of varnish on. Mom says her father's canoe was the same green.", { people: ["theo-ortiz", "elena-ortiz"], topics: ["canoe-rebuild"], tags: ["lake"] });
  await v.water.add({ amount: 24, day: day(0) });

  const todo = (title: string, extra: Record<string, any> = {}) => v.todos.add({ todo_type: "task", title, author: "me", ...extra } as any);
  await todo("Call Aldo about the brass fittings", { due: day(0), about_topics: ["aldo-ferretti", "canoe-rebuild"] });
  await todo("Send Sam the glove layout", { due: day(-1), priority: 2, about_topics: ["field-app"] });
  await todo("Book June's checkup", { due: day(-4), about_topics: ["june"] });
  await todo("Order more epoxy", { about_topics: ["canoe-rebuild"] });
  await v.todos.add({ todo_type: "question", title: "What year did your grandfather buy the green canoe?", about_topics: ["elena-ortiz"] } as any);
  return { today: { id: last.id, title } };
}

/** Says each entry was written when it happened, not now, so today isn't full of old news. */
function backdate(root: string): void {
  for (const f of readdirSync(path.join(root, "journal"), { recursive: true, encoding: "utf8" })) {
    if (!f.endsWith(".md")) continue;
    const file = path.join(root, "journal", f), text = readFileSync(file, "utf8");
    const occurred = /^occurred: ["']?(\d{4}-\d{2}-\d{2}T[^"'\s]+)/m.exec(text)?.[1] ?? `${path.basename(f).slice(0, 10).replace(/-00/g, "-01")}T12:00:00Z`;
    writeFileSync(file, text.replace(/^created: .*$/m, `created: ${occurred}`));
  }
}

/** Makes <dir>/vault and <dir>/app, filled in. */
export async function makeDemo(dir: string): Promise<void> {
  const full = path.resolve(dir);
  if (existsSync(full) && readdirSync(full).length) throw new Error(`${full} isn't empty. Give a new folder.`);
  mkdirSync(full, { recursive: true });
  delete process.env.LLACER_VAULT;
  process.env.LLACER_DATA = path.join(full, "app");
  const { makeVault } = await import("../src/core/new-vault.ts");
  const { addVault } = await import("../src/core/vaults.ts");
  const { LocalVault } = await import("../src/core/vault.ts");
  const { ConversationStore } = await import("../src/server/conversations.ts");
  const root = path.join(full, "vault");
  await makeVault(root, "demo passphrase");
  await addVault({ path: root, name: "Demo" });
  const v = await new LocalVault(root).open();
  try {
    const { today } = await seedDemo(v);
    const chats = new ConversationStore(v);
    const turn = async (id: string, text: string, reply: string, tools: any[] = []) => {
      await chats.begin(id, text);
      await chats.append(id, { at: new Date().toISOString(), answered: new Date().toISOString(), text, events: [...tools, { t: "text", text: reply }, { t: "result", ok: true }] });
    };
    await turn("demo-canoe", "Theo and I got the first coat of varnish on the canoe this afternoon. Mom says her father's was the same green.",
      "Saved. That's the green canoe your mother told you about in 2015, so I linked her too.",
      [{ t: "tool", name: "create_entry" }, { t: "tool_result", name: "create_entry", ok: true, change: "created", ref: { kind: "entry", id: today.id, title: today.title } }]);
    await turn("demo-canoe", "When did we start on it?", "In the spring of 2024, soon after you moved to Pine Lake. You've worked on it with Theo ever since.", [{ t: "tool", name: "search" }]);
  } finally {
    v.close();
  }
  backdate(root);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = process.argv[2];
  if (!dir) { console.error("Usage: node scripts/demo-vault.ts <new folder>"); process.exit(1); }
  await makeDemo(dir);
  const app = path.join(path.resolve(dir), "app");
  console.log(`Demo vault made (passphrase: demo passphrase). Open it with LLACER_VAULT unset and:\n  LLACER_DATA=${app} PORT=4899 node src/cli/llacer.ts serve`);
}
