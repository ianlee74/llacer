import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { generateKeypair, protectIdentity } from "../src/core/crypto.ts";
import { UnlockPrompt, type UnlockTarget } from "../src/core/unlock.ts";
import type { LocalVault } from "../src/core/vault.ts";
import { tempVault } from "./helpers.ts";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";

// The keyring and passkey unlock live in the app folder: a throwaway one, not this PC's.
process.env.LLACER_DATA = mkdtempSync(path.join(os.tmpdir(), "llacer-data-"));

/** A vault with its own key, protected by `passphrase`, and one private entry. */
async function privateVault(passphrase: string): Promise<LocalVault> {
  const { identity, recipient } = await generateKeypair();
  const v = await tempVault({ recipient });
  await writeFile(v.identityPath, await protectIdentity(identity, passphrase));
  await v.createEntry({ title: `Secret ${passphrase}`, body: "hidden", occurred: "2024-01-01" }, { private: true });
  return v;
}

test("unlock: one passphrase opens every vault that shares it; the others stay locked until asked", async () => {
  const personal = await privateVault("shared words here");
  const work = await privateVault("shared words here");
  const demo = await privateVault("a different phrase");
  const plain = await tempVault(); // no private tier at all
  const targets: UnlockTarget[] = [
    { id: "personal", name: "Personal", kind: "folder", vault: personal },
    { id: "work", name: "Work", kind: "folder", vault: work },
    { id: "demo", name: "Demo", kind: "folder", vault: demo },
    { id: "plain", name: "Plain", kind: "folder", vault: plain },
  ];
  const prompt = new UnlockPrompt(() => targets, { open: () => {} });
  const unlocks: string[][] = [];
  prompt.onUnlock = (_via, _ttl, vaults) => unlocks.push(vaults);

  const wrong = await prompt.submit("nope nope nope");
  assert.deepEqual(wrong, { ok: false, error: "That passphrase doesn't open any locked vault." });

  const first = await prompt.submit("shared words here");
  assert.equal(first.ok, true);
  assert.deepEqual(first.ok && [first.unlocked, first.still_locked, first.private_entries], [["personal", "work"], ["demo"], 2]);
  assert.ok(personal.session.unlocked && work.session.unlocked && !demo.session.unlocked);
  assert.equal(personal.allEntries().length, 1, "private data is loaded");

  // Asking again for the vault the first passphrase didn't open.
  const wrongForDemo = await prompt.submit("shared words here", { vault: "demo" });
  assert.equal(wrongForDemo.ok, false, "a passphrase is tried only on the vault asked for");
  const second = await prompt.submit("a different phrase", { vault: "demo" });
  assert.deepEqual(second.ok && [second.unlocked, second.still_locked], [["demo"], []]);
  assert.deepEqual(unlocks, [["personal", "work"], ["demo"]]);
  assert.deepEqual(await prompt.request(10), { status: "unlocked" }, "nothing left to unlock");
});

test("unlock: wrong tries count only when nothing unlocked, and a single vault reads as before", async () => {
  const v = await privateVault("only this one");
  const prompt = new UnlockPrompt(v, { open: () => {} });
  for (let i = 0; i < 4; i++) assert.deepEqual(await prompt.submit("wrong"), { ok: false, error: "That isn't the vault passphrase." });
  const ok = await prompt.submit("only this one");
  assert.deepEqual(ok, { ok: true, private_entries: 1, ttl_minutes: 15 }, "no vault lists for one vault");
  v.session.lock();
  for (let i = 0; i < 4; i++) await prompt.submit("wrong");
  assert.equal((await prompt.submit("wrong") as any).error, "Too many wrong passphrases. Try again in a minute.");
});

test("unlock page: a passphrase that opens some vaults keeps the page open for the rest", async () => {
  const a = await privateVault("first passphrase");
  const b = await privateVault("second passphrase");
  let url = "";
  const prompt = new UnlockPrompt(() => [{ id: "a", name: "Alpha", kind: "folder", vault: a }, { id: "b", name: "Beta", kind: "folder", vault: b }], { open: (u) => { url = u; } });
  const waiting = prompt.request(5_000);
  while (!url) await new Promise((r) => setTimeout(r, 10));
  const page = await (await fetch(url)).text();
  assert.match(page, /\(Alpha, Beta\)/);
  const post = (passphrase: string) => fetch(url, { method: "POST", body: new URLSearchParams({ passphrase }) }).then((r) => r.text());

  assert.match(await post("first passphrase"), /Alpha unlocked for 15 minutes\. Beta uses a different passphrase/);
  const res = await waiting;
  assert.deepEqual([res.status, res.unlocked, res.still_locked], ["unlocked", ["a"], ["b"]], "the waiting agent hears about it");
  assert.ok(prompt.pending, "the page is still open for Beta");
  assert.match(await post("second passphrase"), /Beta unlocked for 15 minutes\. You can close this tab/);
  assert.ok(a.session.unlocked && b.session.unlocked);
});
