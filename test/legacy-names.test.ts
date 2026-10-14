// Vaults were once called "brains": what was saved under that name still reads, and is saved in
// today's names on the next change.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { appConfigPath, readAppConfig, readRegistry, writeRegistry } from "../src/core/app-config.ts";
import { LocalVault, isVault } from "../src/core/vault.ts";
import { listLinks } from "../src/server/links.ts";
import { PasskeyUnlock } from "../src/core/passkey-unlock.ts";

let tmp: string;

beforeEach(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), "llacer-legacy-"));
  process.env.LLACER_DATA = path.join(tmp, "app");
  delete process.env.LLACER_VAULT;
  await mkdir(process.env.LLACER_DATA, { recursive: true });
});

test("app config: `brains` and `default_brain` read as the vaults, and are saved as `vaults`/`default_vault`", async () => {
  const work = path.join(tmp, "work");
  await writeFile(appConfigPath(), JSON.stringify({ brains: [{ id: "work", name: "Work", path: work }], default_brain: "work", journal_nudge_hours: 3 }));
  assert.deepEqual(readRegistry(), { vaults: [{ id: "work", name: "Work", path: work, enabled: true }], default_vault: "work" });
  assert.equal(readAppConfig().journal_nudge_hours, 3, "other settings are kept");

  await writeRegistry(readRegistry());
  const saved = JSON.parse(await readFile(appConfigPath(), "utf8"));
  assert.deepEqual(Object.keys(saved).sort(), ["default_vault", "journal_nudge_hours", "vaults"]);
});

test("a vault's .brain/ folder becomes .llacer/ the first time llacer looks at it", async () => {
  const root = path.join(tmp, "vault");
  await mkdir(path.join(root, ".brain", "research"), { recursive: true });
  await writeFile(path.join(root, ".brain", "config.json"), "{}");
  await writeFile(path.join(root, ".brain", "research", "sources.yaml"), "gmail: {}\n");

  assert.ok(isVault(root));
  assert.ok(!existsSync(path.join(root, ".brain")));
  assert.equal(await readFile(path.join(root, ".llacer", "research", "sources.yaml"), "utf8"), "gmail: {}\n");

  // Both there (an older llacer elsewhere made .brain/ again): .llacer/ is the one used, .brain/ is left alone.
  await mkdir(path.join(root, ".brain"));
  const v = new LocalVault(root, { indexPath: path.join(tmp, "index.sqlite") });
  assert.ok(v.initialized);
  assert.ok(existsSync(path.join(root, ".brain")));
});

test("links saved with `brain` reach that vault", async () => {
  const dir = process.env.LLACER_DATA!;
  await writeFile(path.join(dir, "links.json"), JSON.stringify({ links: [{ id: "l1", name: "Laptop", brain: "work", key: "k", created: "2026-01-01T00:00:00Z" }] }));
  assert.deepEqual(await listLinks(dir), [{ id: "l1", name: "Laptop", vault: "work", created: "2026-01-01T00:00:00Z" }]);
});

test("passkey unlock state saved with `brains` reads as `vaults`", async () => {
  const dir = process.env.LLACER_DATA!;
  await writeFile(path.join(dir, "passkey-unlock.json"), JSON.stringify({ user_id: "u", passkeys: [], brains: { work: ["age1x"], home: ["age1y"] } }));
  await new PasskeyUnlock({ dir }).forgetVault("work");
  const saved = JSON.parse(await readFile(path.join(dir, "passkey-unlock.json"), "utf8"));
  assert.deepEqual(saved.vaults, { home: ["age1y"] });
  assert.equal(saved.brains, undefined);
});
