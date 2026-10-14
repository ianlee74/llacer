import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { LocalVault } from "../src/core/vault.ts";
import { interval, normalizeDate, pathStamp } from "../src/core/time.ts";
import { parseDoc, stringifyDoc } from "../src/core/frontmatter.ts";
import { generateKeypair, openIdentity, protectIdentity } from "../src/core/crypto.ts";
import { indexPathOf, tempVault } from "./helpers.ts";

test("dates: normalize, intervals and path stamps", () => {
  assert.equal(normalizeDate("1941-03-08"), "1941-03-08");
  assert.equal(normalizeDate("2026-10-04T14:32:00-05:00"), "2026-10-04T14:32:00-05:00");
  assert.match(normalizeDate("2026-10-04T14:32"), /^2026-10-04T14:32:00[+-]\d{2}:\d{2}$/);
  assert.deepEqual(interval("2026-09-27", "week"), { start: "2026-09-24T00:00:00", end: "2026-09-30T23:59:59" });
  assert.deepEqual(interval("2000-06"), { start: "2000-06-01T00:00:00", end: "2000-06-30T23:59:59" });
  assert.equal(pathStamp("2026-10-04T14:32:00-05:00"), "2026-10-04T143200-0500");
  assert.throws(() => normalizeDate("next tuesday"));
});

test("frontmatter round-trips and keeps dates as text", () => {
  const text = stringifyDoc({ id: "x", occurred: "1932", tags: ["a"], empty: [] }, "Hello");
  const doc = parseDoc(text);
  assert.equal(doc.body.trim(), "Hello");
  assert.deepEqual(doc.meta.tags, ["a"]);
  assert.equal(String(doc.meta.occurred), "1932");
  assert.equal(doc.meta.empty, undefined);
});

