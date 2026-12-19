import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { GUIDE_MARK, GuideKeeper, INDEX_LIMIT, buildIndexes, removeGuides, topicLine, writeGuides } from "../src/core/guides.ts";
import { isGuideFile, safeSlug } from "../src/core/util.ts";
import { generateKeypair } from "../src/core/crypto.ts";
import { LocalVault } from "../src/core/vault.ts";
import { indexPathOf, tempVault } from "./helpers.ts";

const GUIDE = "---\nkind: guide\n---\n\n# A guide\n";
const INDEX = "---\nkind: index\ngenerator: llacer\ncount: 0\n---\n\n# Index\n";

async function put(root: string, rel: string, text: string) {
  await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
  await writeFile(path.join(root, rel), text);
}

/** Runs fn, collecting what it logs with console.error. */
async function quietly<T>(fn: () => Promise<T>): Promise<{ value: T; logged: string[] }> {
  const logged: string[] = [];
  const orig = console.error;
  console.error = (...a: unknown[]) => { logged.push(a.map(String).join(" ")); };
  try { return { value: await fn(), logged }; } finally { console.error = orig; }
}

test("guides: names", () => {
  for (const n of ["AGENTS.md", "agents.md", "CLAUDE.md", "_index.md", "_index-a.md", "_INDEX-MA.md"]) assert.ok(isGuideFile(n), n);
  for (const n of ["agents-of-shield.md", "claude-morse.md", "index.md", "_indexes.md", "AGENTS.txt"]) assert.ok(!isGuideFile(n), n);
  assert.equal(safeSlug("claude"), "claude-1");
  assert.equal(safeSlug("claude-morse"), "claude-morse");
});

test("guides: guide and index files are never read as records", async () => {
  const v = await tempVault();
  await v.upsertTopic({ type: "projects", title: "Garden" });
  const files = [
    "AGENTS.md", "CLAUDE.md", "_index.md",
    "journal/AGENTS.md", "journal/_index.md", "journal/2026/_index.md", "journal/2026/10/_index.md",
    "topics/AGENTS.md", "topics/people/AGENTS.md", "topics/people/_index.md", "topics/people/_index-a.md", "topics/people/CLAUDE.md",
    "topics/projects/garden/agents.md", "topics/projects/garden/_index.md",
    "todos/AGENTS.md", "todos/_index.md", "todos/2026/10/_index.md",
    "foods/AGENTS.md", "foods/_index.md", "goals/AGENTS.md", "goals/_index.md",
    "plans/AGENTS.md", "templates/AGENTS.md", "templates/_index.md", "inbox/AGENTS.md",
  ];
  for (const f of files) await put(v.root, f, f.includes("_index") ? INDEX : GUIDE);
  const { logged } = await quietly(async () => {
    const fresh = await new LocalVault(v.root, { indexPath: indexPathOf(v) }).open(); // a full scan
    assert.deepEqual(fresh.allTopics().map((t) => t.meta.slug), ["garden"]);
    assert.deepEqual(fresh.allEntries(), []);
    fresh.close();
    assert.deepEqual(await v.todos.all(), []);
    assert.deepEqual(await v.foods.all(), []);
    assert.deepEqual(v.goals.list("all"), []);
    assert.deepEqual(await v.plans.list({ status: "all" }), []);
    assert.ok((await v.templates.list()).every((t) => t.builtin), "only the built-in templates");
    assert.deepEqual(await v.pages.list("garden"), []);
    assert.deepEqual(await v.photos.inbox(), []);
  });
  assert.deepEqual(logged, [], "nothing logged as unreadable");
});

test("guides: a record called Claude doesn't take a guide's name", async () => {
  const v = await tempVault();
  const res = await v.upsertTopic({ type: "people", title: "Claude" });
  assert.equal(res.slug, "claude-1");
  assert.ok(existsSync(v.p("topics/people/claude-1.md")));
  assert.equal((await v.upsertTopic({ type: "people", title: "Claude", aliases: ["C"] })).created, false, "the same name finds it again");
});

