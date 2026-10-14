import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { LocalVault } from "../src/core/vault.ts";

/** A throwaway vault whose index lives next to it (not in %LOCALAPPDATA%). */
export async function tempVault(opts: { recipient?: string } = {}): Promise<LocalVault> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "llacer-test-"));
  return LocalVault.init(path.join(dir, "vault"), { ...opts, indexPath: path.join(dir, "index.sqlite"), photoStage: path.join(dir, "uploads") });
}

export function indexPathOf(v: LocalVault): string {
  return path.join(path.dirname(v.root), "index.sqlite");
}
