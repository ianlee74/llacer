// Several vaults ("brains") open side by side: personal, work, demo… Each brain is an ordinary
// Vault with its own index, unlock session and .brain/ state; this layer owns them, picks the
// default write brain, and combines reads across the enabled ones (UnionView).
//
// A brain is a folder on this computer, or a brain that another computer's llacer serves
// (remote.ts): then its Vault is a read-only copy, kept current over the link, and changes are
// forwarded to that server (`remote(id).forward`).
import { existsSync } from "node:fs";
import path from "node:path";
import { Vault } from "./vault.ts";
import { defaultIndexPath } from "./store.ts";
import { UnionView } from "./union.ts";
import { LinkClient, parseCode } from "./link.ts";
import { Mirror } from "./remote.ts";
import { setReadOnly } from "./util.ts";
import type { UnlockTarget } from "./unlock.ts";
import {
  brainIdFor, readAppConfig, readRegistry, samePath, validateRegistry, writeRegistry, type BrainDef, type Registry,
} from "./app-config.ts";

export type { BrainDef, Registry } from "./app-config.ts";

export interface Brain {
  def: BrainDef;
  vault: Vault;
}

/** A brain another computer serves: the link to its server and this computer's copy. */
export class RemoteBrain {
  readonly def: BrainDef;
  readonly client: LinkClient;
  readonly mirror: Mirror;
  constructor(def: BrainDef) {
    this.def = def;
    this.client = new LinkClient(def.url!, def.token!);
    this.mirror = new Mirror(def.path, this.client);
  }

  /** Asks the brain's server to do something (a tool call, a change), then syncs the copy so it reads back at once. */
  async forward<T = any>(op: string, args?: unknown): Promise<T> {
    const result = await this.client.call<T>(op, args, { timeoutMs: 120_000 });
    await this.mirror.syncNow().catch(() => {}); // still readable; the next sync catches up
    return result;
  }
}

/** Thrown where a change would go to a brain on another computer: the caller forwards it instead (tools.ts). */
export class RemoteCall extends Error {
  readonly brain: string;
  constructor(brain: string) {
    super(`"${brain}" is served by another computer: the change goes to its server.`);
    this.brain = brain;
  }
}

export interface BrainSetOptions {
  /** --vault: one brain at this folder, ignoring (and never saving) the registry. */
  vaultArg?: string;
  /** Overrides the default index path of every brain (tests). */
  indexPath?: (def: BrainDef) => string;
}

export class BrainSet {
  private registry: Registry;
  /** True when the set comes from --vault or $LLACER_VAULT rather than the saved registry. */
  readonly ephemeral: boolean;
  private readonly vaults = new Map<string, Vault>();
  private readonly remotes = new Map<string, RemoteBrain>();
  private readonly opened = new Set<string>();
  /** Why a brain couldn't be opened (a missing folder, a server that can't be reached for a first copy). */
  readonly problems = new Map<string, string>();
  private readonly indexPath?: (def: BrainDef) => string;
  /** Told about every brain once its vault is open (e.g. to watch its lock). */
  onOpen: ((brain: Brain) => void) | null = null;

  constructor(registry: Registry, opts: { ephemeral?: boolean; indexPath?: (def: BrainDef) => string } = {}) {
    validateRegistry(registry);
    this.registry = registry;
    this.ephemeral = !!opts.ephemeral;
    this.indexPath = opts.indexPath;
  }

  /** --vault, else $LLACER_VAULT (one temporary brain each), else the saved registry. */
  static resolve(opts: BrainSetOptions = {}): BrainSet {
    const single = opts.vaultArg || process.env.LLACER_VAULT;
    if (single) {
      const reg = readRegistry();
      // Keep the registered identity when the folder is a known brain, so badges stay stable.
      const known = reg.brains.find((b) => samePath(b.path, single));
      const def: BrainDef = { ...(known ?? { id: "personal", name: "Personal" }), path: path.resolve(single), enabled: true };
      return new BrainSet({ brains: [def], default_brain: def.id }, { ephemeral: true, indexPath: opts.indexPath });
    }
    return new BrainSet(readRegistry(), { indexPath: opts.indexPath });
  }

