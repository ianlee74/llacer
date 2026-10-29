import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { tempVault } from "./helpers.ts";
import { JournalNudge, journalNudgeHours, lastJournaled, sinceWords, type Notifier } from "../src/server/nudges.ts";
import { LlacerServer } from "../src/server/server.ts";
import type { Nudge } from "../src/shared/api.ts";

const HOUR = 3_600_000;

/** A fresh place for the toast's state (never the real app folder). */
const statePath = async () => path.join(await mkdtemp(path.join(os.tmpdir(), "llacer-nudges-")), "nudges.json");

/** Records what would have been shown as toasts. */
function fakeToasts() {
  const calls: string[] = [];
  const shown: Nudge[] = [];
  const notifier: Notifier = {
    show: async (n) => { calls.push(`show ${n.kind}`); shown.push(n); },
    clear: async (kind) => { calls.push(`clear ${kind}`); },
  };
  return { calls, shown, notifier };
}

test("journal nudge hours: default 4, a number, or off", () => {
  assert.equal(journalNudgeHours({}, {}), 4);
  assert.equal(journalNudgeHours({ LLACER_JOURNAL_NUDGE_HOURS: "2.5" }, {}), 2.5);
  assert.equal(journalNudgeHours({}, { journal_nudge_hours: 6 }), 6);
  assert.equal(journalNudgeHours({ LLACER_JOURNAL_NUDGE_HOURS: "3" }, { journal_nudge_hours: 6 }), 3, "the variable wins");
  assert.equal(journalNudgeHours({ LLACER_JOURNAL_NUDGE_HOURS: "off" }, {}), null);
  assert.equal(journalNudgeHours({}, { journal_nudge_hours: 0 }), null);
  assert.throws(() => journalNudgeHours({ LLACER_JOURNAL_NUDGE_HOURS: "soon" }, {}), /positive number/);
});

test("since words", () => {
  assert.equal(sinceWords(4 * HOUR + 59 * 60_000), "4 hours");
  assert.equal(sinceWords(HOUR), "1 hour");
  assert.equal(sinceWords(27 * HOUR), "1 day 3 hours");
  assert.equal(sinceWords(48 * HOUR), "2 days");
});

test("only the user's own entries count as journaling", async () => {
  const v = await tempVault();
  assert.equal(await lastJournaled(v), null);
  await v.createEntry({ title: "Found in email", author: "agent" });
  assert.equal(await lastJournaled(v), null, "research's entries don't count");
  const before = Date.now();
  await v.createEntry({ title: "Coffee with Sam", occurred: "2019-05-01" });
  const last = await lastJournaled(v);
  assert.ok(last !== null && last >= before - 1000, "counted from when it was written, not when it happened");
  v.close();
});

test("adding to an entry counts as journaling; retagging it doesn't", async () => {
  const v = await tempVault();
  let now = Date.now();
  const nudge = new JournalNudge(v, { hours: 4, now: () => now });
  const { id } = await v.createEntry({ title: "Daily check-in: Oct 11" });
  const created = (await lastJournaled(v))!;
  now = created + 5 * HOUR;
  await nudge.check();
  assert.equal(nudge.active?.kind, "journal");

  await v.updateEntryMeta(id, { add_tags: ["food"] });
  assert.equal(await lastJournaled(v), created, "a metadata change isn't journaling");

  await new Promise((r) => setTimeout(r, 1100)); // localIso has whole seconds
  await v.appendToEntry(id, "Lunch was a turkey sandwich.");
  const appended = (await lastJournaled(v))!;
  assert.ok(appended > created, "the append resets the clock");
  now = appended + HOUR;
  await nudge.check();
  assert.equal(nudge.active, null, "the append clears the nudge");
  now = appended + 4.5 * HOUR;
  await nudge.check();
  const active = () => nudge.active; // read fresh (assert narrows a property)
  assert.match(active()!.message, /No journal entry for 4 hours/, "4 hours after the append, nudged again");
  v.close();
});

