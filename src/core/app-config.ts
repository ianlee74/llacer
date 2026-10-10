// Machine-level settings that live outside the vault: which vaults ("brains") this computer uses,
// and the server's remote-access settings. Written by `brain setup` / `brain brains`; never synced
// with a vault.
import { mkdirSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { atomicWrite } from "./util.ts";

/** A registered vault ("brain"): personal, work, demo… */
export interface BrainDef {
  /** Stable: used in selections, write targets and badges. Never changes. */
  id: string;
  name: string;
  path: string;
  /** Part of the default set of brains that reads span. */
  enabled: boolean;
  color?: string;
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
}

/** Per-user app folder: $LLACER_DATA, else the platform's usual place. */
export function appDataDir(): string {
  if (process.env.LLACER_DATA) return process.env.LLACER_DATA;
  const home = os.homedir();
  if (process.platform === "win32") return path.join(process.env.LOCALAPPDATA || path.join(home, "AppData", "Local"), "llacer");
  if (process.platform === "darwin") return path.join(home, "Library", "Application Support", "llacer");
  return path.join(process.env.XDG_CONFIG_HOME || path.join(home, ".config"), "llacer");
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
    const twin = reg.brains.slice(0, i).find((o) => samePath(o.path, b.path));
    if (twin) throw new Error(`Brains "${twin.id}" and "${b.id}" are the same folder (${b.path}).`);
  });
  if (!reg.brains.length) throw new Error("At least one brain must stay registered.");
  if (!ids.has(reg.default_brain)) throw new Error(`The default brain "${reg.default_brain}" isn't registered.`);
}

/** Saves the registry (dropping the pre-brains `vault` key). */
export async function writeRegistry(reg: Registry): Promise<Registry> {
  const clean: Registry = {
    brains: reg.brains.map((b) => ({ ...b, path: path.resolve(b.path) })),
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