  /** One brain around a Vault (tests, and callers from before brains); `opened: false` opens it on first use. */
  static fromVault(vault: Vault, def: Partial<BrainDef> = {}, opts: { opened?: boolean } = {}): BrainSet {
    const d: BrainDef = { id: "personal", name: "Personal", enabled: true, ...def, path: vault.root };
    const set = new BrainSet({ brains: [d], default_brain: d.id }, { ephemeral: true });
    set.vaults.set(d.id, vault);
    if (opts.opened !== false) set.opened.add(d.id);
    return set;
  }

  get defs(): BrainDef[] {
    return this.registry.brains;
  }

  get defaultId(): string {
    return this.registry.default_brain;
  }

  has(id: string): boolean {
    return this.defs.some((b) => b.id === id);
  }

  def(id: string): BrainDef {
    const d = this.defs.find((b) => b.id === id);
    if (!d) throw new Error(`No brain "${id}". Brains: ${this.defs.map((b) => b.id).join(", ")}.`);
    return d;
  }

  /** The brain's Vault (created on first use, not yet opened). A remote brain's is its read-only copy. */
  vault(id: string): Vault {
    let v = this.vaults.get(id);
    if (!v) {
      const def = this.def(id);
      const indexPath = this.indexPath?.(def) ?? defaultIndexPath(def.path, { shared: this.defs.length > 1 });
      v = new Vault(def.path, { indexPath, readOnly: !!def.url });
      if (def.url) setReadOnly(def.path, `"${def.name}" is a copy of a brain on ${def.url}; changes go to that server.`);
      this.vaults.set(id, v);
    }
    return v;
  }

  /** Served by another computer's llacer. */
  isRemote(id: string): boolean {
    return !!this.def(id).url;
  }

  /** A remote brain's link and copy. */
  remote(id: string): RemoteBrain {
    let r = this.remotes.get(id);
    if (!r) {
      const def = this.def(id);
      if (!def.url) throw new Error(`"${id}" is a folder on this computer, not a brain on another one.`);
      this.remotes.set(id, (r = new RemoteBrain(def)));
      r.mirror.onChange = async (paths) => {
        if (!this.opened.has(id)) return;
        const v = this.vault(id);
        if (paths.includes(".brain/config.json")) await v.reloadConfig();
        if (paths.includes(".brain/tags.yaml")) v.store.tagsDirty = true;
        await v.refresh();
        // Private data changed on the server (an unlock there merged queued changes): read it again.
        if (v.session.unlocked && paths.some((p) => p.startsWith("private/") || p.endsWith(".age"))) await v.loadPrivate();
      };
    }
    return r;
  }

  /** What unlocking tries: every open brain. A remote brain's server is unlocked along with its copy. */
  unlockTargets(): UnlockTarget[] {
    return this.openBrains().map((b) => ({
      id: b.def.id, name: b.def.name, vault: b.vault,
      ...(b.def.url ? { after: (passphrase: string, minutes: number) => this.remote(b.def.id).forward("unlock", { passphrase, minutes }).then(() => {}) } : {}),
    }));
  }

  get(id: string): Brain {
    return { def: this.def(id), vault: this.vault(id) };
  }

  default(): Brain {
    return this.get(this.defaultId);
  }

  /** The brains reads span unless a selection says otherwise. */
  enabled(): Brain[] {
    return this.defs.filter((b) => b.enabled).map((b) => this.get(b.id));
  }

  /** The brains whose vaults are open right now. */
  openBrains(): Brain[] {
    return this.defs.filter((b) => this.opened.has(b.id)).map((b) => this.get(b.id));
  }

  isOpen(id: string): boolean {
    return this.opened.has(id);
  }

  /** The brains a selection names (unknown ids are an error), else the enabled ones. */
  select(ids?: string[]): Brain[] {
    if (!ids?.length) return this.enabled();
    return [...new Set(ids)].map((id) => this.get(id));
  }

