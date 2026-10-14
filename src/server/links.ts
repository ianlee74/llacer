// The serving side of links (src/core/link.ts): other computers' llacer reading and changing the
// vaults on this one, at POST /link.
//
// links.json (in the app folder, never in a vault) holds one entry per connection code made here:
// its name, the one vault it reaches, and the key derived from its secret (the secret itself isn't
// kept). Removing an entry cuts that computer off at once.
//
// What a link can do, all on its one vault: fetch the vault's catalogue (remote.ts: the index
// material, never the documents) and read one thing at a time (an entry's text, a topic's record,
// a search), run llacer's tools (the same as Claude's), make the Family and Projects views' changes,
// and unlock or lock the private tier with the passphrase typed on the other computer. It can't
// manage vaults, passkeys or other links. Every change's answer carries the catalogue version
// afterwards, so the other computer fetches it before showing the result.
import { watch, type FSWatcher } from "node:fs";
import { mkdir, readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { appDataDir } from "../core/app-config.ts";
import { VaultSet, type Vault } from "../core/vaults.ts";
import {
  CLOCK_SKEW_MS, answerAad, formatToken, linkKey, newLinkToken, requestAad, seal, unseal, type LinkAnswer, type LinkRequest, type Sealed,
} from "../core/link.ts";
import { catalogueOf, type Catalogue, type CatalogueAnswer } from "../core/remote.ts";
import { UnlockPrompt } from "../core/unlock.ts";
import { atomicWrite } from "../core/util.ts";
import type { LocalVault } from "../core/vault.ts";
import { McpContext, createMcpServer } from "../mcp/tools.ts";
import { addFamilyLink, removeFamilyLink, setGender, FamilyError } from "./family.ts";
import { ContactError, updateContact } from "./contact.ts";
import { handleWork } from "./work.ts";
import type { AuditLog } from "./audit.ts";

export interface StoredLink {
  id: string;
  /** Who it's for ("Work laptop"). */
  name: string;
  /** The vault it reaches. */
  vault: string;
  /** linkKey(token), base64. */
  key: string;
  created: string;
  last_used?: string;
}

const linksFile = (dir = appDataDir()) => path.join(dir, "links.json");

async function readLinks(dir?: string): Promise<StoredLink[]> {
  try {
    const data = JSON.parse(await readFile(linksFile(dir), "utf8"));
    // Links saved when vaults were called "brains" name theirs in `brain`.
    return Array.isArray(data?.links) ? data.links.map(({ brain, ...l }: StoredLink & { brain?: string }) => ({ ...l, vault: l.vault ?? brain })) : [];
  } catch {
    return [];
  }
}

async function writeLinks(links: StoredLink[], dir?: string): Promise<void> {
  await mkdir(path.dirname(linksFile(dir)), { recursive: true });
  await atomicWrite(linksFile(dir), JSON.stringify({ links }, null, 2) + "\n");
}

/** A new link to `vault`: returns its secret (shown once, in the connection code) and what's stored. */
export async function createLink(input: { name: string; vault: string; dir?: string }): Promise<{ link: StoredLink; token: string }> {
  const t = newLinkToken();
  const link: StoredLink = { id: t.id, name: input.name.trim().slice(0, 60) || "Another computer", vault: input.vault, key: linkKey(t).toString("base64"), created: new Date().toISOString() };
  await writeLinks([...(await readLinks(input.dir)), link], input.dir);
  return { link, token: formatToken(t) };
}

/** The links made here (without their keys). */
export async function listLinks(dir?: string): Promise<Omit<StoredLink, "key">[]> {
  return (await readLinks(dir)).map(({ key: _, ...l }) => l);
}

/** Removes links by id or name; those computers can't connect any more. */
export async function removeLinks(match: string, dir?: string): Promise<Omit<StoredLink, "key">[]> {
  const all = await readLinks(dir);
  const gone = all.filter((l) => l.id === match || l.name.toLowerCase() === match.toLowerCase());
  if (gone.length) await writeLinks(all.filter((l) => !gone.includes(l)), dir);
  return gone.map(({ key: _, ...l }) => l);
}

/**
 * The addresses a connection code can give for this server: the public origin (HTTPS), the link
 * listener on each of this computer's network addresses, and 127.0.0.1 (another llacer on this
 * same computer).
 */
export function linkAddresses(o: { publicOrigin?: string; linkPort?: number; linkHost?: string; localPort?: number }): { label: string; url: string }[] {
  const out: { label: string; url: string }[] = [];
  if (o.publicOrigin) out.push({ label: "Over HTTPS (its public name)", url: o.publicOrigin });
  if (o.linkPort) {
    const any = !o.linkHost || o.linkHost === "0.0.0.0" || o.linkHost === "::";
    const hosts = any
      ? Object.values(os.networkInterfaces()).flat().filter((a) => a && a.family === "IPv4" && !a.internal).map((a) => a!.address)
      : [o.linkHost!];
    for (const h of hosts) out.push({ label: `On the local network (${h})`, url: `http://${h}:${o.linkPort}` });
  }
  if (o.localPort) out.push({ label: "From this computer", url: `http://127.0.0.1:${o.localPort}` });
  return out;
}

// --- The catalogue, kept current on the other computer with a long poll ----------------------

/** Wakes long polls when something in a vault changes (a recursive watch, and the lock; a timer where there's no watcher). */
class Changes {
  private watcher: FSWatcher | null = null;
  private waiters = new Set<() => void>();
  closed = false;
  constructor(vault: LocalVault) {
    try {
      this.watcher = watch(vault.root, { recursive: true, persistent: false }, () => this.wake());
      this.watcher.on("error", () => { this.watcher?.close(); this.watcher = null; });
      this.watcher.unref();
    } catch {
      this.watcher = null;
    }
    vault.session.lockListeners.add(() => this.wake());
    vault.session.unlockListeners.add(() => this.wake());
  }
  wake(): void {
    for (const w of this.waiters) w();
    this.waiters.clear();
  }
  /** Resolves on the next change, or after `ms` (sooner without a watcher, to look again). */
  next(ms: number): Promise<void> {
    return new Promise((resolve) => {
      if (this.closed) return resolve();
      const t = setTimeout(done, this.watcher ? ms : Math.min(ms, 3_000));
      t.unref();
      function done() { clearTimeout(t); resolve(); }
      this.waiters.add(done);
    });
  }
  close(): void {
    this.closed = true;
    this.watcher?.close();
    for (const w of this.waiters) w();
    this.waiters.clear();
  }
}

// --- The endpoint -------------------------------------------------------------------------------

class LinkHttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface LinkServerOptions {
  /** Where links.json lives (default: the app folder). */
  dir?: string;
  audit?: AuditLog;
  log?: (msg: string) => void;
  /** Longest a link's unlock lasts (default: the vault's own window). */
  unlockMinutes?: number;
}

export class LinkServer {
  private vaults: VaultSet;
  private opts: LinkServerOptions;
  private cache: { mtime: number; links: StoredLink[] } = { mtime: -1, links: [] };
  private nonces = new Map<string, number>();
  private changes = new Map<string, Changes>();
  /** Each vault's last catalogue, reused while nothing changed (its version is what long polls compare). */
  private catalogues = new Map<string, { key: string; cat: Catalogue }>();
  private contexts = new Map<string, { ctx: McpContext; tools: Map<string, (args: unknown) => Promise<unknown>>; unlock: UnlockPrompt }>();
  private lastUsedWrites = new Map<string, number>();

  constructor(vaults: VaultSet, opts: LinkServerOptions = {}) {
    this.vaults = vaults;
    this.opts = opts;
  }

  private async links(): Promise<StoredLink[]> {
    const mtime = await stat(linksFile(this.opts.dir)).then((s) => s.mtimeMs, () => 0);
    if (mtime !== this.cache.mtime) this.cache = { mtime, links: mtime ? await readLinks(this.opts.dir) : [] };
    return this.cache.links;
  }

  /** POST /link: a sealed request in, a sealed answer out. Refusals before the key is known are plain JSON. */
  async handle(req: IncomingMessage, res: ServerResponse, ip: string): Promise<void> {
    const plain = (status: number, error: string) => res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify({ error }));
    if (req.method !== "POST") return void plain(405, "Use POST.");
    let text = "";
    for await (const chunk of req) {
      text += chunk;
      if (text.length > 64 * 1024 * 1024) return void plain(413, "Request too large.");
    }
    let sealed: Sealed;
    try {
      sealed = JSON.parse(text);
    } catch {
      return void plain(400, "Expected JSON.");
    }
    const link = (await this.links()).find((l) => l.id === sealed?.link);
    if (!link) return void plain(401, "This link isn't known here (it was removed, or the code is for another server).");
    const key = Buffer.from(link.key, "base64");
    let r: LinkRequest;
    try {
      r = unseal<LinkRequest>(key, sealed, requestAad(link.id));
    } catch {
      return void plain(401, "The request couldn't be opened with this link's key.");
    }
    if (typeof r.ts !== "number" || Math.abs(Date.now() - r.ts) > CLOCK_SKEW_MS) return void plain(401, "The two computers' clocks are more than 5 minutes apart. Set both to the correct time.");
    if (typeof r.nonce !== "string" || r.nonce.length < 16 || this.nonces.has(r.nonce)) return void plain(401, "That request was already used.");
    this.remember(r.nonce);
    let answer: LinkAnswer;
    try {
      answer = { ok: true, result: await this.run(link, r, ip) };
    } catch (err: any) {
      answer = { ok: false, error: err.message, ...(err instanceof LinkHttpError || err instanceof FamilyError || err instanceof ContactError ? { status: err.status } : {}) };
    }
    res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(seal(key, answer, answerAad(r.nonce))));
    void this.touch(link);
  }

  private remember(nonce: string): void {
    const now = Date.now();
    this.nonces.set(nonce, now + 2 * CLOCK_SKEW_MS);
    if (this.nonces.size > 1000) for (const [n, until] of this.nonces) if (until < now) this.nonces.delete(n);
  }

  /** Notes when a link was last used (at most every 10 minutes, to spare the file). */
  private async touch(link: StoredLink): Promise<void> {
    const now = Date.now();
    if (now - (this.lastUsedWrites.get(link.id) ?? 0) < 10 * 60_000) return;
    this.lastUsedWrites.set(link.id, now);
    const all = await readLinks(this.opts.dir);
    const l = all.find((x) => x.id === link.id);
    if (!l) return;
    l.last_used = new Date(now).toISOString();
    await writeLinks(all, this.opts.dir).catch(() => {});
  }

  /** The link's vault: a folder on this computer, open and current. */
  private async vaultOf(link: StoredLink) {
    if (!this.vaults.has(link.vault)) throw new LinkHttpError(404, `The vault "${link.vault}" isn't on this server any more.`);
    if (this.vaults.isRemote(link.vault)) throw new LinkHttpError(400, `"${link.vault}" is itself on another computer; connect to that one.`);
    const b = this.vaults.get(link.vault);
    await this.vaults.open([b]);
    if (!this.vaults.isOpen(b.def.id)) throw new LinkHttpError(503, this.vaults.problems.get(b.def.id) ?? `"${b.def.name}" can't be opened.`);
    await b.local.refresh();
    return b;
  }

  /** The vault's catalogue now (rebuilt when its contents, to-dos or lock state changed). */
  private async catalogueFor(b: Vault): Promise<Catalogue> {
    const todos = await b.local.todos.all();
    const key = `${b.local.changeKey()}:${b.local.session.unlocked ? b.local.session.remaining : 0}:${todos.length}:${todos.map((t) => t.meta.updated).sort().pop() ?? ""}`;
    const c = this.catalogues.get(b.def.id);
    if (c && c.key === key) return c.cat;
    const cat = await catalogueOf(b.local, { id: b.def.id, name: b.def.name });
    this.catalogues.set(b.def.id, { key, cat });
    return cat;
  }

  /** A change's answer, with the catalogue version it left the vault at. */
  private async versioned<T extends object>(b: Vault, result: T): Promise<T & { version: string }> {
    await b.local.refresh();
    return { ...result, version: (await this.catalogueFor(b)).version };
  }

  /** Each linked vault's own single-vault tools and unlock, shared by every request to it. */
  private async contextOf(link: StoredLink) {
    const b = await this.vaultOf(link);
    let c = this.contexts.get(b.def.id);
    if (!c) {
      const one = VaultSet.fromVault(b.local, { id: b.def.id, name: b.def.name }, { opened: true });
      const unlock = new UnlockPrompt(b.local);
      const ctx = new McpContext(one, { unlock });
      const tools = new Map<string, (args: unknown) => Promise<unknown>>();
      createMcpServer(one, { context: ctx, collect: tools });
      this.contexts.set(b.def.id, (c = { ctx, tools, unlock }));
    }
    await b.local.refresh();
    return { ...c, vault: b };
  }

  private async run(link: StoredLink, r: LinkRequest, ip: string): Promise<unknown> {
    const args = r.args ?? {};
    switch (r.op) {
      case "hello": {
        const b = await this.vaultOf(link);
        const v = b.local;
        const vault = { id: b.def.id, name: b.def.name, private_tier: !v.config.recipient ? "not set up" : v.session.unlocked ? "unlocked" : "locked" };
        // `brain`: the same, for an llacer of when vaults were called brains.
        return { server: os.hostname(), link: { id: link.id, name: link.name }, vault, brain: vault };
      }
      case "catalogue": {
        // The vault's catalogue, or (`since` its version here, `wait` seconds) only once it changes.
        const b = await this.vaultOf(link);
        let cat = await this.catalogueFor(b);
        const wait = Math.min(Math.max(Number(args.wait) || 0, 0), 30) * 1000;
        if (wait && args.since === cat.version) {
          let changes = this.changes.get(b.def.id);
          if (!changes) this.changes.set(b.def.id, (changes = new Changes(b.local)));
          const deadline = Date.now() + wait;
          while (cat.version === args.since && Date.now() < deadline && !changes.closed) {
            await changes.next(deadline - Date.now());
            await new Promise((resolve) => setTimeout(resolve, 150)); // let a burst of writes finish
            await b.local.refresh();
            cat = await this.catalogueFor(b);
          }
        }
        const answer: CatalogueAnswer = cat.version === args.since ? { version: cat.version, unchanged: true } : cat;
        return answer;
      }
      case "read": {
        // One thing, read here and sent back; nothing of it is kept on the other computer.
        const b = await this.vaultOf(link);
        const v = b.local;
        switch (args.what) {
          case "entry": {
            const e = await v.loadEntry(String(args.id));
            const { body, hidden } = await v.revealBody(e);
            return { meta: e.meta, body, path: e.path, hidden };
          }
          case "history":
            return args.file ? v.entryVersion(String(args.id), String(args.file)) : v.entryHistory(String(args.id));
          case "search":
            return v.search(String(args.query ?? ""), args.q ?? {});
          case "topic":
            return v.readTopic(String(args.slug), Number(args.timelineLimit ?? 100));
          case "private_stubs":
            return v.listPrivateStubs(args.from ? String(args.from) : undefined, args.to ? String(args.to) : undefined);
          default:
            throw new LinkHttpError(400, `Can't read "${args.what}".`);
        }
      }
      case "tool": {
        const c = await this.contextOf(link);
        const run = c.tools.get(String(args.name));
        if (!run) throw new LinkHttpError(404, `No tool "${args.name}".`);
        const result = await run(args.args ?? {});
        return result && typeof result === "object" && !Array.isArray(result) ? this.versioned(c.vault, result) : result;
      }
      case "family": {
        const b = await this.vaultOf(link);
        const a = args.args ?? {};
        const result = args.action === "add" ? await addFamilyLink(b.local, a)
          : args.action === "remove" ? await removeFamilyLink(b.local, a)
          : args.action === "gender" ? await setGender(b.local, String(a.slug), a.gender)
          : (() => { throw new LinkHttpError(400, "Unknown family change."); })();
        return this.versioned(b, result as object);
      }
      case "contact": {
        const b = await this.vaultOf(link);
        return this.versioned(b, await updateContact(b.local, String(args.slug ?? ""), args.patch ?? {}));
      }
      case "work": {
        const b = await this.vaultOf(link);
        const reply = await handleWork(b.local, {
          method: String(args.method ?? "GET"), path: String(args.path ?? "/"),
          query: new URLSearchParams(String(args.query ?? "")), body: async () => args.body ?? {},
        });
        return args.method && args.method !== "GET" ? this.versioned(b, reply) : reply;
      }
      case "unlock": {
        const c = await this.contextOf(link);
        if (typeof args.passphrase !== "string") throw new LinkHttpError(400, "No passphrase.");
        const minutes = Math.min(Number(args.minutes) || Infinity, this.opts.unlockMinutes ?? Infinity);
        const res = await c.unlock.submit(args.passphrase, Number.isFinite(minutes) ? { ttlMinutes: minutes } : {});
        const by = { origin: "link" as const, ip, reason: `"${link.name}"` };
        if (!res.ok) {
          this.opts.audit?.record({ event: "unlock-refused", ...by, reason: `${by.reason}: ${res.error}` });
          throw new LinkHttpError(403, res.error);
        }
        this.opts.audit?.record({ event: "unlock", ...by, minutes: res.ttl_minutes });
        return this.versioned(c.vault, { unlocked: true, ttl_minutes: res.ttl_minutes });
      }
      case "lock": {
        const b = await this.vaultOf(link);
        if (b.local.session.unlocked) {
          b.local.session.lock();
          this.opts.audit?.record({ event: "lock", origin: "link", ip, reason: `"${link.name}"` });
        }
        return this.versioned(b, { unlocked: false });
      }
      default:
        throw new LinkHttpError(400, `Unknown request "${r.op}".`);
    }
  }

  close(): void {
    for (const c of this.changes.values()) c.close();
    this.changes.clear();
  }
}
