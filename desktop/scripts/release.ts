#!/usr/bin/env node
// The desktop app's release decisions, for the workflows in .github/workflows (after Markus's):
//
//   node desktop/scripts/release.ts plan     the next version from the PRs merged since the last
//                                            published release (empty: no release needed)
//   node desktop/scripts/release.ts check    the version a finished "Release llacer" run built,
//                                            if its commit is still main's head (else empty)
//   node desktop/scripts/release.ts assets   the downloaded installers are that version's
//
// The published release's tag (vX.Y.Z) is the version's source of truth; nothing is committed
// back to main (Start llacer.cmd follows main, and a version commit would restart it each time).
//
// How much a merge bumps: a release:none|patch|minor|major label on its PR wins; otherwise its
// title, conventional-commit style: "feat: …" minor, "fix!: …" or a BREAKING CHANGE major,
// "docs:", "chore:", "test:", "ci:", "build:" none, and anything else (most of llacer's titles,
// "Chat: …") a patch.
import { execFileSync } from "node:child_process";
import { appendFileSync, readdirSync } from "node:fs";
import { pathToFileURL } from "node:url";

const LEVELS = ["none", "patch", "minor", "major"] as const;
export type Level = (typeof LEVELS)[number];

export interface Change {
  title: string;
  body?: string;
  labels?: string[];
}

export function level({ title, body = "", labels = [] }: Change): Level {
  const overrides = LEVELS.filter((l) => labels.includes(`release:${l}`));
  if (overrides.length > 1) throw new Error(`Conflicting release labels on "${title}"`);
  if (overrides.length) return overrides[0];
  const match = /^([a-z]+)(?:\([^)]+\))?(!)?:\s/i.exec(title);
  if (match?.[2] || /^BREAKING[ -]CHANGE:/m.test(body)) return "major";
  switch (match?.[1].toLowerCase()) {
    case "feat": return "minor";
    case "docs": case "chore": case "test": case "ci": case "build": return "none";
    default: return "patch";
  }
}

/** The version after `tag` (vX.Y.Z) for these changes, or "" when none of them needs a release. */
export function nextVersion(tag: string, changes: Change[]): string {
  const parts = /^v(\d+)\.(\d+)\.(\d+)$/.exec(tag);
  if (!parts) throw new Error(`Expected a published vX.Y.Z release, not "${tag}"`);
  const [major, minor, patch] = parts.slice(1).map(Number);
  const bump = changes.reduce((highest, c) => Math.max(highest, LEVELS.indexOf(level(c))), 0);
  return ["", `${major}.${minor}.${patch + 1}`, `${major}.${minor + 1}.0`, `${major + 1}.0.0`][bump];
}

export interface Commit { sha: string; message: string }
export interface Pull { number: number; title: string; body: string | null; merged_at: string | null; base: { ref: string }; labels: { name: string }[] }

/** One change per merged PR (its title, body and labels); a commit pushed straight to main is its own. */
export function collectChanges(commits: Commit[], pullsFor: (c: Commit) => Pull[]): Change[] {
  const changes = new Map<string | number, Change>();
  for (const commit of commits) {
    const pr = pullsFor(commit).find((p) => p.merged_at && p.base.ref === "main");
    if (pr) {
      changes.set(pr.number, { title: pr.title, body: pr.body ?? "", labels: pr.labels.map((l) => l.name) });
    } else {
      const [title, ...body] = commit.message.split("\n");
      changes.set(commit.sha, { title, body: body.join("\n") });
    }
  }
  return [...changes.values()];
}

/** The build artifacts' name: llacer-<runner os>-<version or commit>. Only Windows ships for now. */
export const ARTIFACT_PREFIX = "llacer-windows-latest-";

export interface Artifact { name: string; expired: boolean }

/**
 * The version a finished run built, or "" when there's nothing to publish: no candidate was
 * built, or main has moved on since (a newer run will publish instead).
 */
export function candidateVersion(source: string, head: string, artifacts: Artifact[]): string {
  if (source !== head || !artifacts.length) return "";
  const builds = artifacts.filter((a) => !a.expired && a.name.startsWith(ARTIFACT_PREFIX));
  if (!builds.length) return "";
  if (builds.length !== 1) throw new Error("Expected one Windows build");
  const version = builds[0].name.slice(ARTIFACT_PREFIX.length);
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`Unexpected candidate version "${version}"`);
  return version;
}

/** The installer for `version` is among the downloaded files. */
export function verifyAssets(version: string, files: string[]): void {
  if (!files.includes(`llacer-Setup-${version}.exe`)) throw new Error(`Missing llacer-Setup-${version}.exe (have: ${files.join(", ") || "nothing"})`);
}

// ── command line (in GitHub Actions) ────────────────────────────────────────

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { GITHUB_REPOSITORY, GITHUB_OUTPUT, RUN_ID, SOURCE_SHA, VERSION } = process.env;
  const run = (bin: string, ...args: string[]) => execFileSync(bin, args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }).trim();
  const api = (route: string) => JSON.parse(run("gh", "api", `repos/${GITHUB_REPOSITORY}/${route}`));
  const output = (version: string) => GITHUB_OUTPUT && appendFileSync(GITHUB_OUTPUT, `version=${version}\n`);
  const mode = process.argv[2];

  if (mode === "plan") {
    let tag: string;
    try {
      tag = api("releases/latest").tag_name;
    } catch (err: any) {
      if (!/HTTP 404/.test(String(err?.stderr ?? err?.message))) throw err; // auth, rate limit, network: fail the run
      // No published release to count from. The first one is made by hand: push a v0.1.0 tag
      // (the "Draft tagged release" workflow builds it), then publish that draft.
      console.log("No published release yet: push a vX.Y.Z tag and publish its draft to start releasing.");
      output("");
      process.exit(0);
    }
    if (!/^v\d+\.\d+\.\d+$/.test(tag)) throw new Error(`Unexpected release tag "${tag}"`);
    run("git", "merge-base", "--is-ancestor", tag, "HEAD");
    const history = run("git", "rev-list", "--first-parent", `${tag}..HEAD`);
    const commits = history ? history.split("\n").map((sha) => ({ sha, message: run("git", "show", "-s", "--format=%B", sha) })) : [];
    const changes = collectChanges(commits, (c) => api(`commits/${c.sha}/pulls`));
    const version = nextVersion(tag, changes);
    console.log(`Published: ${tag}. Changes since: ${changes.length}. Next: ${version || "no release"}.`);
    output(version);
  } else if (mode === "check") {
    const version = candidateVersion(SOURCE_SHA ?? "", api("commits/main").sha, api(`actions/runs/${RUN_ID}/artifacts`).artifacts);
    console.log(version ? `Releasing ${version}` : "No release needed, or a newer main superseded this candidate.");
    output(version);
  } else if (mode === "assets") {
    verifyAssets(VERSION ?? "", readdirSync("packages"));
    console.log(`Assets for ${VERSION}: ${readdirSync("packages").join(", ")}`);
  } else {
    console.error("Usage: node desktop/scripts/release.ts plan | check | assets");
    process.exit(1);
  }
}