  /**
   * The selected brains (default: the enabled ones) read as one. The default brain comes first
   * when selected, so its copy of a topic shared with another brain is the primary one.
   */
  view(ids?: string[]): UnionView {
    let picked = this.select(ids).sort((a, b) => Number(b.def.id === this.defaultId) - Number(a.def.id === this.defaultId));
    // A brain that couldn't be opened reads as absent (its status says why).
    const open = picked.filter((b) => this.opened.has(b.def.id));
    if (open.length) picked = open;
    return new UnionView(picked.map((b) => ({ id: b.def.id, vault: b.vault })));
  }

  /**
   * Opens the vaults of the given brains (default: the enabled ones plus the default brain). A
   * remote brain without a copy yet is synced first; afterwards its copy is kept current. Only the
   * default brain failing to open is an error; any other is noted in `problems` and left closed.
   */
  async open(brains: Brain[] = [...this.enabled(), this.default()]): Promise<void> {
    for (const b of brains) {
      if (this.opened.has(b.def.id)) continue;
      try {
        if (b.def.url) {
          const r = this.remote(b.def.id);
          if (!r.mirror.hasCopy) await r.mirror.syncNow();
        }
        await b.vault.open();
      } catch (err: any) {
        this.problems.set(b.def.id, err.message);
        if (b.def.id === this.defaultId) throw err;
        continue;
      }
      this.problems.delete(b.def.id);
      this.opened.add(b.def.id);
      if (b.def.url) {
        const r = this.remote(b.def.id);
        // Locking here locks the server too; its own timer locks it otherwise.
        b.vault.session.lockListeners.add((reason) => { if (reason === "manual") void r.client.call("lock").catch(() => {}); });
        r.mirror.start();
      }
      this.onOpen?.(b);
    }
  }

  /**
   * Which brain a write goes to:
   *   1. the one named (`brain`);
   *   2. the brain an entry or to-do already lives in (`entryId`);
   *   3. for a topic (`slug`), the one selected brain that has it; when several do, the caller
   *      must say which;
   *   4. the default brain.
   */
  writeTarget(o: { brain?: string; entryId?: string; slug?: string; selection?: string[] } = {}): Brain {
    if (o.brain) return this.get(o.brain);
    if (o.entryId) {
      const id = o.entryId.split("#")[0];
      const owner = this.openBrains().find((b) => b.vault.getEntry(id));
      if (owner) return owner;
    }
    if (o.slug) {
      const owners = this.select(o.selection).filter((b) => this.opened.has(b.def.id) && b.vault.getTopic(o.slug!));
      if (owners.length === 1) return owners[0];
      if (owners.length > 1) {
        throw new Error(`"${o.slug}" is in more than one brain (${owners.map((b) => b.def.id).join(", ")}). Say which brain to change.`);
      }
    }
    return this.default();
  }

  /**
   * Re-reads the saved registry after a change (`brain brains …`, /api/brains): brains that are
   * gone, or whose folder changed, are closed. A set from --vault doesn't follow the registry.
   */
  reload(): void {
    if (this.ephemeral) return;
    const next = readRegistry();
    validateRegistry(next);
    for (const id of [...this.vaults.keys()]) {
      const v = this.vaults.get(id)!;
      const def = next.brains.find((b) => b.id === id);
      const was = this.registry.brains.find((b) => b.id === id);
      if (!def || !samePath(def.path, v.root) || def.url !== was?.url || def.token !== was?.token) this.closeBrain(id);
    }
    for (const id of this.problems.keys()) if (!next.brains.some((b) => b.id === id)) this.problems.delete(id);
    this.registry = next;
  }

  private closeBrain(id: string): void {
    const v = this.vaults.get(id);
    v?.close();
    this.remotes.get(id)?.mirror.stop();
    if (v?.readOnly) setReadOnly(v.root, null);
    this.vaults.delete(id);
    this.remotes.delete(id);
    this.opened.delete(id);
  }

  close(): void {
    for (const id of new Set([...this.vaults.keys(), ...this.remotes.keys()])) this.closeBrain(id);
  }
}

