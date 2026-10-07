import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import YAML from "yaml";
import { parseVcards, vcardDate } from "../src/core/contacts.ts";
import { Research } from "../src/core/research.ts";
import { tempVault } from "./helpers.ts";

// Shaped like a Google Contacts export (vCard 3.0, grouped labels, folded lines).
const GOOGLE_EXPORT = [
  "BEGIN:VCARD",
  "VERSION:3.0",
  "FN:Jane Doe",
  "N:Doe;Jane;;;",
  "NICKNAME:JD",
  "EMAIL;TYPE=INTERNET;TYPE=HOME:Jane@Example.com",
  "TEL;TYPE=CELL:+1 555 555 0100",
  "ADR;TYPE=HOME:;;12 Elm St;Springfield;OR;97477;US",
  "ORG:Acme\, Inc.;Research",
  "BDAY:--05-12",
  "item1.X-ABDATE:2010-06-19",
  "item1.X-ABLabel:_$!<Anniversary>!$_",
  "item2.X-ABRELATEDNAMES:John Doe",
  "item2.X-ABLabel:_$!<Spouse>!$_",
  "NOTE:Met at the 2019 conference\, sat next to me at din",
  " ner.",
  "CATEGORIES:myContacts,starred",
  "END:VCARD",
  "BEGIN:VCARD",
  "VERSION:3.0",
  "N:Smith;Bob;;Dr.;",
  "EMAIL:bob@example.com",
  "END:VCARD",
  "BEGIN:VCARD",
  "VERSION:3.0",
  "EMAIL:someone@example.com",
  "END:VCARD",
].join("\r\n");

test("vCard dates", () => {
  assert.equal(vcardDate("1980-05-12"), "1980-05-12");
  assert.equal(vcardDate("19800512"), "1980-05-12");
  assert.equal(vcardDate("--0512"), "--05-12");
  assert.equal(vcardDate("1980-05-12T00:00:00Z"), "1980-05-12");
  assert.equal(vcardDate("someday"), undefined);
});

test("parses a Google Contacts vCard export", () => {
  const [jane, bob, anon] = parseVcards(GOOGLE_EXPORT);
  assert.equal(jane.name, "Jane Doe");
  assert.equal(jane.nickname, "JD");
  assert.deepEqual(jane.emails, [{ value: "jane@example.com", label: "home" }]);
  assert.deepEqual(jane.phones, [{ value: "+1 555 555 0100", label: "cell" }]);
  assert.deepEqual(jane.addresses, [{ label: "home", street: "12 Elm St", city: "Springfield", region: "OR", postal: "97477", country: "US" }]);
  assert.deepEqual(jane.places, ["Springfield, OR, US"]);
  assert.equal(jane.org, "Acme, Inc.");
  assert.equal(jane.department, "Research");
  assert.equal(jane.birthday, "--05-12");
  assert.equal(jane.anniversary, "2010-06-19");
  assert.deepEqual(jane.related, [{ label: "spouse", name: "John Doe" }]);
  assert.equal(jane.note, "Met at the 2019 conference, sat next to me at dinner.");
  assert.deepEqual(jane.groups, ["myContacts", "starred"]);
  assert.equal(bob.name, "Dr. Bob Smith", "name built from N when FN is missing");
  assert.equal(anon.name, undefined);
});

test("parses vCard 2.1 quoted-printable", () => {
  const [c] = parseVcards("BEGIN:VCARD\nVERSION:2.1\nFN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:Jos=C3=A9 =\nGarc=C3=ADa\nEND:VCARD\n");
  assert.equal(c.name, "José García");
});

test("research: contacts scan ranks, dedupes, and resurfaces changed contacts", async () => {
  const v = await tempVault();
  await v.upsertTopic({ type: "people", title: "Bob Smith", aliases: ["Dr. Bob Smith"] });
  const r = new Research(v);
  await r.ensureFiles();
  const dir = await mkdtemp(path.join(os.tmpdir(), "llacer-contacts-"));
  await writeFile(path.join(dir, "contacts.vcf"), GOOGLE_EXPORT);
  await writeFile(path.join(dir, "contacts (1).vcf"), GOOGLE_EXPORT); // a duplicate download
  const cfg = await r.sources();
  cfg.contacts.paths = [dir];
  await writeFile(path.join(r.dir, "sources.yaml"), YAML.stringify(cfg));

  const run = await r.begin();
  assert.equal(run.windows.contacts.snapshot, true);
  const scan: any = await r.scan("contacts", { budget: 2 });
  assert.equal(scan.files.length, 2);
  assert.equal(scan.candidates.length, 2, "budget respected; duplicates merged");
  assert.equal(scan.truncated, true);
  assert.equal(scan.candidates[0].title, "Jane Doe", "most significant first");
  assert.equal(scan.candidates[1].topic, "bob-smith", "existing person topic found by alias");
  assert.equal(scan.candidates[0].contact_ref, "contacts:jane-doe");
  assert.deepEqual(scan.candidates[0].phones, [{ value: "+1 555 555 0100", label: "cell" }], "contact details are public now");
  await r.record(run.run_id, "contacts", scan.candidates.map((c: any) => ({ ref: c.ref, outcome: "recorded" })));

  const rest: any = await r.scan("contacts", {});
  assert.deepEqual(rest.candidates.map((c: any) => c.title), ["someone@example.com"]);
  assert.equal(rest.already_reviewed, 2);

  // Jane's birthday gets a year: she is offered again, flagged as changed.
  await writeFile(path.join(dir, "contacts (1).vcf"), GOOGLE_EXPORT.replace("BDAY:--05-12", "BDAY:1985-05-12"));
  const changed: any = await r.scan("contacts", {});
  const jane = changed.candidates.find((c: any) => c.title === "Jane Doe");
  assert.equal(jane.birthday, "1985-05-12");
  assert.equal(jane.changed_since_review, true);
  await r.end(run.run_id, {});
});

test("research: contacts scan explains how to export when nothing is found", async () => {
  const v = await tempVault();
  const r = new Research(v);
  await r.ensureFiles();
  const cfg = await r.sources();
  cfg.contacts.paths = [path.join(os.tmpdir(), "llacer-no-such-dir")];
  await writeFile(path.join(r.dir, "sources.yaml"), YAML.stringify(cfg));
  const scan: any = await r.scan("contacts", {});
  assert.equal(scan.candidates.length, 0);
  assert.match(scan.advice, /vCard/);
});
