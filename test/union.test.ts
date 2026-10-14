import { test, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { LocalVault } from "../src/core/vault.ts";
import { UnionView } from "../src/core/union.ts";
import { VaultSet } from "../src/core/vaults.ts";
import { writeRegistry } from "../src/core/app-config.ts";
import { connections } from "../src/core/connections.ts";
import { graph, topicRecord, search as exploreSearch } from "../src/server/explore.ts";
import { familyTree } from "../src/server/family.ts";
import { tempVault } from "./helpers.ts";

// Two vaults that share one person, "sam": a friend at home who is also a coworker.
let personal: LocalVault;
let work: LocalVault;
let union: UnionView;

before(async () => {
  personal = await tempVault();
  work = await tempVault();
  await personal.upsertTopic({ type: "people", slug: "sam", title: "Sam", summary: "Friend from school.", fields: { birthday: "1990-04-02" } });
  await personal.upsertTopic({ type: "people", slug: "theo", title: "Theo", summary: "Neighbor." });
  await personal.createEntry({ title: "Lake day", body: "Canoe with Sam and Theo.", occurred: "2024-06-01", people: ["sam", "theo"], tags: ["family"] });
  await work.upsertTopic({ type: "people", slug: "sam", title: "Sam", aliases: ["Samantha Lee"], summary: "PM on the Acme account.", fields: { job_title: "PM", birthday: "1990-04-03", relations: [{ kind: "works-at", with: "acme" }] } });
  await work.upsertTopic({ type: "orgs", slug: "acme", title: "Acme", summary: "Client." });
  await work.upsertTag("acme", { parents: ["clients"] });
  await work.createEntry({ title: "Acme kickoff", body: "Kickoff meeting with Sam at Acme.", occurred: "2024-07-01", people: ["sam"], topics: ["acme"], tags: ["acme"] });
  union = new UnionView([{ id: "personal", vault: personal }, { id: "work", vault: work }]);
});

test("union: a slug in two vaults is one topic, fields merged, the first vault's copy primary", () => {
  const sam = union.getTopic("sam")!;
  assert.deepEqual(sam.vaults, ["personal", "work"]);
  assert.equal(sam.body, "Friend from school.", "the primary copy's notes");
  assert.deepEqual(sam.parts.map((p) => p.topic.body), ["Friend from school.", "PM on the Acme account."]);
  assert.equal(sam.meta.job_title, "PM", "a field only the other vault has");
  assert.ok(sam.meta.aliases!.includes("Samantha Lee"));
  assert.deepEqual(sam.conflicts.map((c) => [c.field, c.kept, c.dropped]), [["work:birthday", "1990-04-02", "1990-04-03"]]);
  assert.equal(personal.getTopic("sam")!.meta.job_title, undefined, "the vault's own topic is untouched");
  assert.deepEqual(union.allTopics().map((t) => t.meta.slug).sort(), ["acme", "sam", "theo"]);
});

test("union: timeline and lists span both vaults, newest or oldest first, each item tagged", () => {
  const items = union.timeline({ topic: "sam" }).filter((i) => i.item === "entry");
  assert.deepEqual(items.map((i) => [i.title, i.vault]), [["Lake day", "personal"], ["Acme kickoff", "work"]]);
  const desc = union.timelinePage({ order: "desc", limit: 1 });
  assert.equal(desc.items[0].title, "Acme kickoff");
  assert.equal(desc.total, union.timeline().length);
  assert.deepEqual(union.listEntries().map((e) => [e.title, e.vault]), [["Acme kickoff", "work"], ["Lake day", "personal"]]);
  assert.deepEqual(union.listEntries({ tags: ["clients"] }).map((e) => e.title), ["Acme kickoff"], "tag hierarchy from the work vault");
  const birthdays = union.timeline({ kinds: ["birth"] });
  assert.equal(birthdays.length, 1, "a merged contact's birthday appears once");
});

test("union: search interleaves both vaults' hits and finds a merged topic once", async () => {
  const hits = await union.search("sam");
  assert.ok(hits.some((h) => h.kind === "journal" && h.vault === "personal"));
  assert.ok(hits.some((h) => h.kind === "journal" && h.vault === "work"));
  assert.equal(hits.filter((h) => h.kind === "topic").length, 1);
  assert.deepEqual((await union.search("kickoff")).map((h) => h.vault), ["work"]);
  assert.ok((await exploreSearch(union, "kickoff")).hits.length >= 1);
});

test("union: a shared slug connects vaults (theo → sam → acme)", () => {
  const c = connections(union, { slug: "theo", other: "acme" }) as any;
  assert.ok(c.paths.length >= 1, "a path through sam");
  assert.ok(JSON.stringify(c.paths).includes("sam"));
  assert.throws(() => connections(personal, { slug: "theo", other: "acme" }), /not found/, "no such link inside one vault");
});

test("union: Explore's graph and the family tree read every vault", async () => {
  const g = await graph(union);
  assert.deepEqual(["acme", "sam", "theo"].filter((s) => g.nodes.some((n: any) => n.slug === s || n.id === s)), ["acme", "sam", "theo"]);
  assert.ok(familyTree(union, "sam"));
});

test("union: reading a merged topic gives each vault's record and everything about it", async () => {
  const t = await union.readTopic("sam");
  assert.deepEqual(t.vaults, ["personal", "work"]);
  assert.deepEqual(t.records!.map((r) => [r.vault, r.summary]), [["personal", "Friend from school."], ["work", "PM on the Acme account."]]);
  assert.equal(t.timeline.filter((i) => i.item === "entry").length, 2);
  assert.equal(t.facts.birth.value, "1990-04-02", "the primary copy's birthday");
  assert.deepEqual(t.conflicts!.map((c) => c.field), ["work:birthday"], "the other vault's is reported");
  const rec = await topicRecord(union, "sam");
  assert.ok(rec, "Explore's topic page works over a union");
  const e = await union.loadEntry(union.listEntries({ topic: "acme" })[0].id);
  assert.match(e.body, /Kickoff meeting/);
});

test("VaultSet.view: the selected (or enabled) vaults, default vault first", async () => {
  process.env.LLACER_DATA = await mkdtemp(path.join(os.tmpdir(), "llacer-data-"));
  delete process.env.LLACER_VAULT;
  await writeRegistry({
    vaults: [
      { id: "personal", name: "Personal", path: personal.root, enabled: true },
      { id: "work", name: "Work", path: work.root, enabled: true },
    ],
    default_vault: "work",
  });
  const set = VaultSet.resolve({ indexPath: (d) => path.join(path.dirname(d.path!), `${d.id}-view.sqlite`) });
  await set.open();
  assert.deepEqual(set.view().vaultIds(), ["work", "personal"]);
  assert.deepEqual(set.view(["personal"]).vaultIds(), ["personal"]);
  assert.equal(set.view().getTopic("sam")!.body, "PM on the Acme account.", "the default vault's copy is primary");
  set.close();
});
