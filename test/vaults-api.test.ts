import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { generateKeypair, protectIdentity } from "../src/core/crypto.ts";
import { writeRegistry } from "../src/core/app-config.ts";
import { VaultSet } from "../src/core/vaults.ts";
import { LlacerServer } from "../src/server/server.ts";
import { tempVault } from "./helpers.ts";
import type { VaultsResponse, ContextResponse } from "../src/shared/api.ts";

/** Two registered vaults (personal, with a private tier, and work) sharing "sam", behind a running server. */
async function setup() {
  process.env.LLACER_DATA = await mkdtemp(path.join(os.tmpdir(), "llacer-data-"));
  delete process.env.LLACER_VAULT;
  const { identity, recipient } = await generateKeypair();
  const personal = await tempVault({ recipient });
  await writeFile(personal.identityPath, await protectIdentity(identity, "personal passphrase"));
  await personal.upsertTopic({ type: "people", slug: "sam", title: "Sam", summary: "Friend from school." });
  await personal.createEntry({ title: "Lake day", body: "Canoe with Sam.", occurred: "2024-06-01", people: ["sam"] });
  await personal.createEntry({ title: "Diary", body: "secret", occurred: "2024-06-02" }, { private: true });
  const work = await tempVault();
  await work.upsertTopic({ type: "people", slug: "sam", title: "Sam", summary: "PM at Acme." });
  await work.createEntry({ title: "Acme kickoff", body: "Kickoff with Sam.", occurred: "2024-07-01", people: ["sam"] });
  const demoDir = path.join(await mkdtemp(path.join(os.tmpdir(), "llacer-demo-")), "demo");
  personal.close();
  work.close();
  await writeRegistry({
    vaults: [
      { id: "personal", name: "Personal", path: personal.root, enabled: true },
      { id: "work", name: "Work", path: work.root, enabled: true, color: "#36a" },
    ],
    default_vault: "personal",
  });
  const vaults = VaultSet.resolve({ indexPath: (d) => path.join(path.dirname(d.path!), `${d.id}-api.sqlite`) });
  await vaults.open();
  const server = new LlacerServer(vaults, { webRoot: path.join(process.env.LLACER_DATA, "no-web") });
  await server.start(0);
  const cookie = (await fetch(server.launchUrl, { redirect: "manual" })).headers.get("set-cookie")!.split(";")[0];
  const api = async (p: string, init: RequestInit & { vaults?: string } = {}) => {
    const headers: Record<string, string> = { cookie, "Content-Type": "application/json", "x-llacer": "1", ...(init.vaults ? { "x-llacer-vaults": init.vaults } : {}) };
    const res = await fetch(`${server.origin}${p}`, { ...init, headers });
    return { status: res.status, data: await res.json() as any };
  };
  return { server, vaults, api, demoDir, close: async () => { await server.stop(); vaults.close(); } };
}

test("vaults API: context and Explore read the selected vaults, defaulting to the enabled ones", async () => {
  const { api, close } = await setup();
  try {
    const all = (await api("/api/context")).data as ContextResponse;
    assert.deepEqual(all.selection, ["personal", "work"]);
    assert.equal(all.counts.entries, 2, "public entries of both vaults");
    assert.equal(all.counts.topics, 1, "sam is one topic");
    assert.equal(all.private_tier, "locked");
    assert.deepEqual(all.vaults!.map((b) => [b.id, b.default, b.selected, b.private_tier]), [["personal", true, true, "locked"], ["work", false, true, "not set up"]]);
    assert.ok(all.vaults![0].path, "this PC sees the folders");

    const work = (await api("/api/context", { vaults: "work" })).data as ContextResponse;
    assert.deepEqual([work.selection, work.counts.entries, work.private_tier], [["work"], 1, "not set up"]);
    assert.equal((await api("/api/context", { vaults: "nope" })).status, 400);

    const sam = (await api("/api/explore/topic/sam")).data;
    assert.deepEqual(sam.vaults, ["personal", "work"]);
    assert.deepEqual(sam.records.map((r: any) => r.summary), ["Friend from school.", "PM at Acme."]);
    assert.deepEqual(sam.timeline.map((i: any) => [i.title, i.vault]), [["Acme kickoff", "work"], ["Lake day", "personal"]]);
    const onlyWork = (await api("/api/explore/topic/sam", { vaults: "work" })).data;
    assert.equal(onlyWork.vaults, undefined, "one vault: no badges");
    assert.equal(onlyWork.summary, "PM at Acme.");
  } finally {
    await close();
  }
});

