import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { generateKeypair } from "../src/core/crypto.ts";
import { normalizeParts, parseParts, plainParts } from "../src/shared/private-parts.ts";
import { tempVault } from "./helpers.ts";

test("private parts markup: parts, suggestions and placeholders", () => {
  const md = `Saw <private suggested="health">Dr. Okafor about my knee</private> then lunch.\n\n<private id="p2"/>\n\n<private>\nTwo\n\nparagraphs\n</private>`;
  const parts = parseParts(md);
  assert.equal(parts.length, 3);
  assert.equal(parts[0].suggested, "health");
  assert.equal(parts[0].text, "Dr. Okafor about my knee");
  assert.deepEqual([parts[1].id, parts[1].text], ["p2", undefined]);
  assert.equal(plainParts(md).split("\n")[0], "Saw Dr. Okafor about my knee then lunch.");
  assert.match(plainParts(md), /\[private\]/);
  assert.match(normalizeParts(md), /\n\n<private>\n\nTwo\n\nparagraphs\n\n<\/private>\n\n/);
});

async function unlocked() {
  const { identity, recipient } = await generateKeypair();
  const v = await tempVault({ recipient });
  return { v, unlock: async () => { v.session.unlock(identity, 15); await v.loadPrivate(); } };
}

test("inline private parts: encrypted on disk, shown only while unlocked, searchable only then", async () => {
  const { v, unlock } = await unlocked();
  const body = "Lunch with [[priya]].\n\n<private>\nThe biopsy came back [[dr-okafor]] benign.\n</private>\n\nThen <private>a long nap</private> at home.";
  const { id, path: rel } = await v.createEntry({ title: "Thursday", body });
  const raw = await readFile(v.p(rel), "utf8");
  assert.ok(!raw.includes("biopsy") && !raw.includes("long nap"), "no private text on disk");
  assert.match(raw, /<private id="p1"\/>/);
  assert.match(raw, /Then <private id="p2"\/> at home\./);
  const entry = await v.loadEntry(id);
  assert.ok(!entry.meta.topics.includes("dr-okafor"), "links inside a private part stay private");
  assert.ok(entry.meta.topics.includes("priya"));

  // Locked: placeholders, and they're counted.
  const locked = await v.revealBody(entry);
  assert.equal(locked.hidden, 2);
  assert.equal(v.search("biopsy").length, 0);
  assert.equal(v.search("private").length, 0, "placeholders aren't searchable words");
  assert.equal(v.listEntries()[0].private_parts, 2, "list results carry a count, not ciphertext");

  await unlock();
  const shown = await v.revealBody(entry);
  assert.equal(shown.hidden, 0);
  assert.match(shown.body, /<private id="p1">\n\nThe biopsy came back \[\[dr-okafor\]\] benign\.\n\n<\/private>/);
  assert.match(shown.body, /Then <private id="p2">a long nap<\/private> at home\./);
  const hits = v.search("biopsy");
  assert.deepEqual(hits.map((h) => [h.id, h.kind]), [[id, "journal"]]);
  assert.equal(v.search("lunch biopsy").length, 0, "words split across public text and parts don't combine (each is indexed apart)");

  v.session.lock();
  assert.equal(v.search("biopsy").length, 0, "dropped on lock");
});

