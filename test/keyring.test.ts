import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { generateKeypair, protectIdentity } from "../src/core/crypto.ts";
import * as keyring from "../src/core/keyring.ts";
import { UnlockPrompt, type UnlockTarget } from "../src/core/unlock.ts";
import { tempVault } from "./helpers.ts";

/** A vault with a private tier whose identity file opens with `passphrase`. */
async function privateBrain(passphrase: string) {
  const keys = await generateKeypair();
  const v = await tempVault({ recipient: keys.recipient });
  await writeFile(v.identityPath, await protectIdentity(keys.identity, passphrase));
  return { vault: v, keys };
}

test("keyring: passphrases are kept under one key and read back with its identity; rekeying moves them", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "llacer-keyring-"));
  const a = await generateKeypair();
  const b = await generateKeypair();
  assert.deepEqual(await keyring.stored(dir), []);
  await keyring.remember("work", "work words", a.recipient, dir);
  await keyring.remember("demo", "demo words", a.recipient, dir);
  assert.deepEqual(await keyring.stored(dir), ["demo", "work"]);
  assert.equal(keyring.remembered("work", dir), true);
  const got = await keyring.recall(["work", "demo", "none"], a.identity, dir);
  assert.deepEqual([...got.passphrases], [["work", "work words"], ["demo", "demo words"]]);
  assert.deepEqual(got.unreadable, []);
  // Another key can't read them.
  const other = await keyring.recall(["work"], b.identity, dir);
  assert.equal(other.passphrases.size, 0);
  assert.deepEqual(other.unreadable, ["work"]);
  // The default brain changes: with the old identity they're re-encrypted to the new key…
  assert.deepEqual(await keyring.rekey(a.identity, b.recipient, dir), { kept: ["demo", "work"], forgotten: [] });
  assert.equal((await keyring.recall(["work"], b.identity, dir)).passphrases.get("work"), "work words");
  // …without it, they're forgotten.
  assert.deepEqual(await keyring.rekey(null, a.recipient, dir), { kept: [], forgotten: ["demo", "work"] });
  assert.deepEqual(await keyring.stored(dir), []);
  assert.equal(await keyring.forget("work", dir), false);
});

test("unlock: the default brain's passphrase unlocks the brains whose passphrases are remembered", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "llacer-keyring-"));
  const personal = await privateBrain("home words");
  const work = await privateBrain("work words");
  const demo = await privateBrain("demo words");
  let remoteUnlocks: string[] = [];
  let remoteLocked = true;
  const targets: UnlockTarget[] = [
    { id: "personal", name: "Personal", kind: "folder", vault: personal.vault },
    { id: "work", name: "Work", kind: "folder", vault: work.vault },
    { id: "demo", name: "Demo", kind: "folder", vault: demo.vault },
    {
      id: "laptop", name: "Laptop", kind: "remote",
      locked: () => remoteLocked,
      unlock: async (pass) => {
        remoteUnlocks.push(pass);
        if (pass !== "laptop words") throw new Error("That isn't the vault passphrase.");
        remoteLocked = false;
        return 15;
      },
    },
  ];
  const prompt = new UnlockPrompt(() => targets, { open: () => {}, defaultId: () => "personal", keyringDir: dir });
  assert.equal(prompt.canRemember, true);

  // Nothing remembered yet: the home passphrase opens the personal brain; the rest are asked for.
  let r = await prompt.submit("home words");
  assert.ok(r.ok);
  assert.deepEqual(r.unlocked, ["personal"]);
  assert.deepEqual(r.still_locked, ["work", "demo", "laptop"]);
  // Each other brain's passphrase, remembered as it's typed (the remote one goes over its link).
  r = await prompt.submit("work words", { brain: "work", remember: true });
  assert.ok(r.ok && r.remembered === true);
  r = await prompt.submit("laptop words", { brain: "laptop", remember: true });
  assert.ok(r.ok && r.remembered === true);
  assert.deepEqual(r.unlocked, ["laptop"]);
  r = await prompt.submit("demo words", { brain: "demo" }); // not remembered
  assert.ok(r.ok && r.remembered === undefined);
  assert.deepEqual(await keyring.stored(dir), ["laptop", "work"]);
  // The default brain's own passphrase is never kept.
  assert.equal(await prompt.remember("personal", "home words"), false);

  // Lock everything: now the home passphrase opens personal, work and the laptop; demo is asked for.
  for (const t of targets) if (t.kind === "folder") t.vault.session.lock();
  remoteLocked = true;
  remoteUnlocks = [];
  r = await prompt.submit("home words");
  assert.ok(r.ok);
  assert.deepEqual(r.unlocked, ["personal", "work", "laptop"]);
  assert.deepEqual(r.still_locked, ["demo"]);
  assert.deepEqual(remoteUnlocks, ["home words", "laptop words"], "the typed passphrase is tried first, then the remembered one");

  // A remembered passphrase that stopped working is reported; the brain stays locked and is asked for.
  await keyring.remember("work", "stale", personal.keys.recipient, dir);
  for (const t of targets) if (t.kind === "folder") t.vault.session.lock();
  remoteLocked = true;
  r = await prompt.submit("home words");
  assert.ok(r.ok);
  assert.deepEqual(r.unlocked, ["personal", "laptop"]);
  assert.deepEqual(r.still_locked, ["work", "demo"]);
  assert.deepEqual(r.forgotten, ["work"]);

  // The default brain locked: the remembered passphrases can't be read, so another brain's own passphrase is all that works.
  for (const t of targets) if (t.kind === "folder") t.vault.session.lock();
  remoteLocked = true;
  r = await prompt.submit("demo words");
  assert.ok(r.ok);
  assert.deepEqual(r.unlocked, ["demo"]);
  assert.deepEqual(r.still_locked, ["personal", "work", "laptop"]);
  // A remote brain that can't be reached is reported, and a wrong passphrase for it says so.
  for (const t of targets) if (t.kind === "folder") t.vault.session.lock();
  targets[3] = { ...targets[3], kind: "remote", locked: () => true, unlock: async () => { const { LinkError } = await import("../src/core/link.ts"); throw new LinkError("Can't reach it", { offline: true }); } } as UnlockTarget;
  r = await prompt.submit("home words");
  assert.ok(r.ok);
  assert.deepEqual(r.unreachable, ["laptop"]);
  const bad = await prompt.submit("nope", { brain: "laptop" });
  assert.ok(!bad.ok && /can't be reached/.test(bad.error));
  for (const v of [personal, work, demo]) v.vault.close();
});
