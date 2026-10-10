import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { generateKeypair, protectIdentity } from "../src/core/crypto.ts";
import { readRegistry, writeRegistry } from "../src/core/app-config.ts";
import { BrainSet, addRemoteBrain } from "../src/core/brains.ts";
import { LinkClient, formatCode, linkKey, parseCode, parseToken, requestAad, seal } from "../src/core/link.ts";
import { atomicWrite } from "../src/core/util.ts";
import { createMcpServer } from "../src/mcp/tools.ts";
import { LlacerServer } from "../src/server/server.ts";
import { createLink, removeLinks } from "../src/server/links.ts";
import { tempVault } from "./helpers.ts";
import type { ContextResponse } from "../src/shared/api.ts";

const until = async (what: string, f: () => boolean | Promise<boolean>, ms = 15_000) => {
  const end = Date.now() + ms;
  while (!(await f())) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((r) => setTimeout(r, 100));
  }
};

/**
 * Two computers in one process: "the work PC" serves its work brain; "the home PC" has its
 * personal brain as a folder and the work brain through a connection code.
 */
async function setup() {
  process.env.LLACER_DATA = await mkdtemp(path.join(os.tmpdir(), "llacer-home-"));
  delete process.env.LLACER_VAULT;
  const workData = await mkdtemp(path.join(os.tmpdir(), "llacer-workpc-"));
  const pass = "one passphrase for both";
  const keys = await generateKeypair();
  const work = await tempVault({ recipient: keys.recipient });
  await writeFile(work.identityPath, await protectIdentity(keys.identity, pass));
  await work.upsertTopic({ type: "people", slug: "sam", title: "Sam", summary: "PM at Acme." });
  const kickoff = await work.createEntry({ title: "Acme kickoff", body: "Kickoff with Sam.", occurred: "2024-07-01", people: ["sam"] });
  await work.createEntry({ title: "Salary talk", body: "raise", occurred: "2024-07-02" }, { private: true });
  const workPc = new LlacerServer(BrainSet.fromVault(work, { id: "work", name: "Work" }), { authDir: workData, webRoot: path.join(workData, "no-web") });
  await workPc.start(0);
  const { token } = await createLink({ name: "Home PC", brain: "work", dir: workData });
  const code = formatCode(workPc.origin, token);

  const homeKeys = await generateKeypair();
  const personal = await tempVault({ recipient: homeKeys.recipient });
  await writeFile(personal.identityPath, await protectIdentity(homeKeys.identity, pass));
  await personal.upsertTopic({ type: "people", slug: "sam", title: "Sam", summary: "Friend from school." });
  await personal.createEntry({ title: "Lake day", body: "Canoe with Sam.", occurred: "2024-06-01", people: ["sam"] });
  personal.close();
  await writeRegistry({ brains: [{ id: "personal", name: "Personal", path: personal.root, enabled: true }], default_brain: "personal" });
  const def = await addRemoteBrain({ code });
  const brains = BrainSet.resolve({ indexPath: (d) => path.join(process.env.LLACER_DATA!, `${d.id}-index.sqlite`) });
  await brains.open();
  const home = new LlacerServer(brains, { webRoot: path.join(process.env.LLACER_DATA, "no-web") });
  await home.start(0);
  const cookie = (await fetch(home.launchUrl, { redirect: "manual" })).headers.get("set-cookie")!.split(";")[0];
  const api = async (p: string, init: RequestInit & { brains?: string } = {}) => {
    const headers: Record<string, string> = { cookie, "Content-Type": "application/json", "x-llacer": "1", ...(init.brains ? { "x-llacer-brains": init.brains } : {}) };
    const res = await fetch(`${home.origin}${p}`, { ...init, headers });
    return { status: res.status, data: await res.json() as any };
  };
  const close = async () => {
    await home.stop();
    brains.close();
    await workPc.stop().catch(() => {});
    workPc.brains.close();
  };
  return { work, kickoff, workPc, workData, code, token, def, brains, home, api, pass, close };
}

