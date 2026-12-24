import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { tempVault } from "./helpers.ts";
import { generateKeypair, protectIdentity } from "../src/core/crypto.ts";
import { addDays, localIso } from "../src/core/time.ts";
import { UnlockPrompt } from "../src/core/unlock.ts";
import { McpContext } from "../src/mcp/tools.ts";
import { LlacerServer } from "../src/server/server.ts";
import { Calendar } from "../src/server/calendar.ts";

const PASSPHRASE = "correct horse battery";

async function setup(opts: { calendar?: Calendar } = {}) {
  process.env.LLACER_DATA = await mkdtemp(path.join(os.tmpdir(), "llacer-data-"));
  const { identity, recipient } = await generateKeypair();
  const v = await tempVault({ recipient });
  await writeFile(v.identityPath, await protectIdentity(identity, PASSPHRASE));
  await v.upsertTopic({ type: "projects", slug: "q4-offsite", title: "Q4 offsite", summary: "Northwind's offsite.", fields: { status: "active" } });
  await v.upsertTopic({ type: "projects", slug: "atlas", title: "Atlas", fields: { status: "paused" } });
  await v.upsertTopic({ type: "people", slug: "priya-raman", title: "Priya Raman" });
  await v.upsertTopic({ type: "places", slug: "pine-lake-lodge", title: "Pine Lake lodge" });
  const context = new McpContext(v, { opened: true, unlock: new UnlockPrompt(v, { open: () => {} }) });
  const server = new LlacerServer(v, { context, webRoot: path.join(process.env.LLACER_DATA, "no-web"), log: () => {}, calendar: opts.calendar });
  await server.start(0);
  const cookie = (await fetch(server.launchUrl, { redirect: "manual" })).headers.get("set-cookie")!.split(";")[0];
  const api = async (p: string, method = "GET", body?: unknown, csrf = true) => {
    const res = await fetch(`${server.origin}/api/work${p}`, {
      method, headers: { cookie, "Content-Type": "application/json", ...(csrf ? { "x-llacer": "1" } : {}) }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, data: await res.json() as any };
  };
  const unlock = async () => {
    const res = await fetch(`${server.origin}/api/unlock`, { method: "POST", headers: { cookie, "x-llacer": "1", "Content-Type": "application/json" }, body: JSON.stringify({ passphrase: PASSPHRASE }) });
    assert.equal(res.status, 200);
  };
  return { v, server, api, unlock, close: async () => { await server.stop(); v.close(); } };
}

const today = localIso().slice(0, 10);

test("Work API: today's log, drafts appended with start and end, edits with conflicts and history", async () => {
  const { v, api, close } = await setup();
  try {
    v.history.burstMs = 0;
    const standup = await v.createEntry({ title: "Standup", occurred: `${today}T09:00:00`, body: "Yesterday: venues.", type: "standup", project: "q4-offsite" });
    await v.createEntry({ title: "Last week", occurred: "2026-01-02T10:00:00", body: "Old." });

    let day = (await api("/today")).data;
    assert.equal(day.date, today);
    assert.deepEqual(day.entries.map((e: any) => e.title), ["Standup"]);
    assert.equal(day.entries[0].body, "Yesterday: venues.");
    assert.ok(day.entries[0].rev);

    // A draft from a template, autosaved, then appended.
    const draft = (await api("/drafts", "POST", { template: "meeting", project: "q4-offsite", view: "inline" })).data;
    assert.equal(draft.view, "inline", "Today writes it at the end of the journal");
    const saved = (await api(`/drafts/${draft.id}`, "PUT", { body: "Venue call.\n- [ ] Book the bus", title: "Venue call", expected_rev: draft.rev })).data;
    assert.equal((await api(`/drafts/${draft.id}`, "PUT", { body: "stale", expected_rev: draft.rev })).status, 409);
    assert.equal((await api("/today")).data.drafts.length, 1);
    // Reviewed with llacer (Today): the draft remembers its conversation, until it's cleared.
    const reviewing = (await api(`/drafts/${draft.id}`, "PUT", { conversation: "3f2a9c1e-review" })).data;
    assert.equal(reviewing.conversation, "3f2a9c1e-review");
    assert.equal((await api("/today")).data.drafts[0].conversation, "3f2a9c1e-review");
    assert.equal((await api(`/drafts/${draft.id}`, "PUT", { conversation: "../etc" })).status, 400, "only conversation ids");
    assert.equal((await api(`/drafts/${draft.id}`, "PUT", { conversation: "" })).data.conversation, undefined, "back to editing");
    const appended = (await api(`/drafts/${saved.id}/append`, "POST", {})).data;
    assert.equal(appended.entry.title, "Venue call");
    assert.equal(appended.entry.occurred, draft.started);
    assert.ok(appended.entry.end);
    assert.equal(appended.todos_created.length, 1);
    day = (await api("/today")).data;
    assert.deepEqual(day.entries.map((e: any) => e.title).sort(), ["Standup", "Venue call"]);
    assert.deepEqual(day.drafts, []);
    assert.ok(day.todos.some((t: any) => t.title === "Book the bus" && t.project === "q4-offsite"), "added today: on today's panel");

    // Editing in place.
    const e = day.entries.find((x: any) => x.id === standup.id);
    const edited = (await api(`/entries/${e.id}`, "PATCH", { body: "Yesterday: venues. Today: the bus.", expected_rev: e.rev })).data;
    assert.ok(edited.edited);
    assert.equal(edited.body, "Yesterday: venues. Today: the bus.");
    const stale = await api(`/entries/${e.id}`, "PATCH", { body: "x", expected_rev: e.rev });
    assert.equal(stale.status, 409);
    assert.equal(stale.data.rev, edited.rev, "the conflict says which version is current");
    const moved = (await api(`/entries/${e.id}`, "PATCH", { project: "atlas", type: "meeting", expected_rev: edited.rev })).data;
    assert.deepEqual([moved.project, moved.type], ["atlas", "meeting"]);
    const versions = (await api(`/entries/${e.id}/history`)).data.versions;
    assert.equal(versions.length, 1);
    assert.equal((await api(`/entries/${e.id}/history?file=${encodeURIComponent(versions[0].file)}`)).data.body.trim(), "Yesterday: venues.");
    assert.equal((await api(`/entries/${e.id}`, "PATCH", { project: "priya-raman" })).status, 400);
    assert.equal((await api("/entries/nope")).status, 404);

    // Deleted: to the trash, and off the day.
    assert.equal((await api(`/entries/${e.id}`, "DELETE", undefined, false)).status, 403, "deleting needs the CSRF header");
    const gone = (await api(`/entries/${e.id}`, "DELETE")).data;
    assert.match(gone.trashed, /^\.llacer\/trash\//);
    assert.ok(!(await api("/today?scope=all")).data.entries.some((x: any) => x.id === e.id));
    assert.equal((await api(`/entries/${e.id}`)).status, 404);
    assert.equal((await api(`/entries/${e.id}`, "DELETE")).status, 404);

    // The CSRF header is required for every change.
    assert.equal((await api(`/entries/${e.id}`, "PATCH", { body: "x" }, false)).status, 403);
    assert.equal((await api("/drafts", "POST", {}, false)).status, 403);
  } finally {
    await close();
  }
});

test("Work API: projects, hubs, history, pages, templates and to-dos", async () => {
  const { v, api, close } = await setup();
  try {
    await v.createEntry({ title: "Kickoff", occurred: "2026-09-01T10:00:00", body: "With [[priya-raman]] at [[pine-lake-lodge]].", project: "q4-offsite", people: ["priya-raman"], type: "meeting" });
    await v.createEntry({ title: "Pick the lodge", occurred: "2026-09-10T10:00:00", body: "Lodge it is.", project: "q4-offsite", type: "decision" });
    const list = (await api("/projects")).data.items;
    assert.deepEqual(list.map((p: any) => p.slug), ["q4-offsite", "atlas"], "active first");
    assert.equal(list[0].entries, 2);

    const hub = (await api("/projects/q4-offsite")).data;
    assert.equal(hub.title, "Q4 offsite");
    assert.match(hub.started, /^2026-09-01T10:00:00/);
    assert.equal(hub.weeks.length, 26);
    assert.deepEqual(hub.decisions.map((e: any) => e.title), ["Pick the lodge"]);
    assert.deepEqual(hub.people, [{ slug: "priya-raman", title: "Priya Raman", count: 1 }]);
    assert.deepEqual(hub.related.map((r: any) => r.slug), ["pine-lake-lodge"]);
    assert.equal((await api("/projects/priya-raman")).status, 400);
    assert.equal((await api("/projects/nope")).status, 404);

    const hist = (await api("/projects/q4-offsite/entries?q=lodge&type=decision")).data;
    assert.deepEqual([hist.total, hist.items[0].title, hist.items[0].excerpt], [1, "Pick the lodge", "Lodge it is."]);
    assert.deepEqual(hist.types, ["decision", "meeting"]);

    const goals = (await api("/projects/q4-offsite/pages", "POST", { title: "Goals", body: "- 40 people" })).data;
    const diagram = (await api("/projects/q4-offsite/pages", "POST", { title: "Diagram", body: "```mermaid\ngraph TD; A-->B\n```" })).data;
    const changed = (await api(`/projects/q4-offsite/pages/${goals.slug}`, "PUT", { body: "- 45 people", expected_rev: goals.rev })).data;
    assert.equal((await api(`/projects/q4-offsite/pages/${goals.slug}`, "PUT", { body: "x", expected_rev: goals.rev })).status, 409);
    assert.equal(changed.body, "- 45 people");
    assert.equal((await api(`/projects/q4-offsite/pages/${goals.slug}/history`)).data.versions.length, 1);
    assert.deepEqual((await api("/projects/q4-offsite/pages/order", "POST", { slugs: [diagram.slug] })).data.pages.map((p: any) => p.slug), ["diagram", "goals"]);
    await api(`/projects/q4-offsite/pages/${diagram.slug}`, "DELETE");
    assert.deepEqual((await api("/projects/q4-offsite")).data.pages.map((p: any) => p.title), ["Goals"]);

    const t = (await api("/templates", "POST", { name: "Retro", type: "retro", body: "## Went well\n" })).data;
    assert.equal(t.slug, "retro");
    assert.ok((await api("/templates")).data.items.some((x: any) => x.slug === "retro"));
    assert.equal((await api("/templates/meeting", "DELETE")).status, 400, "built-ins can't be deleted");

    const a = (await api("/todos", "POST", { title: "Book the bus", project: "q4-offsite", priority: "P2" })).data;
    const b = (await api("/todos", "POST", { title: "Send invites", project: "q4-offsite" })).data;
    await api("/todos", "POST", { title: "Atlas retro", project: "atlas", due: `${today}T15:00` });
    assert.equal((await api(`/todos/${a.id}`, "PATCH", { priority: "P1" })).data.priority, "P1");
    await api("/todos/order", "POST", { ids: [b.id, a.id] });
    assert.deepEqual((await api("/todos?project=q4-offsite")).data.items.map((x: any) => x.title), ["Send invites", "Book the bus"]);
    assert.deepEqual((await api("/todos?project=q4-offsite&sort=priority")).data.items.map((x: any) => x.title), ["Book the bus", "Send invites"]);
    const day = (await api("/today")).data;
    assert.deepEqual(day.reminders.map((r: any) => [r.title, r.time]), [["Atlas retro", "15:00"]]);
    await api(`/todos/${b.id}`, "PATCH", { status: "done" });
    assert.deepEqual((await api("/todos?project=q4-offsite")).data.items.map((x: any) => x.title), ["Book the bus"]);
    assert.equal((await api("/todos?sort=nope")).status, 400);
  } finally {
    await close();
  }
});

test("Work API: History by week, the hub's goal and top to-dos, page order", async () => {
  const { v, api, close } = await setup();
  try {
    // Two weeks: Monday 2026-11-30 and Monday 2026-12-07.
    await v.createEntry({ title: "Venue shortlist", occurred: "2026-12-01T10:00:00", body: "Three lodges.", project: "q4-offsite", type: "note" });
    await v.createEntry({ title: "Picked the lodge", occurred: "2026-12-08T09:00:00", body: "Pine Lake.", project: "q4-offsite", type: "decision" });
    await v.createEntry({ title: "Budget call", occurred: "2026-12-10T15:00:00", body: "Within budget.", project: "q4-offsite", type: "note" });

    const wk = (await api("/projects/q4-offsite/entries?week=2026-12-07")).data;
    assert.deepEqual(wk.items.map((e: any) => e.title), ["Budget call", "Picked the lodge"]);
    assert.equal(wk.total, 2);
    assert.equal(wk.week, "2026-12-07");
    assert.deepEqual(wk.types, ["decision", "note"], "the type chips come from every entry");
    const wed = (await api("/projects/q4-offsite/entries?week=2026-12-09")).data;
    assert.equal(wed.week, "2026-12-07", "any day means its week's Monday");
    assert.deepEqual(wed.items.map((e: any) => e.title), ["Budget call", "Picked the lodge"]);
    assert.deepEqual((await api("/projects/q4-offsite/entries?week=2026-12-07&type=note")).data.items.map((e: any) => e.title), ["Budget call"]);
    assert.deepEqual((await api("/projects/q4-offsite/entries?week=2026-12-07&q=pine")).data.items.map((e: any) => e.title), ["Picked the lodge"]);
    assert.equal((await api("/projects/q4-offsite/entries?week=2026-11-30&q=pine")).data.total, 0);
    const bad = await api("/projects/q4-offsite/entries?week=nonsense");
    assert.equal(bad.status, 400);
    assert.equal(bad.data.error, "week must be a date (YYYY-MM-DD).");
    const all = (await api("/projects/q4-offsite/entries?week=")).data;
    assert.equal(all.total, 3);
    assert.equal(all.week, undefined);

    // Goal: none, then a template Goals page (still none), then a filled-in one, then the field.
    assert.equal((await api("/projects/q4-offsite")).data.goal, undefined);
    const goals = (await api("/projects/q4-offsite/pages", "POST", { title: "Goals", body: "## Goals\n\n- \n\n## Not doing\n\n- \n" })).data;
    assert.equal((await api("/projects/q4-offsite")).data.goal, undefined, "an untouched template is no goal");
    await api(`/projects/q4-offsite/pages/${goals.slug}`, "PUT", { body: "## Goals\n\n- Ship v1\n\n## Not doing\n\n- X" });
    let hub = (await api("/projects/q4-offsite")).data;
    assert.equal(hub.goal.source, "page");
    assert.equal(hub.goal.page, "goals");
    assert.match(hub.goal.text, /Ship v1/);
    assert.doesNotMatch(hub.goal.text, /Not doing/);
    assert.equal(hub.goal.truncated, undefined);
    const long = Array.from({ length: 20 }, (_, i) => `- Goal number ${i + 1}: grow the pilot to more of Northwind's teams`).join("\n");
    await api(`/projects/q4-offsite/pages/${goals.slug}`, "PUT", { body: `## Goals\n\n${long}\n` });
    hub = (await api("/projects/q4-offsite")).data;
    assert.equal(hub.goal.truncated, true);
    assert.ok(hub.goal.text.length <= 600 && hub.goal.text.endsWith("teams"), "cut at a line break");
    await v.upsertTopic({ type: "projects", slug: "q4-offsite", title: "Q4 offsite", fields: { goal: "Forty people at Pine Lake." } });
    assert.deepEqual((await api("/projects/q4-offsite")).data.goal, { text: "Forty people at Pine Lake.", source: "field" });

    // To-dos: the first five open ones in the user's order, with their priorities.
    const ids: string[] = [];
    for (let i = 1; i <= 7; i++) ids.push((await api("/todos", "POST", { title: `Task ${i}`, project: "q4-offsite", priority: i === 3 ? "P0" : i === 6 ? "P2" : undefined })).data.id);
    const done = (await api("/todos", "POST", { title: "Already done", project: "q4-offsite" })).data;
    await api(`/todos/${done.id}`, "PATCH", { status: "done" });
    await api("/todos/order", "POST", { ids: [ids[5], ids[2], ids[0], ids[6], ids[1], ids[3], ids[4]] });
    hub = (await api("/projects/q4-offsite")).data;
    assert.equal(hub.open_todos, 7);
    assert.deepEqual(hub.todos.map((t: any) => [t.title, t.priority]), [["Task 6", "P2"], ["Task 3", "P0"], ["Task 1", undefined], ["Task 7", undefined], ["Task 2", undefined]]);
    assert.ok(!hub.todos.some((t: any) => t.title === "Already done"));

    // Page order: the last page moved to the front.
    await api("/projects/q4-offsite/pages", "POST", { title: "Diagram", body: "" });
    await api("/projects/q4-offsite/pages", "POST", { title: "Risks", body: "" });
    assert.deepEqual((await api("/projects/q4-offsite")).data.pages.map((p: any) => p.slug), ["goals", "diagram", "risks"]);
    await api("/projects/q4-offsite/pages/order", "POST", { slugs: ["risks", "goals", "diagram"] });
    assert.deepEqual((await api("/projects/q4-offsite")).data.pages.map((p: any) => p.slug), ["risks", "goals", "diagram"]);
  } finally {
    await close();
  }
});

test("Work API: today's to-dos are work only; one to-do opened, changed, completed and deleted; new projects", async () => {
  const { v, api, close } = await setup();
  try {
    await v.upsertTag("acme", { parents: ["work"] });
    const personal = await v.todos.add({ todo_type: "task", title: "Buy milk", priority: "P1" });
    await v.todos.add({ todo_type: "question", title: "When did you move to Austin?" });
    const tagged = await v.todos.add({ todo_type: "task", title: "Expense report", priority: "P1", tags: ["acme"] });
    const kickoff = await v.createEntry({ title: "Kickoff", occurred: `${today}T09:00:00`, body: "Go.", project: "q4-offsite" });
    await v.todos.add({ todo_type: "task", title: "Send the deck", about_entries: [kickoff.id] });
    const quick = (await api("/todos", "POST", { title: "Call IT" })).data;
    const proj = (await api("/todos", "POST", { title: "Book the bus", project: "q4-offsite", priority: "P2" })).data;

    const day = (await api("/today")).data;
    assert.deepEqual(day.todos.map((t: any) => t.title).sort(), ["Book the bus", "Call IT", "Expense report", "Send the deck"]);
    assert.ok(!day.more.some((m: any) => !m.project && m.count), "personal to-dos aren't counted in +N more");
    assert.deepEqual(quick.tags, ["work"], "added on the Work view without a project: tagged work");

    // The Today view: every to-do that matters, personal ones too, but not questions that can wait.
    const all = (await api("/today?scope=all")).data;
    assert.deepEqual(all.todos.map((t: any) => t.title).sort(), ["Book the bus", "Buy milk", "Call IT", "Expense report", "Send the deck"]);
    assert.equal(all.entries.length, day.entries.length, "the same day's entries");
    assert.equal((await api("/today?scope=nope")).status, 400);
    const plain = (await api("/todos", "POST", { title: "Water the plants", tags: [] })).data;
    assert.equal(plain.tags, undefined, "added on the Today view: not tagged work");
    assert.ok(!(await api("/today")).data.todos.some((t: any) => t.id === plain.id), "a personal to-do stays off Work");
    await api(`/todos/${plain.id}`, "DELETE");

    // Today's reminders: tasks overdue, due today or soon; never llacer's questions.
    const late = await v.todos.add({ todo_type: "task", title: "Renew passport", due: addDays(today, -3) });
    const now = await v.todos.add({ todo_type: "task", title: "Dentist", due: `${today}T16:30` });
    const tomorrow = await v.todos.add({ todo_type: "task", title: "Call mom", due: addDays(today, 1) });
    await v.todos.add({ todo_type: "task", title: "Taxes", due: addDays(today, 10) });
    await v.todos.add({ todo_type: "question", title: "Where did you live in 2009?", due: today });
    const rem = (await api("/today?scope=all")).data.reminders;
    assert.deepEqual(rem.map((r: any) => [r.title, r.due, r.time]), [
      ["Renew passport", addDays(today, -3), undefined], ["Dentist", today, "16:30"], ["Call mom", addDays(today, 1), undefined],
    ]);
    const workRem = (await api("/today")).data.reminders.map((r: any) => r.title);
    assert.deepEqual(workRem.sort(), ["Dentist", "Where did you live in 2009?"], "Work: what's due that day, as before");
    for (const t of [late, now, tomorrow]) await v.todos.remove(t.id);

    // "+N more (no project)": personal to-dos that can wait come along, for Today to show on request.
    const someday = await v.todos.add({ todo_type: "task", title: "Clean the garage" });
    const file = v.p(someday.path);
    await writeFile(file, (await readFile(file, "utf8")).replace(/^created: .*$/m, `created: ${addDays(today, -9)}T08:00:00`));
    const waits = (await api("/today?scope=all")).data;
    assert.ok(!waits.todos.some((t: any) => t.id === someday.id), "not pressing and not new: not in today's list");
    assert.ok(waits.more.some((m: any) => !m.project && m.count >= 1));
    assert.ok(waits.later.some((t: any) => t.id === someday.id && !t.project));
    assert.ok(!waits.later.some((t: any) => waits.todos.some((s: any) => s.id === t.id)), "only the ones not shown");
    await v.todos.remove(someday.id);

    // Opened: notes, due date and time, project, then done.
    const changed = (await api(`/todos/${proj.id}`, "PATCH", { title: "Book the coach", notes: "Ask for 50 seats.", due: "2026-12-01T09:30", project: "atlas" })).data;
    assert.deepEqual([changed.title, changed.notes, changed.due.slice(0, 16), changed.project], ["Book the coach", "Ask for 50 seats.", "2026-12-01T09:30", "atlas"]);
    assert.equal((await api(`/todos/${proj.id}`)).data.notes, "Ask for 50 seats.");
    assert.equal((await api(`/todos/${proj.id}`, "PATCH", { due: null })).data.due, undefined);
    const off = (await api(`/todos/${proj.id}`, "PATCH", { project: "" })).data;
    assert.equal(off.project, undefined);
    assert.deepEqual(off.tags, ["work"], "off its project, it stays a work to-do");
    assert.equal((await api(`/todos/${tagged.id}`, "PATCH", { title: "Expense report (Sept)", status: "done" })).data.status, "done");
    assert.equal((await v.todos.get(tagged.id)).meta.title, "Expense report (Sept)");

    // Deleted: gone from the list, its file in the trash.
    const del = (await api(`/todos/${quick.id}`, "DELETE")).data;
    assert.match(del.trashed, /^\.llacer\/trash\/todos\//);
    assert.equal((await api(`/todos/${quick.id}`)).status, 404);
    assert.equal((await api(`/todos/${quick.id}`, "DELETE")).status, 404);
    assert.ok(!(await api("/today")).data.todos.some((t: any) => t.id === quick.id));
    assert.equal((await v.todos.get(personal.id)).meta.status, "open");

    // A new project, active from today.
    const p = (await api("/projects", "POST", { title: "Website refresh" })).data;
    assert.deepEqual([p.slug, p.title, p.status, p.entries], ["website-refresh", "Website refresh", "active", 0]);
    assert.equal(v.getTopic("website-refresh")?.meta.type, "projects");
    assert.equal((await api("/projects", "POST", { title: "Website refresh" })).status, 409);
    assert.equal((await api("/projects", "POST", { title: "Priya Raman" })).status, 409);
    assert.equal((await api("/projects", "POST", { title: " " })).status, 400);
  } finally {
    await close();
  }
});

test("Work API: private entries only while unlocked; locked, nothing about them comes back", async () => {
  const { v, api, unlock, close } = await setup();
  try {
    const { id } = await v.createEntry({ title: "Quillfeather review", occurred: `${today}T11:00:00`, body: "Salary talk.", project: "q4-offsite", type: "1:1" }, { private: true });
    await v.createEntry({ title: "Public note", occurred: `${today}T10:00:00`, body: "Fine.", project: "q4-offsite" });
    const locked = [
      (await api("/today")).data, (await api("/projects")).data, (await api("/projects/q4-offsite")).data,
      (await api("/projects/q4-offsite/entries?q=salary")).data,
    ];
    assert.doesNotMatch(JSON.stringify(locked), /Quillfeather|Salary/);
    assert.equal(locked[0].locked, true);
    assert.equal(locked[1].items[0].entries, 1, "locked: the private entry isn't counted");
    assert.equal((await api(`/entries/${id}`)).status, 423);
    assert.equal((await api(`/entries/${id}`, "PATCH", { body: "x" })).status, 423);

    await unlock();
    v.history.burstMs = 0;
    const day = (await api("/today")).data;
    const priv = day.entries.find((e: any) => e.id === id);
    assert.equal(priv.private, true);
    const edited = (await api(`/entries/${id}`, "PATCH", { body: "Salary talk went well.", expected_rev: priv.rev })).data;
    assert.equal(edited.body, "Salary talk went well.");
    const [ver] = (await api(`/entries/${id}/history`)).data.versions;
    assert.equal(ver.encrypted, true);
    assert.equal((await api("/projects/q4-offsite")).data.entries, 2);
  } finally {
    await close();
  }
});

test("Work API: private parts are counted while locked, and made public by editing the marks away", async () => {
  const { v, api, unlock, close } = await setup();
  try {
    const { id } = await v.createEntry({ title: "Checkup", occurred: `${today}T09:30:00`, body: "Saw Dr. Lin. <private>Blood pressure 150/95.</private> Then lunch." });
    let day = (await api("/today?scope=all")).data;
    let e = day.entries.find((x: any) => x.id === id);
    assert.equal(e.hidden_parts, 1);
    assert.doesNotMatch(JSON.stringify(day), /150\/95/);
    assert.equal(day.moments.find((m: any) => m.entry.id === id).entry.hidden_parts, 1);

    await unlock();
    v.history.burstMs = 0;
    day = (await api("/today?scope=all")).data;
    e = day.entries.find((x: any) => x.id === id);
    assert.equal(e.hidden_parts, undefined);
    assert.match(e.body, /<private id="p1">Blood pressure 150\/95\.<\/private>/);
    assert.equal(day.moments.find((m: any) => m.entry.id === id).entry.hidden_parts, undefined);
    // Made public: the words stay, no longer encrypted.
    const edited = (await api(`/entries/${id}`, "PATCH", { body: "Saw Dr. Lin. Blood pressure 150/95. Then <private>lunch</private>.", expected_rev: e.rev })).data;
    assert.match(edited.body, /Blood pressure 150\/95\. Then <private id="p\d+">lunch<\/private>/);
    const raw = await readFile(v.p((await v.loadEntry(id)).path), "utf8");
    assert.match(raw, /Blood pressure 150\/95/);
    assert.doesNotMatch(raw, /lunch/);
  } finally {
    await close();
  }
});

test("Work API: behind sign-in", async () => {
  const { server, close } = await setup();
  try {
    for (const p of ["/today", "/projects", "/drafts", "/templates", "/todos"]) {
      assert.equal((await fetch(`${server.origin}/api/work${p}`)).status, 401, p);
    }
  } finally {
    await close();
  }
});

test("Work API: llacer's flags on an entry show on Today and clear with []", async () => {
  const { v, api, close } = await setup();
  try {
    const e = await v.createEntry({ title: "Climbing", occurred: `${today}T18:00:00`, body: "Climbed with Sam." });
    await v.updateEntryMeta(e.id, { flags: [" New person: Sam, from the gym? ", "", "New person: Sam, from the gym?"] });
    let entry = (await api("/today")).data.entries.find((x: any) => x.id === e.id);
    assert.deepEqual(entry.flags, ["New person: Sam, from the gym?"]);
    await v.updateEntryMeta(e.id, { flags: [] });
    entry = (await api("/today")).data.entries.find((x: any) => x.id === e.id);
    assert.equal(entry.flags, undefined);
    assert.equal((await v.loadEntry(e.id)).meta.flags, undefined);
  } finally {
    await close();
  }
});

test("Work API: Today's to-do list pages by due day and priority, and reorders in place", async () => {
  const { v, api, close } = await setup();
  try {
    for (let i = 0; i < 5; i++) await v.todos.add({ todo_type: "task", title: `Someday ${i}`, tags: [] });
    const soon = await v.todos.add({ todo_type: "task", title: "Dentist", due: addDays(today, 1) });
    const p1 = await v.todos.add({ todo_type: "task", title: "Call the bank", priority: "P1", tags: [] });
    await v.todos.add({ todo_type: "question", title: "Where did you live in 2009?" });
    const urgentQ = await v.todos.add({ todo_type: "question", title: "Who is Sam?", priority: "P1" });

    const first = (await api("/todos?scope=today&sort=due&limit=3")).data;
    assert.equal(first.total, 8, "llacer's questions that can wait stay off");
    assert.deepEqual(first.items.map((t: any) => t.id).slice(0, 1), [soon.id], "dated first");
    assert.deepEqual(new Set(first.items.slice(1).map((t: any) => t.id)), new Set([p1.id, urgentQ.id]), "then P1s");
    const next = (await api("/todos?scope=today&sort=due&offset=3&limit=10")).data;
    assert.equal(next.items.length, 5);
    assert.ok(next.items.every((t: any) => /^Someday/.test(t.title)));
    assert.equal((await api("/todos?scope=nope")).status, 400);

    // Moving the last "Someday" first among them: they trade places, the rest stays.
    const ids = next.items.map((t: any) => t.id);
    assert.equal((await api("/todos/order", "POST", { ids: [ids[4], ...ids.slice(0, 4)], in_place: true })).status, 200);
    const after = (await api("/todos?scope=today&sort=due&limit=50")).data.items.map((t: any) => t.id);
    assert.deepEqual(after.slice(3), [ids[4], ...ids.slice(0, 4)]);
    assert.equal(after[0], soon.id);
  } finally {
    await close();
  }
});

test("Work API: an entry's start and end, and a draft's start, can be edited (#30)", async () => {
  const { v, api, close } = await setup();
  try {
    const yesterday = addDays(today, -1);
    const { id } = await v.createEntry({ title: "Venue call", occurred: `${today}T00:10:00`, end: `${today}T00:40:00`, body: "Lodge.", project: "q4-offsite" });
    const e = (await api(`/entries/${id}`)).data;

    // 12. An end before the start: 400 with the message.
    const bad = await api(`/entries/${id}`, "PATCH", { end: `${today}T00:05`, expected_rev: e.rev });
    assert.equal(bad.status, 400);
    assert.match(bad.data.error, /^The end \(00:05, .+\) is before the start \(00:10, .+\)\.$/);
    // 13. A start an hour ahead: 400.
    const ahead = localIso(new Date(Date.now() + 60 * 60_000)).slice(0, 16);
    const future = await api(`/entries/${id}`, "PATCH", { occurred: ahead, expected_rev: e.rev });
    assert.equal(future.status, 400);
    assert.equal(future.data.error, "The start can't be in the future.");
    assert.equal((await api(`/entries/${id}`, "PATCH", { occurred: "not a date", expected_rev: e.rev })).status, 400);
    assert.equal((await api(`/entries/${id}/history`)).data.versions.length, 0, "nothing refused was kept");

    // 11. Moved to yesterday, start and end together.
    const moved = (await api(`/entries/${id}`, "PATCH", { occurred: `${yesterday}T16:00`, end: `${yesterday}T16:30`, expected_rev: e.rev })).data;
    assert.equal(moved.occurred.slice(0, 16), `${yesterday}T16:00`);
    assert.equal(moved.end.slice(0, 16), `${yesterday}T16:30`);
    assert.ok(moved.edited);
    assert.notEqual(moved.rev, e.rev);
    assert.ok(!(await api(`/today?date=${today}`)).data.entries.some((x: any) => x.id === id), "off the old day");
    assert.ok((await api(`/today?date=${yesterday}`)).data.entries.some((x: any) => x.id === id), "on the new day");

    // 14. A stale rev: 409.
    const stale = await api(`/entries/${id}`, "PATCH", { end: `${yesterday}T17:00`, expected_rev: e.rev });
    assert.equal(stale.status, 409);
    assert.equal(stale.data.conflict, true);
    // Clearing the end.
    const cleared = (await api(`/entries/${id}`, "PATCH", { end: "", expected_rev: moved.rev })).data;
    assert.equal(cleared.end, undefined);

    // 16. History lists the version from before the time edit, with the old times.
    const versions = (await api(`/entries/${id}/history`)).data.versions;
    assert.equal(versions.length, 2);
    const metas = await Promise.all(versions.map(async (x: any) => (await api(`/entries/${id}/history?file=${encodeURIComponent(x.file)}`)).data.meta));
    assert.ok(metas.some((m: any) => m.occurred.startsWith(`${today}T00:10`) && m.end.startsWith(`${today}T00:40`)));

    // A text edit and a time edit in one request.
    const both = (await api(`/entries/${id}`, "PATCH", { body: "Lodge booked.", occurred: `${yesterday}T15:00`, expected_rev: cleared.rev })).data;
    assert.equal(both.body, "Lodge booked.");
    assert.equal(both.occurred.slice(0, 16), `${yesterday}T15:00`);

    // 15. A draft's start.
    const draft = (await api("/drafts", "POST", { title: "Late standup" })).data;
    const started = localIso(new Date(Date.now() - 20 * 60_000)).slice(0, 16);
    const saved = (await api(`/drafts/${draft.id}`, "PUT", { started, expected_rev: draft.rev })).data;
    assert.equal(saved.started.slice(0, 16), started);
    assert.equal((await api(`/drafts/${draft.id}`, "PUT", { started: ahead })).status, 400);
    assert.equal((await api(`/drafts/${draft.id}`, "PUT", { started: today })).data.error, "Give the start a time.");
    const appended = (await api(`/drafts/${draft.id}/append`, "POST", {})).data;
    assert.equal(appended.entry.occurred, saved.started);
    const early = (await api("/drafts", "POST", { title: "x" })).data;
    const r = await api(`/drafts/${early.id}/append`, "POST", { end: "2020-01-01T09:00" });
    assert.equal(r.status, 400);
    assert.match(r.data.error, /before the start/);
  } finally {
    await close();
  }
});

test("Work API: calendar events among the reminders (#28), and none without a calendar", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "llacer-ics-"));
  const file = path.join(dir, "work.ics");
  const d = (day: string) => day.replace(/-/g, "");
  const tomorrow = addDays(today, 1);
  await writeFile(file, [
    "BEGIN:VCALENDAR", "VERSION:2.0",
    "BEGIN:VEVENT", "UID:review@example.com", "SUMMARY:Design review", "LOCATION:Room 4", `DTSTART:${d(today)}T150000`, `DTEND:${d(today)}T153000`, "END:VEVENT",
    "BEGIN:VEVENT", "UID:bday@example.com", "SUMMARY:Maya's birthday", `DTSTART;VALUE=DATE:${d(tomorrow)}`, "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n"));
  let s: Awaited<ReturnType<typeof setup>> | undefined;
  try {
    s = await setup({ calendar: new Calendar([{ kind: "file", value: file }]) });
    await s.v.todos.add({ todo_type: "task", title: "Send the deck", due: `${today}T15:00`, about_topics: ["q4-offsite"] });
    const work = (await s.api("/today")).data.reminders;
    assert.deepEqual(work.map((r: any) => [r.kind, r.title, r.due, r.time, r.end ?? null, r.location ?? null]), [
      ["todo", "Send the deck", today, "15:00", null, null],
      ["event", "Design review", today, "15:00", "15:30", "Room 4"],
    ], "that day only; a to-do before an event at the same time");
    assert.match(work[1].id, /^event:review@example\.com:/);
    assert.equal(work[1].todo, undefined);
    const all = (await s.api("/today?scope=all")).data.reminders;
    assert.deepEqual(all.map((r: any) => [r.title, r.due]), [["Send the deck", today], ["Design review", today], ["Maya's birthday", tomorrow]]);
    // Events aren't vault data: they show while locked too.
    assert.equal((await s.api("/today")).data.locked, true);
  } finally {
    await s?.close();
  }
  // No calendar set: no event rows.
  const plain = await setup();
  try {
    assert.equal(plain.server.calendar.enabled, false);
    assert.ok(!(await plain.api("/today?scope=all")).data.reminders.some((r: any) => r.kind === "event"));
  } finally {
    await plain.close();
  }
});

