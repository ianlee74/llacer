import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { Todos, addInterval, nextDue, normalizeRepeat } from "../src/core/todos.ts";
import { parseDoc, stringifyDoc } from "../src/core/frontmatter.ts";
import { tempVault } from "./helpers.ts";

test("todos: research question is deduped, linked, answered and resolved", async () => {
  const v = await tempVault();
  const todos = new Todos(v);
  const { id: entryId } = await v.createEntry({
    title: "Dinner at a restaurant", occurred: "2025-05-14T19:00:00-05:00", author: "agent", review: "pending",
    events: [{ date: "2025-05", precision: "month", summary: "Booked the Lisbon trip" }],
  });

  const q = { todo_type: "question" as const, title: "Who was at dinner on May 14?", author: "agent" as const, origin: "research", about_entries: [entryId], about_events: [`${entryId}#e1`], options: ["Jane", "Mom"] };
  const first = await todos.add(q);
  assert.equal(first.created, true);
  assert.match(first.path, /^todos\/\d{4}\/\d{2}\/.+_who-was-at-dinner-on-may-14\.md$/);
  const again = await todos.add({ ...q, title: "who was at dinner on May 14" });
  assert.equal(again.created, false, "an identical open question is not duplicated");
  assert.equal(again.id, first.id);

  assert.deepEqual((await todos.about(entryId)).map((t) => t.id), [first.id]);
  assert.deepEqual((await todos.about(`${entryId}#e1`)).map((t) => t.id), [first.id]);
  assert.equal((await todos.counts()).questions, 1);

  // The answer is applied to the data, then the question is closed.
  await v.updateEntryMeta(entryId, { people: ["jane-doe"] });
  const res = await todos.resolve(first.id, { answer: "Jane", resolution: "Added Jane to the entry.", changed: [entryId] });
  assert.equal(res.todo.status, "done");
  assert.ok(res.todo.resolved);
  const file = parseDoc<any>(await readFile(v.p(first.path), "utf8"));
  assert.equal(file.meta.answer, "Jane");
  assert.deepEqual(file.meta.changed, [entryId]);
  assert.match(file.body, /## Resolved .*\n\n\*\*Answer:\*\* Jane/);
  assert.equal((await todos.list()).total, 0, "open by default");
  assert.equal((await todos.list({ status: "all" })).total, 1);

  // Once closed, the same question may be asked again.
  assert.equal((await todos.add(q)).created, true);
});

test("todos: tasks and gaps sort by due date and priority; edits in Obsidian are picked up", async () => {
  const v = await tempVault();
  const todos = new Todos(v);
  const later = await todos.add({ todo_type: "task", title: "Renew passport", due: "2099-01-01" });
  const soon = await todos.add({ todo_type: "task", title: "Call the vet", due: "2026-01-02", priority: 4 });
  const gap = await todos.add({ todo_type: "gap", title: "Fill in summer 2019", gap_from: "2019-06", gap_to: "2019-08", origin: "journal" });
  const urgent = await todos.add({ todo_type: "task", title: "Water plants", priority: 5 });

  assert.deepEqual((await todos.list()).items.map((t) => t.id), [soon.id, later.id, urgent.id, gap.id]);
  assert.deepEqual((await todos.list({ todo_type: "gap" })).items.map((t) => t.gap_to), ["2019-08"]);
  assert.deepEqual((await todos.list({ due_before: "2026-12-31" })).items.map((t) => t.id), [soon.id]);
  assert.equal((await todos.counts()).due, 1);

  await todos.update(later.id, { due: "2026-01-01", append_details: "Old one expires in March." });
  assert.equal((await todos.list({ due_before: "2026-01-01" })).items[0].id, later.id);
  assert.match((await todos.get(later.id)).body, /expires in March/);

  // Marked done by hand in Obsidian.
  const doc = parseDoc<any>(await readFile(v.p(gap.path), "utf8"));
  await writeFile(v.p(gap.path), stringifyDoc({ ...doc.meta, status: "done" }, doc.body));
  assert.equal((await todos.list({ todo_type: "gap" })).total, 0);

  await todos.resolve(urgent.id, { status: "dismissed" });
  assert.equal((await todos.get(urgent.id)).meta.status, "dismissed");
  await todos.update(urgent.id, { status: "open" });
  assert.equal((await todos.get(urgent.id)).meta.resolved, undefined);
  await assert.rejects(todos.add({ todo_type: "chore" as any, title: "x" }), /todo_type/);
});

test("todos: flags are llacer's questions, added to the notes once each; [] clears them and keeps the notes", async () => {
  const v = await tempVault();
  const todos = new Todos(v);
  const t = await todos.add({ todo_type: "task", title: "Call Sam Friday", details: "About the gym." });
  await todos.update(t.id, { flags: [" Which Sam? ", "", "Which Sam?", "This Friday (the 30th) or next?"] });
  let got = await todos.get(t.id);
  assert.deepEqual(got.meta.flags, ["Which Sam?", "This Friday (the 30th) or next?"]);
  assert.equal(got.body, "About the gym.\n\n⚑ Questions from llacer:\n- Which Sam?\n- This Friday (the 30th) or next?");
  assert.deepEqual((await todos.list()).items[0].flags, got.meta.flags, "listed with its flags");

  // Only a new flag is added to the notes.
  await todos.update(t.id, { flags: ["Which Sam?", "Call or text?"] });
  got = await todos.get(t.id);
  assert.deepEqual(got.meta.flags, ["Which Sam?", "Call or text?"]);
  assert.equal(got.body.match(/Which Sam\?/g)?.length, 1);
  assert.match(got.body, /This Friday \(the 30th\) or next\?\n\n⚑ Questions from llacer:\n- Call or text\?$/);

  // Dealt with: the flags go, the notes stay for the user to edit.
  await todos.update(t.id, { flags: [] });
  got = await todos.get(t.id);
  assert.equal(got.meta.flags, undefined);
  assert.match(got.body, /- Call or text\?$/);
  assert.equal(parseDoc<any>(await readFile(v.p(t.path), "utf8")).meta.flags, undefined, "no empty field in the file");
});

test("todos: repeating reminders open their next occurrence when resolved", async () => {
  const v = await tempVault();
  const todos = new Todos(v);
  assert.equal(normalizeRepeat("every 6 months"), "6 months");
  assert.equal(normalizeRepeat("yearly"), "1 year");
  assert.throws(() => normalizeRepeat("fortnightly-ish"), /Invalid repeat/);
  assert.equal(addInterval("2027-01-31", "1 month"), "2027-02-28", "month ends are clamped");
  assert.equal(addInterval("2027-04-05", "6 months"), "2027-10-05");
  assert.equal(nextDue("2020-04-05", "6 months", "2026-10-05"), "2026-10-05", "past occurrences are skipped");
  await assert.rejects(todos.add({ todo_type: "task", title: "No due date", repeat: "1 year" }), /needs a `due` date/);

  const first = await todos.add({ todo_type: "task", title: "Download a Google Photos export", due: "2027-04-05", repeat: "6 months", details: "Save to the backup drive." });
  assert.equal(first.todo.repeat, "6 months");
  const res: any = await todos.resolve(first.id, { resolution: "Downloaded 12 zip parts." });
  assert.equal(res.next.due, "2027-10-05");
  const next = await todos.get(res.next.id);
  assert.equal(next.meta.status, "open");
  assert.equal(next.meta.repeat_of, first.id);
  assert.match(next.body, /backup drive/);
  assert.doesNotMatch(next.body, /Downloaded 12 zip parts/, "resolution history isn't copied forward");
  assert.equal((await todos.get(first.id)).meta.next, next.meta.id);

  // Resolving an already-closed occurrence doesn't open another one; stop_repeating ends the series.
  assert.equal((await todos.resolve(first.id, {}) as any).next, undefined);
  assert.equal((await todos.resolve(next.meta.id, { status: "dismissed", stop_repeating: true }) as any).next, undefined);
  assert.equal((await todos.list()).total, 0);
});

test("todos: research question lists from earlier runs are imported once", async () => {
  const v = await tempVault();
  const dir = v.p(".llacer", "research", "questions");
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "r1.md"), [
    "# Open questions from research run r1", "", "Answer inline.", "", "## People",
    "- [ ] Who is **Priya**? (36 photos) (entries: E1, E2)",
    "- [x] Was the Cedar Street cluster your home?",
    "  - Answer: Yes, 2019-06-01 → Mar 2024.",
    "", "## Coverage gaps", "- [ ] Is there another Takeout export?", "",
  ].join("\n"));

  const todos = new Todos(v);
  const all = (await todos.list({ status: "all" })).items;
  assert.equal(all.length, 3);
  const priya = all.find((t) => t.title.startsWith("Who is **Priya**"))!;
  assert.equal(priya.title, "Who is **Priya**? (36 photos)");
  assert.deepEqual(priya.about_entries, ["E1", "E2"]);
  assert.equal(priya.status, "open");
  assert.equal(priya.author, "agent");
  const home = all.find((t) => t.status === "done")!;
  assert.equal(home.answer, "Yes, 2019-06-01 → Mar 2024.");
  assert.match((await todos.get(priya.id)).body, /imported\/r1\.md` \(People\)/);
  assert.equal(existsSync(path.join(dir, "r1.md")), false, "old list moved aside");
  assert.equal(existsSync(path.join(dir, "imported", "r1.md")), true);

  // Re-running (e.g. the file was restored) doesn't duplicate anything.
  await rename(path.join(dir, "imported", "r1.md"), path.join(dir, "r1.md"));
  assert.equal(await todos.importLegacyQuestions(), 0);
  assert.equal((await new Todos(v).list({ status: "all" })).total, 3);
});

test("todos: follow_ups become linked tasks, and old follow_ups fields are migrated", async () => {
  const v = await tempVault();
  const res = await v.createEntry({ title: "Booked the beach trip", occurred: "2026-10-01", follow_ups: ["Add details after the trip"] });
  assert.equal(res.todos_created?.length, 1);
  assert.equal(v.getEntry(res.id)!.meta.follow_ups, undefined, "not kept twice");
  const [task] = await v.todos.about(res.id);
  assert.equal(task.title, "Add details after the trip");
  assert.equal(task.todo_type, "gap", "\"add details later\" is a gap in the story");
  assert.equal(task.origin, "journal");

  const upd = await v.updateEntryMeta(res.id, { follow_ups: ["Add details after the trip", "Send photos to Cameron"] });
  assert.equal(upd.todos_created?.length, 2);
  assert.equal((await v.todos.about(res.id)).length, 2, "the repeated follow-up is not duplicated");

  // An entry written before the To Do list existed (or edited by hand).
  const old = await v.createEntry({ title: "Meetup planning", occurred: "2026-09-20" });
  const doc = parseDoc<any>(await readFile(v.p(old.path), "utf8"));
  await writeFile(v.p(old.path), stringifyDoc({ ...doc.meta, follow_ups: ["Export the member list", "Set a date with Scott"] }, doc.body));
  // The watcher tells of the change in its own time, which on a Mac is a moment later.
  for (let i = 0; i < 200 && !v.getEntry(old.id)!.meta.follow_ups; i++) { await v.refresh(); await new Promise((r) => setTimeout(r, 25)); }
  const fresh = new Todos(v);
  assert.equal(await fresh.importFollowUps(), 2);
  assert.deepEqual((await fresh.about(old.id)).map((t) => `${t.todo_type}: ${t.title}`).sort(), ["task: Export the member list", "task: Set a date with Scott"]);
  assert.equal(parseDoc<any>(await readFile(v.p(old.path), "utf8")).meta.follow_ups, undefined);
  assert.equal(await fresh.importFollowUps(), 0, "runs once");
});

test("todos: private follow-ups stay encrypted; the to-do is generic", async () => {
  const { generateKeypair } = await import("../src/core/crypto.ts");
  const { recipient } = await generateKeypair();
  const v = await tempVault({ recipient });
  const res = await v.createEntry({ title: "Doctor visit", follow_ups: ["Ask about the biopsy results"] }, { private: true });
  const [t] = await v.todos.about(res.id);
  assert.match(t.title, /^Follow up on private entry from \d{4}-\d{2}-\d{2}$/);
  const onDisk = await readFile(v.p((await v.todos.get(t.id)).path), "utf8");
  assert.doesNotMatch(onDisk, /biopsy/);
});
