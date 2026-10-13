import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Vault } from "../src/core/vault.ts";

/** A throwaway vault whose index lives next to it (not in %LOCALAPPDATA%). */
export async function tempVault(opts: { recipient?: string } = {}): Promise<Vault> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "llacer-test-"));
  return Vault.init(path.join(dir, "vault"), { ...opts, indexPath: path.join(dir, "index.sqlite"), photoStage: path.join(dir, "uploads") });
}

export function indexPathOf(v: Vault): string {
  return path.join(path.dirname(v.root), "index.sqlite");
}
