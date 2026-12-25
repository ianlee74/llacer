// A Mac app opened from Finder or the Dock gets a bare PATH (/usr/bin:/bin:…), without the folders
// a terminal has, so `claude` wouldn't be found. This asks the user's shell for its PATH, once at
// start, and adds the usual places in case that fails. No Electron here, so tests can take it.
import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";

const MARK = "__llacer_path__";

/** The PATH printed between the marks: a shell's start-up files may print things of their own. */
export function pathFrom(output: string): string[] {
  return (output.split(MARK)[1] ?? "").split(":").filter((p) => p.startsWith("/"));
}

/** `lists` one after the other, each folder once, the first place it appears. */
export const mergePaths = (...lists: string[][]): string => [...new Set(lists.flat())].join(":");

export const usualPlaces = (home = os.homedir()): string[] => [path.posix.join(home, ".local/bin"), path.posix.join(home, ".claude/local"), "/opt/homebrew/bin", "/usr/local/bin"];

/** The login shell's PATH, or nothing if it takes too long or fails. */
function shellPath(shell: string): Promise<string[]> {
  return new Promise((resolve) => {
    const child = execFile(shell, ["-ilc", `printf '%s%s%s' ${MARK} "$PATH" ${MARK}`], { timeout: 5000, env: { ...process.env, DISABLE_AUTO_UPDATE: "true" } }, (_err, out) => resolve(pathFrom(out ?? "")));
    child.stdin?.end();
  });
}

export async function fixMacPath(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const shell = env.SHELL?.startsWith("/") ? env.SHELL : "/bin/zsh";
  env.PATH = mergePaths(await shellPath(shell), (env.PATH ?? "").split(":").filter(Boolean), usualPlaces());
}
