#!/usr/bin/env node
// Blocks commits that would add personal terms to the repository.
// The terms live outside the repo (they're personal too), one per line, in
//   <app folder>/denylist.txt   (see docs/setup.md for the app folder; LLACER_DENYLIST overrides)
// Matching is case-insensitive. Blank lines and lines starting with # are ignored. A line in
// `git filter-repo --replace-text` form ("term==>replacement") uses the term on the left.
//
//   node scripts/check-private.ts          check the staged changes (the pre-commit hook)
//   node scripts/check-private.ts --all    check every tracked file
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { appDataDir } from "../src/core/app-config.ts";

const listFile = process.env.LLACER_DENYLIST || path.join(appDataDir(), "denylist.txt");

let terms: string[];
try {
  terms = readFileSync(listFile, "utf8").split(/\r?\n/)
    .map((l) => l.trim()).filter((l) => l && !l.startsWith("#"))
    .map((l) => l.split("==>")[0].replace(/^literal:/, "").trim().toLowerCase()).filter(Boolean);
} catch {
  process.exit(0); // no denylist on this machine: nothing to check
}

const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const hits: string[] = [];
const scan = (file: string, line: number, text: string) => {
  const low = text.toLowerCase();
  for (const t of terms) if (low.includes(t)) hits.push(`${file}:${line}: contains "${t}"`);
};

if (process.argv.includes("--all")) {
  for (const file of git("ls-files").split("\n").filter(Boolean)) {
    let text: string;
    try { text = readFileSync(file, "utf8"); } catch { continue; }
    text.split(/\r?\n/).forEach((l, i) => scan(file, i + 1, l));
  }
} else {
  let file = "", line = 0;
  for (const l of git("diff", "--cached", "-U0", "--no-color").split("\n")) {
    if (l.startsWith("+++ ")) file = l.replace(/^\+\+\+ (b\/)?/, "");
    else if (l.startsWith("@@")) line = Number(/\+(\d+)/.exec(l)?.[1] ?? 0);
    else if (l.startsWith("+")) scan(file, line++, l.slice(1));
  }
}

if (hits.length) {
  console.error(`Personal terms from ${listFile}:`);
  for (const h of hits) console.error(`  ${h}`);
  console.error("Replace them with fictional examples, or commit with --no-verify if this is intended.");
  process.exit(1);
}