test("Work API: autosave captures nothing; Done (capture) makes the to-dos and reminders (#28)", async () => {
  const { v, api, unlock, close } = await setup();
  try {
    const { id } = await v.createEntry({ title: "Venue call", occurred: `${today}T08:00:00`, body: "Talked venues.", project: "q4-offsite" });
    const e = (await api(`/entries/${id}`)).data;
    const saved = (await api(`/entries/${id}`, "PATCH", { body: "Talked venues.\n- [ ] Book the bus\n- /remind tomorrow 9am call Maya", expected_rev: e.rev })).data;
    assert.equal((await v.todos.all()).length, 0, "PATCH (autosave) alone makes no to-do");

    const cap = await api(`/entries/${id}/capture`, "POST", {});
    assert.equal(cap.status, 200, JSON.stringify(cap.data));
    assert.equal(cap.data.todos_created.length, 1);
    assert.equal(cap.data.reminders_created.length, 1);
    assert.deepEqual(cap.data.warnings, []);
    assert.match(cap.data.entry.body, /^- ⏰ \d{4}-\d{2}-\d{2} 09:00 — call Maya$/m, "the entry comes back rewritten");
    assert.notEqual(cap.data.entry.rev, saved.rev, "with its new rev");
    assert.equal((await api(`/entries/${id}`, "PATCH", { body: "stale", expected_rev: saved.rev })).status, 409);
    assert.equal((await api(`/entries/${id}/capture`, "POST", {})).data.todos_created.length, 0, "again: nothing new");

    // The reminder shows on its day, with its time; Today (scope=all) lists it as coming up.
    const tomorrow = addDays(today, 1);
    const rem = (await api(`/today?date=${tomorrow}`)).data.reminders;
    assert.deepEqual(rem.map((r: any) => [r.title, r.due, r.time, r.kind]), [["call Maya", tomorrow, "09:00", "todo"]]);
    assert.equal(rem[0].id, `todo:${rem[0].todo}`);
    assert.ok((await api("/today?scope=all")).data.reminders.some((r: any) => r.title === "call Maya"));

    // A private entry (unlocked): nothing, and the warning.
    await unlock();
    const priv = await v.createEntry({ title: "Private", occurred: `${today}T07:00:00`, body: "- [ ] Quillfeather errand" }, { private: true });
    const pc = await api(`/entries/${priv.id}/capture`, "POST", {});
    assert.deepEqual(pc.data.warnings, ["To-dos and reminders aren't made from private entries."]);
    assert.equal(pc.data.todos_created.length, 0);
    assert.equal((await api(`/entries/${id}/capture`, "POST", {}, false)).status, 403, "needs the x-llacer header");
  } finally {
    await close();
  }
});

