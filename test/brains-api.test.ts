import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { generateKeypair, protectIdentity } from "../src/core/crypto.ts";
import { writeRegistry } from "../src/core/app-config.ts";
import { BrainSet } from "../src/core/brains.ts";
import { LlacerServer } from "../src/server/server.ts";
import { tempVault } from "./helpers.ts";
import type { BrainsResponse, ContextResponse } from "../src/shared/api.ts";

/** Two registered brains (personal, with a private tier, and work) sharing "sam", behind a running server. */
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
    brains: [
      { id: "personal", name: "Personal", path: personal.root, enabled: true },
      { id: "work", name: "Work", path: work.root, enabled: true, color: "#36a" },
    ],
    default_brain: "personal",
  });
  const brains = BrainSet.resolve({ indexPath: (d) => path.join(path.dirname(d.path!), `${d.id}-api.sqlite`) });
  await brains.open();
  const server = new LlacerServer(brains, { webRoot: path.join(process.env.LLACER_DATA, "no-web") });
  await server.start(0);
  const cookie = (await fetch(server.launchUrl, { redirect: "manual" })).headers.get("set-cookie")!.split(";")[0];
  const api = async (p: string, init: RequestInit & { brains?: string } = {}) => {
    const headers: Record<string, string> = { cookie, "Content-Type": "application/json", "x-llacer": "1", ...(init.brains ? { "x-llacer-brains": init.brains } : {}) };
    const res = await fetch(`${server.origin}${p}`, { ...init, headers });
    return { status: res.status, data: await res.json() as any };
  };
  return { server, brains, api, demoDir, close: async () => { await server.stop(); brains.close(); } };
}

test("brains API: context and Explore read the selected brains, defaulting to the enabled ones", async () => {
  const { api, close } = await setup();
  try {
    const all = (await api("/api/context")).data as ContextResponse;
    assert.deepEqual(all.selection, ["personal", "work"]);
    assert.equal(all.counts.entries, 2, "public entries of both brains");
    assert.equal(all.counts.topics, 1, "sam is one topic");
    assert.equal(all.private_tier, "locked");
    assert.deepEqual(all.brains!.map((b) => [b.id, b.default, b.selected, b.private_tier]), [["personal", true, true, "locked"], ["work", false, true, "not set up"]]);
    assert.ok(all.brains![0].path, "this PC sees the folders");

    const work = (await api("/api/context", { brains: "work" })).data as ContextResponse;
    assert.deepEqual([work.selection, work.counts.entries, work.private_tier], [["work"], 1, "not set up"]);
    assert.equal((await api("/api/context", { brains: "nope" })).status, 400);

    const sam = (await api("/api/explore/topic/sam")).data;
    assert.deepEqual(sam.brains, ["personal", "work"]);
    assert.deepEqual(sam.records.map((r: any) => r.summary), ["Friend from school.", "PM at Acme."]);
    assert.deepEqual(sam.timeline.map((i: any) => [i.title, i.brain]), [["Acme kickoff", "work"], ["Lake day", "personal"]]);
    const onlyWork = (await api("/api/explore/topic/sam", { brains: "work" })).data;
    assert.equal(onlyWork.brains, undefined, "one brain: no badges");
    assert.equal(onlyWork.summary, "PM at Acme.");
  } finally {
    await close();
  }
});

test("brains API: a chat turn's tools read what the tab reads", async () => {
  const { api, server, close } = await setup();
  try {
    const job = (await api("/api/jobs", { method: "POST", body: JSON.stringify({ text: "hi" }), brains: "work" })).data;
    assert.deepEqual(server.jobs.get(job.id)!.brains, ["work"]);
    const own = (await api("/api/jobs", { method: "POST", body: JSON.stringify({ text: "hi", brains: ["personal"] }), brains: "work" })).data;
    assert.deepEqual(server.jobs.get(own.id)!.brains, ["personal"]);
    assert.equal((await api("/api/jobs", { method: "POST", body: JSON.stringify({ text: "hi", brains: ["nope"] }) })).status, 400);
  } finally {
    await close();
  }
});

test("brains API: unlock tries the passphrase on every brain, lock can name one", async () => {
  const { api, close } = await setup();
  try {
    const bad = await api("/api/unlock", { method: "POST", body: JSON.stringify({ passphrase: "wrong" }) });
    assert.equal(bad.status, 403);
    const ok = await api("/api/unlock", { method: "POST", body: JSON.stringify({ passphrase: "personal passphrase" }) });
    assert.deepEqual([ok.status, ok.data.unlocked, ok.data.still_locked], [200, ["personal"], []]);
    const ctx = (await api("/api/context")).data as ContextResponse;
    assert.equal(ctx.private_tier, "unlocked");
    assert.equal((await api("/api/lock", { method: "POST", body: JSON.stringify({ brain: "work" }) })).status, 200);
    assert.equal(((await api("/api/context")).data as ContextResponse).private_tier, "unlocked", "locking work leaves personal open");
    await api("/api/lock", { method: "POST", body: "{}" });
    assert.equal(((await api("/api/context")).data as ContextResponse).private_tier, "locked");
  } finally {
    await close();
  }
});

test("brains API: register, rename, disable, make default and remove (this PC only)", async () => {
  const { api, brains, demoDir, close } = await setup();
  try {
    const listed = (await api("/api/brains")).data as BrainsResponse;
    assert.deepEqual([listed.default_brain, listed.pinned, listed.brains.map((b) => b.id)], ["personal", false, ["personal", "work"]]);

    assert.equal((await api("/api/brains", { method: "POST", body: JSON.stringify({ path: demoDir, name: "Demo" }) })).status, 400, "no vault there yet");
    const added = await api("/api/brains", { method: "POST", body: JSON.stringify({ path: demoDir, name: "Demo", create: true }) });
    assert.equal(added.status, 200);
    assert.deepEqual(added.data.brains.map((b: any) => [b.id, b.exists, b.open]), [["personal", true, true], ["work", true, true], ["demo", true, true]]);
    assert.ok(brains.has("demo"), "the live set follows the registry");

    await api("/api/brains/demo", { method: "PATCH", body: JSON.stringify({ name: "Demo data", enabled: false }) });
    const ctx = (await api("/api/context")).data as ContextResponse;
    assert.deepEqual(ctx.selection, ["personal", "work"], "disabled brains aren't read by default");
    assert.equal(ctx.brains!.find((b) => b.id === "demo")!.name, "Demo data");
    assert.deepEqual(((await api("/api/context", { brains: "demo" })).data as ContextResponse).selection, ["demo"], "but can be selected");

    await api("/api/brains/work/default", { method: "POST" });
    assert.equal(brains.defaultId, "work");
    assert.equal((await api("/api/brains/work", { method: "DELETE" })).status, 400, "not the default brain");
    assert.equal((await api("/api/brains/demo", { method: "DELETE" })).status, 200);
    assert.ok(!brains.has("demo"));
    assert.equal((await api("/api/brains/nope", { method: "PATCH", body: "{}" })).status, 404);
  } finally {
    await close();
  }
});
