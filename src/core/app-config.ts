// Machine-level settings that live outside the vault: which vaults this computer uses,
// and the server's remote-access settings. Written by `llacer setup` / `llacer vaults`; never synced
// with a vault.
import { constants, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { atomicWrite } from "./util.ts";

/**
 * A registered vault (personal, work, demo…): a vault folder on this computer, or a vault that
 * another computer's llacer serves (`url` and `token`, from its connection code; see link.ts).
 */
export interface VaultDef {
  /** Stable: used in selections, write targets and badges. Never changes. */
  id: string;
  name: string;
  /** The vault folder. Absent for a vault on another computer (`url`): nothing of it is kept here but its catalogue (remote.ts). */
  path?: string;
  /** Part of the default set of vaults that reads span. */
  enabled: boolean;
  color?: string;
  /** On another computer: the llacer server that serves it (http(s)://host:port). */
  url?: string;
  /** On another computer: the link's secret (llk1.…). Never shown to browsers. */
  token?: string;
}

export interface AppConfig {
  /** Before multiple vaults: the one vault to use when neither --vault nor $LLACER_VAULT is given. Read only to migrate. */
  vault?: string;
  /** The registered vaults (see readRegistry). */
  vaults?: VaultDef[];
  /** The vault new entries, to-dos and topics go to unless a write names another. */
  default_vault?: string;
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
   * Where other computers' llacer reach the vaults this one serves (links), besides the public
   * origin: "4824" or "0.0.0.0:4824" (plain HTTP; the links are encrypted end to end).
   */
  link_listen?: string;
  /** The Android app's signing certificates' SHA-256 fingerprints (src/server/android.ts). */
  android_app_fingerprints?: string | string[];
  /** Calendar events among the reminders: https/webcal URLs or local .ics paths (calendarSettings). Off unless set. */
  calendar_ics?: string | string[];
  /** How often the calendar is read again, at most (minutes; default 15, at least 5). */
  calendar_refresh_minutes?: number;
  /** The chat's Claude, set in Settings → Assistant (src/server/ai-settings.ts). A bad value reads as not set. */
  claude_model?: string;
  claude_effort?: string;
  api_model?: string;
  api_effort?: string;
  web?: string;
  /** The desktop app looks for a new version once a day unless this is false (src/server/updates.ts). */
  update_check?: boolean;
  /** The Whisper model that transcribes speech on this PC, set in Settings → Voice (src/server/voice.ts). */
  voice_model?: string;
}

/** A calendar to read: a feed's address (https) or a local .ics file. */
export interface CalendarSource { kind: "url" | "file"; value: string }

/**
 * The calendar sources (LLACER_CALENDAR_ICS, whitespace-separated, else `calendar_ics`) and how
 * often to read them (LLACER_CALENDAR_REFRESH_MINUTES, else `calendar_refresh_minutes`). `webcal://`
 * reads as `https://`; plain `http://` and anything else is refused with a warning (which never
 * shows the address: a calendar's secret link is a password).
 */
export function calendarSettings(env: NodeJS.ProcessEnv = process.env, config: AppConfig = readAppConfig()): { sources: CalendarSource[]; refreshMinutes: number; warnings: string[] } {
  const raw = env.LLACER_CALENDAR_ICS?.trim()
    ? env.LLACER_CALENDAR_ICS.trim().split(/\s+/)
    : (Array.isArray(config.calendar_ics) ? config.calendar_ics : config.calendar_ics ? [config.calendar_ics] : []).map((s) => String(s).trim());
  const sources: CalendarSource[] = [];
  const warnings: string[] = [];
  raw.filter(Boolean).forEach((v, i) => {
    if (/^webcal:\/\//i.test(v)) sources.push({ kind: "url", value: `https://${v.slice("webcal://".length)}` });
    else if (/^https:\/\//i.test(v)) sources.push({ kind: "url", value: v });
    else if (/^http:\/\//i.test(v)) warnings.push(`calendar: source ${i + 1} is plain http://, which would send its secret link unencrypted; use its https:// (or webcal://) address.`);
    else if (path.isAbsolute(v) && /\.ics$/i.test(v)) sources.push({ kind: "file", value: v });
    else warnings.push(`calendar: source ${i + 1} isn't an https:// or webcal:// address or the absolute path of a .ics file; skipped.`);
  });
  const minutes = Number(env.LLACER_CALENDAR_REFRESH_MINUTES?.trim() || config.calendar_refresh_minutes || 15);
  return { sources, refreshMinutes: Number.isFinite(minutes) ? Math.max(5, minutes) : 15, warnings };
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
    return fromLegacyNames(JSON.parse(readFileSync(appConfigPath(), "utf8")));
  } catch {
    return {};
  }
}

/** Vaults were once called "brains": a config saved then reads in today's names (and is saved in them on the next change). */
function fromLegacyNames(raw: AppConfig & { brains?: VaultDef[]; default_brain?: string }): AppConfig {
  const { brains, default_brain, ...cfg } = raw;
  if (brains && !cfg.vaults) cfg.vaults = brains;
  if (default_brain && !cfg.default_vault) cfg.default_vault = default_brain;
  return cfg;
}

export async function writeAppConfig(patch: AppConfig): Promise<AppConfig> {
  const next: AppConfig = { ...readAppConfig(), ...patch };
  for (const k of Object.keys(next) as (keyof AppConfig)[]) if (next[k] === undefined) delete next[k];
  mkdirSync(appDataDir(), { recursive: true });
  await atomicWrite(appConfigPath(), JSON.stringify(next, null, 2) + "\n");
  return next;
}

// --- Vaults -------------------------------------------------------------------------

export const DEFAULT_VAULT = path.join(os.homedir(), "llacer");
export const VAULT_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;

export interface Registry {
  vaults: VaultDef[];
  default_vault: string;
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
 * Where this computer keeps a remote vault's catalogue (remote.ts): next to the folder vaults'
 * indexes ($LLACER_INDEX's folder, else the cache folder).
 */
export function remoteIndexPath(id: string): string {
  const dir = process.env.LLACER_INDEX ? path.dirname(path.resolve(process.env.LLACER_INDEX)) : cacheDir();
  return path.join(dir, `remote-${id}.sqlite`);
}

/** A vault that another computer's llacer serves. */
export const isRemoteDef = (b: Pick<VaultDef, "url">) => !!b.url;

/**
 * The registered vaults. A config from before multiple vaults (a single `vault`, or nothing) reads as one
 * vault, "personal"; it is saved in the new form only on the first change (writeRegistry).
 */
export function readRegistry(cfg: AppConfig = readAppConfig()): Registry {
  const vaults = cfg.vaults?.length
    ? cfg.vaults.map((b) => ({ ...b, enabled: b.enabled !== false }))
    : [{ id: "personal", name: "Personal", path: cfg.vault ?? DEFAULT_VAULT, enabled: true }];
  const fallback = vaults.find((b) => b.enabled) ?? vaults[0];
  const default_vault = vaults.some((b) => b.id === cfg.default_vault) ? cfg.default_vault! : fallback.id;
  return { vaults, default_vault };
}

/**
 * $LLACER_VAULT pins llacer to one folder, like --vault, which turns off managing vaults. Setup used
 * to leave it set, so the desktop app and `Start llacer.cmd` drop it from `env` when that folder is a
 * registered vault, and serve them all. With nothing registered yet, `adopt` registers the folder
 * first. Returns the folder llacer stays pinned to (one outside the registry), if any.
 */
export async function unpinRegisteredVault(env: NodeJS.ProcessEnv, opts: { adopt?: boolean } = {}): Promise<string | undefined> {
  const pinned = env.LLACER_VAULT;
  if (!pinned) return undefined;
  const cfg = readAppConfig();
  if (opts.adopt && !cfg.vault && !cfg.vaults?.length) await writeAppConfig({ vault: path.resolve(pinned) });
  if (!readRegistry().vaults.some((v) => v.path && samePath(v.path, pinned))) return pinned;
  delete env.LLACER_VAULT;
  return undefined;
}

export function validateRegistry(reg: Registry): void {
  const ids = new Set<string>();
  reg.vaults.forEach((b, i) => {
    if (!VAULT_ID.test(b.id)) throw new Error(`Vault id "${b.id}" must be lowercase letters, digits and dashes (up to 32).`);
    if (ids.has(b.id)) throw new Error(`Two vaults have the id "${b.id}".`);
    ids.add(b.id);
    if (!b.name?.trim()) throw new Error(`Vault "${b.id}" needs a name.`);
    if (b.url !== undefined) {
      if (!/^https?:\/\/[^/]+$/.test(b.url)) throw new Error(`Vault "${b.id}": the server address must be http(s)://host:port.`);
      if (!b.token) throw new Error(`Vault "${b.id}" needs its link secret (from the connection code).`);
      return;
    }
    if (!b.path) throw new Error(`Vault "${b.id}" needs its folder.`);
    const twin = reg.vaults.slice(0, i).find((o) => o.path && samePath(o.path, b.path!));
    if (twin) throw new Error(`Vaults "${twin.id}" and "${b.id}" are the same folder (${b.path}).`);
  });
  if (!reg.vaults.length) throw new Error("At least one vault must stay registered.");
  if (!ids.has(reg.default_vault)) throw new Error(`The default vault "${reg.default_vault}" isn't registered.`);
  if (reg.vaults.find((b) => b.id === reg.default_vault)?.url) throw new Error(`The default vault "${reg.default_vault}" is on another computer; the default vault (where new entries go, and whose key keeps the other vaults' passphrases) must be a folder on this one.`);
}

/** Saves the registry (dropping the single-vault `vault` key). */
export async function writeRegistry(reg: Registry): Promise<Registry> {
  const clean: Registry = {
    vaults: reg.vaults.map((b) => (b.url ? (({ path: _, ...rest }) => rest)(b) : { ...b, path: path.resolve(b.path ?? "") })),
    default_vault: reg.default_vault,
  };
  validateRegistry(clean);
  await writeAppConfig({ vaults: clean.vaults, default_vault: clean.default_vault, vault: undefined });
  return clean;
}

/** An id for a new vault from its name: "Work stuff" → "work-stuff" (made unique). */
export function vaultIdFor(name: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const base = name.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 28) || "vault";
  let id = base;
  for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
  return id;
}
