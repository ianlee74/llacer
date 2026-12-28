import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { generateKeypair, protectIdentity } from "../src/core/crypto.ts";
import { readRegistry, remoteIndexPath, writeRegistry } from "../src/core/app-config.ts";
import { VaultSet, addRemoteVault } from "../src/core/vaults.ts";
import * as keyring from "../src/core/keyring.ts";
import { LinkClient, formatCode, linkKey, parseCode, parseToken, requestAad, seal } from "../src/core/link.ts";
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
 * Two computers in one process: "the work PC" serves its work vault; "the home PC" has its
 * personal vault as a folder and the work vault through a connection code. Each vault has its
 * own passphrase.
 */
async function setup() {
  process.env.LLACER_DATA = await mkdtemp(path.join(os.tmpdir(), "llacer-home-"));
  delete process.env.LLACER_VAULT;
  const workData = await mkdtemp(path.join(os.tmpdir(), "llacer-workpc-"));
  const workPass = "the work passphrase";
  const homePass = "the home passphrase";
  const keys = await generateKeypair();
  const work = await tempVault({ recipient: keys.recipient });
  await writeFile(work.identityPath, await protectIdentity(keys.identity, workPass));
  await work.upsertTopic({ type: "people", slug: "sam", title: "Sam", summary: "PM at Acme.", emails: [{ label: "work", value: "sam@acme.example" }] } as any);
  const kickoff = await work.createEntry({ title: "Acme kickoff", body: "Kickoff with Sam.", occurred: "2024-07-01", people: ["sam"] });
  await work.createEntry({ title: "Salary talk", body: "raise", occurred: "2024-07-02" }, { private: true });
  const workPc = new LlacerServer(VaultSet.fromVault(work, { id: "work", name: "Work" }), { authDir: workData, webRoot: path.join(workData, "no-web") });
  await workPc.start(0);
  const { token } = await createLink({ name: "Home PC", vault: "work", dir: workData });
  const code = formatCode(workPc.origin, token);

  const homeKeys = await generateKeypair();
  const personal = await tempVault({ recipient: homeKeys.recipient });
  await writeFile(personal.identityPath, await protectIdentity(homeKeys.identity, homePass));
  await personal.upsertTopic({ type: "people", slug: "sam", title: "Sam", summary: "Friend from school." });
  await personal.createEntry({ title: "Lake day", body: "Canoe with Sam.", occurred: "2024-06-01", people: ["sam"] });
  personal.close();
  await writeRegistry({ vaults: [{ id: "personal", name: "Personal", path: personal.root, enabled: true }], default_vault: "personal" });
  const def = await addRemoteVault({ code });
  const vaults = VaultSet.resolve({ indexPath: (d) => path.join(process.env.LLACER_DATA!, `${d.id}-index.sqlite`) });
  await vaults.open();
  const home = new LlacerServer(vaults, { webRoot: path.join(process.env.LLACER_DATA, "no-web") });
  await home.start(0);
  const cookie = (await fetch(home.launchUrl, { redirect: "manual" })).headers.get("set-cookie")!.split(";")[0];
  const api = async (p: string, init: RequestInit & { vaults?: string } = {}) => {
    const headers: Record<string, string> = { cookie, "Content-Type": "application/json", "x-llacer": "1", ...(init.vaults ? { "x-llacer-vaults": init.vaults } : {}) };
    const res = await fetch(`${home.origin}${p}`, { ...init, headers });
    return { status: res.status, data: await res.json() as any };
  };
  const post = (p: string, body: unknown, vaultsHeader?: string) => api(p, { method: "POST", body: JSON.stringify(body), vaults: vaultsHeader });
  const close = async () => {
    await home.stop();
    vaults.close();
    await workPc.stop().catch(() => {});
    workPc.vaults.close();
  };
  return { work, kickoff, workPc, workData, code, token, def, vaults, home, api, post, workPass, homePass, personalRoot: personal.root, close };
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

test("links: a vault on another computer reads as one of this computer's vaults, from its catalogue and its own server", async () => {
  const s = await setup();
  try {
    assert.equal(s.def.id, "work");
    assert.equal(s.def.name, "Work", "named after the vault there");
    assert.ok(!("path" in (await import("../src/core/app-config.ts")).readAppConfig().vaults![1]), "no folder of it here");
    const ctx = (await s.api("/api/context")).data as ContextResponse;
    assert.deepEqual(ctx.selection, ["personal", "work"]);
    assert.equal(ctx.counts.entries, 2, "both vaults' public entries");
    assert.equal(ctx.counts.topics, 1, "sam is one topic across the two computers");
    const w = ctx.vaults!.find((b) => b.id === "work")!;
    assert.equal(w.remote?.url, s.workPc.origin);
    assert.equal(w.remote?.state, "connected");
    assert.equal(w.private_tier, "locked", "its lock state, as its server says");
    assert.ok(!JSON.stringify(ctx).includes(s.token), "the secret never reaches the browser");

    // Search runs on the work PC's own index; the merged topic's details come from there too.
    const hits = (await s.api("/api/explore/search?q=kickoff")).data;
    assert.deepEqual(hits.hits.find((h: any) => h.kind === "entry")?.vaults, ["work"]);
    const sam = (await s.api("/api/explore/topic/sam")).data;
    assert.deepEqual(sam.vaults, ["personal", "work"]);
    assert.deepEqual(sam.records.map((r: any) => r.summary), ["Friend from school.", "PM at Acme."]);
    const entry = (await s.api(`/api/explore/entry/${s.kickoff.id}`)).data;
    assert.match(entry.body, /Kickoff with Sam/, "the text, read on the work PC");

    // Nothing of the work vault's documents is on this computer: only its catalogue, without
    // bodies, notes or contact details.
    const catalogue = s.vaults.reader("work");
    assert.ok(!existsSync(path.join(process.env.LLACER_DATA!, "mirrors")), "no copy");
    const saved = await readFile(path.join(process.env.LLACER_DATA!, "work-index.sqlite"), "latin1");
    assert.ok(saved.includes("Acme kickoff"), "titles are in the catalogue");
    assert.ok(!saved.includes("Kickoff with Sam"), "texts are not");
    assert.ok(!saved.includes("PM at Acme"), "nor a topic's notes");
    assert.ok(!saved.includes("sam@acme.example"), "nor contact details");
    assert.equal((catalogue.getTopic("sam")!.meta as any).emails, undefined);
    assert.ok(!catalogue.allEntries().some((e) => e.meta.title === "Salary talk"), "its private entries aren't listed while it's locked there");

    // Suggestions draw on both vaults' to-dos, and a change on the work PC shows up here by itself.
    await s.work.todos.add({ todo_type: "question", title: "Who chairs the Acme board?", author: "agent" });
    await until("the question to arrive", async () => (await s.api("/api/suggestions")).data.items.some((x: any) => /Acme board/.test(x.title)));
    await s.work.createEntry({ title: "Retro", body: "Went well.", occurred: "2024-07-05" });
    await until("the new entry to arrive", async () => (await s.api("/api/context")).data.counts.entries === 3);
  } finally {
    await s.close();
  }
});

test("links: changes go to the vault's own server and read back at once", async () => {
  const s = await setup();
  try {
    const tools = new Map<string, (args: unknown) => Promise<any>>();
    createMcpServer(s.vaults, { collect: tools });
    const made = await tools.get("create_entry")!({ title: "Planning", body: "Q3 plan.", occurred: "2024-07-10", vault: "work" });
    assert.equal(made.vault, "work");
    await s.work.refresh();
    assert.ok(s.work.getEntry(made.id), "written on the work PC");
    assert.ok(s.vaults.reader("work").getEntry(made.id), "and already in this computer's catalogue");

    // By id: the change goes where the entry is.
    const appended = await tools.get("append_to_entry")!({ id: s.kickoff.id, text: "Follow-up booked.\n- [ ] Send the board deck" });
    await s.work.refresh();
    assert.match((await s.work.loadEntry(s.kickoff.id)).body, /Follow-up booked/);
    // Its - [ ] item became a to-do on the work PC, linked to the entry (#28).
    assert.equal(appended.todos_created?.length, 1);
    assert.ok((await s.work.todos.all()).some((t) => t.meta.title === "Send the board deck" && t.meta.about_entries?.includes(s.kickoff.id)));
    // Reading by id fetches the text from the work PC.
    const read = await tools.get("read_entry")!({ id: s.kickoff.id });
    assert.match(read.body, /Follow-up booked/);
    assert.equal(read.vault, "work");
    assert.ok((await tools.get("entry_history")!({ id: s.kickoff.id })).versions);

    // A topic only the work PC has; retyping it finds it there by its slug.
    await tools.get("upsert_topic")!({ type: "orgs", slug: "acme", title: "Acme", vault: "work" });
    await s.work.refresh();
    assert.ok(s.work.getTopic("acme"));
    assert.ok(s.vaults.reader("work").getTopic("acme"));
    const retyped = await tools.get("retype_topic")!({ slug: "acme", type: "ideas" });
    assert.equal(retyped.vault, "work");
    await s.work.refresh();
    assert.equal(s.work.getTopic("acme")!.meta.type, "ideas");
    // Resolving tags or places against a named vault runs on its computer.
    await s.work.upsertTag("clients", { name: "Clients" });
    assert.equal((await tools.get("resolve_tags")!({ names: ["clients"], vault: "work" })).resolved[0].slug, "clients");
    assert.ok(await tools.get("resolve_place")!({ text: "nowhere", vault: "work" }));
    // Lock state across both, without forwarding.
    const status = await tools.get("unlock_status")!({});
    assert.deepEqual(status.vaults.map((b: any) => b.id).sort(), ["personal", "work"]);

    // To-dos: listed across both, changed where they live.
    const todo = await tools.get("add_todo")!({ todo_type: "task", title: "Send the deck", vault: "work" });
    const listed = await tools.get("list_todos")!({});
    assert.equal(listed.items.find((t: any) => t.id === todo.id)?.vault, "work");
    await tools.get("resolve_todo")!({ id: todo.id, resolution: "done", note: "sent" });
    assert.equal((await s.work.todos.get(todo.id)).meta.status, "done");

    // The Family editor's changes too.
    const fam = await s.api("/api/family/sam/gender", { method: "PUT", body: JSON.stringify({ gender: "female" }), vaults: "work" });
    assert.equal(fam.status, 200, JSON.stringify(fam.data));
    await s.work.refresh();
    assert.equal((s.work.getTopic("sam")!.meta as any).gender, "female");
  } finally {
    await s.close();
  }
});

test("links: unlocking the default vault unlocks the work PC with its remembered passphrase", async () => {
  const s = await setup();
  try {
    // The home passphrase opens the personal vault only; the work PC has its own.
    const first = await s.post("/api/unlock", { passphrase: s.homePass });
    assert.equal(first.status, 200, JSON.stringify(first.data));
    assert.deepEqual(first.data.unlocked, ["personal"]);
    assert.deepEqual(first.data.still_locked, ["work"]);
    assert.equal(first.data.can_remember, true);
    // Asked again for Work: its passphrase goes to the work PC over the link, and is remembered.
    const second = await s.post("/api/unlock", { passphrase: s.workPass, vault: "work", remember: true });
    assert.equal(second.status, 200, JSON.stringify(second.data));
    assert.deepEqual(second.data.unlocked, ["work"]);
    assert.equal(second.data.remembered, true);
    assert.ok(s.work.session.unlocked, "the work PC unlocked");
    await until("the catalogue to say so", () => s.vaults.reader("work").session.unlocked, 5_000);
    const priv = (await s.api("/api/explore/search?q=raise")).data;
    assert.match(JSON.stringify(priv), /Salary talk/, "its private entry is found, searched on the work PC");
    assert.ok(s.vaults.reader("work").allEntries().some((e) => e.meta.title === "Salary talk"), "and listed here while unlocked there");
    assert.equal((await s.api("/api/vaults")).data.vaults.find((b: any) => b.id === "work").remembered, true);

    // Locking here locks the work PC; from then on, the home passphrase alone opens both.
    await s.post("/api/lock", {});
    await until("the work PC to lock", () => !s.work.session.unlocked, 5_000);
    const both = await s.post("/api/unlock", { passphrase: s.homePass });
    assert.deepEqual(both.data.unlocked.sort(), ["personal", "work"]);
    assert.deepEqual(both.data.still_locked, []);
    assert.ok(s.work.session.unlocked);
    await s.post("/api/lock", {});
    await until("the work PC to lock", () => !s.work.session.unlocked, 5_000);

    // A remembered passphrase that no longer works is reported, and the dialog asks again.
    const recipient = JSON.parse(await readFile(path.join(s.personalRoot, ".llacer", "config.json"), "utf8")).recipient;
    await keyring.remember("work", "not the work passphrase any more", recipient);
    const stale = await s.post("/api/unlock", { passphrase: s.homePass });
    assert.deepEqual(stale.data.unlocked, ["personal"]);
    assert.deepEqual(stale.data.still_locked, ["work"]);
    assert.deepEqual(stale.data.forgotten, ["work"]);
    assert.ok(!s.work.session.unlocked);

    // Forgotten on request.
    assert.equal((await s.api("/api/vaults/work/passphrase", { method: "DELETE" })).status, 200);
    assert.equal(keyring.remembered("work"), false);
    await s.post("/api/lock", {});
  } finally {
    await s.close();
  }
});

test("links: a passphrase given when connecting is checked on the work PC, which locks again, and remembered", async () => {
  const s = await setup();
  try {
    assert.equal((await s.api("/api/vaults/work", { method: "DELETE" })).status, 200);
    // Wrong: connected all the same, but not remembered, and the answer says so.
    const wrong = await s.post("/api/vaults", { code: s.code, passphrase: "wrong" });
    assert.equal(wrong.status, 400, JSON.stringify(wrong.data));
    assert.match(wrong.data.error, /isn't the passphrase/);
    assert.equal(keyring.remembered("work"), false);
    assert.equal((await s.api("/api/vaults/work", { method: "DELETE" })).status, 200);
    // Right: checked by unlocking there, locked again at once, and remembered here.
    const right = await s.post("/api/vaults", { code: s.code, passphrase: s.workPass });
    assert.equal(right.status, 200, JSON.stringify(right.data));
    assert.equal(right.data.vaults.find((b: any) => b.id === "work").remembered, true);
    assert.ok(!s.work.session.unlocked, "locked again on the work PC");
    // Remembering for a folder vault works the same way: its identity file is opened with it.
    const own = await s.post("/api/vaults/personal/passphrase", { passphrase: s.homePass });
    assert.equal(own.status, 400, "the default vault's passphrase is the one typed; it isn't kept under its own key");
  } finally {
    await s.close();
  }
});

test("links: with the work PC off, its catalogue still lists; texts and changes say why they can't", async () => {
  const s = await setup();
  try {
    await s.workPc.stop();
    const ctx = (await s.api("/api/context")).data as ContextResponse;
    assert.equal(ctx.counts.entries, 2, "listed from the catalogue");
    const tools = new Map<string, (args: unknown) => Promise<any>>();
    createMcpServer(s.vaults, { collect: tools });
    await assert.rejects(tools.get("create_entry")!({ title: "x", vault: "work" }), /Can't reach/);
    await assert.rejects(tools.get("read_entry")!({ id: s.kickoff.id }), /can't be reached/);
    await assert.rejects(s.vaults.remote("work").vault.sync(), /Can't reach/);
    assert.equal(s.vaults.remote("work").vault.status.state, "offline");
    const search = (await s.api("/api/explore/search?q=sam")).data;
    assert.ok(search.hits.some((h: any) => h.kind === "topic"), "search still answers from the vaults it can reach");
    // The personal vault is untouched by it.
    const mine = await tools.get("create_entry")!({ title: "Still works", occurred: "2024-08-01" });
    assert.equal(mine.vault, "personal");

    // A new process starts from the saved catalogue, marked as of its fetch, without the work PC.
    const again = VaultSet.resolve({ indexPath: (d) => path.join(process.env.LLACER_DATA!, `${d.id}-index.sqlite`) });
    await again.open();
    assert.ok(again.isOpen("work"));
    assert.equal(again.reader("work").allEntries().length, 1);
    assert.equal(again.remote("work").vault.status.state, "offline");
    assert.ok(again.remote("work").vault.status.as_of);
    again.close();
    assert.equal(remoteIndexPath("work").endsWith("remote-work.sqlite"), true);
  } finally {
    await s.close();
  }
});

test("links: with the work PC off, its private entries aren't listed, though it was unlocked when last seen", async () => {
  const s = await setup();
  try {
    assert.equal((await s.post("/api/unlock", { passphrase: s.workPass, vault: "work" })).status, 200);
    await until("the private entry to be listed", () => s.vaults.reader("work").allEntries().some((e) => e.meta.title === "Salary talk"), 5_000);
    const open = async () => {
      const again = VaultSet.resolve({ indexPath: (d) => path.join(process.env.LLACER_DATA!, `${d.id}-index.sqlite`) });
      await again.open();
      return again;
    };
    // Restarted while the work PC is still unlocked: listed again.
    const on = await open();
    assert.ok(on.reader("work").allEntries().some((e) => e.meta.title === "Salary talk"));
    on.close();
    await s.workPc.stop();
    const off = await open();
    assert.equal(off.remote("work").vault.status.state, "offline");
    assert.equal(off.reader("work").session.unlocked, false);
    assert.deepEqual(off.reader("work").allEntries().map((e) => e.meta.title), ["Acme kickoff"]);
    off.close();
    assert.ok(!(await readFile(path.join(process.env.LLACER_DATA!, "work-index.sqlite"), "latin1")).includes("Salary talk"), "nor kept in the file");
  } finally {
    await s.close();
  }
});

test("links: removing the link on the work PC cuts this computer off", async () => {
  const s = await setup();
  try {
    await removeLinks("Home PC", s.workData);
    await assert.rejects(s.vaults.remote("work").client.call("hello"), /isn't known here/);
    assert.equal(readRegistry().vaults.find((b) => b.id === "work")?.url, s.workPc.origin, "still registered here, for when a new code comes");
  } finally {
    await s.close();
  }
});
