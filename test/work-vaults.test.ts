import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { writeRegistry } from "../src/core/app-config.ts";
import { VaultSet, addRemoteVault } from "../src/core/vaults.ts";
import { generateKeypair } from "../src/core/crypto.ts";
import { formatCode } from "../src/core/link.ts";
import { localIso } from "../src/core/time.ts";
import { LlacerServer } from "../src/server/server.ts";
import { Calendar } from "../src/server/calendar.ts";
import { createLink } from "../src/server/links.ts";
import { tempVault } from "./helpers.ts";

const today = localIso().slice(0, 10);
const PRIVATE_DAY = "2026-02-03";

/**
 * Personal (default) and Work vaults behind one server. With `remote`, Work is served by another
 * llacer ("the work laptop") and reached through a connection code.
 */
async function setup(opts: { remote?: boolean; calendar?: () => Calendar } = {}) {
  process.env.LLACER_DATA = await mkdtemp(path.join(os.tmpdir(), "llacer-data-"));
  delete process.env.LLACER_VAULT;
  const personal = await tempVault();
  await personal.upsertTopic({ type: "projects", slug: "garden", title: "Garden", fields: { status: "active" } });
  await personal.createEntry({ title: "Seeds", occurred: `${today}T08:00:00`, body: "Tomatoes.", project: "garden" });
  const work = await tempVault({ recipient: (await generateKeypair()).recipient }); // it has a private tier, locked; Personal has none
  await work.upsertTopic({ type: "projects", slug: "atlas", title: "Atlas", fields: { status: "active" } });
  await work.createEntry({ title: "Standup", occurred: `${today}T09:30:00`, body: "Maps.", type: "standup", project: "atlas" });
  for (const n of [1, 2]) await work.createEntry({ title: `Quillfeather ${n}`, occurred: `${PRIVATE_DAY}T1${n}:00:00`, body: "Quillfeather." }, { private: true });
  personal.close();

  let laptop: LlacerServer | null = null;
  if (opts.remote) {
    const laptopData = await mkdtemp(path.join(os.tmpdir(), "llacer-laptop-"));
    laptop = new LlacerServer(VaultSet.fromVault(work, { id: "work", name: "Work" }), { authDir: laptopData, webRoot: path.join(laptopData, "no-web"), log: () => {}, calendar: opts.calendar?.() });
    await laptop.start(0);
    const { token } = await createLink({ name: "Home", vault: "work", dir: laptopData });
    await writeRegistry({ vaults: [{ id: "personal", name: "Personal", path: personal.root, enabled: true }], default_vault: "personal" });
    await addRemoteVault({ code: formatCode(laptop.origin, token) });
  } else {
    work.close();
    await writeRegistry({
      vaults: [
        { id: "personal", name: "Personal", path: personal.root, enabled: true },
        { id: "work", name: "Work", path: work.root, enabled: true },
      ],
      default_vault: "personal",
    });
  }
  const vaults = VaultSet.resolve({ indexPath: (d) => path.join(process.env.LLACER_DATA!, `${d.id}-work.sqlite`) });
  await vaults.open();
  const server = new LlacerServer(vaults, { webRoot: path.join(process.env.LLACER_DATA, "no-web"), log: () => {}, calendar: opts.calendar?.() });
  await server.start(0);
  const cookie = (await fetch(server.launchUrl, { redirect: "manual" })).headers.get("set-cookie")!.split(";")[0];
  const api = async (p: string, method = "GET", body?: unknown, sel?: string) => {
    const res = await fetch(`${server.origin}/api/work${p}`, {
      method, headers: { cookie, "Content-Type": "application/json", "x-llacer": "1", ...(sel ? { "x-llacer-vaults": sel } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, data: await res.json() as any };
  };
  const workVault = () => (opts.remote ? work : vaults.vault("work"));
  return {
    vaults, api, workVault,
    close: async () => {
      await server.stop();
      vaults.close();
      if (laptop) { await laptop.stop(); laptop.vaults.close(); }
    },
  };
}

for (const remote of [false, true]) {
  const where = remote ? "a vault on another computer" : "two folders";
  test(`Work across vaults (${where}): calendar events show once, not once per vault (#28)`, async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "llacer-ics-"));
    const file = path.join(dir, "cal.ics");
    await writeFile(file, ["BEGIN:VCALENDAR", "BEGIN:VEVENT", "UID:sync@example.com", "SUMMARY:Team sync", `DTSTART:${today.replace(/-/g, "")}T110000`, "END:VEVENT", "END:VCALENDAR"].join("\r\n"));
    let s: Awaited<ReturnType<typeof setup>> | undefined;
    try {
      // Both servers have it; the other computer's never adds its own here.
      s = await setup({ remote, calendar: () => new Calendar([{ kind: "file", value: file }]) });
      const merged = (await s.api("/today")).data.reminders.filter((r: any) => r.kind === "event");
      assert.deepEqual(merged.map((r: any) => [r.title, r.time, r.vault]), [["Team sync", "11:00", undefined]]);
      const solo = (await s.api("/today", "GET", undefined, "work")).data.reminders.filter((r: any) => r.kind === "event");
      assert.equal(solo.length, 1, "one vault read: still once");
    } finally {
      await s?.close();
    }
  });

  test(`Work across vaults (${where}): one yes or no for a day's private entries while locked, not whose`, async () => {
    const { api, close } = await setup({ remote });
    try {
      const quiet = { entries: [], drafts: [], reminders: [], todos: [], more: [], later: [], moments: [], unsplit: [] };
      const day = async (d: string, sel?: string) => (await api(`/today?date=${d}&scope=all`, "GET", undefined, sel)).data;
      assert.deepEqual(await day(PRIVATE_DAY), { date: PRIVATE_DAY, ...quiet, locked: true, has_private: true });
      assert.deepEqual(await day("2026-02-04"), { date: "2026-02-04", ...quiet, locked: true, has_private: false });
      assert.equal((await day(PRIVATE_DAY, "personal")).has_private, false);
    } finally {
      await close();
    }
  });

  test(`Work across vaults (${where}): one log, projects and to-dos from both, changes where they belong`, async () => {
    const { api, vaults, workVault, close } = await setup({ remote });
    try {
      // Today: both vaults' entries in time order, each saying where it's from.
      const day = (await api("/today")).data;
      assert.deepEqual(day.entries.map((e: any) => [e.title, e.vault]), [["Seeds", "personal"], ["Standup", "work"]]);
      // One vault read: exactly as before, no vault fields.
      const solo = (await api("/today", "GET", undefined, "work")).data;
      assert.deepEqual(solo.entries.map((e: any) => [e.title, e.vault]), [["Standup", undefined]]);

      const projects = (await api("/projects")).data.items;
      assert.deepEqual(projects.map((p: any) => [p.slug, p.vault]).sort(), [["atlas", "work"], ["garden", "personal"]]);
      const hub = (await api("/projects/atlas")).data;
      assert.equal(hub.vault, "work");
      assert.equal(hub.entries, 1);

      // A to-do for a project goes to the project's vault; one without, to the default vault.
      const t1 = (await api("/todos", "POST", { title: "Ship the map", project: "atlas" })).data;
      assert.equal(t1.vault, "work");
      const t2 = (await api("/todos", "POST", { title: "Water the beds" })).data;
      assert.equal(t2.vault, "personal");
      const t3 = (await api("/todos", "POST", { title: "Book the review", vault: "work" })).data;
      assert.equal(t3.vault, "work");
      await workVault().refresh();
      assert.ok((await workVault().todos.all()).some((t) => t.meta.id === t1.id), "written in the work vault");
      const listed = (await api("/todos?sort=urgency")).data;
      assert.deepEqual(listed.items.map((t: any) => t.vault).sort(), ["personal", "work", "work"]);
      assert.equal(listed.total, 3);
      // Changed where it lives.
      const done = await api(`/todos/${t1.id}`, "PATCH", { status: "done" });
      assert.equal(done.status, 200, JSON.stringify(done.data));
      assert.equal((await workVault().todos.get(t1.id)).meta.status, "done");
      // The user's order, kept per vault.
      assert.equal((await api("/todos/order", "POST", { ids: [t3.id, t2.id] })).status, 200);

      // A draft with no project starts in the default vault; given a work project, it moves there.
      const d = (await api("/drafts", "POST", { title: "Notes" })).data;
      assert.equal(d.vault, "personal");
      const moved = (await api(`/drafts/${d.id}`, "PUT", { project: "atlas", body: "Map review went well.", expected_rev: d.rev })).data;
      assert.equal(moved.vault, "work");
      assert.equal(moved.moved_from, d.id);
      assert.notEqual(moved.id, d.id);
      assert.equal(moved.started, d.started, "it keeps when it started (#30)");
      assert.equal((await api("/drafts")).data.items.length, 1, "the old one is gone");
      const appended = (await api(`/drafts/${moved.id}/append`, "POST", {})).data;
      assert.equal(appended.vault, "work");
      await workVault().refresh();
      assert.equal(workVault().getEntry(appended.entry.id)?.meta.project, "atlas");

      // An entry is edited in its own vault.
      const standup = day.entries[1];
      const edited = await api(`/entries/${standup.id}`, "PATCH", { body: "Maps, and the legend.", expected_rev: (await api(`/entries/${standup.id}`)).data.rev });
      assert.equal(edited.status, 200, JSON.stringify(edited.data));
      await workVault().refresh();
      assert.match((await workVault().loadEntry(standup.id)).body, /legend/);
      // Done (capture) runs in the entry's own vault.
      await api(`/entries/${standup.id}`, "PATCH", { body: "Maps, and the legend.\n- [ ] Print the legend", expected_rev: (await api(`/entries/${standup.id}`)).data.rev });
      const cap = await api(`/entries/${standup.id}/capture`, "POST", {});
      assert.equal(cap.status, 200, JSON.stringify(cap.data));
      assert.equal(cap.data.todos_created.length, 1);
      assert.equal(cap.data.vault, "work");
      await workVault().refresh();
      assert.ok((await workVault().todos.all()).some((t) => t.meta.title === "Print the legend" && t.meta.about_entries?.includes(standup.id)));
      assert.ok(!(await vaults.vault("personal").todos.all()).some((t) => t.meta.title === "Print the legend"));

      // A new project in the vault named.
      const p = (await api("/projects", "POST", { title: "Billing", vault: "work" })).data;
      assert.equal(p.vault, "work");
      await workVault().refresh();
      assert.equal(workVault().getTopic("billing")?.meta.type, "projects");
      assert.ok(!vaults.vault("personal").getTopic("billing"));
    } finally {
      await close();
    }
  });
}
