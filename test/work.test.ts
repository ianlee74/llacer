import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { tempVault } from "./helpers.ts";
import { parseDoc, stringifyDoc } from "../src/core/frontmatter.ts";
import { generateKeypair, protectIdentity, openIdentity } from "../src/core/crypto.ts";
import { ConflictError, openTasks } from "../src/core/work.ts";
import { normalizePriority, type Priority } from "../src/core/todos.ts";
import { aheadOfNow, endBeforeStart, whenText } from "../src/core/time.ts";

async function withProject() {
  const v = await tempVault();
  await v.upsertTopic({ type: "projects", slug: "q4-offsite", title: "Q4 offsite", summary: "Northwind's offsite at Pine Lake lodge." });
  await v.upsertTopic({ type: "people", slug: "priya-raman", title: "Priya Raman" });
  return v;
}

test("entries: edits keep the earlier text in history, once per burst, and refuse stale writes", async () => {
  const v = await withProject();
  const { id } = await v.createEntry({ title: "Offsite planning", occurred: "2026-10-07T09:00:00-05:00", body: "Draft agenda with [[priya-raman]].", project: "q4-offsite" });
  const e0 = v.getEntry(id)!.meta;
  assert.equal(e0.project, "q4-offsite");
  assert.ok(e0.topics.includes("q4-offsite") && e0.topics.includes("priya-raman"));

  const rev0 = v.entryRev(await v.loadEntry(id));
  const r1 = await v.editEntry(id, { body: "Final agenda. Lodge booked.", expected_rev: rev0 });
  assert.ok(r1.edited);
  assert.ok(!r1.topics.includes("priya-raman"), "a topic only the old text linked goes with it");
  assert.ok(r1.topics.includes("q4-offsite"), "the project stays");
  assert.equal((await v.loadEntry(id)).body, "Final agenda. Lodge booked.");

  await v.editEntry(id, { body: "Final agenda. Lodge booked. Bus at 8." }); // same burst: no second version
  const versions = await v.entryHistory(id);
  assert.equal(versions.length, 1);
  assert.match(versions[0].file, new RegExp(`^\\.llacer/history/entries/${id}/`));
  assert.equal((await v.entryVersion(id, versions[0].file)).body.trim(), "Draft agenda with [[priya-raman]].");

  v.history.burstMs = 0;
  await v.editEntry(id, { body: "Bus at 8:30." });
  assert.equal((await v.entryHistory(id)).length, 2, "a new burst keeps another version");

  await assert.rejects(v.editEntry(id, { body: "x", expected_rev: rev0 }), ConflictError);
  await v.editEntry(id, { title: "Offsite plan", expected_rev: (await v.editEntry(id, {})).rev });
  await assert.rejects(v.entryVersion(id, "../../../.llacer/config.json"), /Not a version/);
  await assert.rejects(v.updateEntryMeta(id, { project: "priya-raman" }), /not a project/);
  await v.updateEntryMeta(id, { project: "" });
  const m = v.getEntry(id)!.meta;
  assert.equal(m.project, undefined);
  assert.ok(!m.topics.includes("q4-offsite"), "leaving the project takes it out of the topics");
});

test("entries: a private entry's history is encrypted and needs unlock", async () => {
  const { identity, recipient } = await generateKeypair();
  const v = await tempVault({ recipient });
  await writeFile(v.identityPath, await protectIdentity(identity, "pw"));
  const { id } = await v.createEntry({ title: "Aldo Ferretti's news", body: "Quillfeather secret." }, { private: true });
  v.session.unlock(await openIdentity(new Uint8Array(await readFile(v.identityPath)), "pw"), 5);
  await v.loadPrivate();
  await v.editEntry(id, { body: "Updated secret." });
  const [ver] = await v.entryHistory(id);
  assert.ok(ver.encrypted && ver.file.endsWith(".md.age"));
  assert.doesNotMatch(await readFile(v.p(ver.file), "latin1"), /Quillfeather/, "nothing readable on disk");
  assert.match((await v.entryVersion(id, ver.file)).body, /Quillfeather secret/);
  v.session.lock();
  await assert.rejects(v.entryHistory(id), /unlock/i);
});