test("links: connection codes parse, and a sealed request only opens with its key, once", async () => {
  const { url, token } = parseCode("http://192.168.1.30:4824/#llk1.3f9a1c20." + "a".repeat(43));
  assert.equal(url, "http://192.168.1.30:4824");
  assert.equal(token.id, "3f9a1c20");
  assert.throws(() => parseCode("http://x:1"), /connection code/);
  assert.throws(() => parseToken("llk1.zz.short"), /llk1/);

  const s = await setup();
  try {
    // A wrong key: refused before anything runs.
    const wrong = { id: s.def.token!.split(".")[1], secret: "b".repeat(43) };
    await assert.rejects(new LinkClient(s.workPc.origin, wrong).call("hello"), /couldn't be opened/);
    // A replayed request: refused the second time.
    const t = parseToken(s.token);
    const body = JSON.stringify(seal(linkKey(t), { ts: Date.now(), nonce: "n".repeat(22), op: "hello" }, requestAad(t.id), t.id));
    const post = () => fetch(`${s.workPc.origin}/link`, { method: "POST", body });
    assert.equal((await post()).status, 200);
    assert.equal((await post()).status, 401);
    // Not for browsers: the rest of the API still wants its cookie.
    assert.equal((await fetch(`${s.workPc.origin}/api/context`)).status, 401);
  } finally {
    await s.close();
  }
});

test("links: a brain on another computer reads as one of this computer's brains", async () => {
  const s = await setup();
  try {
    assert.equal(s.def.id, "work");
    assert.equal(s.def.name, "Work", "named after the brain there");
    assert.ok(!("path" in (await import("../src/core/app-config.ts")).readAppConfig().brains![1]), "the copy's folder isn't saved");
    const ctx = (await s.api("/api/context")).data as ContextResponse;
    assert.deepEqual(ctx.selection, ["personal", "work"]);
    assert.equal(ctx.counts.entries, 2, "both brains' public entries");
    assert.equal(ctx.counts.topics, 1, "sam is one topic across the two computers");
    const w = ctx.brains!.find((b) => b.id === "work")!;
    assert.equal(w.remote?.url, s.workPc.origin);
    assert.equal(w.remote?.state, "connected");
    assert.ok(!JSON.stringify(ctx).includes(s.token), "the secret never reaches the browser");

    const hits = (await s.api("/api/explore/search?q=kickoff")).data;
    assert.deepEqual(hits.hits.find((h: any) => h.kind === "entry")?.brains, ["work"]);
    const sam = (await s.api("/api/explore/topic/sam")).data;
    assert.deepEqual(sam.brains, ["personal", "work"]);

    // Suggestions draw on both brains' to-dos.
    await s.work.todos.add({ todo_type: "question", title: "Who chairs the Acme board?", author: "agent" });
    await until("the question to sync", async () => (await s.api("/api/suggestions")).data.items.some((x: any) => /Acme board/.test(x.title)));

    // The copy is read only: nothing on this computer writes it.
    await assert.rejects(atomicWrite(path.join(s.def.path, "journal", "x.md"), "no"), /copy of a brain/);

    // A change on the work PC shows up here by itself.
    await s.work.createEntry({ title: "Retro", body: "Went well.", occurred: "2024-07-05" });
    await until("the new entry to sync", async () => (await s.api("/api/context")).data.counts.entries === 3);
  } finally {
    await s.close();
  }
});

test("links: changes go to the brain's own server and read back at once", async () => {
  const s = await setup();
  try {
    const tools = new Map<string, (args: unknown) => Promise<any>>();
    createMcpServer(s.brains, { collect: tools });
    const made = await tools.get("create_entry")!({ title: "Planning", body: "Q3 plan.", occurred: "2024-07-10", brain: "work" });
    assert.equal(made.brain, "work");
    await s.work.refresh();
    assert.ok(s.work.getEntry(made.id), "written on the work PC");
    assert.ok(s.brains.vault("work").getEntry(made.id), "and already in this computer's copy");

    // By id: the change goes where the entry is.
    await tools.get("append_to_entry")!({ id: s.kickoff.id, text: "Follow-up booked." });
    await s.work.refresh();
    assert.match((await s.work.loadEntry(s.kickoff.id)).body, /Follow-up booked/);
    // Reading by id uses the copy.
    const read = await tools.get("read_entry")!({ id: s.kickoff.id });
    assert.match(read.body, /Follow-up booked/);
    assert.equal(read.brain, "work");

    // A topic only the work PC has.
    await tools.get("upsert_topic")!({ type: "orgs", slug: "acme", title: "Acme", brain: "work" });
    await s.work.refresh();
    assert.ok(s.work.getTopic("acme"));

    // To-dos: listed across both, changed where they live.
    const todo = await tools.get("add_todo")!({ todo_type: "task", title: "Send the deck", brain: "work" });
    const listed = await tools.get("list_todos")!({});
    assert.equal(listed.items.find((t: any) => t.id === todo.id)?.brain, "work");
    await tools.get("resolve_todo")!({ id: todo.id, resolution: "done", note: "sent" });
    assert.equal((await s.work.todos.get(todo.id)).meta.status, "done");

    // The Family editor's changes too.
    const fam = await s.api("/api/family/sam/gender", { method: "PUT", body: JSON.stringify({ gender: "female" }), brains: "work" });
    assert.equal(fam.status, 200, JSON.stringify(fam.data));
    await s.work.refresh();
    assert.equal((s.work.getTopic("sam")!.meta as any).gender, "female");
  } finally {
    await s.close();
  }
});

test("links: one unlock opens this computer's copy and the work PC, and lock locks both", async () => {
  const s = await setup();
  try {
    const r = await s.api("/api/unlock", { method: "POST", body: JSON.stringify({ passphrase: s.pass }) });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.deepEqual(r.data.unlocked.sort(), ["personal", "work"]);
    assert.ok(s.work.session.unlocked, "the work PC unlocked too");
    const priv = (await s.api("/api/explore/search?q=raise")).data;
    assert.match(JSON.stringify(priv), /Salary talk/, "its private entry reads here, decrypted on this computer");
    await s.api("/api/lock", { method: "POST", body: JSON.stringify({ brain: "work" }) });
    await until("the work PC to lock", () => !s.work.session.unlocked, 5_000);
  } finally {
    await s.close();
  }
});

test("links: with the work PC off, its copy still reads; changes say why they can't be made", async () => {
  const s = await setup();
  try {
    await s.workPc.stop();
    const ctx = (await s.api("/api/context")).data as ContextResponse;
    assert.equal(ctx.counts.entries, 2, "read from the copy");
    const tools = new Map<string, (args: unknown) => Promise<any>>();
    createMcpServer(s.brains, { collect: tools });
    await assert.rejects(tools.get("create_entry")!({ title: "x", brain: "work" }), /Can't reach/);
    await assert.rejects(s.brains.remote("work").mirror.syncNow(), /Can't reach/);
    assert.equal(s.brains.remote("work").mirror.status.state, "offline");
    // The personal brain is untouched by it.
    const mine = await tools.get("create_entry")!({ title: "Still works", occurred: "2024-08-01" });
    assert.equal(mine.brain, "personal");
  } finally {
    await s.close();
  }
});

test("links: removing the link on the work PC cuts this computer off", async () => {
  const s = await setup();
  try {
    await removeLinks("Home PC", s.workData);
    await assert.rejects(s.brains.remote("work").client.call("hello"), /isn't known here/);
    assert.equal(readRegistry().brains.find((b) => b.id === "work")?.url, s.workPc.origin, "still registered here, for when a new code comes");
  } finally {
    await s.close();
  }
});