test("Work API: while locked, a day says only whether it has private entries, yes or no", async () => {
  const { v, api, unlock, close } = await setup();
  const none = addDays(today, -10), one = addDays(today, -20), five = addDays(today, -30);
  try {
    await v.createEntry({ title: "Quillfeather one", occurred: `${one}T07:41:00`, body: "Quillfeather." }, { private: true });
    // Five, as different from the one as entries get: times, a type, a project, people, dated events, a day with no time.
    await v.createEntry({ title: "Quillfeather two", occurred: `${five}T23:59:59`, body: "- [ ] Quillfeather", type: "meeting", project: "atlas" }, { private: true });
    await v.createEntry({ title: "Quillfeather three", occurred: `${five}T00:00:00`, body: "Quillfeather.", people: ["priya-raman"] }, { private: true });
    await v.createEntry({ title: "Quillfeather four", occurred: five, occurred_precision: "day", body: "Quillfeather.", events: [{ date: none, summary: "Quillfeather event" }] }, { private: true });
    await v.createEntry({ title: "Quillfeather five", occurred: `${five}T12:00:00`, end: `${five}T13:00:00`, body: "Quillfeather.", tags: ["quillfeather"] }, { private: true });
    await v.createEntry({ title: "Quillfeather six", occurred: `${five}T12:00:00`, body: "Quillfeather." }, { private: true });

    for (const scope of ["all", "work"]) {
      const day = async (d: string) => (await api(`/today?date=${d}&scope=${scope}`)).data;
      const [n, o, f] = [await day(none), await day(one), await day(five)];
      // The whole response, so a new field has to be thought about here.
      const empty = { entries: [], drafts: [], reminders: [], todos: [], more: [], later: [], locked: true, moments: [], unsplit: [] };
      assert.deepEqual(n, { date: none, ...empty, has_private: false }, "an event inside a private entry doesn't mark its day either");
      assert.deepEqual(o, { date: one, ...empty, has_private: true });
      assert.deepEqual(f, { date: five, ...empty, has_private: true }, "five look exactly like one");
      assert.doesNotMatch(JSON.stringify([n, o, f]), /quillfeather|07:41/i);
    }

    // Unlocked: they're listed, so there's nothing to hint at.
    await unlock();
    const open = (await api(`/today?date=${one}&scope=all`)).data;
    assert.deepEqual([open.has_private, open.locked, open.entries.map((e: any) => e.title)], [false, false, ["Quillfeather one"]]);
    v.session.lock();
    assert.equal((await api(`/today?date=${one}&scope=all`)).data.has_private, true);
  } finally {
    await close();
  }
});

test("Work API: the private-entries hint needs a sign-in, like every read", async () => {
  const { server, close } = await setup();
  try {
    assert.equal((await fetch(`${server.origin}/api/work/today`)).status, 401);
  } finally {
    await close();
  }
});
