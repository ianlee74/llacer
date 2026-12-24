// The Claude API key for the chat's fallback engine: $ANTHROPIC_API_KEY, else the one saved in
// Settings → Assistant, in a file of its own in the app folder (not config.json, which people share when
// asking for help). It's never logged, and no API returns it.
import { readFileSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { appDataDir } from "./app-config.ts";

export const apiKeyPath = () => path.join(appDataDir(), "anthropic-key");

function saved(): string | undefined {
  try {
    return readFileSync(apiKeyPath(), "utf8").trim() || undefined;
  } catch {
    return undefined;
  }
}

export const readApiKey = (env: NodeJS.ProcessEnv = process.env): string | undefined => env.ANTHROPIC_API_KEY?.trim() || saved();

export function apiKeySource(env: NodeJS.ProcessEnv = process.env): "env" | "saved" | "none" {
  return env.ANTHROPIC_API_KEY?.trim() ? "env" : saved() ? "saved" : "none";
}

/** Saves the key, or (null) forgets it. */
export async function saveApiKey(key: string | null): Promise<void> {
  if (key === null) return rm(apiKeyPath(), { force: true });
  await mkdir(appDataDir(), { recursive: true });
  await writeFile(apiKeyPath(), key, { mode: 0o600 });
}
