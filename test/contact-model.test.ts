import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { generateKeypair } from "../src/core/crypto.ts";
import { importContacts } from "../src/core/contacts-import.ts";
import { classifyLabel, classifyOrganization, readContactsMap } from "../src/core/contacts-classify.ts";
import { genders } from "../src/core/family.ts";
import { Research } from "../src/core/research.ts";
import { tempVault } from "./helpers.ts";

// All values are made up.
const card = (...lines: string[]) => ["BEGIN:VCARD", "VERSION:3.0", ...lines, "END:VCARD"].join("\r\n");

async function setup(text: string) {
  const { identity, recipient } = await generateKeypair();
  const v = await tempVault({ recipient });
  const r = new Research(v);
  await r.ensureFiles();
  const dir = await mkdtemp(path.join(os.tmpdir(), "llacer-model-"));
  const write = (t: string) => writeFile(path.join(dir, "contacts.vcf"), t);
  await write(text);
  return { v, r, dir, write, unlock: async () => { v.session.unlock(identity, 5); await v.loadPrivate(); } };
}

test("retype_topic: a topic changes type in place, keeping its slug, id and everything pointing at it", async () => {
  const v = await tempVault();
  await v.upsertTopic({ type: "orgs", title: "Developers", tags: ["work"] });
  await v.upsertTopic({ type: "people", title: "Pat Kim", fields: { relations: [{ kind: "member-of", with: "developers" }] } });
  await v.upsertTag("developers", { topic: "orgs/developers" });
  const id = v.getTopic("developers")!.meta.id;

  await assert.rejects(v.upsertTopic({ type: "ideas", slug: "developers", title: "Developers" }), /use retype_topic/);
  const dry: any = await v.retypeTopic("developers", "ideas", { dry_run: true });
  assert.equal(dry.incoming_relations, 1);
  assert.equal(v.getTopic("developers")!.meta.type, "orgs", "a dry run changes nothing");

  const res: any = await v.retypeTopic("developers", "ideas");
  assert.equal(res.path, "topics/ideas/developers.md");
  const t = v.getTopic("developers")!;
  assert.deepEqual([t.meta.type, t.meta.id, t.meta.tags], ["ideas", id, ["work"]]);
  assert.ok(!existsSync(v.p("topics", "orgs", "developers.md")) && existsSync(v.p("topics", "ideas", "developers.md")));
  assert.equal(v.tags.tags.developers.topic, "ideas/developers", "a tag's linked topic follows");
  assert.equal(v.getTopic("pat-kim")!.meta.relations[0].with, "developers", "references still resolve");
  await v.refresh();
  assert.deepEqual(v.listTopics("ideas").items.map((x: any) => x.slug), ["developers"], "the index agrees after a refresh");
  await assert.rejects(v.retypeTopic("developers", "ideas"), /already/);
});

test("retype_topic: private notes move with it, to any type; a non-person loses its gender", async () => {
  const { v, unlock } = await setup(card("FN:Nobody"));
  await unlock();
  await v.upsertTopic({ type: "people", title: "Sakurako Ito", fields: { gender: "female", job_title: "Operator" }, private: { notes: "Scam profile, see the texts." } });
  const res: any = await v.retypeTopic("sakurako-ito", "ideas");
  assert.deepEqual(res.dropped, ["gender"]);
  assert.equal(res.private, "moved");
  assert.ok(existsSync(v.p("topics", "ideas", "sakurako-ito.private.md.age")) && !existsSync(v.p("topics", "people", "sakurako-ito.private.md.age")));
  assert.equal(v.getTopic("sakurako-ito")!.meta.gender, undefined);
  assert.equal(v.getTopic("sakurako-ito")!.meta.job_title, "Operator", "other fields stay");
  await v.loadPrivate();
  assert.match((v.readTopic("sakurako-ito") as any).private.notes, /Scam profile/);
  // And a merge into a non-contact keeps them too.
  await v.upsertTopic({ type: "ideas", title: "Scam research" });
  await v.mergeTopics("sakurako-ito", "scam-research");
  assert.match((v.readTopic("scam-research") as any).private.notes, /Scam profile/);
});

