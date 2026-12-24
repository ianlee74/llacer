// Several vaults open side by side: personal, work, demo… Each vault is an ordinary
// LocalVault with its own index, unlock session and .llacer/ state; this layer owns them, picks the
// default write vault, and combines reads across the enabled ones (UnionView).
//
// A vault is a folder on this computer (a LocalVault), or a vault that another computer's llacer
// serves (remote.ts: a RemoteVault, which keeps only its catalogue here and fetches the rest over
// the link). Reads treat both alike (`Vault.reader`); changes to a remote vault are forwarded to
// its server (`remote(id).forward`), which is what `Vault.local` throwing RemoteCall tells a caller.
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import path from "node:path";
import { LocalVault, isVault } from "./vault.ts";
import { defaultIndexPath } from "./store.ts";
import { UnionView, type MemberVault } from "./union.ts";
import { LinkClient, helloVault, parseCode, type HelloAnswer } from "./link.ts";
import { RemoteVault } from "./remote.ts";
import * as keyring from "./keyring.ts";
import type { UnlockTarget } from "./unlock.ts";
import {
  vaultIdFor, readAppConfig, readRegistry, remoteIndexPath, samePath, validateRegistry, writeRegistry, type VaultDef, type Registry,
} from "./app-config.ts";

export type { VaultDef, Registry } from "./app-config.ts";

/** Thrown where a change would go to a vault on another computer: the caller forwards it instead (tools.ts). */
export class RemoteCall extends Error {
  readonly vault: string;
  constructor(vault: string) {
    super(`"${vault}" is served by another computer: the change goes to its server.`);
    this.vault = vault;
  }
}

/** A registered vault: what to read it with, and (a folder on this computer) its LocalVault to change it. */
export class Vault {
  readonly def: VaultDef;
  /** Reads: the LocalVault of a folder vault, the RemoteVault of one on another computer. */
  readonly reader: MemberVault;
  private readonly folder: LocalVault | null;

  constructor(def: VaultDef, reader: LocalVault | RemoteVault) {
    this.def = def;
    this.reader = reader;
    this.folder = reader instanceof LocalVault ? reader : null;
  }

  /** The LocalVault, for changes. A vault on another computer has none here: RemoteCall (forward the change). */
  get local(): LocalVault {
    if (!this.folder) throw new RemoteCall(this.def.id);
    return this.folder;
  }

  get remote(): boolean {
    return this.folder === null;
  }
}

/** A vault another computer serves: the link to its server, and its catalogue here. */
export class VaultLink {
  readonly def: VaultDef;
  readonly vault: RemoteVault;
  constructor(def: VaultDef, indexPath: string) {
    this.def = def;
    this.vault = new RemoteVault({ id: def.id, name: def.name, url: def.url!, token: def.token! }, indexPath);
  }

  get client(): LinkClient {
    return this.vault.client;
  }

  /** Asks the vault's server to do something (a tool call, a change); its answer's catalogue version is fetched first so the change reads back at once. */
  async forward<T = any>(op: string, args?: unknown): Promise<T> {
    const result = await this.client.call<T & { version?: string }>(op, args, { timeoutMs: 120_000 });
    if (result && typeof result === "object" && typeof result.version === "string") {
      const { version, ...rest } = result;
      await this.vault.syncIfNewer(version);
      return rest as T;
    }
    return result;
  }
}

export interface VaultSetOptions {
  /** --vault: one vault at this folder, ignoring (and never saving) the registry. */
  vaultArg?: string;
  /** Overrides the default index path of every vault (tests). */
  indexPath?: (def: VaultDef) => string;
}

export class VaultSet {
  private registry: Registry;
  /** True when the set comes from --vault or $LLACER_VAULT rather than the saved registry. */
  readonly ephemeral: boolean;
  private readonly locals = new Map<string, LocalVault>();
  private readonly remotes = new Map<string, VaultLink>();
  private readonly opened = new Set<string>();
  /** Why a vault couldn't be opened (a missing folder, a server never reached). */
  readonly problems = new Map<string, string>();
  private readonly indexPath?: (def: VaultDef) => string;
  /** Told about every vault once it's open (e.g. to watch its lock). */
  onOpen: ((vault: Vault) => void) | null = null;

  constructor(registry: Registry, opts: { ephemeral?: boolean; indexPath?: (def: VaultDef) => string } = {}) {
    validateRegistry(registry);
    this.registry = registry;
    this.ephemeral = !!opts.ephemeral;
    this.indexPath = opts.indexPath;
  }