test("drafts: autosave, conflicts, append with start and end, and - [ ] items become to-dos", async () => {
  const v = await withProject();
  const d = await v.drafts.create({ template: "meeting", project: "q4-offsite" });
  assert.equal(d.meta.type, "meeting");
  assert.equal(d.meta.view, undefined, "where it's written is the view's choice, not the template's");
  assert.match(d.body, /\*\*Project:\*\* Q4 offsite/);
  assert.ok(existsSync(v.p(".llacer", "drafts", `${d.meta.id}.md`)));

  const saved = await v.drafts.save(d.meta.id, { body: "Talked venues.\n\n- [ ] Book the bus\n- [x] Send invite\n- [ ] Ask Priya about catering", started: "2026-10-07T13:02:00-05:00", expected_rev: d.rev });
  await assert.rejects(v.drafts.save(d.meta.id, { body: "late", expected_rev: d.rev }), ConflictError);
  assert.equal((await v.drafts.list()).length, 1);

  const res = await v.drafts.append(saved.meta.id, { end: "2026-10-07T13:58:00-05:00" });
  const e = await v.loadEntry(res.id);
  assert.equal(e.meta.title, "Meeting");
  assert.match(e.body, /Book the bus/);
  assert.equal(e.meta.occurred, "2026-10-07T13:02:00-05:00");
  assert.equal(e.meta.end, "2026-10-07T13:58:00-05:00");
  assert.equal(e.meta.project, "q4-offsite");
  assert.equal(e.meta.type, "meeting");
  const todos = (await v.todos.list()).items;
  assert.deepEqual(todos.map((t) => t.title).sort(), ["Ask Priya about catering", "Book the bus"]);
  assert.ok(todos.every((t) => t.about_entries?.includes(res.id) && t.about_topics?.includes("q4-offsite")));
  assert.deepEqual(await v.drafts.list(), [], "an appended draft is gone");
  await assert.rejects(v.drafts.append("01ARZ3NDEKTSV4RRFFQ69G5FAV"), /not found/);
  await assert.rejects(v.drafts.get("../config"), /not found/);
  await assert.rejects(v.drafts.create({ project: "priya-raman" }), /not a project/);

  const blank = await v.drafts.create();
  await assert.rejects(v.drafts.append(blank.meta.id), /empty/);
  await v.drafts.discard(blank.meta.id);
  assert.deepEqual(await v.drafts.list(), []);
  assert.deepEqual(openTasks("- [ ] a\n  * [ ] b\n- [x] c\n- [ ]\n"), ["a", "b"]);
});

test("templates: built-ins, your own, changing a built-in, and filling placeholders", async () => {
  const v = await withProject();
  assert.deepEqual((await v.templates.list()).map((t) => t.name), ["1:1", "Decision record", "Meeting", "Standup"]);
  const mine = await v.templates.save({ name: "Retro", type: "retro", project: "q4-offsite", body: "# Retro {{date}}\n{{project}} at {{time}}" });
  assert.equal(mine.slug, "retro");
  assert.ok(existsSync(v.p("templates", "retro.md")));
  await v.templates.save({ slug: "standup", name: "Standup", type: "standup", body: "Mine." });
  const list = await v.templates.list();
  assert.equal(list.find((t) => t.slug === "standup")!.body.trim(), "Mine.");
  assert.equal(list.find((t) => t.slug === "standup")!.builtin, undefined);
  assert.equal(v.templates.fill(mine.body, { project: "q4-offsite", now: "2026-10-07T13:20:00-05:00" }), "# Retro 2026-10-07\nQ4 offsite at 13:20\n");
  assert.deepEqual(await v.templates.remove("standup"), { removed: true, builtin_restored: true });
  assert.equal((await v.templates.get("standup")).builtin, true);
  await assert.rejects(v.templates.remove("meeting"), /built in/);
  await v.templates.remove("retro");
  assert.ok(existsSync(v.p(".llacer", "trash", "templates", "retro.md")));
});

