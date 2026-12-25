// Tokens for other services, in the app folder (src/core/credentials.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CREDENTIALS_SEALED, deleteCredential, readCredential, saveCredential } from "../src/core/credentials.ts";

test("credentials: saved, read, replaced and deleted by name", async () => {
  const dir = process.env.LLACER_DATA = await mkdtemp(path.join(os.tmpdir(), "llacer-data-"));
  assert.equal(await readCredential("github-one"), undefined);
  await saveCredential("github-one", "first");
  await saveCredential("github-one", "second");
  await saveCredential("github-two", "other");
  assert.equal(await readCredential("github-one"), "second");
  const file = path.join(dir, "credentials", "github-one");
  assert.equal(CREDENTIALS_SEALED, false);
  assert.equal(JSON.parse(await readFile(file, "utf8")).stored, "plain", "the file says how it's stored");
  if (process.platform !== "win32") assert.equal((await stat(file)).mode & 0o777, 0o600);
  await deleteCredential("github-one");
  await deleteCredential("github-one");
  assert.deepEqual([await readCredential("github-one"), await readCredential("github-two")], [undefined, "other"]);
});

test("credentials: no name leaves the folder, and one stored another way is left alone", async () => {
  const dir = process.env.LLACER_DATA = await mkdtemp(path.join(os.tmpdir(), "llacer-data-"));
  for (const name of ["../x", "a/b", "a\\b", "", "A", "a.b", "..", "a".repeat(81)]) {
    await assert.rejects(saveCredential(name, "v"), /name/, name);
    await assert.rejects(readCredential(name), /name/, name);
    await assert.rejects(deleteCredential(name), /name/, name);
  }
  await saveCredential("github-one", "v");
  const file = path.join(dir, "credentials", "github-one");
  const sealed = JSON.stringify({ stored: "sealed", value: "x" });
  await writeFile(file, sealed);
  assert.equal(await readCredential("github-one"), undefined);
  assert.equal(await readFile(file, "utf8"), sealed);
});