// --- Registry changes (`brain brains …`, later /api/brains) ------------------------------
// Each reads the saved registry, changes it, validates and saves it.

/**
 * Registers a vault folder. On a computer whose registry was never saved and whose placeholder
 * brain (~/llacer, or the pre-brains `vault`) holds no vault, the new brain replaces the placeholder
 * and becomes the default.
 */
export async function addBrain(input: { path: string; name?: string; id?: string; color?: string; enabled?: boolean }): Promise<BrainDef> {
  let reg = readRegistry();
  const full = path.resolve(input.path);
  const twin = reg.brains.find((b) => samePath(b.path, full));
  if (twin) throw new Error(`That folder is already the brain "${twin.id}".`);
  const placeholder = !readAppConfig().brains?.length && !existsSync(path.join(reg.brains[0].path, ".brain", "config.json"));
  if (placeholder) reg = { brains: [], default_brain: "" };
  const name = input.name?.trim() || (placeholder ? "Personal" : path.basename(full));
  const id = input.id ?? (placeholder && !input.name ? "personal" : brainIdFor(name, reg.brains.map((b) => b.id)));
  const def: BrainDef = { id, name, path: full, enabled: input.enabled ?? true };
  if (input.color) def.color = input.color;
  await writeRegistry({ brains: [...reg.brains, def], default_brain: reg.default_brain || id });
  return def;
}

/**
 * Registers a brain that another computer's llacer serves, from its connection code (`brain link
 * add` there). Asks that server first: the code must work, and its brain's name is the default name.
 */
export async function addRemoteBrain(input: { code: string; name?: string; id?: string; color?: string; enabled?: boolean }): Promise<BrainDef> {
  const { url, token } = parseCode(input.code);
  const reg = readRegistry();
  const twin = reg.brains.find((b) => b.url === url && b.token?.split(".")[1] === token.id);
  if (twin) throw new Error(`That connection is already the brain "${twin.id}".`);
  const hello = await new LinkClient(url, token).call<{ brain: { id: string; name: string } }>("hello", {}, { timeoutMs: 15_000 });
  const placeholder = !readAppConfig().brains?.length && !existsSync(path.join(reg.brains[0].path, ".brain", "config.json"));
  const base = placeholder ? [] : reg.brains;
  const name = input.name?.trim() || hello.brain.name;
  const id = input.id ?? brainIdFor(name, base.map((b) => b.id));
  const def: BrainDef = { id, name, path: "", url, token: `llk1.${token.id}.${token.secret}`, enabled: input.enabled ?? true };
  if (input.color) def.color = input.color;
  const saved = await writeRegistry({ brains: [...base, def], default_brain: placeholder ? id : reg.default_brain });
  return saved.brains.find((b) => b.id === id)!;
}

export async function removeBrain(id: string): Promise<Registry> {
  const reg = readRegistry();
  if (!reg.brains.some((b) => b.id === id)) throw new Error(`No brain "${id}".`);
  if (reg.default_brain === id) throw new Error(`"${id}" is the default brain. Make another brain the default first.`);
  return writeRegistry({ ...reg, brains: reg.brains.filter((b) => b.id !== id) });
}

export async function updateBrain(id: string, patch: Partial<Pick<BrainDef, "name" | "color" | "enabled">>): Promise<BrainDef> {
  const reg = readRegistry();
  const cur = reg.brains.find((b) => b.id === id);
  if (!cur) throw new Error(`No brain "${id}".`);
  const next: BrainDef = { ...cur, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) };
  if (!next.enabled && reg.default_brain === id) throw new Error(`"${id}" is the default brain and can't be disabled. Make another brain the default first.`);
  await writeRegistry({ ...reg, brains: reg.brains.map((b) => (b.id === id ? next : b)) });
  return next;
}

export async function setDefaultBrain(id: string): Promise<Registry> {
  const reg = readRegistry();
  const cur = reg.brains.find((b) => b.id === id);
  if (!cur) throw new Error(`No brain "${id}".`);
  return writeRegistry({ brains: reg.brains.map((b) => (b.id === id ? { ...b, enabled: true } : b)), default_brain: id });
}
