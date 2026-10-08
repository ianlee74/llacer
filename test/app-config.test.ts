import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { appConfigPath, migrateLegacyAppData, readAppConfig, writeAppConfig } from "../src/core/app-config.ts";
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

test("migrating the old app folders: newest copy of each file, never overwriting, once", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "llacer-migrate-"));
  const [plain, packaged, target] = ["plain", "packaged", "target"].map((d) => path.join(root, d));
  const put = async (dir: string, rel: string, text: string, ageSeconds = 0) => {
    const f = path.join(dir, rel);
    await mkdir(path.dirname(f), { recursive: true });
    await writeFile(f, text);
    const t = new Date(Date.now() - ageSeconds * 1000);
    await utimes(f, t, t);
  };
  await put(plain, "browser-token", "plain token");
  await put(plain, "passkeys.json", "old", 100);
  await put(packaged, "passkeys.json", "new");
  await put(packaged, "config.json", '{"vault":"X:/brain"}');
  await put(plain, "service/serve.log", "log");
  await put(packaged, "index-abc123.sqlite", "cache");
  await put(plain, "server.json", "{}");
  await put(packaged, "worker/scratch", "x");
  await put(target, "browser-token", "already here");

  migrateLegacyAppData(target, [plain, packaged, path.join(root, "missing")]);
  const read = (rel: string) => readFile(path.join(target, rel), "utf8");
  assert.equal(await read("config.json"), '{"vault":"X:/brain"}', "only in the packaged copy");
  assert.equal(await read("passkeys.json"), "new", "the newest copy wins");
  assert.equal(await read("service/serve.log"), "log", "folders too");
  assert.equal(await read("browser-token"), "already here", "never overwrites");
  for (const skipped of ["index-abc123.sqlite", "server.json", "worker"]) assert.ok(!existsSync(path.join(target, skipped)), skipped);

  await put(packaged, "late.json", "after");
  migrateLegacyAppData(target, [packaged]);
  assert.ok(!(await readdir(target)).includes("late.json"), "runs once");
});