test("upsert_topic: relations are patched one at a time, so other employment stints survive", async () => {
  const v = await tempVault();
  await v.upsertTopic({ type: "orgs", title: "Jacobs" });
  await v.upsertTopic({
    type: "people", title: "Patrick Pedigo", fields: {
      job_title: "Software Engineer Manager",
      relations: [{ kind: "friend", with: "someone" }, { kind: "works-at", with: "jacobs", label: "Senior Software Engineer", from: "2000", to: "2001" }],
    },
  });
  await v.upsertTopic({ type: "people", slug: "patrick-pedigo", title: "Patrick Pedigo", add_relations: [{ kind: "works-at", with: "jacobs", label: "Software Engineer Manager", from: "2001" }] });
  // Closing a stint: same kind, with, label and from updates it.
  await v.upsertTopic({ type: "people", slug: "patrick-pedigo", title: "Patrick Pedigo", add_relations: [{ kind: "works-at", with: "jacobs", label: "Software Engineer Manager", from: "2001", to: "2003" }] });
  let rels = v.getTopic("patrick-pedigo")!.meta.relations;
  assert.deepEqual(rels, [
    { kind: "friend", with: "someone" },
    { kind: "works-at", with: "jacobs", label: "Senior Software Engineer", from: "2000", to: "2001" },
    { kind: "works-at", with: "jacobs", label: "Software Engineer Manager", from: "2001", to: "2003" },
  ]);
  assert.equal(v.getTopic("patrick-pedigo")!.meta.job_title, "Software Engineer Manager");

  await v.upsertTopic({ type: "people", slug: "patrick-pedigo", title: "Patrick Pedigo", remove_relations: [{ kind: "friend" }] });
  rels = v.getTopic("patrick-pedigo")!.meta.relations;
  assert.equal(rels.length, 2);
  await assert.rejects(v.upsertTopic({ type: "people", slug: "patrick-pedigo", title: "Patrick Pedigo", remove_relations: [{}] }), /at least one/);
  await assert.rejects(v.upsertTopic({ type: "people", slug: "patrick-pedigo", title: "Patrick Pedigo", add_relations: [{ kind: "works-at" } as any] }), /kind and with/);
});

test("people carry tags, and list_topics finds topics by tag (hierarchical); tags come off with remove_tags", async () => {
  const v = await tempVault();
  await v.upsertTag("developers", { parents: ["roles"] });
  for (const n of ["Mike Barger", "James Lemmons"]) await v.upsertTopic({ type: "people", title: n, tags: ["developers"] });
  await v.upsertTopic({ type: "people", title: "Robert Crissey", tags: ["roles"] });
  await v.upsertTopic({ type: "orgs", title: "Dev Guild", tags: ["developers"] });
  await v.upsertTopic({ type: "people", title: "Una Tagged" });

  assert.deepEqual(v.listTopics("people", 200, 0, ["developers"]).items.map((x: any) => x.slug), ["james-lemmons", "mike-barger"]);
  assert.deepEqual(v.listTopics("people", 200, 0, ["roles"]).items.map((x: any) => x.slug), ["james-lemmons", "mike-barger", "robert-crissey"], "a parent tag includes its children");
  assert.equal(v.listTopics(undefined, 200, 0, ["developers"]).items.length, 3, "any type");

  await v.upsertTopic({ type: "people", slug: "mike-barger", title: "Mike Barger", remove_tags: ["developers"] });
  assert.deepEqual(v.getTopic("mike-barger")!.meta.tags, []);
});

test("upsert_topic: only people and pets have a gender", async () => {
  const v = await tempVault();
  const res = await v.upsertTopic({ type: "orgs", title: "Home Depot Text Alerts", fields: { gender: "female" } });
  assert.equal(v.getTopic("home-depot-text-alerts")!.meta.gender, undefined);
  assert.match(res.warnings.join(" "), /has no gender/);
  await v.upsertTopic({ type: "pets", title: "Rex", fields: { gender: "male" } });
  assert.equal(v.getTopic("rex")!.meta.gender, "male");
});

test("classifying labels and organization values", async () => {
  const v = await tempVault();
  const map = await readContactsMap(v);
  const label = (l: string, known = false) => classifyLabel(l, map, known);
  assert.deepEqual(label("Developers"), { as: "tag", tag: "developers" });
  assert.deepEqual(label("Software Developers"), { as: "tag", tag: "software-developers" });
  for (const org of ["Troop 158", "Code Scouts", "2016 DI Team", "Book Club"]) assert.deepEqual(label(org), { as: "org" }, org);
  assert.deepEqual(label("ERD Cubmasters"), { as: "ask" }, "unclear without an existing org");
  assert.deepEqual(label("ERD Cubmasters", true), { as: "org" }, "an existing org settles it");

  const org = (o: string) => classifyOrganization(o, map);
  const trades: [string, string][] = [
    ["Plumber", "plumber"], ["Recruiter", "recruiter"], ["Concrete", "concrete"], ["Landscaping", "landscaping"],
    ["Veterinary Services", "veterinary-services"], ["Attorney at Law", "attorney-at-law"],
    ["Building Inspector Tullahoma", "building-inspector"], ["Brick Pavers", "brick-pavers"], ["Developers", "developers"],
  ];
  for (const [value, tag] of trades) assert.deepEqual(org(value), { as: "tag", tag }, value);
  for (const value of ["Jacobs", "Acme Widgets", "Bolt Plumbing", "Joe's Plumbing", "Smith Plumbing LLC", "Home Depot", "Bergdorf Goodman", "Engineering Solutions"]) {
    assert.deepEqual(org(value), { as: "org" }, value);
  }
});