test("project pages: ordered, edited with history, kept out of the topic index", async () => {
  const v = await withProject();
  const goals = await v.pages.create("q4-offsite", { title: "Goals", body: "- Plan with [[priya-raman]]" });
  const diagram = await v.pages.create("q4-offsite", { title: "Diagram", body: "```mermaid\ngraph TD; A-->B\n```" });
  await v.pages.create("q4-offsite", { title: "Goals" });
  assert.deepEqual((await v.pages.list("q4-offsite")).map((p) => p.slug), ["goals", "diagram", "goals-2"]);
  assert.ok(existsSync(v.p("topics", "projects", "q4-offsite", "goals.md")));

  await v.refresh();
  assert.equal(v.allTopics().length, 2, "pages aren't topics");
  assert.deepEqual(v.pages.links(await v.pages.get("q4-offsite", "goals")), ["priya-raman"]);

  await v.pages.save("q4-offsite", "goals", { body: "- Plan\n- Budget", title: "Goals & budget", expected_rev: goals.rev });
  await assert.rejects(v.pages.save("q4-offsite", "goals", { body: "x", expected_rev: goals.rev }), ConflictError);
  const hist = await v.pages.history("q4-offsite", "goals");
  assert.equal(hist.length, 1);
  assert.match(await v.history.read("pages/q4-offsite/goals", hist[0].file), /Plan with \[\[priya-raman\]\]/);

  assert.deepEqual((await v.pages.reorder("q4-offsite", ["diagram"])).map((p) => p.slug), ["diagram", "goals", "goals-2"]);
  await v.pages.remove("q4-offsite", diagram.slug);
  assert.deepEqual((await v.pages.list("q4-offsite")).map((p) => p.title), ["Goals & budget", "Goals"]);
  await assert.rejects(v.pages.list("priya-raman"), /not a project/);
  await assert.rejects(v.pages.get("q4-offsite", "../../people/priya-raman"), /No page/);
});

test("to-dos: P1–P3 priority (the old 1–5 scale reads as P1/none/P3), sorts and the user's own order", async () => {
  const v = await tempVault();
  assert.equal(normalizePriority(5), "P1");
  assert.equal(normalizePriority("3"), undefined);
  assert.equal(normalizePriority(1), "P3");
  assert.equal(normalizePriority("p2"), "P2");
  assert.equal(normalizePriority("none"), undefined);
  assert.throws(() => normalizePriority("urgent"), /priority/);

  const a = await v.todos.add({ todo_type: "task", title: "Book the bus", priority: "P2" });
  const b = await v.todos.add({ todo_type: "task", title: "Send invites", priority: "P1" });
  const c = await v.todos.add({ todo_type: "task", title: "Pick a caterer", due: "2026-10-09" });
  // A to-do written with the old numeric scale.
  const dir = v.p("todos", "2026", "01");
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "old.md"), stringifyDoc({ id: "01J0OLD0000000000000000000", kind: "todo", todo_type: "task", status: "open", title: "Old urgent", created: "2026-01-01T09:00:00Z", updated: "2026-01-01T09:00:00Z", priority: 5 }, ""));

  const titles = async (sort?: any) => (await v.todos.list({ sort })).items.map((t) => t.title);
  assert.deepEqual(await titles(), ["Pick a caterer", "Old urgent", "Send invites", "Book the bus"]);
  assert.deepEqual(await titles("priority"), ["Old urgent", "Send invites", "Book the bus", "Pick a caterer"]);

  await v.todos.reorder([a.id, c.id]);
  assert.deepEqual(await titles("order"), ["Book the bus", "Pick a caterer", "Old urgent", "Send invites"]);
  await v.todos.reorder([b.id]);
  assert.deepEqual(await titles("order"), ["Send invites", "Book the bus", "Pick a caterer", "Old urgent"], "others keep their order after it");

  await v.todos.update(a.id, { priority: "none" });
  assert.equal((await v.todos.get(a.id)).meta.priority, undefined);
  await v.todos.update("01J0OLD0000000000000000000", { title: "Old urgent (renamed)" });
  const saved = parseDoc<any>(await readFile(path.join(dir, "old.md"), "utf8")).meta;
  assert.equal(saved.priority, "P1", "rewritten on the new scale");
  await assert.rejects(v.todos.reorder(["nope"]), /not found/);
  assert.ok((await readdir(v.p("todos"))).length);
});

