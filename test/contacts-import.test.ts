import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { encryptText, generateKeypair } from "../src/core/crypto.ts";
import { stringifyDoc } from "../src/core/frontmatter.ts";
import { contactRefs, maskIds, parseVcards } from "../src/core/contacts.ts";
import { personVcard } from "../src/server/google.ts";
import { importContacts, migrateContactCards } from "../src/core/contacts-import.ts";
import { connections, relationKind } from "../src/core/connections.ts";
import { Research } from "../src/core/research.ts";
import { tempVault } from "./helpers.ts";

// All values are made up.
const JANE = [
  "BEGIN:VCARD", "VERSION:3.0",
  "FN:Jane Q Doe", "N:Doe;Jane;Q;;", "NICKNAME:JD",
  "EMAIL;TYPE=INTERNET;TYPE=HOME:jane@example.com", "TEL;TYPE=CELL:+1 555 555 0100",
  "ADR;TYPE=HOME:;;12 Elm St;Springfield;OR;97477;US",
  "ORG:Acme Widgets", "TITLE:Engineer",
  "BDAY:1980-05-12",
  "item1.X-ABDATE:2010-06-19", "item1.X-ABLabel:_$!<Anniversary>!$_",
  "item2.X-ABDATE:2015-01-02", "item2.X-ABLabel:Divorced",
  "item3.X-ABRELATEDNAMES:John Doe", "item3.X-ABLabel:_$!<Spouse>!$_",
  "NOTE:SSN: 123-45-6789\\nGate code: 4321\\nMoved to Springfield 3/1/2012.",
  "CATEGORIES:myContacts,starred,Book Club",
  "END:VCARD",
].join("\r\n");
const EXPORT = [
  JANE,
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

async function setup(text = EXPORT) {
  const { identity, recipient } = await generateKeypair();
  const v = await tempVault({ recipient });
  const r = new Research(v);
  await r.ensureFiles();
  const dir = await mkdtemp(path.join(os.tmpdir(), "llacer-import-"));
  await writeFile(path.join(dir, "contacts.vcf"), text);
  const unlock = async () => { v.session.unlock(identity, 5); await v.loadPrivate(); };
  return { v, r, dir, identity, recipient, unlock };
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

test("import: one public record per contact, notes encrypted, dates on the timeline, connections", async () => {
  const { v, r, dir, unlock } = await setup();
  await v.upsertTopic({ type: "people", title: "Jane Doe", summary: "Old friend." });

  const dry: any = await importContacts(v, r, { paths: [dir], dry_run: true });
  assert.equal(dry.contacts, 4);
  assert.deepEqual(dry.matched_existing.map((m: any) => [m.topic, m.via]), [["jane-doe", "first and last name"]]);
  assert.equal(v.allTopics().length, 1, "dry run writes nothing");

  // Locked: the record is written; the address-book note is queued encrypted.
  const run = await r.begin();
  const res: any = await importContacts(v, r, { paths: [dir], run_id: run.run_id });
  assert.deepEqual(res.private_notes, { sidecar: 0, pending: 1 });
  assert.doesNotMatch(JSON.stringify(res), /123-45-6789|4321/, "no ID or code in the result");
  assert.ok(res.records.new_slugs.some((x: any) => x.slug === "bob-smith" && x.type === "people"), "new records are named for enrichment");
  assert.ok(!res.records.new_slugs.some((x: any) => x.slug === "jane-doe"), "an existing record isn't new");
  assert.ok(res.records.new_slugs.some((x: any) => x.slug === "acme-widgets" && x.type === "orgs"));
  assert.equal(res.records.new_slugs.length, res.records.new);

  const jane = v.getTopic("jane-doe")!;
  const m = jane.meta;
  assert.equal(jane.body, "Old friend.", "public notes kept");
  assert.deepEqual(m.sources, [{ type: "contacts", ref: "contacts:jane-q-doe", title: "Google Contacts" }]);
  assert.deepEqual(m.name, { given: "Jane", middle: "Q", family: "Doe" });
  assert.deepEqual(m.emails, [{ value: "jane@example.com", label: "home" }]);
  assert.deepEqual(m.phones, [{ value: "+1 555 555 0100", label: "cell" }]);
  assert.equal(m.addresses[0].street, "12 Elm St");
  assert.equal(m.birthday, "1980-05-12");
  assert.equal(m.job_title, "Engineer");
  assert.equal(m.starred, true);
  assert.deepEqual(m.dates, [{ label: "anniversary", date: "2010-06-19" }, { label: "divorced", date: "2015-01-02" }]);
  assert.ok(m.aliases!.includes("JD"));
  const text = await readFile(v.p(jane.path), "utf8");
  assert.doesNotMatch(text, /6789|4321|Gate code/, "the note never reaches the public record");
  assert.equal(v.getTopic("acme-widgets")?.meta.type, "orgs", "an organization contact becomes an org record");
  assert.deepEqual(v.getTopic("acme-widgets")!.meta.phones, [{ value: "+1 555 555 0199" }]);
  assert.equal(v.getTopic("book-club")?.meta.type, "orgs", "contact labels become groups");
  assert.equal(v.getTopic("john-doe")?.meta.type, "people", "related names become people");
  assert.ok(!v.allTopics().some((t) => t.meta.slug.startsWith("contact-")), "a nameless contact gets no record");
  assert.deepEqual(res.skipped.map((s: any) => [s.contact, s.reason]), [["+1 555 555 0123", "no name, only a phone number or email"]]);
  assert.equal(existsSync(v.p("private", "contacts")) && (await readdir(v.p("private", "contacts"))).length, false, "no separate cards");
  assert.ok(v.search("jane@example.com").some((x: any) => x.slug === "jane-doe"), "contact details are searchable while locked");

  // Locked read: the record says it has private data; unlocked: the note is there, in one read.
  assert.deepEqual((v.readTopic("jane-doe") as any).private.locked, true);
  await unlock();
  assert.equal(existsSync(v.p(".llacer", "pending-private")) && (await readdir(v.p(".llacer", "pending-private"))).length, 0, "queue merged at unlock");
  const priv = (v.readTopic("jane-doe") as any).private;
  assert.match(priv.notes, /SSN: 123-45-6789\nGate code: 4321/);
  assert.match(priv.notes, /From Google Contacts/);
  assert.ok(existsSync(v.p("topics", "people", "jane-doe.private.md.age")), "sidecar next to the record");
  assert.doesNotMatch(await readFile(v.p("topics", "people", "jane-doe.private.md.age"), "latin1"), /4321/);
  assert.ok(v.search("Gate code").some((x: any) => x.kind === "contact" && x.slug === "jane-doe"), "private notes are searchable when unlocked");
  v.session.lock();

  // Timeline: dates on the record, no duplicate import entries.
  assert.equal(v.allEntries(true).length, 0, "no 'Dates from Google Contacts' entries");
  const facts = v.derivedFacts("jane-doe");
  assert.equal(facts.birth.value, "1980-05-12");
  assert.equal(facts.marriage.value, "2010-06-19");
  const tl = (v.readTopic("jane-doe") as any).timeline;
  assert.deepEqual(tl.map((i: any) => [i.date, i.kind]), [["1980-05-12", "birth"], ["2010-06-19", "marriage"], ["2015-01-02", "divorce"]]);

  // Connections.
  const c: any = connections(v, { slug: "jane-doe" });
  assert.ok(c.relations.some((x: any) => x.kind === "spouse" && x.with === "john-doe"));
  assert.ok(c.groups.some((g: any) => g.slug === "book-club" && g.sample.includes("Bob Smith")));
  assert.deepEqual((connections(v, { slug: "john-doe" }) as any).relations.map((x: any) => x.kind), ["spouse"], "inverse derived");
  await v.createEntry({ title: "Book club at Bob's", occurred: "2026-09-01", people: ["jane-doe", "bob-smith"] });
  const pair: any = connections(v, { slug: "john-doe", other: "bob-smith" });
  assert.equal(pair.paths[0].hops, 2);
  const jb: any = connections(v, { slug: "jane-doe", other: "bob-smith" });
  assert.equal(jb.together.count, 1);
  assert.ok(jb.shared_connections.some((s: any) => s.slug === "acme-widgets"));
  // A legacy "Dates from Google Contacts" roster names everyone it touched: provenance, not a scene.
  await v.createEntry({ title: "Dates from Google Contacts", occurred: "2026-09-02", type: "import", topics: ["jane-doe", "bob-smith", "john-doe"], sources: [{ type: "file", ref: "contacts:import" }] } as any);
  assert.equal((connections(v, { slug: "jane-doe", other: "bob-smith" }) as any).together.count, 1, "an import entry doesn't put people together");
  assert.ok(!(connections(v, { slug: "bob-smith" }) as any).together.people.some((x: any) => x.with === "john-doe"));

  // Re-import: nothing duplicated, the note is not appended again.
  const again: any = await importContacts(v, r, { paths: [dir], run_id: run.run_id });
  assert.equal(again.records.new, 0);
  assert.deepEqual(again.records.new_slugs, []);
  assert.deepEqual(again.conflicts, []);
  await unlock();
  assert.equal(((v.readTopic("jane-doe") as any).private.notes.match(/Gate code/g) ?? []).length, 1);
  assert.equal(v.getTopic("jane-doe")!.meta.emails.length, 1);
  await r.end(run.run_id, {});
});

test("import: a true merge with hand and research edits", async () => {
  const card = (extra: string[]) => ["BEGIN:VCARD", "VERSION:3.0", "FN:Pat Kim", "N:Kim;Pat;;;", ...extra, "END:VCARD"].join("\n");
  const { v, r, dir, unlock } = await setup(card(["EMAIL:pat@old.com", "EMAIL:pat@both.com", "TITLE:Engineer", "BDAY:--04-02", "NOTE:Likes tea."]));
  await importContacts(v, r, { paths: [dir] });

  // Edits by hand or research since the import.
  const t = v.getTopic("pat-kim")!;
  await v.upsertTopic({
    type: "people", slug: "pat-kim", title: "Pat Kim",
    fields: { job_title: "Manager", emails: [...t.meta.emails, { value: "pat@personal.com", label: "home" }].filter((e: any) => e.value !== "pat@both.com") },
  });
  // Google changes: an email removed, one added, the title changed, the birthday year learned, a note line added.
  await writeFile(path.join(dir, "contacts.vcf"), card(["EMAIL:pat@both.com", "EMAIL:pat@new.com", "TITLE:Director", "BDAY:1990-04-02", "NOTE:Likes tea.\\nAllergic to cats."]));
  const res: any = await importContacts(v, r, { paths: [dir] });
  const m = v.getTopic("pat-kim")!.meta;
  assert.deepEqual(m.emails.map((e: any) => e.value), ["pat@personal.com", "pat@new.com"], "Google's removal applied, hand-added kept, hand-deleted not re-added, new added");
  assert.equal(m.birthday, "1990-04-02", "the year is learned without a conflict");
  assert.equal(m.job_title, "Manager", "the record's edit wins");
  assert.deepEqual(res.conflicts, [{ topic: "pat-kim", field: "job_title", kept: "Manager", address_book: "Director" }]);
  const q = (await v.todos.list({ todo_type: "question" })).items;
  assert.equal(q.length, 1);
  assert.match(q[0].title, /job title for Pat Kim/);

  // Only the new note line is added.
  await unlock();
  const notes = (v.readTopic("pat-kim") as any).private.notes;
  assert.equal((notes.match(/Likes tea/g) ?? []).length, 1);
  assert.match(notes, /Allergic to cats/);

  // A line promoted by hand (removed from the private notes) does not come back.
  await v.upsertTopic({ type: "people", slug: "pat-kim", title: "Pat Kim", summary: "Allergic to cats.", private: { replace_notes: "Likes tea." } });
  await importContacts(v, r, { paths: [dir] });
  assert.equal((v.readTopic("pat-kim") as any).private.notes.trim(), "Likes tea.");

  // Unchanged Google value, changed Google value: a field Google set is updated.
  await writeFile(path.join(dir, "contacts.vcf"), card(["EMAIL:pat@both.com", "EMAIL:pat@new.com", "TITLE:Director", "BDAY:1990-04-02", "GENDER:female"]));
  await importContacts(v, r, { paths: [dir] });
  assert.equal(v.getTopic("pat-kim")!.meta.gender, "female");
});

test("import: append_only (an older address book) adds values and never replaces or removes", async () => {
  const card = (extra: string[]) => ["BEGIN:VCARD", "VERSION:3.0", "FN:Pat Kim", "N:Kim;Pat;;;", ...extra, "END:VCARD"].join("\n");
  const { v, r, dir } = await setup(card(["EMAIL:pat@new.com", "TEL:+1 555 555 0100", "TITLE:Director", "CATEGORIES:myContacts,Book Club"]));
  await importContacts(v, r, { paths: [dir] });
  const before = await readFile(v.p(".llacer", "contacts-base.json"), "utf8");

  // The older account: a stale email (no current one), an old title, a new phone, a birthday, a new group.
  const old = await mkdtemp(path.join(os.tmpdir(), "llacer-import-old-"));
  await writeFile(path.join(old, "old.vcf"), [
    card(["EMAIL:pat@old.com", "TEL:+1 555 555 0177", "TITLE:Engineer", "BDAY:1990-04-02", "CATEGORIES:myContacts,Chess Club"]),
    ["BEGIN:VCARD", "VERSION:3.0", "FN:Lee Park", "N:Park;Lee;;;", "TITLE:Chef", "END:VCARD"].join("\n"),
  ].join("\n"));
  const res: any = await importContacts(v, r, { paths: [old], append_only: true });
  const m = v.getTopic("pat-kim")!.meta;
  assert.deepEqual(m.emails.map((e: any) => e.value), ["pat@new.com", "pat@old.com"], "the current email is kept, the old one added");
  assert.deepEqual(m.phones.map((p: any) => p.value).length, 2);
  assert.equal(m.job_title, "Director", "an existing value is never replaced");
  assert.equal(m.birthday, "1990-04-02", "an empty field is filled");
  assert.deepEqual(res.conflicts, [{ topic: "pat-kim", field: "job_title", kept: "Director", address_book: "Engineer" }]);
  const groups = (m.relations ?? []).map((x: any) => x.with).sort();
  assert.ok(groups.includes("book-club") && groups.includes("chess-club"), "relations are only added");
  assert.equal(v.getTopic("lee-park")!.meta.job_title, "Chef", "new records are created as usual");

  // The main address book still merges as before: its base for Pat was left alone.
  const base = JSON.parse(await readFile(v.p(".llacer", "contacts-base.json"), "utf8"));
  assert.deepEqual(base["pat-kim"].scalars, JSON.parse(before)["pat-kim"].scalars);
  await importContacts(v, r, { paths: [dir] });
  const again = v.getTopic("pat-kim")!.meta;
  assert.ok(again.emails.some((e: any) => e.value === "pat@old.com"), "the appended email counts as added by hand");
  assert.equal(again.job_title, "Director");
});

test("private notes and IDs: one API, queued while locked", async () => {
  const { v, r, dir, unlock } = await setup("BEGIN:VCARD\nVERSION:3.0\nFN:Sam Lee\nEND:VCARD\n");
  await importContacts(v, r, { paths: [dir] });
  const res = await v.upsertTopic({ type: "people", slug: "sam-lee", title: "Sam Lee", private: { notes: "Owes me $20.", ids: [{ kind: "passport", value: "X1234567", expires: "2030-01-02" }] } });
  assert.equal(res.private, "pending");
  assert.deepEqual((v.readTopic("sam-lee") as any).private, { locked: true, advice: (v.readTopic("sam-lee") as any).private.advice });
  await assert.rejects(v.upsertTopic({ type: "people", slug: "sam-lee", title: "Sam Lee", private: { replace_notes: "x" } }), /needs unlock/);
  await assert.rejects(v.upsertTopic({ type: "people", slug: "sam-lee", title: "Sam Lee", fields: { ids: [{ kind: "ssn", value: "1" }] } }), /would be public/);
  assert.equal((await v.upsertTopic({ type: "places", title: "Park", private: { notes: "Gate code is on the fob." } })).private, "pending", "any topic can hold private notes");

  await unlock();
  const p = (v.readTopic("sam-lee") as any).private;
  assert.equal(p.notes.trim(), "Owes me $20.");
  assert.deepEqual(p.ids, [{ kind: "passport", value: "X1234567", expires: "2030-01-02" }]);
  assert.match((v.readTopic("park") as any).private.notes, /Gate code/, "a place's private notes load at unlock too");
  assert.ok(existsSync(v.p("topics", "places", "park.private.md.age")));
  assert.doesNotMatch(await readFile(v.p("topics", "places", "park.md"), "utf8"), /Gate code/);
  assert.ok(v.search("X1234567").some((x: any) => x.slug === "sam-lee"));
  await v.upsertTopic({ type: "people", slug: "sam-lee", title: "Sam Lee", private: { remove_ids: ["X1234567"] } });
  assert.deepEqual((v.readTopic("sam-lee") as any).private.ids, []);
  assert.doesNotMatch(await readFile(v.p("topics", "people", "sam-lee.md"), "utf8"), /X1234567|Owes/);
});

test("import: a Jr. never merges into the Sr.", async () => {
  const { v, r, dir } = await setup("BEGIN:VCARD\nVERSION:3.0\nFN:Samuel Ortiz Jr.\nN:Ortiz;Samuel;;;Jr.\nEND:VCARD\nBEGIN:VCARD\nVERSION:3.0\nFN:Samuel Ortiz Sr.\nN:Ortiz;Samuel;;;Sr.\nEND:VCARD\n");
  await v.upsertTopic({ type: "people", title: "Sam Ortiz", aliases: ["Samuel Ortiz Sr."] });
  const res: any = await importContacts(v, r, { paths: [dir], dry_run: true });
  assert.deepEqual(res.matched_existing.map((m: any) => [m.contact, m.topic]), [["Samuel Ortiz Sr.", "sam-ortiz"]]);
});

test("import: duplicate cards for one person merge into one record", async () => {
  const { v, r, dir } = await setup("BEGIN:VCARD\nVERSION:3.0\nFN:Pat Kim\nEMAIL:pat@example.com\nEND:VCARD\nBEGIN:VCARD\nVERSION:3.0\nFN:Patricia Ann Kim\nN:Kim;Patricia;Ann;;\nEMAIL:pk@example.com\nEND:VCARD\n");
  await v.upsertTopic({ type: "people", title: "Pat Kim", aliases: ["Patricia Kim"] });
  const res: any = await importContacts(v, r, { paths: [dir] });
  assert.deepEqual(res.merged, [{ topic: "pat-kim", contacts: ["Pat Kim", "Patricia Ann Kim"] }]);
  const m = v.getTopic("pat-kim")!.meta;
  assert.deepEqual(m.sources.map((s: any) => s.ref), ["contacts:pat-kim", "contacts:patricia-ann-kim"]);
  assert.deepEqual(m.emails.map((e: any) => e.value), ["pat@example.com", "pk@example.com"]);
  assert.deepEqual(res.conflicts, [], "the cards are merged before the record");
});

test("import: an email or phone number as the name is no person: skipped unless classified, then a title, never a name to match", async () => {
  const { v, r, dir } = await setup("BEGIN:VCARD\nVERSION:3.0\nFN:someone@example.com\nEMAIL:someone@example.com\nEND:VCARD\nBEGIN:VCARD\nVERSION:3.0\nFN:555-555-0100\nTEL:555-555-0100\nEND:VCARD\nBEGIN:VCARD\nVERSION:3.0\nFN:O'Brien\nEND:VCARD\n");
  const res: any = await importContacts(v, r, { paths: [dir] });
  assert.deepEqual(v.allTopics().map((t) => t.meta.title), ["O'Brien"]);
  assert.equal(res.skipped.length, 2);
  // The user says one of them is a person: it's imported, titled by its email.
  await importContacts(v, r, { paths: [dir], classify: { contacts: { [res.skipped.find((s: any) => s.contact.includes("@")).contact_ref]: "people" } } });
  const people = v.allTopics().filter((t) => t.meta.type === "people");
  assert.deepEqual(people.map((t) => t.meta.title).sort(), ["O'Brien", "someone@example.com"]);
  assert.ok(people.filter((t) => t.meta.title !== "O'Brien").every((t) => t.meta.slug.startsWith("contact-") && !(t.meta.aliases ?? []).length));
});

test("import: a company card with only ORG is named by its organization", async () => {
  const { v, r, dir } = await setup("BEGIN:VCARD\nVERSION:3.0\nORG:Acme Widgets\nTEL:+1 555 555 0199\nEND:VCARD\nBEGIN:VCARD\nVERSION:3.0\nORG:Bolt Plumbing\nEMAIL:info@bolt.example\nEND:VCARD\n");
  await v.upsertTopic({ type: "orgs", title: "Acme Widgets", summary: "Where Jane works." });
  const res: any = await importContacts(v, r, { paths: [dir] });
  assert.deepEqual(res.matched_existing.map((m: any) => m.topic), ["acme-widgets"], "joins the existing org record");
  assert.deepEqual(v.getTopic("acme-widgets")!.meta.phones, [{ value: "+1 555 555 0199" }]);
  assert.equal(v.getTopic("bolt-plumbing")?.meta.title, "Bolt Plumbing");
  assert.equal(v.getTopic("bolt-plumbing")?.meta.type, "orgs");
});

test("import: the same person as an export and from the People API is one record, and changes nothing", async () => {
  const { v, r, dir } = await setup(JANE);
  await importContacts(v, r, { paths: [dir] });
  const file = v.p(v.getTopic("jane-q-doe")!.path);
  const before = await readFile(file, "utf8");
  const groups = new Map([["contactGroups/myContacts", "myContacts"], ["contactGroups/starred", "starred"], ["contactGroups/b1", "Book Club"]]);
  const card = personVcard({
    names: [{ displayName: "Jane Q Doe", givenName: "Jane", middleName: "Q", familyName: "Doe" }], nicknames: [{ value: "JD" }],
    emailAddresses: [{ value: "jane@example.com", type: "home", formattedType: "Home" }], phoneNumbers: [{ value: "+1 555 555 0100", type: "mobile", formattedType: "Mobile" }],
    addresses: [{ type: "home", streetAddress: "12 Elm St", city: "Springfield", region: "OR", postalCode: "97477", country: "US" }],
    organizations: [{ name: "Acme Widgets", title: "Engineer" }], birthdays: [{ date: { year: 1980, month: 5, day: 12 } }],
    events: [{ date: { year: 2010, month: 6, day: 19 }, type: "anniversary", formattedType: "Anniversary" }, { date: { year: 2015, month: 1, day: 2 }, type: "Divorced", formattedType: "Divorced" }],
    relations: [{ person: "John Doe", type: "spouse", formattedType: "Spouse" }], biographies: [{ value: "SSN: 123-45-6789\nGate code: 4321\nMoved to Springfield 3/1/2012." }],
    memberships: [...groups.keys()].map((g) => ({ contactGroupMembership: { contactGroupResourceName: g } })),
  }, groups);
  assert.deepEqual(contactRefs(parseVcards(card)[0]), contactRefs(parseVcards(JANE)[0]), "not even a new version of it");
  const count = v.allTopics().length;
  for (let i = 0; i < 2; i++) {
    const res: any = await importContacts(v, r, { paths: [], contacts: parseVcards(card).map((contact) => ({ contact, file: "Google Contacts" })), book: "Google Contacts" });
    assert.deepEqual([res.records.new, res.conflicts], [0, []]);
  }
  assert.equal(v.allTopics().length, count);
  const strip = (text: string) => text.replace(/^(updated|rev):.*$/gm, "");
  assert.equal(strip(await readFile(file, "utf8")), strip(before));
});

test("import: the texts name the address book it came from", async () => {
  const { v, r } = await setup();
  await v.upsertTopic({ type: "people", title: "Pat Kim", fields: { job_title: "Manager" } });
  const contacts = parseVcards("BEGIN:VCARD\nVERSION:3.0\nFN:Pat Kim\nORG:Bolt Plumbing Inc\nTITLE:Director\nEND:VCARD\n").map((contact) => ({ contact, file: "x" }));
  await importContacts(v, r, { paths: [], contacts, book: "Outlook contacts" });
  assert.equal(v.getTopic("pat-kim")!.meta.sources![0].title, "Outlook contacts");
  const [q] = (await v.todos.list({ todo_type: "question" })).items;
  assert.match(q.title, /^Outlook contacts has a different job title for Pat Kim/);
  assert.ok(v.allTopics().filter((t) => t.meta.type === "orgs").every((t) => t.body === "Organization from Outlook contacts."));
});

test("migrate: legacy cards fold into records and go to the trash", async () => {
  const { v, r, recipient, unlock } = await setup();
  // The old layout: a minimal public topic linked to an encrypted card, plus an import entry of dates.
  await v.upsertTopic({ type: "people", slug: "jane-doe", title: "Jane Doe", summary: "Old friend.", fields: { contact_refs: ["contacts:jane-q-doe"], birthday: "1980-05-12", job_title: "Engineer" } });
  const body = ["# Jane Q Doe", "", "Topic: [[jane-doe]]", "", "## Raw vCard", "", "```vcard", JANE.replace(/\r\n/g, "\n"), "```", ""].join("\n");
  await mkdir(v.p("private", "contacts"), { recursive: true });
  await writeFile(v.p("private", "contacts", "jane-q-doe.md.age"), await encryptText(stringifyDoc({ id: "contact:jane-q-doe", kind: "contact", key: "jane-q-doe", contact_ref: "contacts:jane-q-doe", topic: "jane-doe", title: "Jane Q Doe", updated: "2026-10-05" }, body), recipient));
  const dates = await v.createEntry({ title: "Dates from Google Contacts (2026-10-05)", type: "import", tags: ["contacts"], events: [{ date: "1980-05-12", kind: "birth", people: ["jane-doe"], summary: "Jane was born" }], sources: [{ type: "contacts", ref: "contacts:import" }] });

  await assert.rejects(migrateContactCards(v, r), /lock/i);
  await unlock();
  const dry: any = await migrateContactCards(v, r, { dry_run: true });
  assert.equal(dry.legacy_cards, 1);
  assert.deepEqual(dry.date_entries_to_trash.map((e: any) => e.id), [dates.id]);
  assert.equal(v.getTopic("jane-doe")!.meta.emails, undefined, "dry run writes nothing");

  const res: any = await migrateContactCards(v, r);
  assert.equal(res.cards_trashed, 1);
  assert.deepEqual(res.conflicts, []);
  const m = v.getTopic("jane-doe")!.meta;
  assert.equal(m.contact_refs, undefined);
  assert.deepEqual(m.sources.map((s: any) => s.ref), ["contacts:jane-q-doe"]);
  assert.equal(m.phones[0].value, "+1 555 555 0100");
  assert.match((v.readTopic("jane-doe") as any).private.notes, /Gate code: 4321/);
  assert.deepEqual(await readdir(v.p("private", "contacts")), []);
  assert.deepEqual(await readdir(v.p(".llacer", "trash", "contacts")), ["jane-q-doe.md.age"]);
  assert.equal(v.getEntry(dates.id), undefined, "old date entry trashed; the dates are on the record");
  assert.equal(v.derivedFacts("jane-doe").birth.value, "1980-05-12");
});
