import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { appConfigPath, readAppConfig, writeAppConfig } from "../src/core/app-config.ts";
import { defaultVaultPath } from "../src/core/vault.ts";

test("vault path: $LLACER_VAULT, else the saved default, else ~/llacer", async () => {
  process.env.LLACER_DATA = await mkdtemp(path.join(os.tmpdir(), "llacer-data-"));
  delete process.env.LLACER_VAULT;
  assert.deepEqual(readAppConfig(), {}, "no config yet");
  assert.equal(defaultVaultPath(), path.join(os.homedir(), "llacer"));

  const saved = path.join(os.tmpdir(), "some-vault");
  await writeAppConfig({ vault: saved });
  assert.equal(appConfigPath(), path.join(process.env.LLACER_DATA, "config.json"));
  assert.equal(defaultVaultPath(), saved);

  process.env.LLACER_VAULT = path.join(os.tmpdir(), "env-vault");
  assert.equal(defaultVaultPath(), process.env.LLACER_VAULT, "the environment wins");
});