const KEY = "contacts:patrick-pedigo";
const EXPORT = [
  card("FN:Patrick Pedigo", "N:Pedigo;Patrick;;;", "ORG:Jacobs", "TITLE:Software Engineer Manager", "CATEGORIES:myContacts,Developers,Troop 158"),
  card("FN:Mike Barger", "N:Barger;Mike;;;", "CATEGORIES:myContacts,Developers"),
  card("FN:Joe Fixit", "N:Fixit;Joe;;;", "ORG:Plumber", "TEL:+1 555 555 0142"),
  card("FN:Home Depot Text Alerts", "TEL:+1 555 555 0177", "GENDER:F"),
  card("FN:Riley Unclear", "N:Unclear;Riley;;;", "CATEGORIES:myContacts,Riverside Folks"),
  card("TEL:+1 555 555 0123"),
].join("\r\n");

test("import: labels become orgs, tags or questions; trades become tags; services become orgs; nameless contacts are skipped", async () => {
  const { v, r, dir } = await setup(EXPORT);
  const res: any = await importContacts(v, r, { paths: [dir] });

  assert.equal(v.getTopic("developers"), undefined, "no orgs topic for a role label");
  assert.equal(v.getTopic("troop-158")?.meta.type, "orgs", "a real organization label still is one");
  const pat = v.getTopic("patrick-pedigo")!.meta;
  assert.ok(pat.tags!.includes("developers"));
  assert.deepEqual(pat.relations.map((x: any) => `${x.kind} ${x.with}`).sort(), ["member-of troop-158", "works-at jacobs"]);
  assert.equal(pat.job_title, "Software Engineer Manager");
  assert.ok(v.getTopic("mike-barger")!.meta.tags!.includes("developers"));
  assert.ok(v.tags.has("developers"), "the tag is registered");
  assert.deepEqual(v.listTopics("people", 200, 0, ["developers"]).items.map((x: any) => x.slug), ["mike-barger", "patrick-pedigo"]);

  assert.equal(v.getTopic("plumber"), undefined, "a trade is no organization");
  assert.deepEqual(v.getTopic("joe-fixit")!.meta.tags, ["plumber"]);
  assert.equal(v.getTopic("joe-fixit")!.meta.relations, undefined);

  const alerts = v.getTopic("home-depot-text-alerts")!.meta;
  assert.equal(alerts.type, "orgs", "an alert sender is no person");
  assert.equal(alerts.gender, undefined, "and gets no gender");
  assert.ok(!v.allTopics().some((t) => t.meta.slug.startsWith("contact-")), "a bare phone number gets no record");
  assert.equal(res.skipped.length, 1);

  assert.deepEqual(res.labels, { orgs: ["Troop 158"], tags: ["Developers"], ignored: [], unclear: [{ label: "Riverside Folks", members: 1 }] });
  assert.equal(v.getTopic("riverside-folks"), undefined, "an unclear label is asked about, not guessed");
  assert.equal(v.getTopic("riley-unclear")!.meta.relations, undefined);
  const q = (await v.todos.list({ todo_type: "question" })).items;
  assert.equal(q.length, 1);
  assert.match(q[0].title, /"Riverside Folks" an organization/);

  // The answer, given once, is kept.
  await importContacts(v, r, { paths: [dir], classify: { labels: { "Riverside Folks": "org" } } });
  assert.equal(v.getTopic("riverside-folks")?.meta.type, "orgs");
  assert.match(await readFile(v.p(".llacer", "research", "contacts-map.yaml"), "utf8"), /Riverside Folks: org/);
  await assert.rejects(importContacts(v, r, { paths: [dir], classify: { labels: { X: "maybe" } } }), /use org, tag/);
});

