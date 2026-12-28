// A linked vault's catalogue (core/remote.ts) and its private entries: listed only while the
// vault's own computer is unlocked, and never written to this one's disk. The link itself is
// stubbed here; test/links.test.ts runs it between two servers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { generateKeypair } from "../src/core/crypto.ts";
import { LinkError } from "../src/core/link.ts";
import { RemoteVault, catalogueOf, type Catalogue } from "../src/core/remote.ts";
import { tempVault } from "./helpers.ts";

const TITLE = "Zanzibar severance talk";
const SOURCE = "gmail:zanzibar-1";
const REF = { id: "work", name: "Work" };
const DEF = { ...REF, url: "http://127.0.0.1:9", token: `llk1.3f9a1c20.${"a".repeat(43)}` };

/** A vault with one public and one private entry, its catalogue locked and unlocked, and a stand-in for its server. */
async function setup() {
  const keys = await generateKeypair();
  const vault = await tempVault({ recipient: keys.recipient });
  await vault.createEntry({ title: "Acme kickoff", body: "Hello.", occurred: "2024-07-01", tags: ["work"] });
  const priv = await vault.createEntry({ title: TITLE, body: "raise", occurred: "2024-07-02", tags: ["pay"], follow_ups: ["Ask for Zanzibar"], sources: [{ type: "gmail", ref: SOURCE }] } as any, { private: true });
  const locked = await catalogueOf(vault, REF);
  vault.session.unlock(keys.identity, 15);
  await vault.loadPrivate();
  const unlocked = await catalogueOf(vault, REF);
  assert.ok(unlocked.entries.some((e) => e.meta.title === TITLE), "sent while unlocked there");
  vault.close();
  const file = path.join(await mkdtemp(path.join(os.tmpdir(), "llacer-remote-")), "remote-work.sqlite");
  const server = { now: null as Catalogue | null, asked: [] as (string | undefined)[] };
  /** This computer's llacer, as started anew on the same file. */
  const start = () => {
    const r = new RemoteVault(DEF, file, { log: () => {} });
    (r.client as any).call = async (_op: string, args: any) => {
      if (!server.now) throw new LinkError("Can't reach it.", { offline: true });
      server.asked.push(args?.since);
      return structuredClone(args?.since === server.now.version ? { version: server.now.version, unchanged: true } : server.now);
    };
    return r;
  };
  return { id: priv.id, locked, unlocked, file, server, start };
}

async function hidden(r: RemoteVault, id: string) {
  assert.equal(r.session.unlocked, false);
  assert.deepEqual(r.allEntries().map((e) => e.meta.title), ["Acme kickoff"]);
  assert.equal(r.getEntry(id), undefined);
  assert.deepEqual(r.findBySource(SOURCE), []);
  assert.ok(!JSON.stringify([r.allTopics(), await r.todos.all(), r.tags.tags]).includes("Zanzibar"));
}

function listed(r: RemoteVault, id: string) {
  assert.equal(r.session.unlocked, true);
  assert.equal(r.getEntry(id)?.meta.title, TITLE);
  assert.ok(r.allEntries().some((e) => e.meta.id === id));
  assert.ok(!r.allEntries(false).some((e) => e.meta.id === id));
  assert.deepEqual(r.findBySource(SOURCE).map((e) => e.id), [id]);
}

/** The file as an llacer from before private entries were left out wrote it. */
function writeOldFile(file: string, source: string, ...cats: Catalogue[]) {
  const db = new DatabaseSync(file);
  db.exec("CREATE TABLE IF NOT EXISTS info (key TEXT PRIMARY KEY, value TEXT)");
  const put = db.prepare("INSERT OR REPLACE INTO info VALUES (?, ?)");
  for (const cat of cats) {
    for (const [k, v] of Object.entries({ source, version: cat.version, fetched_at: "2026-12-01T00:00:00.000Z", catalogue: JSON.stringify(cat) })) put.run(k, v);
  }
  db.close();
}

const SOURCE_KEY = `${DEF.url}#3f9a1c20`;
const onDisk = async (file: string) => (await readFile(file)).includes("Zanzibar");

