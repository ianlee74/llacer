// Machine-level settings that live outside the vault: which vault this computer uses, and the
// server's remote-access settings. Written by `brain setup`; never synced with the vault.
import { mkdirSync, readFileSync } from "node:fs";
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
  const next = { ...readAppConfig(), ...patch };
  mkdirSync(appDataDir(), { recursive: true });
  await atomicWrite(appConfigPath(), JSON.stringify(next, null, 2) + "\n");
  return next;
}