test("import: an older import's junk is cleaned up and reported, and a misfiled record is flagged", async () => {
  const { v, r, dir } = await setup(EXPORT);
  // What an earlier import made: Developers as an organization, Patrick a member, Plumber an org.
  await v.upsertTopic({ type: "orgs", title: "Developers", summary: 'Contact group "Developers" in Google Contacts.' });
  await v.upsertTopic({ type: "orgs", title: "Plumber", summary: "Organization from Google Contacts." });
  await v.upsertTopic({ type: "people", title: "Patrick Pedigo", fields: { sources: [{ type: "contacts", ref: KEY, title: "Google Contacts" }], relations: [{ kind: "member-of", with: "developers", source: KEY }] } });
  await v.upsertTopic({ type: "people", title: "Home Depot Text Alerts", fields: { gender: "female" } });

  const res: any = await importContacts(v, r, { paths: [dir] });
  const pat = v.getTopic("patrick-pedigo")!.meta;
  assert.ok(!pat.relations.some((x: any) => x.with === "developers"), "the old member-of link is dropped");
  assert.ok(pat.tags!.includes("developers"));
  assert.deepEqual(res.orphaned_orgs, ["developers", "plumber"], "import-made orgs nothing points at");
  assert.deepEqual(res.reclassify, [{ topic: "home-depot-text-alerts", type: "people", suggested: "orgs", reason: "a service or alert sender" }]);

  assert.equal(v.getTopic("home-depot-text-alerts-2"), undefined, "matched by name, not duplicated as an org");
  assert.deepEqual(v.getTopic("home-depot-text-alerts")!.meta.relations, undefined, "a misfiled record gets no person links");

  // genders flags it as no person; once retyped its gender goes and it's no longer a person at all.
  const g: any = await genders(v);
  assert.deepEqual(g.not_people, [{ slug: "home-depot-text-alerts", title: "Home Depot Text Alerts", reason: "a service or alert sender" }]);
  await v.retypeTopic("home-depot-text-alerts", "orgs");
  assert.equal(v.getTopic("home-depot-text-alerts")!.meta.gender, undefined);
  assert.equal((await genders(v) as any).not_people, undefined);
  assert.deepEqual((await importContacts(v, r, { paths: [dir] }) as any).reclassify, [], "nothing left to retype");
});

test("genders: non-people are never offered for a gender, and a gender on a non-person is reported", async () => {
  const v = await tempVault();
  await v.upsertTopic({ type: "people", title: "+1 555 555 0100" });
  await v.upsertTopic({ type: "people", title: "Microsoft 2-Factor Authentication" });
  await v.upsertTopic({ type: "people", title: "Jordan Reyes" });
  // Written before the guard existed.
  const t = (await v.upsertTopic({ type: "orgs", title: "Old Org" })).slug;
  await v.saveTopic({ ...v.getTopic(t)!, meta: { ...v.getTopic(t)!.meta, gender: "female" } });

  const g: any = await genders(v);
  assert.deepEqual(g.missing.map((x: any) => x.slug), ["jordan-reyes"]);
  assert.deepEqual(g.not_people.map((x: any) => x.slug).sort(), ["1-555-555-0100", "microsoft-2-factor-authentication"]);
  assert.deepEqual(g.misfiled, [{ slug: "old-org", type: "orgs", gender: "female" }]);
});

test("import: what the user removed or deleted stays gone after the next import", async () => {
  const { v, r, dir } = await setup(EXPORT);
  await importContacts(v, r, { paths: [dir] });
  assert.ok(v.getTopic("troop-158"));

  // Hand cleanup: Troop 158 deleted, Patrick's works-at removed, Mike's tag removed, Joe deleted.
  await v.upsertTopic({ type: "people", slug: "patrick-pedigo", title: "Patrick Pedigo", remove_relations: [{ kind: "works-at", with: "jacobs" }, { kind: "member-of", with: "troop-158" }] });
  await v.deleteTopic("troop-158");
  await v.upsertTopic({ type: "people", slug: "mike-barger", title: "Mike Barger", remove_tags: ["developers"] });
  await v.deleteTopic("joe-fixit");

  const res: any = await importContacts(v, r, { paths: [dir] });
  assert.equal(v.getTopic("troop-158"), undefined, "a deleted organization isn't recreated");
  assert.equal(v.getTopic("joe-fixit"), undefined, "a deleted record isn't recreated");
  assert.ok(res.skipped.some((s: any) => /joe-fixit.*deleted/.test(s.reason)));
  assert.ok(!(v.getTopic("patrick-pedigo")!.meta.relations ?? []).some((x: any) => x.kind === "works-at"), "a removed relation isn't added back");
  assert.deepEqual(v.getTopic("mike-barger")!.meta.tags, [], "a removed tag isn't added back");
  assert.deepEqual(res.suppressed.orgs, ["troop-158"]);
  assert.ok(res.suppressed.relations.includes("patrick-pedigo works-at jacobs"));
  assert.ok(res.suppressed.tags.includes("mike-barger developers"));

  // A third import still remembers.
  await importContacts(v, r, { paths: [dir] });
  assert.equal(v.getTopic("troop-158"), undefined);
  assert.deepEqual(v.getTopic("mike-barger")!.meta.tags, []);

  // A merged-away record follows its merge instead.
  await v.upsertTopic({ type: "people", title: "Mike B" });
  await v.mergeTopics("mike-barger", "mike-b");
  const after: any = await importContacts(v, r, { paths: [dir] });
  assert.ok(after.matched_existing.some((m: any) => m.topic === "mike-b"));
  assert.equal(v.getTopic("mike-barger"), undefined);
});
