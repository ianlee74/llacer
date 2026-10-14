import assert from "node:assert/strict";
import { existsSync, openSync, readFileSync, statSync, writeFileSync, writeSync, closeSync } from "node:fs";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { LocalVault } from "../src/core/vault.ts";
import { isCorrupt } from "../src/core/store.ts";
import { indexPathOf, tempVault } from "./helpers.ts";

/** A vault with a few entries, closed, so its index file is on disk. */
async function seeded() {
  const v = await tempVault();
  await v.createEntry({ title: "Lunch with Priya", occurred: "2026-09-01", body: "Tacos at the harbor." });
  await v.createEntry({ title: "Kayaking", occurred: "2026-09-02", body: "Paddled to the lighthouse." });
  v.close();
  return { root: v.root, index: indexPathOf(v) };
}

/** Opens the vault again, collecting repair notices (those at open go to stderr, before `log` is set). */
const reopen = (root: string, index: string, log: string[]) => {
  const err = console.error;
  console.error = (m: string) => log.push(m);
  try {
    const v = new LocalVault(root, { indexPath: index });
    v.store.log = (m) => log.push(m);
    return v;
  } finally {
    console.error = err;
  }
};

test("index repair: a file that isn't a database is moved aside and rebuilt", async () => {
  const { root, index } = await seeded();
  writeFileSync(index, "x".repeat(8192));
  const log: string[] = [];
  const v = await reopen(root, index, log).open();
  assert.equal(v.store.repairs, 1);
  assert.match(log[0], /damaged.*Moved it to .*\.corrupt/);
  assert.equal(readFileSync(index + ".corrupt", "utf8"), "x".repeat(8192), "the damaged copy is kept");
  assert.equal(v.allEntries().length, 2, "rebuilt from the files");
  assert.ok(v.search("lighthouse").length, "search works again");
  v.close();
  const again = await reopen(root, index, log).open();
  assert.equal(again.store.repairs, 0, "the rebuilt index is sound");
  again.close();
});

test("index repair: a scribbled page fails quick_check at open", async () => {
  const { root, index } = await seeded();
  const pages = statSync(index).size / 4096;
  assert.ok(pages > 2);
  const fd = openSync(index, "r+");
  for (let p = 1; p < pages; p++) writeSync(fd, Buffer.alloc(4096, 0xa5), 0, 4096, p * 4096); // every page but the header
  closeSync(fd);
  const log: string[] = [];
  const v = await reopen(root, index, log).open();
  assert.equal(v.store.repairs, 1);
  assert.equal(v.allEntries().length, 2);
  assert.ok(v.search("tacos").length);
  v.close();
});

test("index repair: corruption reported while running replaces the index and the call still works", async () => {
  const { root, index } = await seeded();
  const log: string[] = [];
  const v = await reopen(root, index, log).open();
  const store = v.store as any;
  store.db.close();
  const malformed = () => { throw Object.assign(new Error("database disk image is malformed"), { errcode: 11 }); };
  store.db = { prepare: malformed, exec: malformed, close() {} };
  const e = await v.createEntry({ title: "Sailing", occurred: "2026-09-03", body: "Windy." });
  assert.equal(v.store.repairs, 1);
  assert.ok(existsSync(index + ".corrupt"));
  await v.refresh(); // everything else is written into the new index
  assert.ok(v.search("lighthouse").length && v.search("windy").length);
  assert.equal(v.getEntry(e.id)?.meta.title, "Sailing");
  v.close();
  const db = new DatabaseSync(index, { readOnly: true });
  assert.equal((db.prepare("SELECT count(*) AS n FROM docs WHERE kind = 'journal'").get() as any).n, 3, "the new file holds every entry");
  db.close();
});

const onlyWindows = { skip: process.platform !== "win32" && "renaming an open file works outside Windows" };

/** A vault whose index is reported damaged while `holder` (standing in for another llacer process) has the file open. */
async function stuck() {
  const { root, index } = await seeded();
  const holder = new DatabaseSync(index);
  const log: string[] = [];
  const v = await reopen(root, index, log).open();
  const store = v.store as any;
  const real = store.db;
  const malformed = () => { throw Object.assign(new Error("database disk image is malformed"), { errcode: 11 }); };
  store.db = { prepare: malformed, exec: malformed, close: () => real.close() };
  assert.ok(Array.isArray(v.search("tacos")));
  assert.match(log.at(-1)!, /another llacer process has it open/);
  return { v, store, holder, index, log };
}

test("index repair: a damaged file another process holds falls back to memory", onlyWindows, async () => {
  const { v, store, holder, index } = await stuck();
  await v.refresh();
  assert.ok(v.search("tacos").length, "the in-memory index is filled from the files");
  assert.ok(!existsSync(index + ".corrupt"));
  store.stuck.lastTry = 0;
  await v.refresh(); // still held: stays in memory
  assert.ok(store.stuck && !existsSync(index + ".corrupt"));
  v.close();
  holder.close();
});

test("index repair: once the other process lets go, the next refresh moves the file aside", onlyWindows, async () => {
  const { v, store, holder, index, log } = await stuck();
  await v.refresh();
  holder.close();
  await v.refresh();
  assert.ok(store.stuck, "not before a minute has passed");
  store.stuck.lastTry = 0;
  await v.refresh();
  assert.equal(store.stuck, undefined);
  assert.match(log.at(-1)!, /back on disk/);
  assert.ok(existsSync(index + ".corrupt"));
  assert.ok(v.search("lighthouse").length);
  v.close();
  const db = new DatabaseSync(index, { readOnly: true });
  assert.equal((db.prepare("SELECT count(*) AS n FROM docs WHERE kind = 'journal'").get() as any).n, 2, "rebuilt on disk");
  db.close();
});

test("index repair: the last process holding the damaged file moves it aside as it closes", onlyWindows, async () => {
  const { v, holder, index } = await stuck();
  holder.close();
  v.close();
  assert.ok(existsSync(index + ".corrupt") && !existsSync(index));
});

test("index repair: a stuck process takes up the index another process already rebuilt", onlyWindows, async () => {
  const { v, store, holder, index } = await stuck();
  await v.refresh();
  holder.close();
  const other = await reopen(v.root, index, []).open(); // stands in for a newly started process that repaired it
  await other.createEntry({ title: "Sailing", occurred: "2026-09-03", body: "Windy." });
  other.close();
  assert.ok(!existsSync(index + ".corrupt"), "the stand-in found nothing wrong: it's the same file, only the stuck process saw damage");
  store.stuck.ino = -1; // as if the damaged file had been replaced
  store.stuck.lastTry = 0;
  await v.refresh();
  assert.equal(store.stuck, undefined);
  assert.ok(!existsSync(index + ".corrupt"), "the replacement isn't moved aside");
  assert.ok(v.search("windy").length);
  v.close();
});

test("isCorrupt: SQLite's corrupt and not-a-database codes only", () => {
  assert.ok(isCorrupt({ errcode: 11 }));
  assert.ok(isCorrupt({ errcode: 267 })); // SQLITE_CORRUPT_VTAB
  assert.ok(isCorrupt({ errcode: 26 }));
  assert.ok(!isCorrupt({ errcode: 5, message: "database is locked" }));
  assert.ok(isCorrupt(new Error("database disk image is malformed")));
  assert.ok(!isCorrupt(new Error("no such table: docs")));
});