test("guides: fields another app wrote survive llacer's saves of plans, templates and pages", async () => {
  const v = await tempVault();
  await v.plans.set({ kind: "supplement", name: "Vitamin D", times: ["08:00"], dose: "1 softgel" });
  const planFile = v.p("plans/vitamin-d.md");
  await writeFile(planFile, (await readFile(planFile, "utf8")).replace("status: active", "status: active\nreminder_app: pillbox"));
  await new Promise((r) => setTimeout(r, 1100)); // past the plans cache's mtime check
  await v.plans.set({ slug: "vitamin-d", kind: "supplement", name: "Vitamin D", times: ["09:00"] } as any);
  const plan = await readFile(planFile, "utf8");
  assert.match(plan, /reminder_app: pillbox/);
  assert.match(plan, /09:00/);

  await v.templates.save({ name: "Weekly review", body: "## Wins" });
  const tFile = v.p("templates/weekly-review.md");
  await writeFile(tFile, (await readFile(tFile, "utf8")).replace("name: Weekly review", "name: Weekly review\ncolor: green"));
  await v.templates.save({ name: "Weekly review", body: "## Wins\n## Misses" });
  assert.match(await readFile(tFile, "utf8"), /color: green/);

  await v.upsertTopic({ type: "projects", title: "Garden" });
  const page = await v.pages.create("garden", { title: "Plan" });
  const pFile = v.p(`topics/projects/garden/${page.slug}.md`);
  await writeFile(pFile, (await readFile(pFile, "utf8")).replace("order: 10", "order: 10\nowner: sam-lee"));
  await v.pages.save("garden", page.slug, { body: "Beds by the fence." });
  await v.pages.reorder("garden", [page.slug]);
  const p = await readFile(pFile, "utf8");
  assert.match(p, /owner: sam-lee/);
  assert.match(p, /Beds by the fence/);
});

test("guides: one-line summaries, set or worked out", async () => {
  const v = await tempVault();
  await v.upsertTopic({ type: "orgs", title: "Acme", fields: { industry: "Rockets", headquarters: "Mesa, AZ" } });
  await v.upsertTopic({ type: "people", title: "Sam Lee", fields: { relationship: "college roommate", job_title: "Engineer" }, add_relations: [{ kind: "works-at", with: "acme" }] });
  await v.upsertTopic({ type: "people", title: "Ann Bo", summary: "In Google Contacts.\n\nMet at the [[acme|Acme]] picnic in 2019." });
  await v.upsertTopic({ type: "people", title: "Jo Ray", fields: { summary: "  Neighbor\nwith the  red truck " } });
  const titleOf = (s: string) => v.getTopic(s)?.meta.title;
  assert.equal(topicLine(v.getTopic("sam-lee")!, titleOf), "college roommate; Engineer at Acme");
  assert.equal(topicLine(v.getTopic("acme")!, titleOf), "Rockets; Mesa, AZ");
  assert.equal(topicLine(v.getTopic("ann-bo")!, titleOf), "Met at the Acme picnic in 2019.");
  assert.equal(v.getTopic("jo-ray")!.meta.summary, "Neighbor with the red truck", "stored on one line");
  assert.equal(topicLine(v.getTopic("jo-ray")!, titleOf), "Neighbor with the red truck");
});