  /** --vault, else $LLACER_VAULT (one temporary vault each), else the saved registry. */
  static resolve(opts: VaultSetOptions = {}): VaultSet {
    const single = opts.vaultArg || process.env.LLACER_VAULT;
    if (single) {
      const reg = readRegistry();
      // Keep the registered identity when the folder is a known vault, so badges stay stable.
      const known = reg.vaults.find((b) => b.path && samePath(b.path, single));
      const def: VaultDef = { ...(known ?? { id: "personal", name: "Personal" }), path: path.resolve(single), enabled: true };
      return new VaultSet({ vaults: [def], default_vault: def.id }, { ephemeral: true, indexPath: opts.indexPath });
    }
    return new VaultSet(readRegistry(), { indexPath: opts.indexPath });
  }

  /** One vault around a LocalVault (tests, and callers from before multiple vaults); `opened: false` opens it on first use. */
  static fromVault(vault: LocalVault, def: Partial<VaultDef> = {}, opts: { opened?: boolean } = {}): VaultSet {
    const d: VaultDef = { id: "personal", name: "Personal", enabled: true, ...def, path: vault.root };
    const set = new VaultSet({ vaults: [d], default_vault: d.id }, { ephemeral: true });
    set.locals.set(d.id, vault);
    if (opts.opened !== false) set.opened.add(d.id);
    return set;
  }

  get defs(): VaultDef[] {
    return this.registry.vaults;
  }

  get defaultId(): string {
    return this.registry.default_vault;
  }

  has(id: string): boolean {
    return this.defs.some((b) => b.id === id);
  }

  def(id: string): VaultDef {
    const d = this.defs.find((b) => b.id === id);
    if (!d) throw new Error(`No vault "${id}". Vaults: ${this.defs.map((b) => b.id).join(", ")}.`);
    return d;
  }

  /** A folder vault's LocalVault (created on first use, not yet opened). A vault on another computer has none: RemoteCall. */
  vault(id: string): LocalVault {
    const def = this.def(id);
    if (def.url) throw new RemoteCall(id);
    let v = this.locals.get(id);
    if (!v) {
      const indexPath = this.indexPath?.(def) ?? defaultIndexPath(def.path!, { shared: this.defs.length > 1 });
      v = new LocalVault(def.path!, { indexPath });
      this.locals.set(id, v);
    }
    return v;
  }

  /** What to read a vault with: its LocalVault, or a remote vault's catalogue. */
  reader(id: string): MemberVault {
    return this.isRemote(id) ? this.remote(id).vault : this.vault(id);
  }

  /** Served by another computer's llacer. */
  isRemote(id: string): boolean {
    return !!this.def(id).url;
  }

  /** A remote vault's link and catalogue. */
  remote(id: string): VaultLink {
    let r = this.remotes.get(id);
    if (!r) {
      const def = this.def(id);
      if (!def.url) throw new Error(`"${id}" is a folder on this computer, not a vault on another one.`);
      this.remotes.set(id, (r = new VaultLink(def, this.indexPath?.(def) ?? remoteIndexPath(def.id))));
    }
    return r;
  }

  /** What unlocking tries: every open vault, a remote one through its server. */
  unlockTargets(): UnlockTarget[] {
    return this.openVaults().map((b): UnlockTarget => (b.remote
      ? {
        id: b.def.id, name: b.def.name, kind: "remote",
        locked: () => !!b.reader.config.recipient && !b.reader.session.unlocked,
        unlock: (passphrase, minutes) => this.remote(b.def.id).forward("unlock", { passphrase, minutes }).then((r) => r.ttl_minutes ?? minutes),
      }
      : { id: b.def.id, name: b.def.name, kind: "folder", vault: b.local }));
  }

  get(id: string): Vault {
    const def = this.def(id);
    return new Vault(def, def.url ? this.remote(id).vault : this.vault(id));
  }

  default(): Vault {
    return this.get(this.defaultId);
  }

  /** The vaults reads span unless a selection says otherwise. */
  enabled(): Vault[] {
    return this.defs.filter((b) => b.enabled).map((b) => this.get(b.id));
  }

  /** The vaults that are open right now. */
  openVaults(): Vault[] {
    return this.defs.filter((b) => this.opened.has(b.id)).map((b) => this.get(b.id));
  }

  isOpen(id: string): boolean {
    return this.opened.has(id);
  }

  /** The vaults a selection names (unknown ids are an error), else the enabled ones. */
  select(ids?: string[]): Vault[] {
    if (!ids?.length) return this.enabled();
    return [...new Set(ids)].map((id) => this.get(id));
  }

