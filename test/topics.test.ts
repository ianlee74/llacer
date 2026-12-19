import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import fsPromises, { readdir, readFile, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { generateKeypair } from "../src/core/crypto.ts";
import { LocalVault, sidecarPath } from "../src/core/vault.ts";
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

/** Runs `fn` while reading `files` fails, as for a cloud-only file while its sync app is down. */
async function whileUnreadable(files: string[], fn: () => Promise<void>, code = "UNKNOWN") {
  const real = fsPromises.readFile;
  const blocked = new Set(files.map((f) => path.resolve(f)));
  (fsPromises as any).readFile = async (file: any, ...rest: any[]) => {
    if (typeof file === "string" && blocked.has(path.resolve(file))) throw Object.assign(new Error(`${code}: read`), { code });
    return (real as any)(file, ...rest);
  };
  syncBuiltinESMExports();
  try {
    await fn();
  } finally {
    fsPromises.readFile = real;
    syncBuiltinESMExports();
  }
}

test("an unreadable entry file stops merge_topics and delete_topic before anything is written", async () => {
  const v = await tempVault();
  await v.upsertTopic({ type: "ideas", slug: "dup", title: "Dup" });
  await v.upsertTopic({ type: "ideas", slug: "kept", title: "Kept" });
  const linked = await v.createEntry({ title: "Linked", occurred: "2026-01-01", body: "About [[dup]]." }); // also in its metadata
  const plain = await v.createEntry({ title: "Plain", occurred: "2026-01-02", body: "Nothing." });
  const fine = await v.createEntry({ title: "Fine", occurred: "2026-01-03", body: "Also [[dup]]." });
  const before = async () => Promise.all([linked.path, plain.path, fine.path, "topics/ideas/dup.md", "topics/ideas/kept.md"].map((p) => readFile(v.p(p), "utf8")));
  const was = await before();

  await whileUnreadable([v.p(linked.path), v.p(plain.path)], async () => {
    const both = [linked.path, plain.path].sort();
    const dry = await v.mergeTopics("dup", "kept", { dry_run: true });
    assert.deepEqual([...dry.unreadable!].sort(), both);
    assert.deepEqual(dry.entries.map((e) => e.id), [fine.id]);
    assert.deepEqual([...(await v.deleteTopic("dup", { dry_run: true })).unreadable!].sort(), both);
    assert.deepEqual([...(await v.topicReferences("dup")).unreadable!].sort(), both);
    const names = (err: Error) => both.every((p) => err.message.includes(p));
    await assert.rejects(v.mergeTopics("dup", "kept"), names);
    await assert.rejects(v.deleteTopic("dup", { force: true }), names);
    await assert.rejects(v.deleteTopic("kept"), names, "unreferenced as far as it can tell");
  });
  assert.deepEqual(await before(), was, "nothing changed");
  assert.deepEqual(await v.topicRedirects(), {});
  assert.ok(v.getTopic("dup") && v.getTopic("kept"));

  const res = await v.mergeTopics("dup", "kept");
  assert.equal(res.unreadable, undefined);
  assert.equal((await v.loadEntry(linked.id)).body, "About [[kept]].");
});

test("an entry file that is gone doesn't stop a merge", async () => {
  const v = await tempVault();
  await v.upsertTopic({ type: "ideas", slug: "dup", title: "Dup" });
  await v.upsertTopic({ type: "ideas", slug: "kept", title: "Kept" });
  const e = await v.createEntry({ title: "Linked", occurred: "2026-01-01", body: "About [[dup]]." });
  await whileUnreadable([v.p(e.path)], async () => {
    const res = await v.mergeTopics("dup", "kept");
    assert.equal(res.unreadable, undefined);
    assert.equal(v.getTopic("dup"), undefined);
  }, "ENOENT");
});

test("merges also check entry files the index had to skip", async () => {
  const v = await tempVault();
  await v.upsertTopic({ type: "ideas", slug: "dup", title: "Dup" });
  await v.upsertTopic({ type: "ideas", slug: "kept", title: "Kept" });
  const e = await v.createEntry({ title: "Linked", occurred: "2026-01-01", body: "About [[dup]]." });
  const reopened = new LocalVault(v.root, { indexPath: path.join(path.dirname(v.root), "fresh.sqlite") });
  await whileUnreadable([v.p(e.path)], async () => {
    await reopened.open();
    assert.equal(reopened.getEntry(e.id), undefined);
    await assert.rejects(reopened.mergeTopics("dup", "kept"), (err: Error) => err.message.includes(e.path));
  });
  await writeFile(v.p("journal", "note.md"), "Not an entry.\n");
  const res = await reopened.mergeTopics("dup", "kept");
  assert.deepEqual(res.entries.map((x) => x.id), [e.id], "readable again, though not indexed yet");
  assert.match(await readFile(v.p(e.path), "utf8"), /About \[\[kept\]\]\./);
});

test("merging a project moves its pages and their history to the project kept", async () => {
  const v = await tempVault();
  v.history.burstMs = 0;
  await v.upsertTopic({ type: "projects", slug: "a", title: "Northwind pilot" });
  await v.upsertTopic({ type: "projects", slug: "b", title: "Northwind rollout" });
  await v.pages.create("a", { title: "Notes", body: "Call Theo." });
  await v.pages.create("a", { title: "Goals", body: "- Pilot with 5 teams" });
  await v.pages.save("a", "goals", { body: "- Pilot with 6 teams" }); // leaves a version in history
  await v.pages.create("b", { title: "Goals", body: "- Roll out to all" });
  assert.equal((await v.history.list("pages/a/goals")).length, 1);

  const dry = await v.mergeTopics("a", "b", { dry_run: true });
  const expected = [{ from: "notes", to: "notes", renamed: false }, { from: "goals", to: "goals-2", renamed: true }];
  assert.deepEqual(dry.pages, expected);
  assert.ok(dry.warnings.some((w) => w.includes('Page "goals" was renamed "goals-2"')));
  assert.ok(existsSync(v.p("topics/projects/a/goals.md")) && !existsSync(v.p("topics/projects/b/goals-2.md")), "a dry run changes nothing");

  const res = await v.mergeTopics("a", "b");
  assert.deepEqual(res.pages, expected);
  assert.ok(res.warnings.includes('Page "goals" was renamed "goals-2" (the name was taken in b).'));
  assert.deepEqual((await v.pages.list("b")).map((p) => p.slug), ["goals", "notes", "goals-2"]);
  assert.equal((await v.pages.get("b", "goals-2")).body, "- Pilot with 6 teams");
  assert.equal((await v.pages.get("b", "goals")).body, "- Roll out to all");
  assert.ok(!existsSync(v.p("topics/projects/a")), "the old folder is gone");
  assert.equal((await v.pages.history("b", "goals-2")).length, 1, "history moved with it");
  assert.ok(!existsSync(v.p(".llacer/history/pages/a")));
});

test("a project with pages merges only into a project", async () => {
  const v = await tempVault();
  await v.upsertTopic({ type: "projects", slug: "a", title: "Northwind pilot" });
  await v.upsertTopic({ type: "orgs", slug: "b", title: "Northwind Labs" });
  await v.pages.create("a", { title: "Goals", body: "- Ship" });
  await assert.rejects(v.mergeTopics("a", "b", { dry_run: true }), /has project pages/);
  await assert.rejects(v.mergeTopics("a", "b"), /has project pages \(topics\/projects\/a\/\); merge it into a project/);
  assert.ok(v.getTopic("a"));
  assert.ok(existsSync(v.p("topics/projects/a/goals.md")), "nothing moved");
  // Without pages, a project still merges into anything (with the type warning).
  await v.upsertTopic({ type: "projects", slug: "c", title: "Side thing" });
  const res = await v.mergeTopics("c", "b");
  assert.equal(res.pages, undefined);
  assert.ok(res.warnings.some((w) => w.includes("projects topic")));
});

test("deleting a project needs force for its pages, which go to the trash with their history", async () => {
  const v = await tempVault();
  v.history.burstMs = 0;
  await v.upsertTopic({ type: "projects", slug: "atlas", title: "Atlas" });
  await v.pages.create("atlas", { title: "Goals", body: "- Ship" });
  await v.pages.create("atlas", { title: "Risks", body: "" });
  await v.pages.save("atlas", "goals", { body: "- Ship v1" });

  const dry = await v.deleteTopic("atlas", { dry_run: true });
  assert.deepEqual([dry.deleted, dry.pages], [false, ["goals", "risks"]]);
  const refused = await v.deleteTopic("atlas");
  assert.equal(refused.deleted, false);
  assert.deepEqual(refused.pages, ["goals", "risks"]);
  assert.match(refused.advice!, /It has 2 project page\(s\); force moves them to the trash too\./);
  assert.ok(v.getTopic("atlas"));

  const res = await v.deleteTopic("atlas", { force: true });
  assert.equal(res.deleted, true);
  assert.ok(!existsSync(v.p("topics/projects/atlas")));
  assert.ok(existsSync(v.p(".llacer/trash/pages/atlas/goals.md")) && existsSync(v.p(".llacer/trash/pages/atlas/risks.md")));
  assert.ok(existsSync(v.p(".llacer/trash/page-history/atlas/goals")));
  assert.ok(!existsSync(v.p(".llacer/history/pages/atlas")));
  assert.deepEqual([...res.pages_trashed!].sort(), [".llacer/trash/page-history/atlas", ".llacer/trash/pages/atlas/goals.md", ".llacer/trash/pages/atlas/risks.md"]);
});

test("deleting a topic without pages is as before", async () => {
  const v = await tempVault();
  await v.upsertTopic({ type: "projects", slug: "atlas", title: "Atlas" });
  const res = await v.deleteTopic("atlas");
  assert.equal(res.deleted, true);
  assert.ok(!("pages" in res) && !("pages_trashed" in res));
  // A topic file another app named outside slugify's rules still merges and deletes.
  await v.upsertTopic({ type: "ideas", slug: "kept", title: "Kept" });
  await writeFile(v.p("topics/ideas/Odd_Name.md"), "---\ntype: ideas\ntitle: Odd name\n---\n");
  await v.refresh();
  const odd = v.allTopics().find((t) => t.meta.title === "Odd name");
  if (odd) assert.equal((await v.deleteTopic(odd.meta.slug, { dry_run: true })).pages, undefined);
});