test("journal entry: path, wikilink topics, append-only addendum", async () => {
  const v = await tempVault();
  await v.upsertTopic({ type: "people", slug: "jane-doe", title: "Jane Doe" });
  const res = await v.createEntry({ title: "Lunch with Jane", body: "Had lunch with [[jane-doe]].", occurred: "2026-10-04T12:30:00-05:00" });
  assert.equal(res.path, "journal/2026/10/2026-10-04T123000-0500_lunch-with-jane.md");
  const e = v.getEntry(res.id)!;
  assert.deepEqual(e.meta.topics, ["jane-doe"]);
  await v.appendToEntry(res.id, "She also mentioned the [[lake-trip]].");
  const after = await v.loadEntry(res.id);
  assert.match(after.body, /## Addendum .*\n\nShe also mentioned/);
  assert.deepEqual(after.meta.topics, ["jane-doe", "lake-trip"]);
  // A fresh vault instance reads the same data back from disk.
  v.close();
  const v2 = await new LocalVault(v.root, { indexPath: indexPathOf(v) }).open();
  assert.equal(v2.getEntry(res.id)!.meta.title, "Lunch with Jane");
});

test("events: grandma example lands in three different places on the timeline", async () => {
  const v = await tempVault();
  await v.upsertTopic({ type: "people", slug: "jane-doe", title: "Jane Doe" });
  await v.upsertTopic({ type: "people", slug: "grandma-doe", title: "Grandma Doe", fields: { relationship: "grandmother" } });
  const { id } = await v.createEntry({
    title: "Talked with Jane about grandma",
    occurred: "2026-10-04T19:40:00-05:00",
    body: "Today I spoke with Jane about our grandmother.",
    people: ["jane-doe", "grandma-doe"],
    events: [
      { date: "1941-03-08", precision: "day", kind: "birth", people: ["grandma-doe"], summary: "Grandma was born", source: { said_by: "jane-doe" } },
      { date: "2009-11-02", precision: "day", kind: "death", people: ["grandma-doe"], summary: "Grandma died", source: { said_by: "jane-doe" } },
      { date: "2026-09-27", precision: "week", estimated: true, time_of_day: "night", kind: "incident", people: ["jane-doe"], summary: "Jane's bike was stolen from the porch at night", source: { said_by: "jane-doe" } },
    ],
  });

  const nov2009 = v.timeline({ from: "2009-11-01", to: "2009-11-30" });
  assert.equal(nov2009.length, 1);
  assert.equal(nov2009[0].id, `${id}#e2`);
  assert.equal(nov2009[0].entry_title, "Talked with Jane about grandma");

  const lastWeek = v.timeline({ from: "2026-09-29", to: "2026-09-29" });
  assert.ok(lastWeek.some((i) => i.id === `${id}#e3`), "week-precision event overlaps a day inside its window");

  const grandma = v.readTopic("grandma-doe");
  assert.equal(grandma.facts.birth.value, "1941-03-08");
  assert.equal(grandma.facts.death.value, "2009-11-02");
  assert.deepEqual(grandma.timeline.map((i) => i.date.slice(0, 4)), ["1941", "2009", "2026"]);

  // A second source disagrees about the birth date: both claims kept, conflict flagged.
  await v.createEntry({
    title: "Found grandma's birth certificate",
    events: [{ date: "1940-03-08", kind: "birth", people: ["grandma-doe"], summary: "Grandma born (certificate)" }],
  });
  const facts = v.derivedFacts("grandma-doe");
  assert.equal(facts.birth.conflict, true);
  assert.equal(facts.birth.claims.length, 2);

  const file = await readFile(v.p(v.getEntry(id)!.path), "utf8");
  assert.match(file, /## Events mentioned/);
  assert.match(file, /1941-03-08 — Grandma was born/);
});

test("locations: Hillview itinerary, roles that change over time", async () => {
  const v = await tempVault();
  await v.upsertPlace({ title: "88 Oak Ave., Lakeside, OR", address: { street: "88 Oak Ave.", city: "Lakeside", state: "OR", country: "US" } });
  await v.upsertPlace({ title: "12 Maple St., Riverton, OR", address: { street: "12 Maple St.", city: "Riverton", state: "OR", country: "US" }, coords: { lat: 44.05, lon: -123.09 } });
  await v.upsertPlace({ title: "45 Pine Ct., Hillview, OR", address: { street: "45 Pine Ct.", city: "Hillview", state: "OR", country: "US" }, place_kind: "family-home" });
  await v.upsertPlace({ slug: "moonlight-creamery", title: "Moonlight Creamery", address: { street: "9 Mill Rd", city: "Millbrook", state: "OR", postal: "00000", country: "US" }, place_kind: "business" });

  const oldHome = "88-oak-ave-lakeside-or";
  const newHome = "12-maple-st-riverton-or";
  const moms = "45-pine-ct-hillview-or";
  await v.setRole(oldHome, { name: "home", from: "2018-06-01", from_precision: "month" });
  const moved = await v.setRole(newHome, { name: "home", from: "2024-01-01" });
  assert.deepEqual(moved.closed, [{ slug: oldHome, to: "2023-12-31" }]);
  assert.equal(v.roleConflicts().length, 0);
  await v.setRole(moms, { name: "mom's home", aliases: ["mom's", "moms house"], from: "2010" });

  assert.equal(v.resolvePlace("home", "2023-06-15").place?.slug, oldHome);
  assert.equal(v.resolvePlace("home", "2026-10-04").place?.slug, newHome);
  assert.equal(v.resolvePlace("Mom's", "2026-10-04").place?.slug, moms);
  assert.equal(v.resolvePlace("home", "2018-06-10").ambiguous, true, "inside the uncertain move-in month");

  const { id, warnings } = await v.createEntry({
    title: "Hillview trip with mom",
    occurred: "2026-10-04T18:00:00-05:00",
    body: "Worked from home, then took mom to the garden show.",
    written_at: { as: "home", how: "default" },
    itinerary: [
      { as: "home", from: "05:00", to: "07:00", activity: "worked from home" },
      { as: "mom's", activity: "picked up mom for the garden show" },
      { place: "moonlight-creamery", activity: "ice cream stop on the way back" },
      { as: "home", arrived: "16:00" },
    ],
  });
  assert.deepEqual(warnings, []);
  const m = v.getEntry(id)!.meta;
  assert.deepEqual(m.itinerary!.map((s) => s.place), [newHome, moms, "moonlight-creamery", newHome]);
  assert.ok(v.timeline({ city: "Hillview" }).some((i) => i.id === id));
  assert.ok(v.timeline({ city: "Millbrook" }).some((i) => i.id === id));
  assert.equal(v.timeline({ city: "Lakeside" }).length, 0);

  // A 2023 entry that says "home" resolves to the old house.
  const old = await v.createEntry({ title: "Old house day", occurred: "2023-06-15", written_at: { as: "home" } });
  assert.equal(v.getEntry(old.id)!.meta.written_at!.place, oldHome);

  // Overlapping non-multi roles are flagged.
  await v.upsertPlace({ title: "Lake House", slug: "lake-house" });
  const lake = await v.setRole("lake-house", { name: "home", from: "2026-01-01", multi: true });
  assert.equal(lake.conflicts.length, 0, "multi roles may overlap");
  // A move known only to the month closes the old holder on the last day of the month before.
  const later = await v.setRole(oldHome, { name: "home", from: "2028-03", from_precision: "month" });
  assert.deepEqual(later.closed, [{ slug: newHome, to: "2028-02-29" }]);
  assert.equal(v.getEntry(old.id)!.meta.written_at!.place, oldHome, "existing entries unchanged");
});

test("tags: hierarchy, ad hoc creation, near-duplicate warnings, event tags, merge", async () => {
  const v = await tempVault();
  await v.upsertTag("acme", { name: "Acme", parents: ["work"], aliases: ["acme corp"] });
  const a = await v.createEntry({ title: "Standup", tags: ["Acme"] });
  assert.deepEqual(v.getEntry(a.id)!.meta.tags, ["acme"], "display name maps to slug");
  const work = v.listEntries({ tags: ["work"] });
  assert.equal(work.length, 1, "work includes acme (a child tag)");

  const b = await v.createEntry({ title: "Lisbon planning", tags: ["2026 Lisbon, Portugal trip"] });
  assert.deepEqual(b.tags_created, ["2026-lisbon-portugal-trip"]);
  await v.upsertTag("2026-lisbon-portugal-trip", { parents: ["travel"], kind: "event", start: "2026-05-10", end: "2026-05-20" });
  assert.equal(v.listEntries({ tags: ["travel"] }).length, 1);
  assert.deepEqual(v.resolveTags([], "2026-05-12").event_tags_for_date, ["2026-lisbon-portugal-trip"]);
  assert.deepEqual(v.resolveTags(["acme corp"]).implied_categories, ["work"]);

  const c = await v.createEntry({ title: "Misc", tags: ["works"] });
  assert.ok(c.tag_warnings.some((w) => w.similar_to === "work"));
  await v.mergeTags("works", "work");
  assert.deepEqual(v.getEntry(c.id)!.meta.tags, ["work"]);
  assert.equal(v.tags.lookup("works"), "work");

  assert.throws(() => v.tags.upsert("work", { parents: ["acme"] }), /cycle/);
});

test("search and find_by_source", async () => {
  const v = await tempVault();
  await v.createEntry({ title: "Dog training", body: "Practiced recall with the puppy at the park.", sources: [{ type: "email", ref: "gmail:abc123" }] });
  const hits = v.search("recall puppy");
  assert.equal(hits.length, 1);
  assert.equal(v.findBySource("gmail:abc123").length, 1);
  assert.equal(v.findBySource("gmail:nope").length, 0);
});

test("private tier: write without unlock, read only after unlock, auto-lock", async () => {
  const { identity, recipient } = await generateKeypair();
  const v = await tempVault({ recipient });
  const { id, path: rel } = await v.createEntry({ title: "Secret", body: "Something private about [[jane-doe]]." }, { private: true });
  const raw = await readFile(v.p(rel));
  assert.ok(!raw.toString("utf8").includes("Something private"), "ciphertext on disk");
  assert.equal(v.getEntry(id), undefined, "invisible while locked");
  assert.equal((await v.listPrivateStubs()).length, 1);

  const wrapped = await protectIdentity(identity, "correct horse");
  await assert.rejects(openIdentity(wrapped, "wrong"), /Wrong passphrase/);
  const key = await openIdentity(wrapped, "correct horse");
  v.session.unlock(key, 15);
  assert.equal(await v.loadPrivate(), 1);
  assert.equal(v.getEntry(id)!.body, "Something private about [[jane-doe]].");
  assert.equal(v.search("private").length, 1);
  v.session.lock();
  assert.equal(v.getEntry(id), undefined);
  assert.equal(v.search("private").length, 0, "decrypted text dropped from the index on lock");
});

test("persisted index: hydrates on restart, picks up external edits, adds and deletes", async () => {
  const { writeFile, rm } = await import("node:fs/promises");
  const v = await tempVault();
  const { id, path: rel } = await v.createEntry({ title: "Original title", body: "walked the dog", occurred: "2026-10-01T09:00:00-05:00" });
  v.close();

  // Edited while no server was running (e.g. in Obsidian): picked up at startup.
  const file = v.p(rel);
  const text = (await readFile(file, "utf8")).replace("title: Original title", "title: Edited in Obsidian");
  await writeFile(file, text);
  const v2 = await new LocalVault(v.root, { indexPath: indexPathOf(v) }).open();
  assert.equal(v2.getEntry(id)!.meta.title, "Edited in Obsidian");
  assert.equal(v2.search("dog").length, 1);

  // Added and deleted while running: picked up through the watcher.
  const ext = v2.p("journal", "2026", "10", "2026-10-02T080000_external.md");
  await writeFile(ext, "---\nid: EXTERNAL1\nkind: journal\noccurred: 2026-10-02T08:00:00-05:00\ncreated: 2026-10-02T08:00:00-05:00\nupdated: 2026-10-02T08:00:00-05:00\ntitle: Typed in Obsidian\ntags: [brand-new-tag]\n---\n\nA kayak trip.\n");
  await new Promise((r) => setTimeout(r, 400));
  await v2.refresh();
  assert.equal(v2.getEntry("EXTERNAL1")?.meta.title, "Typed in Obsidian");
  assert.ok(v2.tags.has("brand-new-tag"), "hand-typed tag registered");
  assert.equal(v2.search("kayak").length, 1);
  await rm(ext);
  await new Promise((r) => setTimeout(r, 400));
  await v2.refresh();
  assert.equal(v2.getEntry("EXTERNAL1"), undefined);
  assert.equal(v2.search("kayak").length, 0);
  v2.close();
});

test("result caps: timeline pages instead of returning everything", async () => {
  const v = await tempVault();
  for (let i = 0; i < 12; i++) await v.createEntry({ title: `Day ${i}`, occurred: `2026-01-${String(i + 1).padStart(2, "0")}` });
  const p1 = v.timelinePage({ limit: 5 });
  assert.equal(p1.items.length, 5);
  assert.equal(p1.total, 12);
  assert.equal(p1.truncated, true);
  const p3 = v.timelinePage({ limit: 5, offset: p1.next_offset! + 5 });
  assert.equal(p3.items.length, 2);
  assert.equal(p3.truncated, false);
  assert.equal(v.timelinePage().items.length, 12, "default cap of 200 not hit");
  v.close();
});

test("people are never tags: a person slug in tags moves to people", async () => {
  const v = await tempVault();
  await v.upsertTopic({ type: "people", slug: "theo-ortiz", title: "Theo Ortiz" });
  const res = await v.createEntry({ title: "Movie night", tags: ["movies", "theo-ortiz", "Theo Ortiz"] });
  const m = v.getEntry(res.id)!.meta;
  assert.deepEqual(m.tags, ["movies"]);
  assert.deepEqual(m.people, ["theo-ortiz"]);
  assert.ok(res.warnings.some((w) => w.includes("person")));
  assert.equal(v.tags.has("theo-ortiz"), false, "auto-created person tag removed from the registry");
  await v.updateEntryMeta(res.id, { add_tags: ["theo-ortiz", "family"] });
  assert.deepEqual(v.getEntry(res.id)!.meta.tags, ["movies", "family"]);
  v.close();
});
