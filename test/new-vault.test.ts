// The desktop app's first run (src/core/new-vault.ts), and finding `claude` from a Mac app.
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DEFAULT_VAULT, readRegistry } from "../src/core/app-config.ts";
import { openIdentity, recoveryPhrase } from "../src/core/crypto.ts";
import { LocalVault, isVault } from "../src/core/vault.ts";
import { firstVault, makeVault, needsFirstVault, vaultFolderIn } from "../src/core/new-vault.ts";
import { mergePaths, pathFrom, usualPlaces } from "../desktop/src/mac-path.ts";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "llacer-first-"));
  process.env.LLACER_DATA = path.join(dir, "app");
  delete process.env.LLACER_VAULT;
});

test("first run: makes the vault, its passphrase opens it, and it's the default", { skip: isVault(DEFAULT_VAULT) && "this computer has a vault in ~/llacer" }, async () => {
  assert.equal(needsFirstVault(), true);
  const folder = path.join(dir, "vault"), phrase = recoveryPhrase();
  const def = await firstVault(folder, phrase);
  assert.deepEqual([def.id, def.name, def.path], ["personal", "Personal", folder]);
  assert.equal(readRegistry().default_vault, "personal");
  assert.equal(needsFirstVault(), false);
  const file = await readFile(new LocalVault(folder).identityPath);
  assert.match(await openIdentity(file, phrase), /^AGE-SECRET-KEY-/);
  await assert.rejects(openIdentity(file, recoveryPhrase()));
});

test("first run: a vault that's already there is opened as it is", async () => {
  const folder = path.join(dir, "vault"), phrase = recoveryPhrase();
  await makeVault(folder, phrase);
  await firstVault(folder, recoveryPhrase());
  assert.match(await openIdentity(await readFile(new LocalVault(folder).identityPath), phrase), /^AGE-SECRET-KEY-/, "its passphrase stays");
});

test("a new vault never replaces a private key that's already there", async () => {
  const folder = path.join(dir, "half");
  await mkdir(path.join(folder, ".llacer"), { recursive: true });
  await writeFile(path.join(folder, ".llacer", "identity.age"), "a key");
  await assert.rejects(makeVault(folder, recoveryPhrase()), /already has a private key/);
  assert.equal(await readFile(path.join(folder, ".llacer", "identity.age"), "utf8"), "a key");
  assert.equal(isVault(folder), false);
});

test("a picked folder with other things in it gets a folder for the vault", async () => {
  assert.equal(vaultFolderIn(dir), dir, "empty");
  assert.equal(vaultFolderIn(path.join(dir, "new")), path.join(dir, "new"), "not there yet");
  await writeFile(path.join(dir, "taxes.pdf"), "");
  assert.equal(vaultFolderIn(dir), path.join(dir, "llacer"));
  assert.equal(existsSync(path.join(dir, "llacer")), false, "nothing is made by asking");
  const vault = path.join(dir, "mine");
  await makeVault(vault);
  assert.equal(vaultFolderIn(vault), vault, "a vault is used as it is");
});

test("a Mac app's PATH: the shell's, whatever else it prints, then the usual places", () => {
  assert.deepEqual(pathFrom("Welcome!\n__llacer_path__/opt/x/bin:/usr/bin:relative__llacer_path__\nbye"), ["/opt/x/bin", "/usr/bin"]);
  assert.deepEqual(pathFrom("the shell failed"), []);
  assert.equal(mergePaths(["/a", "/b"], ["/b", "/c"], ["/a"]), "/a:/b:/c");
  assert.ok(usualPlaces("/Users/maya").includes("/Users/maya/.local/bin"));
});