test("guides: indexes list public records only, and are the same every time", async () => {
  const { recipient } = await generateKeypair();
  const v = await tempVault({ recipient });
  await v.upsertTopic({ type: "people", title: "Sam Lee", fields: { summary: "College roommate" } });
  await v.createEntry({ title: "Lunch with Sam", occurred: "2026-10-04T12:30:00-05:00", body: "Tacos. <private>Sam's diagnosis</private>", people: ["sam-lee"], tags: ["food"] });
  await v.createEntry({ title: "A private day", occurred: "2026-10-05", body: "Secret." }, { private: true });
  await v.todos.add({ todo_type: "task", title: "Call Sam", due: "2026-11-01" } as any);

  const first = await writeGuides(v);
  for (const f of ["AGENTS.md", "CLAUDE.md", "_index.md", "journal/AGENTS.md", "journal/_index.md", "journal/2026/_index.md", "topics/_index.md", "topics/people/AGENTS.md", "topics/people/_index.md", "todos/_index.md", "todos/AGENTS.md"]) {
    assert.ok(first.written.includes(f), `wrote ${f}`);
  }
  const year = await readFile(v.p("journal/2026/_index.md"), "utf8");
  assert.match(year, /- 2026-10-04 — \[\[journal\/2026\/10\/2026-10-04T123000-0500_lunch-with-sam\|Lunch with Sam\]\] — food/);
  assert.doesNotMatch(year, /private day|Secret/i);
  const all = await Promise.all(first.written.map((f) => readFile(v.p(f), "utf8")));
  assert.ok(all.every((t) => !t.includes("diagnosis") && !t.includes("Secret.")), "no private text anywhere");
  assert.match(await readFile(v.p("topics/people/_index.md"), "utf8"), /- \[\[sam-lee\|Sam Lee\]\] — College roommate/);
  assert.match(await readFile(v.p("todos/_index.md"), "utf8"), /\[\[todos\/.*\|Call Sam\]\] — due 2026-11-01/);

  // Llacer reads none of it back as records.
  await v.refresh();
  assert.deepEqual(v.allTopics().map((t) => t.meta.slug), ["sam-lee"]);
  assert.equal((await v.todos.all()).length, 1);

  const again = await writeGuides(v);
  assert.deepEqual(again, { written: [], removed: [], kept: [] }, "nothing changes when nothing changed");
});