test("todos: by due day, then priority, then your order; placed in place among themselves", async () => {
  const v = await tempVault();
  const add = (title: string, more: { due?: string; priority?: Priority } = {}) => v.todos.add({ todo_type: "task", title, ...more });
  const late = await add("Late P3, 9am", { due: "2026-10-14T09:00", priority: "P3" });
  const early = await add("Late P1, 5pm", { due: "2026-10-14T17:00", priority: "P1" });
  const a = await add("Undated P2 a", { priority: "P2" });
  const b = await add("Undated P2 b", { priority: "P2" });
  const c = await add("Undated, none");
  const d = await add("Undated P2 c", { priority: "P2" });
  const titles = async (sort: any) => (await v.todos.list({ sort })).items.map((t) => t.title);
  // A time of day doesn't split a due day: priority comes first.
  assert.deepEqual(await titles("due"), ["Late P1, 5pm", "Late P3, 9am", "Undated P2 a", "Undated P2 b", "Undated P2 c", "Undated, none"]);

  // Your own order elsewhere (a project's list): c, early first.
  await v.todos.reorder([c.id, early.id]);
  // Today moves c before a among the undated P2s: they trade places; c and early keep theirs.
  await v.todos.place([d.id, a.id, b.id]);
  assert.deepEqual(await titles("due"), ["Late P1, 5pm", "Late P3, 9am", "Undated P2 c", "Undated P2 a", "Undated P2 b", "Undated, none"]);
  const order = await titles("order");
  assert.deepEqual(order.slice(0, 2), ["Undated, none", "Late P1, 5pm"], "the rest of your order stays put");
  assert.ok(order.indexOf("Undated P2 c") < order.indexOf("Undated P2 a") && order.indexOf("Undated P2 a") < order.indexOf("Undated P2 b"));
  assert.equal((await v.todos.get(late.id)).meta.order !== undefined, true);
  await assert.rejects(v.todos.place(["nope"]), /not found/);

  // "!!!" (P0): first, whatever the due date, in your order among themselves.
  assert.equal(normalizePriority("!!!"), "P0");
  const x = await add("Do today, undated", { priority: "!!!" as any });
  const y = await add("Do today, due next year", { due: "2027-10-01", priority: "P0" });
  assert.deepEqual((await titles("due")).slice(0, 3), ["Do today, due next year", "Do today, undated", "Late P1, 5pm"]);
  assert.deepEqual((await titles("urgency")).slice(0, 2), ["Do today, due next year", "Do today, undated"]);
  await v.todos.place([x.id, y.id]);
  assert.deepEqual((await titles("due")).slice(0, 2), ["Do today, undated", "Do today, due next year"]);
});

test("today by when it happened: an entry's moments land on their own days; one not picked apart stands in", async () => {
  const { dayMoments } = await import("../src/server/work.ts");
  const v = await tempVault();
  // Written the next day, picked apart: last night's moments go on the 14th, lunch on the 15th.
  const { id } = await v.createEntry({
    title: "Brats two nights running", occurred: "2026-10-15T14:24:00-05:00", body: "Last night… Lunch today…",
    moments: [
      { at: "2026-10-15T12:00:00-05:00", approx: true, summary: "Two brats and corn for lunch" },
      { at: "2026-10-14T18:30:00-05:00", summary: "Had brats for dinner" },
      { at: "2026-10-14T20:00:00-05:00", approx: true, summary: "Had Mint Moose Tracks ice cream" },
      { at: "2026-10-14T20:00:00-05:00", approx: true, summary: "Watched S1.E4 of [[y-marshals]] with Cameron" },
      { at: "2026-10-14", time_of_day: "Night", summary: "Went to sleep" },
    ],
  });
  assert.deepEqual(v.getEntry(id)!.meta.moments!.map((m) => m.summary).slice(0, 3), ["Had brats for dinner", "Had Mint Moose Tracks ice cream", "Watched S1.E4 of [[y-marshals]] with Cameron"], "kept in time order, ties as given");
  // Not picked apart: written on the 14th, with an event dated the 13th.
  const old = await v.createEntry({ title: "Errands", occurred: "2026-10-14T09:00:00-05:00", events: [{ date: "2026-10-13", summary: "Car went in for service" }] });

  const d14 = dayMoments(v, "2026-10-14");
  assert.deepEqual(d14.moments.map((m) => m.summary), ["Errands", "Had brats for dinner", "Had Mint Moose Tracks ice cream", "Watched S1.E4 of [[y-marshals]] with Cameron", "Went to sleep"]);
  assert.equal(d14.moments[0].from, "entry");
  assert.equal(d14.moments[1].entry.id, id);
  assert.equal(d14.moments[4].time_of_day, "night");
  assert.deepEqual(d14.unsplit.map((u) => u.id), [old.id]);

  const d15 = dayMoments(v, "2026-10-15");
  assert.deepEqual(d15.moments.map((m) => m.summary), ["Two brats and corn for lunch"], "a picked-apart entry shows only its own day's part");
  assert.deepEqual(d15.unsplit, []);

  const d13 = dayMoments(v, "2026-10-13");
  assert.deepEqual(d13.moments.map((m) => [m.summary, m.from]), [["Car went in for service", "event"]]);
  assert.deepEqual(d13.unsplit.map((u) => u.id), [old.id], "the next day's entry may tell of it");

  await v.updateEntryMeta(old.id, { moments: [] });
  assert.deepEqual(dayMoments(v, "2026-10-14").unsplit, [], "picked apart with nothing to show");
  await assert.rejects(v.updateEntryMeta(old.id, { moments: [{ at: "2026-10", summary: "x" }] }), /a day or a time/);
});

