import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { generateKeypair } from "../src/core/crypto.ts";
import { maskIds } from "../src/core/contacts.ts";
import { importContacts } from "../src/core/contacts-import.ts";
import { connections, relationKind } from "../src/core/connections.ts";
import { Research } from "../src/core/research.ts";
import { tempVault } from "./helpers.ts";

// All values are made up.
const EXPORT = [
  "BEGIN:VCARD", "VERSION:3.0",
  "FN:Jane Q Doe", "N:Doe;Jane;Q;;", "NICKNAME:JD",
  "EMAIL:jane@example.com", "TEL;TYPE=CELL:+1 555 555 0100",
  "ADR;TYPE=HOME:;;12 Elm St;Springfield;OR;97477;US",
  "ORG:Acme Widgets", "TITLE:Engineer",
  "BDAY:1980-05-12",
  "item1.X-ABDATE:2010-06-19", "item1.X-ABLabel:_$!<Anniversary>!$_",
  "item2.X-ABDATE:2015-01-02", "item2.X-ABLabel:Divorced",
  "item3.X-ABRELATEDNAMES:John Doe", "item3.X-ABLabel:_$!<Spouse>!$_",
  "NOTE:SSN: 123-45-6789\\nGate code: 4321\\nMoved to Springfield 3/1/2012.",
  "CATEGORIES:myContacts,starred,Book Club",
  "END:VCARD",
  "BEGIN:VCARD", "VERSION:3.0",
  "FN:Bob Smith", "N:Smith;Bob;;;", "ORG:Acme Widgets", "CATEGORIES:myContacts,Book Club",
  "END:VCARD",
  "BEGIN:VCARD", "VERSION:3.0",
  "FN:Acme Widgets", "ORG:Acme Widgets", "TEL:+1 555 555 0199",
  "END:VCARD",
  "BEGIN:VCARD", "VERSION:3.0",
  "TEL:+1 555 555 0123",
  "END:VCARD",
].join("\r\n");

async function setup() {
  const { identity, recipient } = await generateKeypair();
  const v = await tempVault({ recipient });
  const r = new Research(v);
  await r.ensureFiles();
  const dir = await mkdtemp(path.join(os.tmpdir(), "llacer-import-"));
  await writeFile(path.join(dir, "contacts.vcf"), EXPORT);
  return { v, r, dir, identity };
}

test("relation labels map to kinds", () => {
  assert.equal(relationKind("spouse"), "spouse");
  assert.equal(relationKind("Mother"), "parent");
  assert.equal(relationKind("brother-in-law"), "relative");
  assert.equal(relationKind("ex-wife"), "ex-spouse");
  assert.equal(relationKind("bowling buddy"), "related");
});

test("note masking hides IDs and codes but keeps dates", () => {
  const m = maskIds("SSN: 123-45-6789\nGate code: 4321\nAlarm code: Smith\nPassport #: A1234567 (exp 1/2/2030)\nMoved 3/1/2012");
  assert.doesNotMatch(m, /6789|4321|Smith|A1234567/);
  assert.match(m, /3\/1\/2012/);
});

