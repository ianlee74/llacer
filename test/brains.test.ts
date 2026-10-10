import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { brainIdFor, readAppConfig, readRegistry, writeAppConfig, writeRegistry } from "../src/core/app-config.ts";
import { BrainSet, addBrain, removeBrain, setDefaultBrain, updateBrain } from "../src/core/brains.ts";
import { defaultIndexPath } from "../src/core/store.ts";
import { Vault, defaultVaultPath } from "../src/core/vault.ts";

let tmp: string;

/** Just enough of a vault for the registry to treat the folder as one. */
async function fakeVault(dir: string): Promise<string> {
  await mkdir(path.join(dir, ".brain"), { recursive: true });
  await writeFile(path.join(dir, ".brain", "config.json"), "{}");
  return dir;
}
beforeEach(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), "llacer-brains-"));
  process.env.LLACER_DATA = path.join(tmp, "app");
  delete process.env.LLACER_VAULT;
  delete process.env.LLACER_INDEX;
});

test("registry: a pre-brains config reads as one 'personal' brain, saved only on the first change", async () => {
  const old = await fakeVault(path.join(tmp, "old-vault"));
  await writeAppConfig({ vault: old });
  assert.deepEqual(readRegistry(), { brains: [{ id: "personal", name: "Personal", path: old, enabled: true }], default_brain: "personal" });
  assert.equal(readAppConfig().brains, undefined, "reading never writes");
  assert.equal(defaultVaultPath(), old);

  await addBrain({ path: path.join(tmp, "work"), name: "Work" });
  const cfg = readAppConfig();
  assert.equal(cfg.vault, undefined, "the old key is dropped");
  assert.deepEqual(cfg.brains!.map((b) => b.id), ["personal", "work"]);
  assert.equal(cfg.default_brain, "personal");
  assert.equal(defaultVaultPath(), path.resolve(old));
});

test("registry: on a fresh computer, the first brain replaces the empty ~/llacer placeholder", async () => {
  process.env.HOME = process.env.USERPROFILE = tmp; // keep a real ~/llacer out of it
  const reg = readRegistry();
  assert.deepEqual(reg.brains.map((b) => b.id), ["personal"]);
  const def = await addBrain({ path: path.join(tmp, "anywhere") });
  assert.equal(def.id, "personal");
  assert.deepEqual(readRegistry(), { brains: [def], default_brain: "personal" });
  const work = await addBrain({ path: path.join(tmp, "work"), name: "Work" });
  assert.equal(work.id, "work");
  assert.equal(readRegistry().default_brain, "personal");
});

test("registry: ids, duplicate folders and the default brain are checked", async () => {
  await writeAppConfig({ vault: await fakeVault(path.join(tmp, "personal")) });
  await addBrain({ path: path.join(tmp, "work"), name: "Work" });
  await assert.rejects(addBrain({ path: path.join(tmp, "work"), name: "Again" }), /already the brain "work"/);
  if (process.platform !== "linux") {
    await assert.rejects(addBrain({ path: path.join(tmp, "WORK"), name: "Case" }), /already/);
  }
  const demo = await addBrain({ path: path.join(tmp, "demo"), name: "Work" });
  assert.equal(demo.id, "work-2", "ids stay unique");
  await assert.rejects(writeRegistry({ brains: [{ id: "Bad Id", name: "x", path: tmp, enabled: true }], default_brain: "Bad Id" }), /lowercase/);

  await assert.rejects(removeBrain("personal"), /default brain/);
  await assert.rejects(updateBrain("personal", { enabled: false }), /can't be disabled/);
  await updateBrain("work", { enabled: false });
  await setDefaultBrain("work");
  const reg = readRegistry();
  assert.equal(reg.default_brain, "work");
  assert.equal(reg.brains.find((b) => b.id === "work")!.enabled, true, "the default brain is always enabled");
  await removeBrain("personal");
  assert.deepEqual(readRegistry().brains.map((b) => b.id), ["work", "work-2"]);
  assert.equal(brainIdFor("Démo Brain!", ["demo-brain"]), "demo-brain-2");
});

test("BrainSet: the registry's brains, or one temporary brain for --vault / $LLACER_VAULT", async () => {
  const personal = await Vault.init(path.join(tmp, "personal"), { indexPath: path.join(tmp, "p.sqlite") });
  personal.close();
  const work = await Vault.init(path.join(tmp, "work"), { indexPath: path.join(tmp, "w.sqlite") });
  work.close();
  await writeRegistry({
    brains: [
      { id: "personal", name: "Personal", path: personal.root, enabled: true },
      { id: "work", name: "Work", path: work.root, enabled: true },
      { id: "demo", name: "Demo", path: path.join(tmp, "demo"), enabled: false },
    ],
    default_brain: "work",
  });

  const set = BrainSet.resolve({ indexPath: (d) => path.join(tmp, `${d.id}.sqlite`) });
  assert.equal(set.ephemeral, false);
  assert.equal(set.default().def.id, "work");
  assert.deepEqual(set.enabled().map((b) => b.def.id), ["personal", "work"]);
  assert.deepEqual(set.select(["demo"]).map((b) => b.def.id), ["demo"]);
  assert.throws(() => set.get("nope"), /No brain "nope"/);
  await set.open();
  assert.equal(set.vault("work").root, work.root);
  assert.notEqual(set.vault("work"), set.vault("personal"));
  set.close();

  const pinned = BrainSet.resolve({ vaultArg: personal.root });
  assert.equal(pinned.ephemeral, true);
  assert.deepEqual(pinned.defs.map((b) => b.id), ["personal"], "a registered folder keeps its id");
  process.env.LLACER_VAULT = path.join(tmp, "elsewhere");
  const env = BrainSet.resolve();
  assert.deepEqual(env.defs.map((b) => [b.id, b.path]), [["personal", path.join(tmp, "elsewhere")]]);
});

test("index path: $LLACER_INDEX stays as-is for one vault and gets a per-vault suffix for several", () => {
  process.env.LLACER_INDEX = path.join(tmp, "index.sqlite");
  assert.equal(defaultIndexPath("/a"), process.env.LLACER_INDEX);
  const a = defaultIndexPath("/a", { shared: true });
  const b = defaultIndexPath("/b", { shared: true });
  assert.notEqual(a, b);
  assert.match(a, /index-[0-9a-f]{12}\.sqlite$/);
});