test("vaults API: a chat turn's tools read what the tab reads", async () => {
  const { api, server, close } = await setup();
  try {
    const job = (await api("/api/jobs", { method: "POST", body: JSON.stringify({ text: "hi" }), vaults: "work" })).data;
    assert.deepEqual(server.jobs.get(job.id)!.vaults, ["work"]);
    const own = (await api("/api/jobs", { method: "POST", body: JSON.stringify({ text: "hi", vaults: ["personal"] }), vaults: "work" })).data;
    assert.deepEqual(server.jobs.get(own.id)!.vaults, ["personal"]);
    assert.equal((await api("/api/jobs", { method: "POST", body: JSON.stringify({ text: "hi", vaults: ["nope"] }) })).status, 400);
  } finally {
    await close();
  }
});

test("vaults API: unlock tries the passphrase on every vault, lock can name one", async () => {
  const { api, close } = await setup();
  try {
    const bad = await api("/api/unlock", { method: "POST", body: JSON.stringify({ passphrase: "wrong" }) });
    assert.equal(bad.status, 403);
    const ok = await api("/api/unlock", { method: "POST", body: JSON.stringify({ passphrase: "personal passphrase" }) });
    assert.deepEqual([ok.status, ok.data.unlocked, ok.data.still_locked], [200, ["personal"], []]);
    const ctx = (await api("/api/context")).data as ContextResponse;
    assert.equal(ctx.private_tier, "unlocked");
    assert.equal((await api("/api/lock", { method: "POST", body: JSON.stringify({ vault: "work" }) })).status, 200);
    assert.equal(((await api("/api/context")).data as ContextResponse).private_tier, "unlocked", "locking work leaves personal open");
    await api("/api/lock", { method: "POST", body: "{}" });
    assert.equal(((await api("/api/context")).data as ContextResponse).private_tier, "locked");
  } finally {
    await close();
  }
});

test("vaults API: register, rename, disable, make default and remove (this PC only)", async () => {
  const { api, vaults, demoDir, close } = await setup();
  try {
    const listed = (await api("/api/vaults")).data as VaultsResponse;
    assert.deepEqual([listed.default_vault, listed.pinned, listed.vaults.map((b) => b.id)], ["personal", false, ["personal", "work"]]);

    assert.equal((await api("/api/vaults", { method: "POST", body: JSON.stringify({ path: demoDir, name: "Demo" }) })).status, 400, "no vault there yet");
    const added = await api("/api/vaults", { method: "POST", body: JSON.stringify({ path: demoDir, name: "Demo", create: true }) });
    assert.equal(added.status, 200);
    assert.deepEqual(added.data.vaults.map((b: any) => [b.id, b.exists, b.open]), [["personal", true, true], ["work", true, true], ["demo", true, true]]);
    assert.ok(vaults.has("demo"), "the live set follows the registry");

    await api("/api/vaults/demo", { method: "PATCH", body: JSON.stringify({ name: "Demo data", enabled: false }) });
    const ctx = (await api("/api/context")).data as ContextResponse;
    assert.deepEqual(ctx.selection, ["personal", "work"], "disabled vaults aren't read by default");
    assert.equal(ctx.vaults!.find((b) => b.id === "demo")!.name, "Demo data");
    assert.deepEqual(((await api("/api/context", { vaults: "demo" })).data as ContextResponse).selection, ["demo"], "but can be selected");

    await api("/api/vaults/work/default", { method: "POST" });
    assert.equal(vaults.defaultId, "work");
    assert.equal((await api("/api/vaults/work", { method: "DELETE" })).status, 400, "not the default vault");
    assert.equal((await api("/api/vaults/demo", { method: "DELETE" })).status, 200);
    assert.ok(!vaults.has("demo"));
    assert.equal((await api("/api/vaults/nope", { method: "PATCH", body: "{}" })).status, 404);
  } finally {
    await close();
  }
});
