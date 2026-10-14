// Remembered passphrases: so unlocking the default vault unlocks the other vaults too (a folder
// vault with its own passphrase, or a vault on another computer, whose passphrase then goes to its
// server over the encrypted link).
//
// Each is kept in the app folder, keyring/<vault id>.age, encrypted to the default vault's own key
// (its age recipient). Writing one needs only that public key; reading them needs the default
// vault's identity, which is in memory only while it is unlocked. So the passphrases are as safe
// as the default vault's private data, and never leave this computer in the clear except over a
// link, to the vault they belong to.
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { appDataDir } from "./app-config.ts";
import { decryptText, encryptText } from "./crypto.ts";

export const keyringDir = (dir = appDataDir()) => path.join(dir, "keyring");
const fileOf = (id: string, dir?: string) => path.join(keyringDir(dir), `${id}.age`);

/** Remembers `passphrase` for vault `id`, encrypted to `recipient` (the default vault's key). */
export async function remember(id: string, passphrase: string, recipient: string, dir?: string): Promise<void> {
  await mkdir(keyringDir(dir), { recursive: true });
  await writeFile(fileOf(id, dir), await encryptText(passphrase, recipient));
}

export async function forget(id: string, dir?: string): Promise<boolean> {
  const f = fileOf(id, dir);
  if (!existsSync(f)) return false;
  await rm(f, { force: true });
  return true;
}

/** The vaults with a remembered passphrase. */
export async function stored(dir?: string): Promise<string[]> {
  try {
    return (await readdir(keyringDir(dir))).filter((n) => n.endsWith(".age")).map((n) => n.slice(0, -4)).sort();
  } catch {
    return [];
  }
}

export const remembered = (id: string, dir?: string): boolean => existsSync(fileOf(id, dir));

/**
 * The remembered passphrases of `ids`, opened with the default vault's identity. One that can't be
 * opened (remembered under an earlier default vault) is left out and named in `unreadable`.
 */
export async function recall(ids: string[], identity: string, dir?: string): Promise<{ passphrases: Map<string, string>; unreadable: string[] }> {
  const passphrases = new Map<string, string>();
  const unreadable: string[] = [];
  for (const id of ids) {
    const f = fileOf(id, dir);
    if (!existsSync(f)) continue;
    try {
      passphrases.set(id, await decryptText(new Uint8Array(await readFile(f)), identity));
    } catch {
      unreadable.push(id);
    }
  }
  return { passphrases, unreadable };
}

/**
 * The default vault changed: re-encrypts every remembered passphrase to the new default's key
 * (needs the old default's identity, i.e. it unlocked). Without it the passphrases can't be read
 * any more, so they are forgotten; the ids are returned either way for the caller to say.
 */
export async function rekey(identity: string | null, recipient: string | undefined, dir?: string): Promise<{ kept: string[]; forgotten: string[] }> {
  const ids = await stored(dir);
  if (!ids.length) return { kept: [], forgotten: [] };
  if (identity && recipient) {
    const { passphrases, unreadable } = await recall(ids, identity, dir);
    for (const [id, pass] of passphrases) await remember(id, pass, recipient, dir);
    for (const id of unreadable) await forget(id, dir);
    return { kept: [...passphrases.keys()], forgotten: unreadable };
  }
  for (const id of ids) await forget(id, dir);
  return { kept: [], forgotten: ids };
}
