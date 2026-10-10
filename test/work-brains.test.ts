import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { writeRegistry } from "../src/core/app-config.ts";
import { BrainSet, addRemoteBrain } from "../src/core/brains.ts";
import { formatCode } from "../src/core/link.ts";
import { localIso } from "../src/core/time.ts";
import { LlacerServer } from "../src/server/server.ts";
import { createLink } from "../src/server/links.ts";
import { tempVault } from "./helpers.ts";

const today = localIso().slice(0, 10);

/**
 * Personal (default) and Work brains behind one server. With `remote`, Work is served by another
 * llacer ("the work laptop") and reached through a connection code.
 */
async function setup(opts: { remote?: boolean } = {}) {
  process.env.LLACER_DATA = await mkdtemp(path.join(os.tmpdir(), "llacer-data-"));
  delete process.env.LLACER_VAULT;
  const personal = await tempVault();
  await personal.upsertTopic({ type: "projects", slug: "garden", title: "Garden", fields: { status: "active" } });
  await personal.createEntry({ title: "Seeds", occurred: `${today}T08:00:00`, body: "Tomatoes.", project: "garden" });
  const work = await tempVault();
  await work.upsertTopic({ type: "projects", slug: "atlas", title: "Atlas", fields: { status: "active" } });
  await work.createEntry({ title: "Standup", occurred: `${today}T09:30:00`, body: "Maps.", type: "standup", project: "atlas" });
  personal.close();

  let laptop: LlacerServer | null = null;
  if (opts.remote) {
    const laptopData = await mkdtemp(path.join(os.tmpdir(), "llacer-laptop-"));
    laptop = new LlacerServer(BrainSet.fromVault(work, { id: "work", name: "Work" }), { authDir: laptopData, webRoot: path.join(laptopData, "no-web"), log: () => {} });
    await laptop.start(0);
    const { token } = await createLink({ name: "Home", brain: "work", dir: laptopData });
    await writeRegistry({ brains: [{ id: "personal", name: "Personal", path: personal.root, enabled: true }], default_brain: "personal" });
    await addRemoteBrain({ code: formatCode(laptop.origin, token) });
  } else {
    work.close();
    await writeRegistry({
      brains: [
        { id: "personal", name: "Personal", path: personal.root, enabled: true },
        { id: "work", name: "Work", path: work.root, enabled: true },
      ],
      default_brain: "personal",
    });
  }
  const brains = BrainSet.resolve({ indexPath: (d) => path.join(process.env.LLACER_DATA!, `${d.id}-work.sqlite`) });
  await brains.open();
  const server = new LlacerServer(brains, { webRoot: path.join(process.env.LLACER_DATA, "no-web"), log: () => {} });
  await server.start(0);
  const cookie = (await fetch(server.launchUrl, { redirect: "manual" })).headers.get("set-cookie")!.split(";")[0];
  const api = async (p: string, method = "GET", body?: unknown, sel?: string) => {
    const res = await fetch(`${server.origin}/api/work${p}`, {
      method, headers: { cookie, "Content-Type": "application/json", "x-llacer": "1", ...(sel ? { "x-llacer-brains": sel } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, data: await res.json() as any };
  };
  const workVault = () => (opts.remote ? work : brains.vault("work"));
  return {
    brains, api, workVault,
    close: async () => {
      await server.stop();
      brains.close();
      if (laptop) { await laptop.stop(); laptop.brains.close(); }
    },
  };
}

for (const remote of [false, true]) {
  const where = remote ? "a brain on another computer" : "two folders";
  test(`Work across brains (${where}): one log, projects and to-dos from both, changes where they belong`, async () => {
    const { api, brains, workVault, close } = await setup({ remote });
    try {
      // Today: both brains' entries in time order, each saying where it's from.
      const day = (await api("/today")).data;
      assert.deepEqual(day.entries.map((e: any) => [e.title, e.brain]), [["Seeds", "personal"], ["Standup", "work"]]);
      // One brain read: exactly as before, no brain fields.
      const solo = (await api("/today", "GET", undefined, "work")).data;
      assert.deepEqual(solo.entries.map((e: any) => [e.title, e.brain]), [["Standup", undefined]]);

      const projects = (await api("/projects")).data.items;
      assert.deepEqual(projects.map((p: any) => [p.slug, p.brain]).sort(), [["atlas", "work"], ["garden", "personal"]]);
      const hub = (await api("/projects/atlas")).data;
      assert.equal(hub.brain, "work");
      assert.equal(hub.entries, 1);

      // A to-do for a project goes to the project's brain; one without, to the default brain.
      const t1 = (await api("/todos", "POST", { title: "Ship the map", project: "atlas" })).data;
      assert.equal(t1.brain, "work");
      const t2 = (await api("/todos", "POST", { title: "Water the beds" })).data;
      assert.equal(t2.brain, "personal");
      const t3 = (await api("/todos", "POST", { title: "Book the review", brain: "work" })).data;
      assert.equal(t3.brain, "work");
      await workVault().refresh();
      assert.ok((await workVault().todos.all()).some((t) => t.meta.id === t1.id), "written in the work brain");
      const listed = (await api("/todos?sort=urgency")).data;
      assert.deepEqual(listed.items.map((t: any) => t.brain).sort(), ["personal", "work", "work"]);
      assert.equal(listed.total, 3);
      // Changed where it lives.
      const done = await api(`/todos/${t1.id}`, "PATCH", { status: "done" });
      assert.equal(done.status, 200, JSON.stringify(done.data));
      assert.equal((await workVault().todos.get(t1.id)).meta.status, "done");
      // The user's order, kept per brain.
      assert.equal((await api("/todos/order", "POST", { ids: [t3.id, t2.id] })).status, 200);

      // A draft with no project starts in the default brain; given a work project, it moves there.
      const d = (await api("/drafts", "POST", { title: "Notes" })).data;
      assert.equal(d.brain, "personal");
      const moved = (await api(`/drafts/${d.id}`, "PUT", { project: "atlas", body: "Map review went well.", expected_rev: d.rev })).data;
      assert.equal(moved.brain, "work");
      assert.equal(moved.moved_from, d.id);
      assert.notEqual(moved.id, d.id);
      assert.equal((await api("/drafts")).data.items.length, 1, "the old one is gone");
      const appended = (await api(`/drafts/${moved.id}/append`, "POST", {})).data;
      assert.equal(appended.brain, "work");
      await workVault().refresh();
      assert.equal(workVault().getEntry(appended.entry.id)?.meta.project, "atlas");

      // An entry is edited in its own brain.
      const standup = day.entries[1];
      const edited = await api(`/entries/${standup.id}`, "PATCH", { body: "Maps, and the legend.", expected_rev: (await api(`/entries/${standup.id}`)).data.rev });
      assert.equal(edited.status, 200, JSON.stringify(edited.data));
      await workVault().refresh();
      assert.match((await workVault().loadEntry(standup.id)).body, /legend/);

      // A new project in the brain named.
      const p = (await api("/projects", "POST", { title: "Billing", brain: "work" })).data;
      assert.equal(p.brain, "work");
      await workVault().refresh();
      assert.equal(workVault().getTopic("billing")?.meta.type, "projects");
      assert.ok(!brains.vault("personal").getTopic("billing"));
    } finally {
      await close();
    }
  });
}