// --- #30: editable start and end times ---------------------------------------------------------

test("entry times: end ≥ start for every caller, history and edited on a real change, end can be cleared", async () => {
  const v = await withProject();
  const { id } = await v.createEntry({ title: "Venue call", occurred: "2026-10-07T09:00:00-05:00", end: "2026-10-07T09:30:00-05:00", body: "Lodge." });
  const path0 = v.getEntry(id)!.path;
  const disk0 = await readFile(v.p(path0), "utf8");

  // 1. An end before the start is refused, and nothing changes.
  await assert.rejects(v.updateEntryMeta(id, { end: "2026-10-07T08:50:00-05:00" }), /The end \(08:50, 7 Oct\) is before the start \(09:00, 7 Oct\)/);
  assert.equal(await readFile(v.p(path0), "utf8"), disk0);
  assert.equal(v.getEntry(id)!.meta.end, "2026-10-07T09:30:00-05:00");
  // 2. A start past the stored end is refused; both moved together is fine.
  await assert.rejects(v.updateEntryMeta(id, { occurred: "2026-10-07T10:00:00-05:00" }), /before the start/);
  assert.equal(v.getEntry(id)!.meta.occurred, "2026-10-07T09:00:00-05:00");
  assert.equal((await v.entryHistory(id)).length, 0, "a refused change keeps no version");

  // 3. Each time change keeps a version (even within a burst) and marks the entry edited.
  await v.updateEntryMeta(id, { occurred: "2026-10-07T10:00:00-05:00", end: "2026-10-07T10:30:00-05:00" });
  let m = v.getEntry(id)!.meta;
  assert.equal(m.occurred, "2026-10-07T10:00:00-05:00");
  assert.equal(m.end, "2026-10-07T10:30:00-05:00");
  assert.ok(m.edited);
  await v.updateEntryMeta(id, { end: "2026-10-07T10:45:00-05:00" });
  const versions = await v.entryHistory(id);
  assert.equal(versions.length, 2, "two time changes within a burst keep two versions");
  const first = await Promise.all(versions.map((x) => v.entryVersion(id, x.file)));
  assert.ok(first.some((x) => x.meta.occurred === "2026-10-07T09:00:00-05:00" && x.meta.end === "2026-10-07T09:30:00-05:00"), "a version keeps the earlier times");
  // The same value again keeps nothing, doesn't mark it edited again and doesn't move the file.
  const pathNow = v.getEntry(id)!.path;
  const edited = v.getEntry(id)!.meta.edited;
  await v.updateEntryMeta(id, { end: "2026-10-07T10:45:00-05:00", occurred: "2026-10-07T10:00:00-05:00" });
  assert.equal((await v.entryHistory(id)).length, 2);
  assert.equal(v.getEntry(id)!.path, pathNow);
  assert.equal(v.getEntry(id)!.meta.edited, edited);
  // Other patches behave as before: no version.
  await v.updateEntryMeta(id, { title: "Venue call (lodge)" });
  assert.equal((await v.entryHistory(id)).length, 2);

  // 5. end "" clears the end.
  await v.updateEntryMeta(id, { end: "" });
  m = v.getEntry(id)!.meta;
  assert.equal(m.end, undefined);
  assert.doesNotMatch(await readFile(v.p(v.getEntry(id)!.path), "utf8"), /^end:/m);
  assert.equal((await v.entryHistory(id)).length, 3);

  // 6. A stale expected_rev is a conflict; without one it goes through.
  const rev = v.entryRev(await v.loadEntry(id));
  await v.updateEntryMeta(id, { end: "2026-10-07T11:00:00-05:00" });
  await assert.rejects(v.updateEntryMeta(id, { end: "2026-10-07T11:15:00-05:00", expected_rev: rev }), ConflictError);
  await v.updateEntryMeta(id, { end: "2026-10-07T11:15:00-05:00", expected_rev: v.entryRev(await v.loadEntry(id)) });
  assert.equal(v.getEntry(id)!.meta.end, "2026-10-07T11:15:00-05:00");
});

