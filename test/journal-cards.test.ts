// What a chat's journal cards stand on: taking an entry (or only what was added to it) back out and
// undoing that, a private one while locked, what GET /api/refs says about them, and Today showing
// what was written that day about another.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { tempVault } from "./helpers.ts";
import { generateKeypair, protectIdentity } from "../src/core/crypto.ts";
import { addDays, localIso } from "../src/core/time.ts";
import { UnlockPrompt } from "../src/core/unlock.ts";
import { addenda } from "../src/core/vault.ts";
import { McpContext } from "../src/mcp/tools.ts";
import { LlacerServer } from "../src/server/server.ts";

const PASSPHRASE = "correct horse battery";

async function setup() {
  process.env.LLACER_DATA = await mkdtemp(path.join(os.tmpdir(), "llacer-data-"));
  const { identity, recipient } = await generateKeypair();
  const v = await tempVault({ recipient });
  await writeFile(v.identityPath, await protectIdentity(identity, PASSPHRASE));
  for (const [slug, title] of [["priya-raman", "Priya Raman"], ["theo", "Theo"]]) await v.upsertTopic({ type: "people", slug, title });
  const context = new McpContext(v, { opened: true, unlock: new UnlockPrompt(v, { open: () => {} }) });
  const server = new LlacerServer(v, { context, webRoot: path.join(process.env.LLACER_DATA, "no-web"), log: () => {} });
  await server.start(0);
  const cookie = (await fetch(server.launchUrl, { redirect: "manual" })).headers.get("set-cookie")!.split(";")[0];
  const api = async (p: string, method = "GET", body?: unknown, csrf = true) => {
    const res = await fetch(`${server.origin}/api${p}`, {
      method, headers: { cookie, "Content-Type": "application/json", ...(csrf ? { "x-llacer": "1" } : {}) }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, data: await res.json() as any };
  };
  const unlock = async () => assert.equal((await api("/unlock", "POST", { passphrase: PASSPHRASE })).status, 200);
  return { v, api, unlock, close: async () => { await server.stop(); v.close(); } };
}
const today = localIso().slice(0, 10);

test("an addendum goes back out alone, with what came with it, and Undo puts it back", async () => {
  const { v, api, close } = await setup();
  try {
    const { id } = await v.createEntry({ title: "Morning walk", occurred: `${today}T00:10`, body: "Around the lake.", people: ["priya-raman"], moments: [{ at: `${today}T00:10`, summary: "Walked" }] });
    const first = (await v.appendToEntry(id, "Theo came along.")).meta.appended!;
    await v.updateEntryMeta(id, { people: ["priya-raman", "theo"], moments: [{ at: `${today}T00:10`, summary: "Walked" }, { at: `${today}T00:20`, summary: "Met Theo" }] });
    const second = (await v.appendToEntry(id, "Saw a heron.")).meta.appended!;
    assert.notEqual(first, second, "each addendum has its own time, even within a second");
    await v.updateEntryMeta(id, { add_tags: ["birds"] });
    assert.deepEqual(addenda((await v.loadEntry(id)).body).map((a) => a.at), [first, second]);

    assert.equal((await api(`/work/entries/${id}/addenda/${encodeURIComponent(first)}`, "DELETE", undefined, false)).status, 403, "needs the CSRF header");
    const gone = await api(`/work/entries/${id}/addenda/${encodeURIComponent(first)}`, "DELETE");
    assert.equal(gone.status, 200);
    let e = await v.loadEntry(id);
    assert.doesNotMatch(e.body, /Theo/);
    assert.match(e.body, /Around the lake\.[\s\S]*Saw a heron\./, "the rest stays, the later addendum too");
    assert.deepEqual(e.meta.people, ["priya-raman"], "whom it brought goes with it");
    assert.deepEqual(e.meta.moments!.map((m) => m.summary), ["Walked"]);
    assert.ok(e.meta.tags.includes("birds"), "what came with the later one stays");
    assert.equal((await api(`/work/entries/${id}/addenda/${encodeURIComponent(first)}`, "DELETE")).status, 404, "once");
    assert.deepEqual((await api(`/refs?entries=${id}`)).data.entries[id].addenda, [second]);

    const back = await api(`/work/entries/${id}/restore`, "POST", { file: gone.data.undo, expected_rev: gone.data.entry.rev });
    assert.equal(back.status, 200);
    e = await v.loadEntry(id);
    assert.match(e.body, /Theo came along\./);
    assert.deepEqual(e.meta.people, ["priya-raman", "theo"]);
    assert.equal(e.meta.moments!.length, 2);

    // Changed meanwhile: Undo doesn't write over that.
    const again = await api(`/work/entries/${id}/addenda/${encodeURIComponent(second)}`, "DELETE");
    await v.appendToEntry(id, "Home by nine.");
    assert.equal((await api(`/work/entries/${id}/restore`, "POST", { file: again.data.undo, expected_rev: again.data.entry.rev })).status, 409);
    assert.match((await v.loadEntry(id)).body, /Home by nine/);
  } finally {
    await close();
  }
});

test("an entry goes to the trash and comes back, and two of one name don't overwrite each other", async () => {
  const { v, api, close } = await setup();
  try {
    const at = `${today}T00:05`;
    const a = await v.createEntry({ title: "Tired today", occurred: at, body: "First.", people: ["theo"] });
    assert.equal((await api(`/work/entries/${a.id}`, "DELETE")).status, 200);
    const b = await v.createEntry({ title: "Tired today", occurred: at, body: "Second." });
    assert.equal((await api(`/work/entries/${b.id}`, "DELETE")).status, 200);
    assert.equal((await readdir(v.p(".llacer", "trash"))).length, 2);
    assert.deepEqual((await api(`/refs?entries=${a.id},${b.id}`)).data.gone, [a.id, b.id]);

    assert.equal((await api(`/work/entries/${a.id}/restore`, "POST", {}, false)).status, 403);
    assert.equal((await api(`/work/entries/${a.id}/restore`, "POST", {})).status, 200);
    assert.equal((await v.loadEntry(a.id)).body.trim(), "First.");
    assert.equal(v.getEntry(b.id), undefined);
    const refs = (await api(`/refs?entries=${a.id},${b.id}`)).data;
    assert.deepEqual(refs.gone, [b.id]);
    assert.deepEqual(refs.entries[a.id].card.links, ["Theo"]);
    assert.equal(refs.entries[a.id].card.created.slice(0, 10), today);
    assert.notEqual((await api(`/work/entries/${a.id}/restore`, "POST", {})).status, 200, "it's already there");
    assert.equal((await api(`/work/entries/01HZZZZZZZZZZZZZZZZZZZZZZZ/restore`, "POST", {})).status, 404);
  } finally {
    await close();
  }
});

test("a private entry saved while locked can be taken out and put back, still sealed", async () => {
  const { v, api, unlock, close } = await setup();
  try {
    const { id, path: rel } = await v.createEntry({ title: "Estimate for the surgery", occurred: `${today}T00:15`, body: "It's a lot." }, { private: true });
    const locked = (await api("/work/today?scope=all")).data;
    assert.equal(locked.locked, true);
    assert.ok(!JSON.stringify(locked).includes(id), "Today says nothing of it while locked, not even that it's there");
    const refs = (await api(`/refs?entries=${id}`)).data;
    assert.deepEqual([refs.entries, refs.gone], [{}, undefined]);

    const r = await api(`/work/entries/${id}`, "DELETE");
    assert.equal(r.status, 200);
    assert.match(r.data.trashed, /\.md\.age$/, "moved as it is, encrypted");
    assert.ok(!existsSync(v.p(rel)));
    assert.deepEqual((await api(`/refs?entries=${id}`)).data.gone, [id]);
    assert.equal((await api(`/work/entries/${id}/restore`, "POST", {})).status, 200);
    assert.ok(existsSync(v.p(rel)));
    assert.equal((await api(`/work/entries/${id}`)).status, 423);

    await unlock();
    const day = (await api("/work/today?scope=all")).data;
    assert.deepEqual(day.entries.map((e: any) => [e.title, e.private]), [["Estimate for the surgery", true]]);
    // Unlocked: out and back in, and it reads at once.
    assert.equal((await api(`/work/entries/${id}`, "DELETE")).status, 200);
    assert.equal((await api(`/work/entries/${id}/restore`, "POST", {})).status, 200);
    assert.equal((await api(`/work/entries/${id}`)).data.body.trim(), "It's a lot.");
  } finally {
    await close();
  }
});

test("Today by entry: what was written that day about another day, research's aside", async () => {
  const { v, api, close } = await setup();
  try {
    const before = addDays(today, -3);
    const late = await v.createEntry({ title: "Dinner at Aldo's", occurred: `${before}T19:00`, occurred_precision: "approx", body: "He's selling the boats." });
    await v.createEntry({ title: "Found in an email", occurred: `${before}T12:00`, author: "agent" });
    await v.createEntry({ title: "Tea", occurred: `${today}T00:01` });
    const ids = (d: any) => d.entries.map((e: any) => e.title).sort();
    const now = (await api("/work/today?scope=all")).data;
    assert.deepEqual(ids(now), ["Dinner at Aldo's", "Tea"]);
    const e = now.entries.find((x: any) => x.id === late.id);
    assert.deepEqual([e.occurred.slice(0, 10), e.created.slice(0, 10)], [before, today], "both dates are kept");
    assert.ok(!now.moments.some((m: any) => m.entry.id === late.id), "it didn't happen today");
    const then = (await api(`/work/today?scope=all&date=${before}`)).data;
    assert.deepEqual(ids(then), ["Dinner at Aldo's", "Found in an email"]);
    assert.ok(then.moments.some((m: any) => m.entry.id === late.id));
    assert.deepEqual(ids((await api("/work/today?scope=work")).data), ["Tea"], "Projects' log keeps to the day itself");
  } finally {
    await close();
  }
});