test("import: public topics, encrypted cards, timeline dates, connections", async () => {
  const { v, r, dir, identity } = await setup();
  await v.upsertTopic({ type: "people", title: "Jane Doe", summary: "Old friend." });

  const dry: any = await importContacts(v, r, { paths: [dir], dry_run: true });
  assert.equal(dry.contacts, 4);
  assert.deepEqual(dry.matched_existing.map((m: any) => [m.topic, m.via]), [["jane-doe", "first and last name"]]);
  assert.equal(v.allTopics().length, 1, "dry run writes nothing");

  const run = await r.begin();
  const res: any = await importContacts(v, r, { paths: [dir], run_id: run.run_id });
  assert.equal(res.nameless_cards_only, 1);
  assert.equal(res.timeline.public_events, 2, "birth + marriage");
  assert.equal(res.timeline.private_events, 1, "divorce");
  assert.equal(res.notes_with_dates.length, 1);
  assert.doesNotMatch(JSON.stringify(res), /123-45-6789|4321|555/, "nothing secret in the result");

  // Public topic: links only, no contact details.
  const jane = v.getTopic("jane-doe")!;
  assert.equal(jane.body, "Old friend.", "existing summary kept");
  assert.deepEqual(jane.meta.contact_refs, ["contacts:jane-q-doe"]);
  assert.equal(jane.meta.birthday, "1980-05-12");
  assert.ok(jane.meta.aliases!.includes("JD"));
  const topicText = await readFile(v.p(jane.path), "utf8");
  assert.doesNotMatch(topicText, /555|Elm|example\.com|6789/, "phones, streets, emails and IDs stay off the public topic");
  assert.equal(v.getTopic("acme-widgets")?.meta.type, "orgs", "an organization contact becomes an org topic");
  assert.equal(v.getTopic("book-club")?.meta.type, "orgs", "contact labels become groups");
  assert.equal(v.getTopic("john-doe")?.meta.type, "people", "related names become people");

  // Encrypted cards: one per contact, unreadable on disk, full detail when unlocked.
  const cards = await readdir(v.p("private", "contacts"));
  assert.equal(cards.length, 4);
  assert.doesNotMatch(await readFile(v.p("private", "contacts", cards[0]), "latin1"), /Jane|555/);
  assert.deepEqual((v.readTopic("jane-doe") as any).private_contact_cards.locked, true);
  v.session.unlock(identity, 5);
  await v.loadPrivate();
  const card = (v.readTopic("jane-doe") as any).private_contact_cards[0].body;
  for (const s of ["615 555 0100", "12 Elm St", "jane@example.com", "123-45-6789", "Gate code: 4321", "BEGIN:VCARD"]) assert.ok(card.includes(s), s);
  assert.ok(v.search("Elm").some((x: any) => x.kind === "contact" && x.topic === "jane-doe"), "cards are searchable when unlocked");

  // Timeline: birth and marriage are public; the divorce is a private event.
  const facts = v.derivedFacts("jane-doe");
  assert.equal(facts.birth.value, "1980-05-12");
  assert.equal(facts.marriage.value, "2010-06-19");
  const divorce = v.timeline({ people: ["jane-doe"] }).find((i) => i.kind === "divorce");
  assert.equal(divorce?.private, true);
  assert.equal(divorce?.date, "2015-01-02");
  v.session.lock();

  // Connections.
  const c: any = connections(v, { slug: "jane-doe" });
  assert.ok(c.relations.some((x: any) => x.kind === "spouse" && x.with === "john-doe"));
  assert.ok(c.groups.some((g: any) => g.slug === "book-club" && g.sample.includes("Bob Smith")));
  assert.deepEqual((connections(v, { slug: "john-doe" }) as any).relations.map((x: any) => x.kind), ["spouse"], "inverse derived");
  await v.createEntry({ title: "Book club at Bob's", occurred: "2026-09-01", people: ["jane-doe", "bob-smith"] });
  const pair: any = connections(v, { slug: "john-doe", other: "bob-smith" });
  assert.equal(pair.paths[0].hops, 2);
  assert.deepEqual(pair.paths[0].path.map((p: any) => p.slug), ["john-doe", "jane-doe", "bob-smith"]);
  const jb: any = connections(v, { slug: "jane-doe", other: "bob-smith" });
  assert.equal(jb.together.count, 1);
  assert.ok(jb.shared_connections.some((s: any) => s.slug === "acme-widgets"));

  // Re-import: no duplicate topics, cards or dates.
  const again: any = await importContacts(v, r, { paths: [dir], run_id: run.run_id });
  assert.equal(again.topics.people_new, 0);
  assert.equal(again.timeline.public_events + again.timeline.private_events, 0);
  assert.equal((await readdir(v.p("private", "contacts"))).length, 4);
  await r.end(run.run_id, {});
});

test("import: a Jr. never merges into the Sr.", async () => {
  const { v, r, dir } = await setup();
  await v.upsertTopic({ type: "people", title: "Sam Lee", aliases: ["Samuel Lee Sr."] });
  await writeFile(path.join(dir, "contacts.vcf"), "BEGIN:VCARD\nVERSION:3.0\nFN:Samuel Lee Jr.\nN:Lee;Samuel;;;Jr.\nEND:VCARD\nBEGIN:VCARD\nVERSION:3.0\nFN:Samuel Lee Sr.\nN:Lee;Samuel;;;Sr.\nEND:VCARD\n");
  const res: any = await importContacts(v, r, { paths: [dir], dry_run: true });
  assert.deepEqual(res.matched_existing.map((m: any) => [m.contact, m.topic]), [["Samuel Lee Sr.", "sam-lee"]]);
});

test("import: duplicate cards for one person merge into their topic", async () => {
  const { v, r, dir } = await setup();
  await v.upsertTopic({ type: "people", title: "Pat Kim", aliases: ["Patricia Kim"] });
  await writeFile(path.join(dir, "contacts.vcf"), "BEGIN:VCARD\nVERSION:3.0\nFN:Pat Kim\nEMAIL:pat@example.com\nEND:VCARD\nBEGIN:VCARD\nVERSION:3.0\nFN:Patricia Ann Kim\nN:Kim;Patricia;Ann;;\nEND:VCARD\n");
  const res: any = await importContacts(v, r, { paths: [dir] });
  assert.deepEqual(res.merged, [{ topic: "pat-kim", contacts: ["Pat Kim", "Patricia Ann Kim"] }]);
  assert.deepEqual(v.getTopic("pat-kim")!.meta.contact_refs, ["contacts:pat-kim", "contacts:patricia-ann-kim"]);
});

test("import: an email or phone number as the name never becomes a public topic", async () => {
  const { v, r, dir } = await setup();
  await writeFile(path.join(dir, "contacts.vcf"), "BEGIN:VCARD\nVERSION:3.0\nFN:someone@example.com\nEMAIL:someone@example.com\nEND:VCARD\nBEGIN:VCARD\nVERSION:3.0\nFN:555-555-0100\nTEL:555-555-0100\nEND:VCARD\nBEGIN:VCARD\nVERSION:3.0\nFN:O'Brien\nEND:VCARD\n");
  const res: any = await importContacts(v, r, { paths: [dir] });
  assert.equal(res.nameless_cards_only, 2);
  assert.deepEqual(v.allTopics().map((t) => t.meta.title), ["O'Brien"]);
  assert.equal((await readdir(v.p("private", "contacts"))).length, 3, "all three still get encrypted cards");
});