test("entry times: minute resolution, offsets, date-only ends", async () => {
  const v = await withProject();
  // Seconds: a quick draft 09:12:40–09:12:55, its end re-entered as 09:12.
  const { id } = await v.createEntry({ title: "Quick note", occurred: "2026-10-07T09:12:40-05:00", end: "2026-10-07T09:12:55-05:00", body: "x" });
  await v.updateEntryMeta(id, { end: "2026-10-07T09:12:00-05:00" });
  assert.equal(v.getEntry(id)!.meta.end, "2026-10-07T09:12:00-05:00");
  // 8. Offsets compare as instants: 09:00-06:00 is 10:00-05:00.
  const b = await v.createEntry({ title: "Across zones", occurred: "2026-10-07T09:30:00-05:00", body: "y" });
  await v.updateEntryMeta(b.id, { end: "2026-10-07T09:00:00-06:00" });
  assert.equal(v.getEntry(b.id)!.meta.end, "2026-10-07T09:00:00-06:00");
  await assert.rejects(v.updateEntryMeta(b.id, { end: "2026-10-07T08:00:00-06:00" }), /before the start/);
  // A date-only end on the start's day is fine; the day before isn't.
  await v.updateEntryMeta(b.id, { end: "2026-10-07" });
  await assert.rejects(v.updateEntryMeta(b.id, { end: "2026-10-06" }), /before the start/);
});

test("entry times: a new start moves the file to its new day; an end-only change keeps the path", async () => {
  const v = await withProject();
  const { id } = await v.createEntry({ title: "Offsite debrief", occurred: "2026-10-07T09:00:00-05:00", end: "2026-10-07T10:00:00-05:00", body: "Went well." });
  const oldPath = v.getEntry(id)!.path;
  assert.match(oldPath, /^journal\/2026\/10\/2026-10-07T090000-0500_/);
  await v.updateEntryMeta(id, { end: "2026-10-07T10:15:00-05:00" });
  assert.equal(v.getEntry(id)!.path, oldPath, "an end-only change keeps the path");

  // 7. Moved to another day.
  await v.updateEntryMeta(id, { occurred: "2026-09-30T16:00:00-05:00", end: "2026-09-30T17:15:00-05:00" });
  const newPath = v.getEntry(id)!.path;
  assert.match(newPath, /^journal\/2026\/09\/2026-09-30T160000-0500_offsite-debrief\.md$/);
  assert.ok(existsSync(v.p(newPath)));
  assert.ok(!existsSync(v.p(oldPath)), "the old file is gone");
  const listed = v.allEntries().filter((e) => e.meta.id === id);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].meta.occurred, "2026-09-30T16:00:00-05:00");
  assert.equal((await v.loadEntry(id)).body.trim(), "Went well.");
  assert.equal((await v.entryHistory(id)).length, 2);
  await v.refresh();
  assert.equal(v.allEntries().filter((e) => e.meta.id === id).length, 1, "still one entry after a rescan");
});

test("entry times: a private entry's time change keeps an encrypted version and moves on the locked day list", async () => {
  const { identity, recipient } = await generateKeypair();
  const v = await tempVault({ recipient });
  await writeFile(v.identityPath, await protectIdentity(identity, "pw"));
  const { id } = await v.createEntry({ title: "Doctor", occurred: "2026-10-07T09:00:00-05:00", body: "Private." }, { private: true });
  v.session.unlock(await openIdentity(new Uint8Array(await readFile(v.identityPath)), "pw"), 5);
  await v.loadPrivate();
  const oldPath = v.getEntry(id)!.path;
  // 4. An encrypted version.
  await v.updateEntryMeta(id, { occurred: "2026-10-05T14:30:00-05:00" });
  const versions = await v.entryHistory(id);
  assert.equal(versions.length, 1);
  assert.ok(versions[0].file.endsWith(".md.age"));
  assert.equal((await v.entryVersion(id, versions[0].file)).meta.occurred, "2026-10-07T09:00:00-05:00");
  // 7. The file moved, and while locked the stub list puts it on its new day.
  const newPath = v.getEntry(id)!.path;
  assert.match(newPath, /^private\/2026\/10\/2026-10-05T143000-0500_/);
  assert.ok(!existsSync(v.p(oldPath)));
  v.session.lock();
  const stubs = await v.listPrivateStubs();
  assert.equal(stubs.length, 1);
  assert.equal(stubs[0].id, id);
  assert.equal(stubs[0].timestamp_key, "2026-10-05T14:30:00");
});