  /**
   * The selected vaults (default: the enabled ones) read as one. The default vault comes first
   * when selected, so its copy of a topic shared with another vault is the primary one.
   */
  view(ids?: string[]): UnionView {
    let picked = this.select(ids).sort((a, b) => Number(b.def.id === this.defaultId) - Number(a.def.id === this.defaultId));
    // A vault that couldn't be opened reads as absent (its status says why).
    const open = picked.filter((b) => this.opened.has(b.def.id));
    if (open.length) picked = open;
    return new UnionView(picked.map((b) => ({ id: b.def.id, vault: b.reader })));
  }

  /**
   * Opens the given vaults (default: the enabled ones plus the default vault). A remote vault's
   * catalogue is loaded from the last run and fetched afresh; one never fetched and unreachable
   * now stays closed. Only the default vault failing to open is an error; any other is noted in
   * `problems` and left closed.
   */
  async open(vaults: Vault[] = [...this.enabled(), this.default()]): Promise<void> {
    for (const b of vaults) {
      if (this.opened.has(b.def.id)) continue;
      try {
        if (b.remote) {
          const r = this.remote(b.def.id);
          r.vault.load();
          await r.vault.sync().catch((err) => { if (!r.vault.ready) throw err; });
        } else {
          await b.local.open();
        }
      } catch (err: any) {
        this.problems.set(b.def.id, err.message);
        if (b.def.id === this.defaultId) throw err;
        continue;
      }
      this.problems.delete(b.def.id);
      this.opened.add(b.def.id);
      if (b.remote) this.remote(b.def.id).vault.start();
      this.onOpen?.(b);
    }
  }

  /**
   * Which vault a write goes to:
   *   1. the one named (`vault`);
   *   2. the vault an entry or to-do already lives in (`entryId`);
   *   3. for a topic (`slug`), the one selected vault that has it; when several do, the caller
   *      must say which;
   *   4. the default vault.
   */
  writeTarget(o: { vault?: string; entryId?: string; slug?: string; selection?: string[] } = {}): Vault {
    if (o.vault) return this.get(o.vault);
    if (o.entryId) {
      const id = o.entryId.split("#")[0];
      const owner = this.openVaults().find((b) => b.reader.getEntry(id));
      if (owner) return owner;
    }
    if (o.slug) {
      const owners = this.select(o.selection).filter((b) => this.opened.has(b.def.id) && b.reader.getTopic(o.slug!));
      if (owners.length === 1) return owners[0];
      if (owners.length > 1) {
        throw new Error(`"${o.slug}" is in more than one vault (${owners.map((b) => b.def.id).join(", ")}). Say which vault to change.`);
      }
    }
    return this.default();
  }

  /**
   * Re-reads the saved registry after a change (`llacer vaults …`, /api/vaults): vaults that are
   * gone, or whose folder or server changed, are closed. A set from --vault doesn't follow the registry.
   */
  reload(): void {
    if (this.ephemeral) return;
    const next = readRegistry();
    validateRegistry(next);
    for (const id of new Set([...this.locals.keys(), ...this.remotes.keys()])) {
      const def = next.vaults.find((b) => b.id === id);
      const was = this.registry.vaults.find((b) => b.id === id);
      const v = this.locals.get(id);
      if (!def || (v && (!def.path || !samePath(def.path, v.root))) || def.url !== was?.url || def.token !== was?.token) this.closeVault(id);
    }
    for (const id of this.problems.keys()) if (!next.vaults.some((b) => b.id === id)) this.problems.delete(id);
    this.registry = next;
  }

  private closeVault(id: string): void {
    this.locals.get(id)?.close();
    this.remotes.get(id)?.vault.stop();
    this.locals.delete(id);
    this.remotes.delete(id);
    this.opened.delete(id);
  }

  close(): void {
    for (const id of new Set([...this.locals.keys(), ...this.remotes.keys()])) this.closeVault(id);
  }
}

// --- Registry changes (`llacer vaults …`, later /api/vaults) ------------------------------
// Each reads the saved registry, changes it, validates and saves it.

const placeholderOnly = (reg: Registry) => !readAppConfig().vaults?.length && !!reg.vaults[0].path && !isVault(reg.vaults[0].path);

/**
 * Registers a vault folder. On a computer whose registry was never saved and whose placeholder
 * vault (~/llacer, or the single-vault `vault`) holds no vault, the new vault replaces the placeholder
 * and becomes the default.
 */
