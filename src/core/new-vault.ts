// Making a vault with a private tier, for the web app (Settings → Vaults) and the desktop app's
// first run. The command line's `llacer init` asks its questions on the terminal instead.
import { existsSync, readdirSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { readAppConfig, readRegistry, samePath, type VaultDef } from "./app-config.ts";
import { generateKeypair, protectIdentity } from "./crypto.ts";
import { atomicWrite } from "./util.ts";
import { LocalVault, isVault } from "./vault.ts";
import { addVault } from "./vaults.ts";

/** Makes a vault in `folder` whose private tier opens with `phrase` (none: no private tier). Returns its private key. */
export async function makeVault(folder: string, phrase?: string): Promise<string | undefined> {
  if (isVault(folder)) throw new Error(`There's already a llacer vault in ${folder}.`);
  const file = new LocalVault(folder).identityPath;
  // A key without its vault's config: writing a new one would make what it encrypted unreadable.
  if (existsSync(file)) throw new Error(`${folder} already has a private key (.llacer/identity.age) but isn't a whole vault. Choose another folder, or run \`llacer init\` there to keep that key.`);
  if (phrase === undefined) {
    (await LocalVault.init(folder)).close();
    return undefined;
  }
  const { identity, recipient } = await generateKeypair();
  await mkdir(path.dirname(file), { recursive: true });
  await atomicWrite(file, await protectIdentity(identity, phrase));
  (await LocalVault.init(folder, { recipient })).close();
  return identity;
}

/** Nothing is set up on this computer yet: no vault is registered, and there's none in the usual place. */
export function needsFirstVault(): boolean {
  const cfg = readAppConfig();
  if (process.env.LLACER_VAULT || cfg.vaults?.length || cfg.vault) return false;
  return !isVault(readRegistry().vaults[0].path!);
}

/**
 * Where a vault goes when this folder is picked: a vault or an empty (or new) folder is used as it
 * is; in a folder with other things in it (Documents, OneDrive) it gets a folder of its own.
 */
export function vaultFolderIn(picked: string): string {
  const full = path.resolve(picked);
  if (isVault(full)) return full;
  let taken = false;
  try { taken = readdirSync(full).some((n) => n !== ".DS_Store" && n !== "desktop.ini"); } catch { /* not there yet */ }
  return taken ? path.join(full, "llacer") : full;
}

/** The first run's last step: makes the vault, or takes the one already there, and registers it as the default. */
export async function firstVault(folder: string, phrase: string): Promise<VaultDef> {
  if (!path.isAbsolute(folder)) throw new Error("Give the vault's full folder path.");
  if (!isVault(folder)) await makeVault(folder, phrase);
  // The usual place (~/llacer) is this computer's vault without being registered.
  const known = readRegistry().vaults.find((v) => v.path && samePath(v.path, folder));
  return known ?? addVault({ path: folder });
}
