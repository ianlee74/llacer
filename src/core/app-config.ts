// Machine-level settings that live outside the vault: which vault this computer uses, and the
// server's remote-access settings. Written by `brain setup`; never synced with the vault.
import { constants, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { atomicWrite } from "./util.ts";

export interface AppConfig {
  /** The vault to use when neither --vault nor $LLACER_VAULT is given. */
  vault?: string;
  /** Remote access (src/server/settings.ts). The matching environment variable wins over each. */
  public_origin?: string;
  tls_cert?: string;
  tls_key?: string;
  remote_unlock_minutes?: number;
  session_idle_hours?: number;
  session_max_days?: number;
  behind_proxy?: boolean;
  listen_host?: string;
  /** Explore's map tiles (src/server/settings.ts mapTiles): off unless set. */
  map_tiles?: string;
  map_tiles_attribution?: string;
  /** Hours without a journal entry before the journal nudge, or "off" (src/server/nudges.ts). */
  journal_nudge_hours?: number | string;
}

/**
 * Per-user app folder: $LLACER_DATA, else the platform's usual place. On Windows that's
 * ~\.llacer rather than AppData: a process started by a packaged app (the Claude desktop app, and
 * so the MCP servers and commands it runs) has its AppData writes redirected into that app's
 * private copy, which a terminal or the background task never sees. The profile folder isn't.
 */
export function appDataDir(): string {
  if (process.env.LLACER_DATA) return process.env.LLACER_DATA;
  const home = os.homedir();
  if (process.platform === "win32") {
    const dir = path.join(home, ".llacer");
    if (!migrated) {
      migrated = true;
      try {
        migrateLegacyAppData(dir, legacyAppDataDirs());
      } catch {
        // Best effort: a fresh folder works too.
      }
    }
    return dir;
  }
  if (process.platform === "darwin") return path.join(home, "Library", "Application Support", "llacer");
  return path.join(process.env.XDG_CONFIG_HOME || path.join(home, ".config"), "llacer");
}

/** Caches (the search index, the photo metadata cache): the app folder on Windows, else ~/.cache/llacer. */
export function cacheDir(): string {
  return process.platform === "win32" ? appDataDir() : path.join(os.homedir(), ".cache", "llacer");
}

let migrated = false;

/**
 * Where Windows kept the app folder before ~\.llacer: %LOCALAPPDATA%\llacer, and each packaged
 * app's private copy of it (AppData\Local\Packages\<app>\LocalCache\Local\llacer).
 */
export function legacyAppDataDirs(): string[] {
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  const dirs = [path.join(local, "llacer")];
  try {
    for (const p of readdirSync(path.join(local, "Packages"))) dirs.push(path.join(local, "Packages", p, "LocalCache", "Local", "llacer"));
  } catch {
    // No Packages folder.
  }
  return dirs.filter((d) => existsSync(d));
}

const MIGRATED = ".migrated";
/** Not worth carrying over: the search index (rebuilt), a running server's address, the worker's scratch folder. */
const SKIP = /^(index-.*\.sqlite(-wal|-shm)?|server\.json|worker)$/;

/**
 * Copies the old app folders' files into `target` once, the newest copy of each where they
 * differ. Never overwrites a file already in `target`, so it's safe for two processes to run it
 * at once. The old folders are left as they were.
 */
export function migrateLegacyAppData(target: string, sources: string[]): void {
  if (existsSync(path.join(target, MIGRATED))) return;
  const newest = new Map<string, { file: string; mtime: number }>();
  const walk = (dir: string, rel: string) => {
    for (const d of readdirSync(dir, { withFileTypes: true })) {
      if (!rel && SKIP.test(d.name)) continue;
      const r = path.join(rel, d.name);
      const f = path.join(dir, d.name);
      if (d.isDirectory()) walk(f, r);
      else if (d.isFile()) {
        const mtime = statSync(f).mtimeMs;
        if ((newest.get(r)?.mtime ?? -1) < mtime) newest.set(r, { file: f, mtime });
      }
    }
  };
  for (const s of sources) {
    try {
      walk(s, "");
    } catch {
      // Unreadable: skip it.
    }
  }
  mkdirSync(target, { recursive: true });
  for (const [rel, { file }] of newest) {
    const to = path.join(target, rel);
    mkdirSync(path.dirname(to), { recursive: true });
    try {
      copyFileSync(file, to, constants.COPYFILE_EXCL);
    } catch {
      // Already there (written since, or by another process migrating at the same time).
    }
  }
  writeFileSync(path.join(target, MIGRATED), `Copied from:\n${sources.join("\n")}\n`);
}

export function appConfigPath(): string {
  return path.join(appDataDir(), "config.json");
}

export function readAppConfig(): AppConfig {
  try {
    return JSON.parse(readFileSync(appConfigPath(), "utf8"));
  } catch {
    return {};
  }
}

export async function writeAppConfig(patch: AppConfig): Promise<AppConfig> {
  const next = { ...readAppConfig(), ...patch };
  mkdirSync(appDataDir(), { recursive: true });
  await atomicWrite(appConfigPath(), JSON.stringify(next, null, 2) + "\n");
  return next;
}
