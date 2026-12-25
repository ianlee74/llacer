// Which repository a checkout is, from its remote: so that a day's work seen in a folder and through a
// GitHub account, or in two clones, is one item for research (scanGit in research.ts).
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export interface Remote {
  /** "github.com/owner/name", in lower case. */
  name?: string;
  /** The same, guessed from an SSH alias ("git@github-work:owner/name"): it counts only for a repository that's known. */
  alias?: string;
}

/** What a remote's address says. Any `user:token@` in it goes no further than here. */
export function parseRemote(url: string): Remote {
  const m = /^[a-z][a-z0-9+.-]*:\/\/(?:[^/@]*@)?([^/:]+)(?::\d+)?\/(.+)$/i.exec(url.trim()) ?? /^(?:[^/@:]+@)?([^/:\\]{2,}):(?!\/\/)(.+)$/.exec(url.trim());
  if (!m) return {};
  const host = m[1].toLowerCase();
  const p = /^\/*([^/]+)\/([^/]+?)(?:\.git)?\/*$/i.exec(m[2]);
  if (!p) return {};
  const name = `github.com/${p[1]}/${p[2]}`.toLowerCase();
  if (["github.com", "www.github.com", "ssh.github.com"].includes(host)) return { name };
  return host.includes(".") || host === "localhost" ? {} : { alias: name };
}

/** A checkout's remote: `origin`, else `upstream`, else the only one. Git applies `insteadOf` to what it lists. */
export async function remoteOf(dir: string): Promise<Remote> {
  if (!existsSync(path.join(dir, ".git"))) return {}; // not one inside a bigger repository
  let out: string;
  try {
    out = (await run("git", ["-C", dir, "remote", "-v"], { windowsHide: true })).stdout;
  } catch {
    return {};
  }
  const urls = new Map<string, string>();
  for (const line of out.split(/\r?\n/)) {
    const m = /^(\S+)\t(.*) \(fetch\)/.exec(line);
    if (m && !urls.has(m[1])) urls.set(m[1], m[2]);
  }
  const url = urls.get("origin") ?? urls.get("upstream") ?? (urls.size === 1 ? [...urls.values()][0] : undefined);
  return url ? parseRemote(url) : {};
}

/** The .git folder a checkout uses: worktrees of one repository share it. */
export async function gitDirOf(dir: string): Promise<string> {
  const at = path.join(dir, ".git");
  const text = await readFile(at, "utf8").catch(() => ""); // a folder, in a checkout that isn't a worktree
  const link = /^gitdir:\s*(.+?)\s*$/m.exec(text)?.[1];
  const main = link && /^(.*)[\\/]worktrees[\\/][^\\/]+[\\/]?$/.exec(link)?.[1];
  // Git writes the real path in a worktree, which isn't the one we came by if a folder above is a link (/var on a Mac).
  const found = path.resolve(dir, main || link || at);
  const real = await realpath(found).catch(() => found);
  return process.platform === "win32" ? real.toLowerCase() : real;
}