test("the journal nudge: raised after the gap, never stacked, cleared by an entry", async () => {
  const v = await tempVault();
  let now = Date.now();
  const toasts = fakeToasts();
  const nudge = new JournalNudge(v, { hours: 4, notifier: toasts.notifier, statePath: await statePath(), now: () => now });
  const active = () => nudge.active; // read fresh each time (assert narrows a property)

  await nudge.check();
  assert.equal(nudge.active?.kind, "journal", "an empty journal is nudged");
  assert.equal(nudge.active?.since, null);
  await nudge.check();
  assert.deepEqual(toasts.calls, ["show journal"], "checking again doesn't show it again");

  await v.createEntry({ title: "Lunch" });
  await nudge.check();
  assert.equal(nudge.active, null, "an entry clears it");
  assert.deepEqual(toasts.calls, ["show journal", "clear journal"]);

  now += 3 * HOUR;
  await nudge.check();
  assert.equal(nudge.active, null, "not yet: 3 hours");

  now += 1.5 * HOUR;
  await nudge.check();
  assert.match(active()!.message, /No journal entry for 4 hours/);
  now += HOUR;
  await nudge.check();
  assert.equal(toasts.calls.length, 3, "one toast per stretch, not one per check");

  now += 3 * HOUR; // 8.5 hours: raised again, replacing the first
  await nudge.check();
  assert.equal(toasts.calls.length, 4);
  assert.match(active()!.message, /8 hours/);
  assert.equal(toasts.shown.at(-1)!.message, active()!.message, "the toast shows the latest");
  v.close();
});

test("a restarted server doesn't toast again within the hours", async () => {
  const v = await tempVault();
  let now = Date.now();
  const toasts = fakeToasts();
  const state = await statePath();
  const server = () => new JournalNudge(v, { hours: 4, notifier: toasts.notifier, statePath: state, now: () => now });
  await v.createEntry({ title: "Breakfast" });
  now += 5 * HOUR;
  await server().check();
  assert.deepEqual(toasts.calls, ["show journal"]);

  // Restarts every few minutes (the dev runner on each change, each pull): no new toasts...
  for (let i = 0; i < 10; i++) {
    now += 5 * 60_000;
    const again = server();
    await again.check();
    assert.equal(again.active?.kind, "journal", "the app still shows the nudge");
  }
  assert.deepEqual(toasts.calls, ["show journal"], "Later lasts hours, not until the next restart");

  // ...until 4 hours after the last toast.
  now += 3 * HOUR + 10 * 60_000;
  await server().check();
  assert.deepEqual(toasts.calls, ["show journal", "show journal"]);

  // Journaling clears it, even from a server that didn't show it, and holds off the next one.
  await v.createEntry({ title: "Back" });
  now = Date.now(); // entries are stamped with the real clock
  await server().check();
  assert.deepEqual(toasts.calls.at(-1), "clear journal");
  now += 3 * HOUR;
  await server().check();
  assert.equal(toasts.calls.length, 3, "nothing within 4 hours of an entry");
  v.close();
});

test("two servers at once show one toast", async () => {
  const v = await tempVault();
  const now = Date.now() + 5 * HOUR;
  const toasts = fakeToasts();
  const state = await statePath();
  await v.createEntry({ title: "Breakfast" });
  const a = new JournalNudge(v, { notifier: toasts.notifier, statePath: state, now: () => now });
  const b = new JournalNudge(v, { notifier: toasts.notifier, statePath: state, now: () => now });
  await Promise.all([a.check(), b.check()]);
  await Promise.all([a.check(), b.check()]);
  assert.deepEqual(toasts.calls, ["show journal"]);
  v.close();
});

test("the journal nudge without a notifier still shows in the app", async () => {
  const v = await tempVault();
  const nudge = new JournalNudge(v, { notifier: null });
  await nudge.check();
  assert.equal(nudge.active?.title, "Time to journal");
  await v.createEntry({ title: "Now" });
  await nudge.check();
  assert.equal(nudge.active, null);
  v.close();
});

test("the web app sees the active nudge in /api/context", async () => {
  process.env.LLACER_DATA = await mkdtemp(path.join(os.tmpdir(), "llacer-data-"));
  const v = await tempVault();
  const nudge = new JournalNudge(v, { notifier: null });
  const server = new LlacerServer(v, { nudge, webRoot: path.join(process.env.LLACER_DATA, "no-web") });
  await server.start(0);
  try {
    const cookie = (await fetch(server.launchUrl, { redirect: "manual" })).headers.get("set-cookie")!.split(";")[0];
    const context = async () => (await (await fetch(`${server.origin}/api/context`, { headers: { cookie } })).json()).nudges;
    assert.deepEqual(await context(), []);
    await nudge.check();
    const [n, ...more] = await context();
    assert.equal(n.kind, "journal");
    assert.equal(more.length, 0);
    await v.createEntry({ title: "Back at it" });
    await nudge.check();
    assert.deepEqual(await context(), []);
  } finally {
    await server.stop();
    v.close();
  }
});