test("linked vault: private entries aren't saved here, nor listed after a restart with the other computer off", async () => {
  const s = await setup();
  s.server.now = s.unlocked;
  const first = s.start();
  await first.sync();
  listed(first, s.id);
  assert.equal(await onDisk(s.file), false, "not in the file");

  s.server.now = null;
  const again = s.start();
  again.load();
  assert.ok(again.ready);
  await hidden(again, s.id);
  first.session.set("locked", 0); // its timer
});

test("linked vault: after a restart, private entries come back while the other computer is still unlocked", async () => {
  const s = await setup();
  s.server.now = s.unlocked;
  await s.start().sync();
  for (const poll of [true, false]) {
    const again = s.start();
    again.load();
    // As the long poll asks (since the version here), and as VaultSet.open does (no since).
    await again.sync(poll ? { since: again.version, wait: 25 } : {});
    listed(again, s.id);
  }
});

test("linked vault: what's kept while locked is just what its server sends while locked", async () => {
  const s = await setup();
  s.server.now = s.unlocked;
  await s.start().sync();
  const again = s.start();
  again.load();
  assert.equal(again.version, s.locked.version, "so to-dos, tags and topics give away nothing more");
  s.server.now = s.locked;
  assert.equal(await again.sync({ since: again.version }), false, "and nothing is fetched again");
  await hidden(again, s.id);
});

test("linked vault: private entries go when the unlock runs out with the link down, and come back with it", async () => {
  const s = await setup();
  s.server.now = { ...s.unlocked, unlock_seconds_left: 1 };
  const r = s.start();
  await r.sync();
  listed(r, s.id);
  const key = r.changeKey();
  s.server.now = null;
  await new Promise((resolve) => setTimeout(resolve, 1_100));
  await hidden(r, s.id);
  assert.notEqual(r.changeKey(), key);
  // Still (or again) unlocked there, with the very same catalogue version.
  s.server.now = s.unlocked;
  await r.sync({ since: r.version, wait: 25 });
  listed(r, s.id);
});

test("linked vault: an unlock extended on the other computer is picked up when it would have run out here", async () => {
  const s = await setup();
  s.server.now = { ...s.unlocked, unlock_seconds_left: 1 };
  const r = s.start();
  await r.sync();
  // A long poll that is waiting: nothing changes there but the time left.
  const call = (r.client as any).call;
  (r.client as any).call = (op: string, args: any, o: any) => (args?.wait ? new Promise((_, no) => o.signal.addEventListener("abort", () => no(new Error("aborted")))) : call(op, args));
  r.start();
  try {
    s.server.now = s.unlocked;
    await new Promise((resolve) => setTimeout(resolve, 1_200)); // past what it had left at first
    for (let i = 0; i < 100 && !r.session.unlocked; i++) await new Promise((resolve) => setTimeout(resolve, 50));
    listed(r, s.id);
  } finally {
    r.stop();
  }
});

test("linked vault: a catalogue that says locked lists no private entries, even if its server sent some", async () => {
  const s = await setup();
  s.server.now = { ...s.unlocked, private_tier: "locked", unlock_seconds_left: 0 };
  const r = s.start();
  await r.sync();
  await hidden(r, s.id);
});

test("linked vault: private entries in a file from an earlier version aren't listed, and are removed from it", async () => {
  const s = await setup();
  // Saved while unlocked; and saved while unlocked, then again while locked (the first lingers in free pages).
  const padded = { ...s.unlocked, entries: [...s.unlocked.entries, ...Array.from({ length: 200 }, () => s.unlocked.entries[1])] };
  for (const cats of [[s.unlocked], [padded, s.locked]]) {
    const { file } = s;
    writeOldFile(file, SOURCE_KEY, ...cats);
    assert.equal(await onDisk(file), true);
    const r = s.start();
    r.load();
    await hidden(r, s.id);
    assert.equal(r.status.as_of, "2026-12-01T00:00:00.000Z", "still says how old it is");
    assert.equal(await onDisk(file), false, "gone from the file");
    rmSync(file);
  }
  // A file from another connection isn't used, but is cleaned all the same.
  writeOldFile(s.file, "http://elsewhere#1", s.unlocked);
  const other = s.start();
  other.load();
  assert.equal(other.ready, false);
  assert.equal(await onDisk(s.file), false);
});