test("guides: a big folder is split into letter pages, and stale indexes go", async () => {
  const v = await tempVault();
  const names = Array.from({ length: INDEX_LIMIT + 5 }, (_, i) => `${i % 2 ? "Bo" : "Al"} ${String(i).padStart(3, "0")}`);
  for (const n of names) await v.upsertTopic({ type: "people", title: n });
  const idx = await buildIndexes(v);
  assert.match(idx.get("topics/people/_index.md")!, /## Pages[\s\S]*\[\[topics\/people\/_index-a\|A\]\] — 153 records[\s\S]*_index-b\|B\]\] — 152 records/);
  assert.ok(idx.has("topics/people/_index-a.md") && idx.has("topics/people/_index-b.md"));
  await writeGuides(v);
  assert.ok(existsSync(v.p("topics/people/_index-a.md")));

  for (const n of names.filter((n) => n.startsWith("Bo"))) await v.deleteTopic(n.toLowerCase().replace(" ", "-"), { force: true });
  const r = await writeGuides(v);
  assert.ok(r.removed.includes("topics/people/_index-a.md"));
  assert.ok(!existsSync(v.p("topics/people/_index-a.md")));
});

test("guides: someone's edited guide is kept; llacer's own is refreshed only when asked", async () => {
  const v = await tempVault();
  await writeGuides(v, { indexes: false });
  await writeFile(v.p("AGENTS.md"), "# My own guide\n");
  const claude = await readFile(v.p("CLAUDE.md"), "utf8");
  await writeFile(v.p("CLAUDE.md"), claude.replace("@AGENTS.md", "@AGENTS.md\nold line"));

  const plain = await writeGuides(v, { indexes: false });
  assert.deepEqual(plain.written, []);
  assert.ok(plain.kept.includes("AGENTS.md"));
  assert.equal(await readFile(v.p("AGENTS.md"), "utf8"), "# My own guide\n");

  const refreshed = await writeGuides(v, { indexes: false, refresh: true });
  assert.deepEqual(refreshed.written, ["CLAUDE.md"]);
  assert.equal(await readFile(v.p("AGENTS.md"), "utf8"), "# My own guide\n", "still kept");
  assert.ok((await readFile(v.p("CLAUDE.md"), "utf8")).startsWith(GUIDE_MARK));

  await put(v.root, "topics/people/_index.md", "# A list I wrote\n");
  await v.upsertTopic({ type: "people", title: "Sam" });
  const r = await writeGuides(v);
  assert.ok(r.kept.includes("topics/people/_index.md"), "an index someone wrote isn't overwritten");

  const removed = await removeGuides(v);
  assert.ok(removed.includes("CLAUDE.md") && removed.includes("_index.md"));
  assert.ok(existsSync(v.p("AGENTS.md")) && existsSync(v.p("topics/people/_index.md")), "edited files stay");
});

test("guides: the keeper does nothing until the vault turns it on", async () => {
  const v = await tempVault();
  const keeper = new GuideKeeper(v);
  assert.equal(await keeper.run(), null);
  assert.ok(!existsSync(v.p("AGENTS.md")));
  v.config.agent_guides = true;
  await v.saveConfig();
  const r = await keeper.run();
  assert.ok(r && r.written.includes("_index.md"));
});

test("guides: an imported contact called Claude or a place called Agents doesn't take a guide's name", async () => {
  const { Research } = await import("../src/core/research.ts");
  const { importContacts } = await import("../src/core/contacts-import.ts");
  const { mkdtemp } = await import("node:fs/promises");
  const os = await import("node:os");
  const v = await tempVault();
  const r = new Research(v);
  await r.ensureFiles();
  const dir = await mkdtemp(path.join(os.tmpdir(), "llacer-import-"));
  await writeFile(path.join(dir, "contacts.vcf"), ["BEGIN:VCARD", "VERSION:3.0", "FN:Claude", "N:;Claude;;;", "ORG:Agents", "END:VCARD", ""].join("\r\n"));
  await importContacts(v, r, { paths: [dir], run_id: (await r.begin()).run_id });
  const slugs = v.allTopics().map((t) => t.meta.slug).sort();
  assert.ok(slugs.includes("claude-1"), slugs.join(","));
  assert.ok(slugs.every((s) => !["claude", "agents"].includes(s)), slugs.join(","));
  const place = await v.upsertPlace({ title: "Agents" } as any);
  assert.equal((place as any).slug, "agents-1");
});

test("guides: turning it on in the vault's config reaches a running keeper", async () => {
  const v = await tempVault();
  const keeper = new GuideKeeper(v);
  assert.equal(await keeper.run(), null);
  const cfg = JSON.parse(await readFile(v.configPath, "utf8"));
  await writeFile(v.configPath, JSON.stringify({ ...cfg, agent_guides: true }));
  assert.ok((await keeper.run())?.written.includes("AGENTS.md"), "picked up from the file on disk");
});

test("guides: a medication plan saved twice keeps only its own fields", async () => {
  const { identity, recipient } = await generateKeypair();
  const v = await tempVault({ recipient });
  v.session.unlock(identity, 5);
  const { plan } = await v.plans.set({ kind: "medication", name: "Metformin", dose: "500 mg", times: ["08:00"], notes: "with food" });
  await v.plans.set({ slug: plan.slug, dose: "1000 mg" } as any);
  const text = await readFile(v.p(`plans/${plan.slug}.md`), "utf8");
  assert.doesNotMatch(text, /Metformin|500 mg|1000 mg|with food/);
  const keys = [...text.split("---")[1].matchAll(/^([a-z_]+):/gm)].map((m) => m[1]);
  const own = ["id", "slug", "kind", "name", "status", "meal", "times", "dose", "intake", "activity", "from", "until", "sealed", "created", "updated"];
  assert.deepEqual(keys.filter((k) => !own.includes(k)), []);
});
