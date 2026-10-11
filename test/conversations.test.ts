import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tempVault } from "./helpers.ts";
import { generateKeypair, protectIdentity } from "../src/core/crypto.ts";
import { LlacerServer } from "../src/server/server.ts";
import { compactEvents } from "../src/server/conversations.ts";
import { ClaudeCodeEngine } from "../src/agent/claude-code.ts";
import { Worker } from "../src/agent/worker.ts";
import { userMessage } from "../src/agent/prompts.ts";

const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude.mjs", import.meta.url));
const PASSPHRASE = "correct horse battery";

async function setup(opts: { worker?: boolean } = {}) {
  process.env.LLACER_DATA = await mkdtemp(path.join(os.tmpdir(), "llacer-data-"));
  const { identity, recipient } = await generateKeypair();
  const v = await tempVault({ recipient });
  await writeFile(v.identityPath, await protectIdentity(identity, PASSPHRASE));
  const server = new LlacerServer(v, { webRoot: path.join(process.env.LLACER_DATA, "no-web") });
  await server.start(0);
  const cookie = (await fetch(server.launchUrl, { redirect: "manual" })).headers.get("set-cookie")!.split(";")[0];
  const api = async (p: string, init: RequestInit = {}) => {
    const res = await fetch(`${server.origin}${p}`, { ...init, headers: { cookie, "Content-Type": "application/json", "x-llacer": "1" } });
    return { status: res.status, data: await res.json() as any };
  };
  let worker: Worker | undefined;
  if (opts.worker !== false) {
    const engine = new ClaudeCodeEngine({ claude: [process.execPath, FAKE_CLAUDE], onClose: (c) => worker?.conversationClosed(c) });
    worker = new Worker({ url: server.origin, token: server.workerToken, engine });
    void worker.run();
  }
  const chat = async (text: string, conversation?: string) => {
    const job = (await api("/api/jobs", { method: "POST", body: JSON.stringify({ text, conversation }) })).data;
    const res = await fetch(`${server.origin}/api/jobs/${job.id}/stream`, { headers: { cookie } });
    const stream = await res.text();
    const said = stream.split("\n\n").filter((b) => b.startsWith("data: ")).map((b) => JSON.parse(b.slice(6)))
      .filter((e) => e.t === "text").map((e) => e.text).join("");
    return { ...job, said } as { id: string; conversation: string; said: string };
  };
  /** The turn is stored just after its stream ends. */
  const stored = async (id: string, turns: number) => {
    for (let i = 0; i < 100; i++) {
      const c = (await api("/api/conversations")).data.items.find((x: any) => x.id === id);
      if (c?.turns === turns && !c.running) return c;
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.fail(`conversation ${id} never had ${turns} turns`);
  };
  return {
    v, server, api, chat, stored,
    close: async () => { worker?.stop(); await server.stop(); v.close(); },
  };
}

test("conversations: listed, reopened, archived and deleted", async () => {
  const { server, api, chat, stored, close } = await setup();
  try {
    const a = await chat("Hello there, how are you today?");
    await chat("And again", a.conversation);
    const b = await chat("A second conversation");
    const info = await stored(a.conversation, 2);
    assert.equal(info.title, "Hello there, how are you today?");
    await stored(b.conversation, 1);

    const list = (await api("/api/conversations")).data.items;
    assert.deepEqual(list.map((c: any) => c.id), [b.conversation, a.conversation], "newest first");

    const doc = (await api(`/api/conversations/${a.conversation}`)).data;
    assert.deepEqual(doc.turns.map((t: any) => t.text), ["Hello there, how are you today?", "And again"]);
    const reply = doc.turns[1].events.filter((e: any) => e.t === "text");
    assert.equal(reply.length, 1, "text deltas are merged");
    assert.match(reply[0].text, /turn 2: And again/);
    assert.ok(doc.turns[1].events.some((e: any) => e.t === "result" && e.ok));

    assert.equal((await api(`/api/conversations/${a.conversation}`, { method: "PATCH", body: JSON.stringify({ archived: true }) })).status, 200);
    assert.equal((await api("/api/conversations")).data.items.find((c: any) => c.id === a.conversation).archived, true);
    await chat("Back to it", a.conversation);
    const back = await stored(a.conversation, 3);
    assert.equal(back.archived, undefined, "talking in an archived conversation brings it back");

    assert.equal((await api(`/api/conversations/${b.conversation}`, { method: "DELETE" })).status, 200);
    assert.equal((await api(`/api/conversations/${b.conversation}`)).status, 404);
    assert.ok(!(await readdir(server.conversations.dir)).includes(b.conversation), "its turns are gone");
    assert.equal((await api("/api/conversations/..%2F..%2Fx")).status, 404, "ids are checked");
  } finally {
    await close();
  }
});

test("conversations: made private by hand, after some turns or before the first", async () => {
  const { server, api, chat, stored, close } = await setup();
  try {
    const later = await chat("Some ordinary talk");
    await stored(later.conversation, 1);
    assert.equal((await api(`/api/conversations/${later.conversation}/private`, { method: "POST" })).status, 200);
    const info = await stored(later.conversation, 1);
    assert.equal(info.private, true);
    assert.equal(info.title, null);
    assert.deepEqual(await readdir(path.join(server.conversations.dir, later.conversation)), ["0001.age"]);
    assert.equal((await api(`/api/conversations/${later.conversation}`)).status, 423);

    // Before the first message: the title and every turn are encrypted from the start.
    const id = "fresh-conversation-1";
    assert.equal((await api(`/api/conversations/${id}/private`, { method: "POST" })).status, 200);
    assert.ok(!(await api("/api/conversations")).data.items.some((c: any) => c.id === id), "not listed until something's said");
    const first = await chat("A secret first message", id);
    assert.match(first.said, /^turn 1: A secret first message/, "no talk of an earlier conversation");
    const fresh = await stored(id, 1);
    assert.equal(fresh.private, true);
    assert.equal(fresh.title, null);
    assert.ok(!(await readFile(path.join(server.conversations.dir, "index.json"), "utf8")).includes("secret first"));
    assert.deepEqual(await readdir(path.join(server.conversations.dir, id)), ["0001.age"]);

    assert.equal((await api("/api/unlock", { method: "POST", body: JSON.stringify({ passphrase: PASSPHRASE }) })).data.status, "unlocked");
    assert.equal((await api(`/api/conversations/${id}`)).data.info.title, "A secret first message");
  } finally {
    await close();
  }
});

test("conversations: one that touched private data is encrypted, and needs an unlock to read", async () => {
  const { v, server, api, chat, stored, close } = await setup();
  try {
    const plain = await chat("Just a public question");
    await stored(plain.conversation, 1);

    const c = await chat("Something before the private part");
    await stored(c.conversation, 1);
    const folder = path.join(server.conversations.dir, c.conversation);
    assert.deepEqual(await readdir(folder), ["0001.json"]);

    // Writing a private entry while locked makes the conversation private.
    await chat(`call create_entry {"title":"Talked with Theo","body":"Just for me.","private":true}`, c.conversation);
    const info = await stored(c.conversation, 2);
    assert.equal(info.private, true);
    assert.equal(info.title, null, "no title while locked");
    assert.deepEqual((await readdir(folder)).sort(), ["0001.age", "0002.age"], "earlier turns are encrypted too");
    const raw = await readFile(path.join(server.conversations.dir, "index.json"), "utf8");
    assert.ok(!raw.includes("Something before"), "the index doesn't keep its title in the clear");

    assert.equal((await api(`/api/conversations/${c.conversation}`)).status, 423);
    assert.equal((await api(`/api/conversations/${plain.conversation}`)).status, 200, "other conversations stay readable");

    assert.equal((await api("/api/unlock", { method: "POST", body: JSON.stringify({ passphrase: PASSPHRASE }) })).data.status, "unlocked");
    const doc = (await api(`/api/conversations/${c.conversation}`)).data;
    assert.equal(doc.info.title, "Something before the private part");
    assert.deepEqual(doc.turns.map((t: any) => t.text.slice(0, 9)), ["Something", "call crea"]);

    // A tool call while unlocked makes a conversation private too.
    const u = await chat("Anything while unlocked");
    assert.equal((await stored(u.conversation, 1)).private, true);

    v.session.lock();
    assert.equal((await api(`/api/conversations/${c.conversation}`)).status, 423, "locking forgets what was decrypted");
  } finally {
    await close();
  }
});

test("conversations: Claude gets what was said when it no longer holds the conversation", async () => {
  const { server, api, chat, close } = await setup({ worker: false });
  const worker = async (p: string, init: RequestInit = {}) => {
    const res = await fetch(`${server.origin}${p}`, { ...init, headers: { Authorization: `Bearer ${server.workerToken}`, "Content-Type": "application/json" } });
    return res.status === 200 ? res.json() as any : null;
  };
  const answer = async (job: any, text: string) => {
    await worker(`/worker/jobs/${job.id}/events`, { method: "POST", body: JSON.stringify({ events: [{ t: "text", text }] }) });
    await worker(`/worker/jobs/${job.id}/done`, { method: "POST", body: JSON.stringify({ ok: true }) });
  };
  try {
    const first = chat("What's my sister's name?");
    const j1 = await worker("/worker/next");
    assert.equal(j1.history, undefined, "nothing said before");
    await answer(j1, "Her name is Ana.");
    const { conversation } = await first;
    for (let i = 0; i < 100 && (await api("/api/conversations")).data.items[0]?.turns !== 1; i++) await new Promise((r) => setTimeout(r, 20));

    const second = chat("And her birthday?", conversation);
    const j2 = await worker("/worker/next");
    assert.equal(j2.history, undefined, "Claude still holds it");
    await answer(j2, "June 3.");
    await second;

    await worker(`/worker/conversations/${conversation}/closed`, { method: "POST" });
    for (let i = 0; i < 100 && (await api("/api/conversations")).data.items[0]?.turns !== 2; i++) await new Promise((r) => setTimeout(r, 20));
    const third = chat("Thanks!", conversation);
    const j3 = await worker("/worker/next");
    assert.deepEqual(j3.history, [{ text: "What's my sister's name?", reply: "Her name is Ana." }, { text: "And her birthday?", reply: "June 3." }]);
    await answer(j3, "You're welcome.");
    await third;
  } finally {
    await server.stop();
  }
});

test("conversations: after a lock, Claude gets the private start it was told it couldn't have", async () => {
  const { v, server, api, chat, close } = await setup({ worker: false });
  const worker = async (p: string, init: RequestInit = {}) => {
    const res = await fetch(`${server.origin}${p}`, { ...init, headers: { Authorization: `Bearer ${server.workerToken}`, "Content-Type": "application/json" } });
    return res.status === 200 ? res.json() as any : null;
  };
  const turn = async (text: string, reply: string, conversation?: string) => {
    const sent = chat(text, conversation);
    const job = await worker("/worker/next");
    await worker(`/worker/jobs/${job.id}/events`, { method: "POST", body: JSON.stringify({ events: [{ t: "text", text: reply }] }) });
    await worker(`/worker/jobs/${job.id}/done`, { method: "POST", body: JSON.stringify({ ok: true }) });
    const { conversation: id } = await sent;
    const turns = (await server.conversations.count(id)) + 1;
    for (let i = 0; i < 100 && (await server.conversations.count(id)) < turns; i++) await new Promise((r) => setTimeout(r, 20));
    return { job, id };
  };
  try {
    assert.equal((await api("/api/unlock", { method: "POST", body: JSON.stringify({ passphrase: PASSPHRASE }) })).data.status, "unlocked");
    const { id } = await turn("My PIN is 4242", "Noted.");
    await api(`/api/conversations/${id}/private`, { method: "POST" });
    await worker(`/worker/conversations/${id}/closed`, { method: "POST" }); // Claude went idle

    v.session.lock();
    const locked = await turn("What else?", "I can't see the start; it's locked.", id);
    assert.equal(locked.job.history, "locked");

    assert.equal((await api("/api/unlock", { method: "POST", body: JSON.stringify({ passphrase: PASSPHRASE }) })).data.status, "unlocked");
    const after = await turn("What's my PIN?", "4242.", id);
    assert.deepEqual(after.job.history, [{ text: "My PIN is 4242", reply: "Noted." }], "only the part Claude was missing");
    assert.equal(after.job.history_earlier, true);

    const next = await turn("Thanks", "Any time.", id);
    assert.equal(next.job.history, undefined, "sent once");
  } finally {
    await close();
  }
});

test("conversations: stored events and the resume preamble", () => {
  assert.deepEqual(compactEvents([
    { t: "status", text: "Queued" }, { t: "text", text: "a" }, { t: "text", text: "b" },
    { t: "tool", name: "search" }, { t: "text", text: "c" }, { t: "result", ok: true },
  ]), [{ t: "text", text: "ab" }, { t: "tool", name: "search" }, { t: "text", text: "c" }, { t: "result", ok: true }]);

  assert.equal(userMessage("hi"), "hi");
  const resumed = userMessage("and then?", false, [{ text: "first", reply: "one" }]);
  assert.match(resumed, /continues an earlier conversation/);
  assert.match(resumed, /User: first\n\nllacer: one/);
  assert.ok(resumed.endsWith("and then?"));
  assert.match(userMessage("x", true, "locked"), /private and the vault is locked[\s\S]*\[voice\] x$/);
  const earlier = userMessage("and now?", false, [{ text: "first", reply: "one" }], undefined, true);
  assert.match(earlier, /unlocked now[\s\S]*before the part you have/);
  assert.match(earlier, /User: first\n\nllacer: one[\s\S]*and now\?$/);

  const long = Array.from({ length: 50 }, (_, i) => ({ text: `q${i}`, reply: "r".repeat(2000) }));
  const cut = userMessage("next", false, long);
  assert.match(cut, /the most recent part/);
  assert.ok(cut.includes("User: q49") && !cut.includes("User: q0\n"));
});