test("inline private parts: editing keeps, changes, adds and removes parts; appending works while locked", async () => {
  const { v, unlock } = await unlocked();
  const { id, path: rel } = await v.createEntry({ title: "Day", body: "Walk. <private>secret one</private> Tea. <private>secret two</private>" });
  const before = parseCts(await readFile(v.p(rel), "utf8"));

  // Locked: the text with its placeholders is edited; the parts survive untouched.
  const locked = (await v.revealBody(await v.loadEntry(id))).body;
  await v.editEntry(id, { body: locked.replace("Walk.", "Long walk.") });
  let raw = await readFile(v.p(rel), "utf8");
  assert.match(raw, /Long walk\. <private id="p1"\/> Tea\. <private id="p2"\/>/);
  assert.deepEqual(parseCts(raw), before, "ciphertext kept");

  // Appending while locked can add a new private part.
  await v.appendToEntry(id, "Later: <private>secret three</private>.");
  raw = await readFile(v.p(rel), "utf8");
  assert.ok(!raw.includes("secret three"));
  assert.match(raw, /Later: <private id="p3"\/>\./);

  await unlock();
  const shown = (await v.revealBody(await v.loadEntry(id))).body;
  assert.match(shown, /<private id="p3">secret three<\/private>/);
  // Saving what was shown, unchanged, is not an edit.
  const versions = (await v.entryHistory(id)).length;
  await v.editEntry(id, { body: shown });
  assert.equal((await v.entryHistory(id)).length, versions);

  // Make part 1 public, change part 2, drop part 3.
  const edited = shown
    .replace(/<private id="p1">secret one<\/private>/, "not so secret")
    .replace("secret two", "secret two, revised")
    .replace(/Later: <private id="p3">secret three<\/private>\./, "");
  await v.editEntry(id, { body: edited });
  raw = await readFile(v.p(rel), "utf8");
  assert.match(raw, /not so secret/);
  const cts = parseCts(raw);
  assert.deepEqual(Object.keys(cts), ["p2"]);
  assert.notEqual(cts.p2, before.p2, "changed text, new ciphertext");
  assert.match((await v.revealBody(await v.loadEntry(id))).body, /<private id="p2">secret two, revised<\/private>/);
  // History keeps the stored form: placeholders, never the private text.
  const history = await v.entryHistory(id);
  for (const h of history) assert.ok(!(await v.entryVersion(id, h.file)).body.includes("secret"));
});

test("inline private parts: a private entry is encrypted whole, so its marks are just text", async () => {
  const { v, unlock } = await unlocked();
  const { id } = await v.createEntry({ title: "Mine", body: "All of it. <private>Even this.</private>" }, { private: true });
  await unlock();
  assert.equal((await v.loadEntry(id)).body, "All of it. Even this.");
});

test("merging topics re-points [[links]] inside private parts: right away while unlocked, at the next unlock otherwise", async () => {
  const { v, unlock } = await unlocked();
  for (const slug of ["dr-okafor", "doc-okafor", "jo", "joanna"]) await v.upsertTopic({ type: "people", slug, title: slug });
  const { id, path: rel } = await v.createEntry({ title: "Checkup", body: "Errands with [[jo]]. <private>Saw [[doc-okafor]] about the knee.</private> <private>Called [[jo]] after.</private>" });
  const shown = async () => (await v.revealBody(await v.loadEntry(id))).body;

  // Unlocked: references inside parts are found, and re-pointed by the merge.
  await unlock();
  assert.deepEqual((await v.topicReferences("doc-okafor")).entries.map((e) => e.id), [id]);
  await v.mergeTopics("doc-okafor", "dr-okafor");
  assert.match(await shown(), /<private id="p1">Saw \[\[dr-okafor\]\] about the knee\.<\/private>/);
  let raw = await readFile(v.p(rel), "utf8");
  assert.ok(!raw.includes("okafor"), "the re-pointed part is encrypted again");
  assert.ok(!(await v.loadEntry(id)).meta.topics.includes("dr-okafor"), "a link inside a private part stays out of public topics");

  // Locked: the public text is re-pointed now, the parts at the next unlock.
  v.session.lock();
  const refs = await v.topicReferences("jo");
  assert.ok(refs.private_unchecked, "says private parts weren't checked");
  await v.mergeTopics("jo", "joanna");
  raw = await readFile(v.p(rel), "utf8");
  assert.match(raw, /Errands with \[\[joanna\]\]\./);
  await unlock();
  assert.match(await shown(), /<private id="p2">Called \[\[joanna\]\] after\.<\/private>/);
  assert.match(await shown(), /Saw \[\[dr-okafor\]\]/, "the other part is untouched");
});

test("inline private parts need the private tier", async () => {
  const v = await tempVault();
  await assert.rejects(v.createEntry({ title: "x", body: "a <private>b</private>" }), /Private tier is not set up/);
});

function parseCts(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of raw.matchAll(/^\s+(p\d+):\s*(\S+)/gm)) out[m[1]] = m[2];
  return out;
}
