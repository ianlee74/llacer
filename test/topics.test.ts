import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { generateKeypair } from "../src/core/crypto.ts";
import { sidecarPath } from "../src/core/vault.ts";
import { tempVault } from "./helpers.ts";

test("merge_topics folds a duplicate into the topic to keep and re-points everything", async () => {
  const v = await tempVault();
  await v.upsertTopic({ type: "people", slug: "jane-doe", title: "Jane Doe", summary: "Engineer at Acme.", fields: { emails: [{ value: "jane@example.com" }], birthday: "1980-05-12" } });
  await v.upsertTopic({ type: "people", slug: "janie", title: "Janie", aliases: ["JD"], summary: "Plays bass.", fields: { emails: [{ value: "janie@example.com" }, { value: "jane@example.com" }], birthday: "1980-05-21", phones: [{ value: "+1 555 555 0100" }] } });
  await v.upsertTopic({ type: "people", slug: "john-doe", title: "John Doe", fields: { relations: [{ kind: "spouse", with: "janie" }] } });
  await v.upsertPlace({ slug: "elm-st", title: "12 Elm St", people: ["janie"] });
  await v.upsertTag("book-club", { name: "Book Club", topic: "janie" });
  const e = await v.createEntry({
    title: "Dinner", occurred: "2026-09-01", people: ["janie"], body: "Had dinner with [[janie|Janie]] and [[john-doe]].",
    events: [{ date: "2010-06-19", summary: "They married", people: ["janie", "john-doe"], source: { said_by: "janie" } }],
  });
  const other = await v.createEntry({ title: "Unrelated", occurred: "2026-09-02", body: "Nothing here." });
  const todo = await v.todos.add({ todo_type: "question", title: "Where did Janie grow up?", about_topics: ["janie"] });

  const dry = await v.mergeTopics("janie", "jane-doe", { dry_run: true });
  assert.equal(dry.dry_run, true);
  assert.deepEqual(dry.entries.map((x) => x.id), [e.id]);
  assert.deepEqual(dry.topics.sort(), ["elm-st", "john-doe"]);
  assert.deepEqual(dry.todos.map((x) => x.id), [todo.id]);
  assert.deepEqual(dry.tags, ["book-club"]);
  assert.ok(v.getTopic("janie"), "dry run changes nothing");

  const res = await v.mergeTopics("janie", "jane-doe");
  assert.deepEqual(res.conflicts, [{ field: "birthday", kept: "1980-05-12", dropped: "1980-05-21" }]);
  assert.ok(res.trashed!.startsWith(".llacer/trash/topics/"));
  assert.equal(v.getTopic("janie"), undefined);
  assert.ok(!existsSync(v.p("topics/people/janie.md")));

  const jane = v.getTopic("jane-doe")!;
  assert.deepEqual(jane.meta.aliases, ["Janie", "janie", "JD"]);
  assert.deepEqual(jane.meta.emails, [{ value: "jane@example.com" }, { value: "janie@example.com" }]);
  assert.deepEqual(jane.meta.phones, [{ value: "+1 555 555 0100" }]);
  assert.match(jane.body, /Engineer at Acme\.\n\n## From Janie\n\nPlays bass\./);

  const entry = await v.loadEntry(e.id);
  assert.deepEqual(entry.meta.people, ["jane-doe"]);
  assert.ok(entry.meta.topics.includes("jane-doe") && !entry.meta.topics.includes("janie"));
  assert.deepEqual(entry.meta.events![0].people, ["jane-doe", "john-doe"]);
  assert.equal(entry.meta.events![0].source!.said_by, "jane-doe");
  assert.equal(entry.body, "Had dinner with [[jane-doe|Janie]] and [[john-doe]].");
  assert.equal((await v.loadEntry(other.id)).meta.updated, (await v.loadEntry(other.id)).meta.created, "unrelated entries untouched");

  assert.deepEqual(v.getTopic("john-doe")!.meta.relations, [{ kind: "spouse", with: "jane-doe" }]);
  assert.deepEqual(v.getTopic("elm-st")!.meta.people, ["jane-doe"]);
  assert.equal(v.tags.tags["book-club"].topic, "jane-doe");
  assert.deepEqual((await v.todos.get(todo.id)).meta.about_topics, ["jane-doe"]);
  assert.equal(v.readTopic("jane-doe").timeline_total >= 2, true);
  assert.equal(v.findTopic("Janie").matches[0].slug, "jane-doe");
  assert.deepEqual(await v.topicRedirects(), { janie: "jane-doe" });
});

test("merging a topic that was merged into drops self-relations and follows the chain", async () => {
  const v = await tempVault();
  await v.upsertTopic({ type: "orgs", slug: "acme", title: "Acme", fields: { relations: [{ kind: "parent-of", with: "acme-corp" }] } });
  await v.upsertTopic({ type: "orgs", slug: "acme-corp", title: "Acme Corp" });
  await v.upsertTopic({ type: "orgs", slug: "acme-inc", title: "Acme Inc" });
  await v.mergeTopics("acme-inc", "acme-corp");
  await v.mergeTopics("acme-corp", "acme");
  assert.equal(v.getTopic("acme")!.meta.relations.length, 0);
  assert.deepEqual(await v.topicRedirects(), { "acme-corp": "acme", "acme-inc": "acme" });
  await assert.rejects(v.mergeTopics("acme", "acme"), /same topic/);
  await assert.rejects(v.mergeTopics("nope", "acme"), /not found/);
  // Reusing a merged-away slug for a new topic stops the redirect.
  await v.upsertTopic({ type: "orgs", slug: "acme-inc", title: "Acme Inc (the other one)" });
  assert.deepEqual(await v.topicRedirects(), { "acme-corp": "acme" });
});

test("delete_topic refuses while referenced unless forced", async () => {
  const v = await tempVault();
  await v.upsertTopic({ type: "ideas", slug: "stray", title: "Stray" });
  await v.upsertTopic({ type: "ideas", slug: "used", title: "Used" });
  await v.createEntry({ title: "Thinking", occurred: "2026-01-01", body: "About [[used]]." });

  const gone = await v.deleteTopic("stray");
  assert.equal(gone.deleted, true);
  assert.equal(v.getTopic("stray"), undefined);
  assert.ok(existsSync(v.p(gone.trashed!)));

  const kept = await v.deleteTopic("used");
  assert.equal(kept.deleted, false);
  assert.equal(kept.entries.length, 1);
  assert.match(kept.advice!, /merge_topics/);
  assert.ok(v.getTopic("used"));
  assert.equal((await v.deleteTopic("used", { dry_run: true })).deleted, false);

  assert.equal((await v.deleteTopic("used", { force: true })).deleted, true);
  assert.equal(v.getTopic("used"), undefined);
  await assert.rejects(v.deleteTopic("used"), /not found/);
});

test("merging while locked re-points private entries and combines private data at the next unlock", async () => {
  const { identity, recipient } = await generateKeypair();
  const v = await tempVault({ recipient });
  const unlock = async () => { v.session.unlock(identity, 5); await v.loadPrivate(); };
  await unlock();
  await v.upsertTopic({ type: "people", slug: "bob-smith", title: "Bob Smith", private: { notes: "Allergic to cats.", ids: [{ kind: "passport", value: "X111" }] } });
  await v.upsertTopic({ type: "people", slug: "bobby", title: "Bobby", private: { notes: "Gate code 9999.", ids: [{ kind: "license", value: "L222" }] } });
  const secret = await v.createEntry({ title: "Private chat", occurred: "2026-03-01", people: ["bobby"], body: "Talked with [[bobby]]." }, { private: true });
  v.session.lock();

  const res = await v.mergeTopics("bobby", "bob-smith");
  assert.equal(res.private, "pending");
  assert.ok(res.private_unchecked);
  assert.ok(!existsSync(v.p(sidecarPath("topics/people/bobby.md"))));
  // Queued while locked, before anyone unlocks.
  await v.upsertTopic({ type: "people", slug: "bob-smith", title: "Bob Smith", private: { notes: "Likes jazz." } });

  await unlock();
  const p = v.getContactPrivate("bob-smith")!;
  assert.deepEqual(p.ids.map((x) => x.value).sort(), ["L222", "X111"]);
  assert.match(p.notes, /Allergic to cats\.[\s\S]*Gate code 9999\.[\s\S]*Likes jazz\./);
  assert.deepEqual(await readdir(v.p(".llacer/pending-merge")), [], "merged sidecar applied and removed");
  assert.deepEqual(await readdir(v.p(".llacer/pending-private")), [], "queued change applied");
  const entry = await v.loadEntry(secret.id);
  assert.deepEqual(entry.meta.people, ["bob-smith"]);
  assert.equal(entry.body, "Talked with [[bob-smith]].");

  // Unlocked, a merge combines the sidecars right away.
  await v.upsertTopic({ type: "people", slug: "rob", title: "Rob", private: { ids: [{ kind: "ktn", value: "K333" }] } });
  assert.equal((await v.mergeTopics("rob", "bob-smith")).private, "merged");
  assert.ok(v.getContactPrivate("bob-smith")!.ids.some((x) => x.value === "K333"));
  // Any topic can hold private data, so a merge into a non-contact keeps it.
  await v.upsertTopic({ type: "people", slug: "carol", title: "Carol", private: { notes: "secret" } });
  await v.upsertTopic({ type: "ideas", slug: "carol-idea", title: "Carol idea" });
  assert.equal((await v.mergeTopics("carol", "carol-idea")).private, "merged");
  assert.match((v.readTopic("carol-idea") as any).private.notes, /secret/);
});