export async function addVault(input: { path: string; name?: string; id?: string; color?: string; enabled?: boolean }): Promise<VaultDef> {
  let reg = readRegistry();
  const full = path.resolve(input.path);
  const twin = reg.vaults.find((b) => b.path && samePath(b.path, full));
  if (twin) throw new Error(`That folder is already the vault "${twin.id}".`);
  const placeholder = placeholderOnly(reg);
  if (placeholder) reg = { vaults: [], default_vault: "" };
  const name = input.name?.trim() || (placeholder ? "Personal" : path.basename(full));
  const id = input.id ?? (placeholder && !input.name ? "personal" : vaultIdFor(name, reg.vaults.map((b) => b.id)));
  const def: VaultDef = { id, name, path: full, enabled: input.enabled ?? true };
  if (input.color) def.color = input.color;
  await writeRegistry({ vaults: [...reg.vaults, def], default_vault: reg.default_vault || id });
  return def;
}

/**
 * Registers a vault that another computer's llacer serves, from its connection code (`llacer link
 * add` there). Asks that server first: the code must work, and its vault's name is the default name.
 */
export async function addRemoteVault(input: { code: string; name?: string; id?: string; color?: string; enabled?: boolean }): Promise<VaultDef> {
  const { url, token } = parseCode(input.code);
  const reg = readRegistry();
  const twin = reg.vaults.find((b) => b.url === url && b.token?.split(".")[1] === token.id);
  if (twin) throw new Error(`That connection is already the vault "${twin.id}".`);
  const hello = await new LinkClient(url, token).call<HelloAnswer>("hello", {}, { timeoutMs: 15_000 });
  if (placeholderOnly(reg)) throw new Error("This computer has no vault of its own yet. Create one first (llacer init, or Settings → Vaults → A folder on this one): new entries go there, and its key keeps the other vaults' passphrases.");
  const name = input.name?.trim() || helloVault(hello).name;
  const id = input.id ?? vaultIdFor(name, reg.vaults.map((b) => b.id));
  const def: VaultDef = { id, name, url, token: `llk1.${token.id}.${token.secret}`, enabled: input.enabled ?? true };
  if (input.color) def.color = input.color;
  const saved = await writeRegistry({ vaults: [...reg.vaults, def], default_vault: reg.default_vault });
  return saved.vaults.find((b) => b.id === id)!;
}

/** Unregisters a vault. A folder's files stay; a remote vault's catalogue here and remembered passphrase go. */
export async function removeVault(id: string): Promise<Registry> {
  const reg = readRegistry();
  const def = reg.vaults.find((b) => b.id === id);
  if (!def) throw new Error(`No vault "${id}".`);
  if (reg.default_vault === id) throw new Error(`"${id}" is the default vault. Make another vault the default first.`);
  const next = await writeRegistry({ ...reg, vaults: reg.vaults.filter((b) => b.id !== id) });
  await keyring.forget(id);
  if (def.url) await rm(remoteIndexPath(id), { force: true }).catch(() => {});
  return next;
}

export async function updateVault(id: string, patch: Partial<Pick<VaultDef, "name" | "color" | "enabled">>): Promise<VaultDef> {
  const reg = readRegistry();
  const cur = reg.vaults.find((b) => b.id === id);
  if (!cur) throw new Error(`No vault "${id}".`);
  const next: VaultDef = { ...cur, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) };
  if (!next.enabled && reg.default_vault === id) throw new Error(`"${id}" is the default vault and can't be disabled. Make another vault the default first.`);
  await writeRegistry({ ...reg, vaults: reg.vaults.map((b) => (b.id === id ? next : b)) });
  return next;
}

/**
 * Makes `id` the default vault. The remembered passphrases are encrypted to the old default's key:
 * with its identity (`rekey.identity`, from its unlocked session) they're re-encrypted to the new
 * default's key (`rekey.recipient`); without, they're forgotten. Says which happened.
 */
export async function setDefaultVault(id: string, rekey: { identity?: string | null; recipient?: string } = {}): Promise<Registry & { passphrases: { kept: string[]; forgotten: string[] } }> {
  const reg = readRegistry();
  const cur = reg.vaults.find((b) => b.id === id);
  if (!cur) throw new Error(`No vault "${id}".`);
  if (cur.url) throw new Error(`"${id}" is on another computer. The default vault must be a folder on this one.`);
  const next = await writeRegistry({ vaults: reg.vaults.map((b) => (b.id === id ? { ...b, enabled: true } : b)), default_vault: id });
  const passphrases = reg.default_vault === id ? { kept: [], forgotten: [] } : await keyring.rekey(rekey.identity ?? null, rekey.recipient);
  return { ...next, passphrases };
}
