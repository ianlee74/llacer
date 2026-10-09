import assert from "node:assert/strict";
import { existsSync, openSync, readFileSync, statSync, writeFileSync, writeSync, closeSync } from "node:fs";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { Vault } from "../src/core/vault.ts";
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
    const v = new Vault(root, { indexPath: index });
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

test("index repair: a damaged file another process holds falls back to memory", { skip: process.platform !== "win32" && "renaming an open file works outside Windows" }, async () => {
  const { root, index } = await seeded();
  const holder = new DatabaseSync(index); // stands in for another llacer process
  const log: string[] = [];
  const v = await reopen(root, index, log).open();
  const store = v.store as any;
  const real = store.db;
  const malformed = () => { throw Object.assign(new Error("database disk image is malformed"), { errcode: 11 }); };
  store.db = { prepare: malformed, exec: malformed, close: () => real.close() };
  assert.ok(Array.isArray(v.search("tacos")));
  assert.match(log.at(-1)!, /another llacer process has it open/);
  await v.refresh();
  assert.ok(v.search("tacos").length, "the in-memory index is filled from the files");
  assert.ok(!existsSync(index + ".corrupt"));
  v.close();
  holder.close();
});

test("isCorrupt: SQLite's corrupt and not-a-database codes only", () => {
  assert.ok(isCorrupt({ errcode: 11 }));
  assert.ok(isCorrupt({ errcode: 267 })); // SQLITE_CORRUPT_VTAB
  assert.ok(isCorrupt({ errcode: 26 }));
  assert.ok(!isCorrupt({ errcode: 5, message: "database is locked" }));
  assert.ok(isCorrupt(new Error("database disk image is malformed")));
  assert.ok(!isCorrupt(new Error("no such table: docs")));
});
