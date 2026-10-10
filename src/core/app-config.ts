// Machine-level settings that live outside the vault: which vaults ("brains") this computer uses,
// and the server's remote-access settings. Written by `brain setup` / `brain brains`; never synced
// with a vault.
import { constants, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { atomicWrite } from "./util.ts";

/**
 * A registered brain (personal, work, demo…): a vault folder on this computer, or a brain that
 * another computer's llacer serves (`url` and `token`, from its connection code; see link.ts).
 */
export interface BrainDef {
  /** Stable: used in selections, write targets and badges. Never changes. */
  id: string;
  name: string;
  /** The vault folder. Absent for a brain on another computer (`url`): nothing of it is kept here but its catalogue (remote.ts). */
  path?: string;
  /** Part of the default set of brains that reads span. */
  enabled: boolean;
  color?: string;
  /** On another computer: the llacer server that serves it (http(s)://host:port). */
  url?: string;
  /** On another computer: the link's secret (llk1.…). Never shown to browsers. */
  token?: string;
}

export interface AppConfig {
  /** Before brains: the one vault to use when neither --vault nor $LLACER_VAULT is given. Read only to migrate. */
  vault?: string;
  /** The registered brains (see readRegistry). */
  brains?: BrainDef[];
  /** The brain new entries, to-dos and topics go to unless a write names another. */
  default_brain?: string;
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
  /**
   * Where other computers' llacer reach the brains this one serves (links), besides the public
   * origin: "4824" or "0.0.0.0:4824" (plain HTTP; the links are encrypted end to end).
   */
  link_listen?: string;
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
  const next: AppConfig = { ...readAppConfig(), ...patch };
  for (const k of Object.keys(next) as (keyof AppConfig)[]) if (next[k] === undefined) delete next[k];
  mkdirSync(appDataDir(), { recursive: true });
  await atomicWrite(appConfigPath(), JSON.stringify(next, null, 2) + "\n");
  return next;
}

// --- Brains -------------------------------------------------------------------------

export const DEFAULT_VAULT = path.join(os.homedir(), "llacer");
export const BRAIN_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;

export interface Registry {
  brains: BrainDef[];
  default_brain: string;
}

/** Same folder, compared the way the file system does (case-insensitive on Windows and macOS). */
export function samePath(a: string, b: string): boolean {
  const norm = (p: string) => {
    const r = path.resolve(p);
    return process.platform === "linux" ? r : r.toLowerCase();
  };
  return norm(a) === norm(b);
}

/**
 * Where this computer keeps a remote brain's catalogue (remote.ts): next to the folder brains'
 * indexes ($LLACER_INDEX's folder, else the cache folder).
 */
export function remoteIndexPath(id: string): string {
  const dir = process.env.LLACER_INDEX ? path.dirname(path.resolve(process.env.LLACER_INDEX)) : cacheDir();
  return path.join(dir, `remote-${id}.sqlite`);
}

/** A brain that another computer's llacer serves. */
export const isRemoteDef = (b: Pick<BrainDef, "url">) => !!b.url;

/**
 * The registered brains. A config from before brains (a single `vault`, or nothing) reads as one
 * brain, "personal"; it is saved in the new form only on the first change (writeRegistry).
 */
export function readRegistry(cfg: AppConfig = readAppConfig()): Registry {
  const brains = cfg.brains?.length
    ? cfg.brains.map((b) => ({ ...b, enabled: b.enabled !== false }))
    : [{ id: "personal", name: "Personal", path: cfg.vault ?? DEFAULT_VAULT, enabled: true }];
  const fallback = brains.find((b) => b.enabled) ?? brains[0];
  const default_brain = brains.some((b) => b.id === cfg.default_brain) ? cfg.default_brain! : fallback.id;
  return { brains, default_brain };
}

export function validateRegistry(reg: Registry): void {
  const ids = new Set<string>();
  reg.brains.forEach((b, i) => {
    if (!BRAIN_ID.test(b.id)) throw new Error(`Brain id "${b.id}" must be lowercase letters, digits and dashes (up to 32).`);
    if (ids.has(b.id)) throw new Error(`Two brains have the id "${b.id}".`);
    ids.add(b.id);
    if (!b.name?.trim()) throw new Error(`Brain "${b.id}" needs a name.`);
    if (b.url !== undefined) {
      if (!/^https?:\/\/[^/]+$/.test(b.url)) throw new Error(`Brain "${b.id}": the server address must be http(s)://host:port.`);
      if (!b.token) throw new Error(`Brain "${b.id}" needs its link secret (from the connection code).`);
      return;
    }
    if (!b.path) throw new Error(`Brain "${b.id}" needs its folder.`);
    const twin = reg.brains.slice(0, i).find((o) => o.path && samePath(o.path, b.path!));
    if (twin) throw new Error(`Brains "${twin.id}" and "${b.id}" are the same folder (${b.path}).`);
  });
  if (!reg.brains.length) throw new Error("At least one brain must stay registered.");
  if (!ids.has(reg.default_brain)) throw new Error(`The default brain "${reg.default_brain}" isn't registered.`);
  if (reg.brains.find((b) => b.id === reg.default_brain)?.url) throw new Error(`The default brain "${reg.default_brain}" is on another computer; the default brain (where new entries go, and whose key keeps the other brains' passphrases) must be a folder on this one.`);
}

/** Saves the registry (dropping the pre-brains `vault` key). */
export async function writeRegistry(reg: Registry): Promise<Registry> {
  const clean: Registry = {
    brains: reg.brains.map((b) => (b.url ? (({ path: _, ...rest }) => rest)(b) : { ...b, path: path.resolve(b.path ?? "") })),
    default_brain: reg.default_brain,
  };
  validateRegistry(clean);
  await writeAppConfig({ brains: clean.brains, default_brain: clean.default_brain, vault: undefined });
  return clean;
}

/** An id for a new brain from its name: "Work stuff" → "work-stuff" (made unique). */
export function brainIdFor(name: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const base = name.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 28) || "brain";
  let id = base;
  for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
  return id;
}
