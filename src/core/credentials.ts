// Tokens the user gave llacer for other services (now: GitHub, for research), one file each in the app
// folder's credentials/. This is the only code that knows how they're stored: as plain text in a file
// only the user may read, like the API key (api-key.ts). They're never logged, and no API returns them.
//
// Each file says how its value is stored, so that a later version can seal the plain ones as it reads
// them. A file stored in a way this version doesn't know can't be opened, and is left as it is.
import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import { appDataDir } from "./app-config.ts";
import { atomicWrite } from "./util.ts";

/** Whether what's saved here is encrypted. Settings says which. */
export const CREDENTIALS_SEALED = false;

function fileOf(name: string): string {
  if (!/^[a-z0-9-]{1,80}$/.test(name)) throw new Error("A credential's name has only lowercase letters, digits and dashes.");
  return path.join(appDataDir(), "credentials", name);
}

export async function saveCredential(name: string, value: string): Promise<void> {
  await atomicWrite(fileOf(name), JSON.stringify({ stored: "plain", value }) + "\n", 0o600);
}

/** The value, or undefined when there's none or it can't be opened. */
export async function readCredential(name: string): Promise<string | undefined> {
  const file = fileOf(name);
  try {
    const saved = JSON.parse(await readFile(file, "utf8"));
    return saved?.stored === "plain" && typeof saved.value === "string" && saved.value ? saved.value : undefined;
  } catch {
    return undefined;
  }
}

export async function deleteCredential(name: string): Promise<void> {
  await rm(fileOf(name), { force: true });
}
