import { test } from "node:test";
import assert from "node:assert/strict";
import { ARTIFACT_PREFIX, candidateVersion, collectChanges, level, nextVersion, verifyAssets } from "../desktop/scripts/release.ts";

test("release: a PR's label wins, else its title decides the bump", () => {
  assert.equal(level({ title: "Chat: faster journal turns" }), "patch");
  assert.equal(level({ title: "feat: voice everywhere" }), "minor");
  assert.equal(level({ title: "feat(web)!: new layout" }), "major");
  assert.equal(level({ title: "fix: x", body: "BREAKING CHANGE: the vault moved" }), "major");
  assert.equal(level({ title: "docs: remote access" }), "none");
  assert.equal(level({ title: "Chat: tweak", labels: ["release:minor"] }), "minor");
  assert.equal(level({ title: "feat: thing", labels: ["release:none"] }), "none");
  assert.throws(() => level({ title: "x", labels: ["release:patch", "release:major"] }), /Conflicting/);
});

test("release: the next version is the highest bump since the last release", () => {
  assert.equal(nextVersion("v0.1.0", []), "");
  assert.equal(nextVersion("v0.1.0", [{ title: "docs: x" }]), "");
  assert.equal(nextVersion("v0.1.0", [{ title: "docs: x" }, { title: "Today: tidy" }]), "0.1.1");
  assert.equal(nextVersion("v0.1.9", [{ title: "Today: tidy" }, { title: "feat: y" }]), "0.2.0");
  assert.equal(nextVersion("v1.4.2", [{ title: "fix!: z" }]), "2.0.0");
  assert.throws(() => nextVersion("0.1.0", []), /vX\.Y\.Z/);
});

test("release: one change per merged PR, and commits pushed to main count alone", () => {
  const pr = { number: 7, title: "Chat: x", body: null, merged_at: "2026-12-01", base: { ref: "main" }, labels: [{ name: "release:minor" }] };
  const changes = collectChanges(
    [{ sha: "a", message: "Merge pull request #7" }, { sha: "b", message: "Chat: part two" }, { sha: "c", message: "Hotfix\n\nBREAKING CHANGE: y" }],
    (c) => (c.sha === "c" ? [] : [pr]),
  );
  assert.deepEqual(changes, [
    { title: "Chat: x", body: "", labels: ["release:minor"] },
    { title: "Hotfix", body: "\nBREAKING CHANGE: y" },
  ]);
});

test("release: a candidate is published only while its commit is main's head", () => {
  const build = { name: `${ARTIFACT_PREFIX}0.2.0`, expired: false };
  assert.equal(candidateVersion("abc", "abc", [build]), "0.2.0");
  assert.equal(candidateVersion("abc", "def", [build]), "");
  assert.equal(candidateVersion("abc", "abc", []), "");
  assert.equal(candidateVersion("abc", "abc", [{ ...build, expired: true }]), "");
  assert.throws(() => candidateVersion("abc", "abc", [build, build]), /one Windows build/);
  assert.throws(() => candidateVersion("abc", "abc", [{ name: `${ARTIFACT_PREFIX}deadbeef`, expired: false }]), /version/);
});

test("release: the installer for the version must be there", () => {
  verifyAssets("0.2.0", ["llacer-Setup-0.2.0.exe", "llacer-Setup-0.2.0.exe.blockmap"]);
  assert.throws(() => verifyAssets("0.2.0", ["llacer-Setup-0.1.0.exe"]), /Missing/);
});
