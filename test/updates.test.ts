// About and updates (src/server/updates.ts): finding a newer release, and only ever running an
// installer whose checksum matches. GitHub is a fake; nothing here uses the network.
import { before, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Updates, isNewer, parseRelease, type ReleaseSource } from "../src/server/updates.ts";

before(async () => { process.env.LLACER_DATA = await mkdtemp(path.join(os.tmpdir(), "llacer-data-")); });

const EXE = Buffer.from("the new installer");
const release = (version: string, digest = createHash("sha256").update(EXE).digest("hex")) => ({
  tag_name: `v${version}`, published_at: "2026-12-01T00:00:00Z",
  assets: [{ id: 7, name: `llacer-Setup-${version}.exe`, size: EXE.length, digest: `sha256:${digest}` }],
});
const source = (raw: any, bytes: Buffer = EXE): ReleaseSource => ({
  async latest() { if (raw instanceof Error) throw raw; return raw; },
  async *asset(id) { assert.equal(id, 7); yield bytes.subarray(0, 5); yield bytes.subarray(5); },
});
async function settled(u: Updates) {
  for (let i = 0; i < 200 && u.about().phase !== "idle"; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(u.about().phase, "idle");
}

test("updates: versions compare by number, and commits after a release count as that release", () => {
  assert.ok(isNewer("0.1.10", "0.1.9"));
  assert.ok(isNewer("1.0.0", "0.9.9"));
  assert.ok(!isNewer("0.1.9", "0.1.9"));
  assert.ok(!isNewer("0.1.9", "0.2.0"));
  assert.ok(!isNewer("0.1.9", "0.1.9-3-g5178729"));
  assert.ok(isNewer("0.1.10", "0.1.9-3-g5178729"));
  assert.ok(!isNewer("0.1.10", "5178729"), "a bare commit can't be compared");
});

test("updates: an installer counts only with its exact name and a checksum", () => {
  assert.equal(parseRelease(release("0.2.0")).installer?.id, 7);
  assert.equal(parseRelease({ ...release("0.2.0"), assets: release("0.1.0").assets }).installer, undefined);
  assert.equal(parseRelease(release("0.2.0", "none")).installer, undefined);
  assert.throws(() => parseRelease({ tag_name: "v1/../x" }), /no llacer version/);
});

test("updates: checks, downloads, verifies, then hands over the installer", async () => {
  const ran: string[] = [];
  const u = new Updates({ version: "0.1.1", build: "app", platform: "win32", source: source(release("0.2.0")), install: async (f) => { ran.push(f); } });
  assert.match(u.startInstall()!, /no newer version/, "nothing before a check");
  await u.check();
  assert.equal(u.available, "0.2.0");
  assert.deepEqual([u.about().newer, u.about().can_install, u.about().error], [true, true, undefined]);
  assert.equal(u.startInstall(), undefined);
  assert.match(u.startInstall()!, /already/, "one at a time");
  for (let i = 0; i < 200 && !ran.length; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(path.basename(ran[0]), "llacer-Setup-0.2.0.exe");
  assert.deepEqual(await readFile(ran[0]), EXE);
});

test("updates: a download that doesn't match the checksum or size never runs", async () => {
  for (const bytes of [Buffer.from("the bad installer"), Buffer.from("the new installer, and more"), Buffer.from("the new")]) {
    const dir = path.join(await mkdtemp(path.join(os.tmpdir(), "llacer-updates-")), "updates");
    const u = new Updates({ version: "0.1.1", dir, source: source(release("0.2.0"), bytes), install: async () => assert.fail("ran it") });
    await u.check();
    u.startInstall();
    await settled(u);
    assert.match(u.about().error!, /checksum/);
    assert.ok(!existsSync(path.join(dir, "llacer-Setup-0.2.0.exe")));
  }
});

test("updates: a failed check is an error to show, never a throw; a source copy doesn't install", async () => {
  const off = new Updates({ version: "0.1.1", source: source(new Error("can't reach GitHub.")) });
  await off.check();
  assert.equal(off.about().error, "Couldn't check for updates: can't reach GitHub.");
  const src = new Updates({ version: "0.1.1", source: source(release("0.2.0")) });
  await src.check();
  assert.deepEqual([src.about().newer, src.about().can_install], [true, false]);
  assert.match(src.startInstall()!, /doesn't update itself/);
});

test("updates: a Mac hears of a version once its app is there, and installs it by hand", async () => {
  const raw = release("0.2.0");
  const mac = (r: any) => new Updates({ version: "0.1.1", build: "app", platform: "darwin", source: source(r) });
  const early = mac(raw);
  await early.check();
  assert.equal(early.about().newer, false);
  const u = mac({ ...raw, assets: [...raw.assets, { id: 8, name: "llacer-0.2.0-mac.dmg" }] });
  await u.check();
  assert.deepEqual([u.about().newer, u.about().can_install, u.about().latest], [true, false, { version: "0.2.0", published: "2026-12-01T00:00:00Z", url: "https://github.com/ianlee74/llacer/releases/tag/v0.2.0" }]);
});