test("drafts: the start can be edited and Append uses it; an end before the start is refused", async () => {
  const v = await withProject();
  const d = await v.drafts.create({ title: "Late standup" });
  // 9. A new start; a date-only one is refused.
  const saved = await v.drafts.save(d.meta.id, { started: "2026-10-07T08:45", expected_rev: d.rev });
  assert.match(saved.meta.started, /^2026-10-07T08:45:00[+-]\d{2}:\d{2}$/);
  await assert.rejects(v.drafts.save(d.meta.id, { started: "2026-10-07" }), /Give the start a time/);
  await assert.rejects(v.drafts.save(d.meta.id, { started: "nonsense" }), /Invalid date/);
  await assert.rejects(v.drafts.save(d.meta.id, { started: "2026-10-07T09:00", expected_rev: d.rev }), ConflictError, "the rev covers the start");
  assert.equal((await v.drafts.get(d.meta.id)).meta.started, saved.meta.started);
  // 10. An end before the start: refused, and the draft stays.
  await assert.rejects(v.drafts.append(d.meta.id, { end: "2026-10-07T08:30" }), /before the start/);
  assert.equal((await v.drafts.list()).length, 1);
  const r = await v.drafts.append(d.meta.id, { end: "2026-10-07T09:10" });
  const m = v.getEntry(r.id)!.meta;
  assert.equal(m.occurred, saved.meta.started);
  assert.match(m.end!, /^2026-10-07T09:10:00/);
  // No end, and a start a little ahead of now: the end is the start.
  const ahead = await v.drafts.create({ title: "Ahead" });
  const soon = new Date(Date.now() + 3 * 60_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  const wall = `${soon.getFullYear()}-${pad(soon.getMonth() + 1)}-${pad(soon.getDate())}T${pad(soon.getHours())}:${pad(soon.getMinutes())}`;
  const s2 = await v.drafts.save(ahead.meta.id, { started: wall });
  const r2 = await v.drafts.append(ahead.meta.id);
  assert.equal(v.getEntry(r2.id)!.meta.end, s2.meta.started);
});

test("time helpers: endBeforeStart, aheadOfNow, whenText", () => {
  assert.equal(endBeforeStart("2026-10-07T09:30:00-05:00", "2026-10-07T09:00:00-06:00"), false);
  assert.equal(endBeforeStart("2026-10-07T09:30:00-05:00", "2026-10-07T09:29:00-05:00"), true);
  assert.equal(endBeforeStart("2026-10-07T09:12:40-05:00", "2026-10-07T09:12:00-05:00"), false);
  assert.equal(endBeforeStart("2026-10-07", "2026-10-07T00:00:00-05:00"), false);
  assert.equal(endBeforeStart("2026-10-07T09:00:00-05:00", "2026-10-07"), false);
  assert.equal(endBeforeStart("2026-10-07T09:00:00-05:00", "2026-10-06"), true);
  const now = Date.parse("2026-10-07T09:00:00-05:00");
  assert.equal(aheadOfNow("2026-10-07T09:04:00-05:00", 5 * 60_000, now), false);
  assert.equal(aheadOfNow("2026-10-07T10:00:00-05:00", 5 * 60_000, now), true);
  assert.equal(aheadOfNow("2020-01-01"), false);
  assert.equal(aheadOfNow("2999-01-01"), true);
  assert.equal(whenText("2026-10-07T09:12:00-05:00"), "09:12, 7 Oct");
  assert.equal(whenText("2026-12-19"), "19 Dec");
  assert.equal(whenText("2026-12"), "Dec 2026");
});
