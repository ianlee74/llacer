// The serving side of links (src/core/link.ts): other computers' llacer reading and changing the
// brains on this one, at POST /link.
//
// links.json (in the app folder, never in a vault) holds one entry per connection code made here:
// its name, the one brain it reaches, and the key derived from its secret (the secret itself isn't
// kept). Removing an entry cuts that computer off at once.
//
// What a link can do, all on its one brain: read the vault's files (a list, then the files: the
// other computer keeps a read-only copy), run llacer's tools (the same as Claude's), make the
// Family and Work views' changes, and unlock or lock the private tier with the passphrase typed on
// the other computer. It can't manage brains, passkeys or other links.
import { watch, type FSWatcher } from "node:fs";
import { mkdir, readFile, readdir, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { appDataDir } from "../core/app-config.ts";
import { BrainSet } from "../core/brains.ts";
import {
  CLOCK_SKEW_MS, answerAad, formatToken, linkKey, newLinkToken, requestAad, seal, unseal, type LinkAnswer, type LinkRequest, type Sealed,
} from "../core/link.ts";
import type { Manifest, ManifestFile } from "../core/remote.ts";
import { UnlockPrompt } from "../core/unlock.ts";
import { atomicWrite, toPosix } from "../core/util.ts";
import { McpContext, createMcpServer } from "../mcp/tools.ts";
import { addFamilyLink, removeFamilyLink, setGender, FamilyError } from "./family.ts";
import { handleWork } from "./work.ts";
import type { AuditLog } from "./audit.ts";

export interface StoredLink {
  id: string;
  /** Who it's for ("Work laptop"). */
  name: string;
  /** The brain it reaches. */
  brain: string;
  /** linkKey(token), base64. */
  key: string;
  created: string;
  last_used?: string;
}

const linksFile = (dir = appDataDir()) => path.join(dir, "links.json");

async function readLinks(dir?: string): Promise<StoredLink[]> {
  try {
    const data = JSON.parse(await readFile(linksFile(dir), "utf8"));
    return Array.isArray(data?.links) ? data.links : [];
  } catch {
    return [];
  }
}

async function writeLinks(links: StoredLink[], dir?: string): Promise<void> {
  await mkdir(path.dirname(linksFile(dir)), { recursive: true });
  await atomicWrite(linksFile(dir), JSON.stringify({ links }, null, 2) + "\n");
}

/** A new link to `brain`: returns its secret (shown once, in the connection code) and what's stored. */
export async function createLink(input: { name: string; brain: string; dir?: string }): Promise<{ link: StoredLink; token: string }> {
  const t = newLinkToken();
  const link: StoredLink = { id: t.id, name: input.name.trim().slice(0, 60) || "Another computer", brain: input.brain, key: linkKey(t).toString("base64"), created: new Date().toISOString() };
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

// --- The vault's file list, for copies --------------------------------------------------------

/** Never part of a copy: version control, editor state, the trash, temp files. */
const SKIP_DIRS = new Set([".git", ".obsidian", ".trash", "node_modules", ".brain/trash"]);
const MAX_FILE = 64 * 1024 * 1024;

async function manifestOf(root: string): Promise<Manifest> {
  const files: ManifestFile[] = [];
  const walk = async (dir: string, rel: string) => {
    let items;
    try {
      items = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const d of items) {
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) {
        if (SKIP_DIRS.has(r) || (!rel && d.name.startsWith(".") && d.name !== ".brain")) continue;
        await walk(path.join(dir, d.name), r);
      } else if (d.isFile()) {
        if (d.name.startsWith(".") && (d.name.endsWith(".tmp") || d.name.endsWith(".sync"))) continue; // a write in progress
        const s = await stat(path.join(dir, d.name)).catch(() => null);
        if (!s || s.size > MAX_FILE) continue;
        files.push([r, s.size, Math.round(s.mtimeMs)]);
      }
    }
  };
  await walk(root, "");
  files.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const version = createHash("sha256").update(JSON.stringify(files)).digest("base64url").slice(0, 22);
  return { version, files };
}

/** Wakes long polls when something in a vault changes (a recursive watch; a timer where there's none). */
class Changes {
  private watcher: FSWatcher | null = null;
  private waiters = new Set<() => void>();
  closed = false;
  constructor(root: string) {
    try {
      this.watcher = watch(root, { recursive: true, persistent: false }, () => {
        for (const w of this.waiters) w();
        this.waiters.clear();
      });
      this.watcher.on("error", () => { this.watcher?.close(); this.watcher = null; });
      this.watcher.unref();
    } catch {
      this.watcher = null;
    }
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
  private brains: BrainSet;
  private opts: LinkServerOptions;
  private cache: { mtime: number; links: StoredLink[] } = { mtime: -1, links: [] };
  private nonces = new Map<string, number>();
  private changes = new Map<string, Changes>();
  private contexts = new Map<string, { ctx: McpContext; tools: Map<string, (args: unknown) => Promise<unknown>>; unlock: UnlockPrompt }>();
  private lastUsedWrites = new Map<string, number>();

  constructor(brains: BrainSet, opts: LinkServerOptions = {}) {
    this.brains = brains;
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
      answer = { ok: false, error: err.message, ...(err instanceof LinkHttpError || err instanceof FamilyError ? { status: err.status } : {}) };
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

  /** The link's brain: a folder on this computer, open. */
  private async vaultOf(link: StoredLink) {
    if (!this.brains.has(link.brain)) throw new LinkHttpError(404, `The brain "${link.brain}" isn't on this server any more.`);
    if (this.brains.isRemote(link.brain)) throw new LinkHttpError(400, `"${link.brain}" is itself a copy of a brain on another computer; connect to that one.`);
    const b = this.brains.get(link.brain);
    await this.brains.open([b]);
    if (!this.brains.isOpen(b.def.id)) throw new LinkHttpError(503, this.brains.problems.get(b.def.id) ?? `"${b.def.name}" can't be opened.`);
    return b;
  }

  /** Each linked brain's own single-brain tools and unlock, shared by every request to it. */
  private async contextOf(link: StoredLink) {
    const b = await this.vaultOf(link);
    let c = this.contexts.get(b.def.id);
    if (!c) {
      const one = BrainSet.fromVault(b.vault, { id: b.def.id, name: b.def.name }, { opened: true });
      const unlock = new UnlockPrompt(b.vault);
      const ctx = new McpContext(one, { unlock });
      const tools = new Map<string, (args: unknown) => Promise<unknown>>();
      createMcpServer(one, { context: ctx, collect: tools });
      this.contexts.set(b.def.id, (c = { ctx, tools, unlock }));
    }
    await b.vault.refresh();
    return { ...c, brain: b };
  }

  private async run(link: StoredLink, r: LinkRequest, ip: string): Promise<unknown> {
    const args = r.args ?? {};
    switch (r.op) {
      case "hello": {
        const b = await this.vaultOf(link);
        const v = b.vault;
        return {
          server: os.hostname(),
          link: { id: link.id, name: link.name },
          brain: { id: b.def.id, name: b.def.name, private_tier: !v.config.recipient ? "not set up" : v.session.unlocked ? "unlocked" : "locked" },
        };
      }
      case "manifest": {
        const b = await this.vaultOf(link);
        const root = b.vault.root;
        let m = await manifestOf(root);
        const wait = Math.min(Math.max(Number(args.wait) || 0, 0), 30) * 1000;
        if (wait && args.since === m.version) {
          let changes = this.changes.get(root);
          if (!changes) this.changes.set(root, (changes = new Changes(root)));
          const deadline = Date.now() + wait;
          while (m.version === args.since && Date.now() < deadline && !changes.closed) {
            await changes.next(deadline - Date.now());
            await new Promise((resolve) => setTimeout(resolve, 150)); // let a burst of writes finish
            m = await manifestOf(root);
          }
        }
        return m.version === args.since ? { version: m.version, unchanged: true } : m;
      }
      case "files": {
        const b = await this.vaultOf(link);
        const root = path.resolve(b.vault.root);
        const paths: unknown[] = Array.isArray(args.paths) ? args.paths.slice(0, 1000) : [];
        const files: [string, string, number, number][] = [];
        let bytes = 0;
        for (const p of paths) {
          if (typeof p !== "string" || p.includes("\0") || p.includes("\\")) continue;
          const full = path.resolve(root, ...p.split("/"));
          if (!full.startsWith(root + path.sep) || toPosix(path.relative(root, full)) !== p) continue;
          if ([...SKIP_DIRS].some((d) => p === d || p.startsWith(d + "/"))) continue;
          const s = await stat(full).catch(() => null);
          if (!s?.isFile() || s.size > MAX_FILE) continue; // gone since the list: the copy drops it
          if (bytes && bytes + s.size > 16 * 1024 * 1024) break; // the rest in the next request
          const data = await readFile(full);
          bytes += data.length;
          files.push([p, data.toString("base64"), s.size, Math.round(s.mtimeMs)]);
        }
        return { files };
      }
      case "tool": {
        const c = await this.contextOf(link);
        const run = c.tools.get(String(args.name));
        if (!run) throw new LinkHttpError(404, `No tool "${args.name}".`);
        return run(args.args ?? {});
      }
      case "family": {
        const b = await this.vaultOf(link);
        await b.vault.refresh();
        const a = args.args ?? {};
        if (args.action === "add") return addFamilyLink(b.vault, a);
        if (args.action === "remove") return removeFamilyLink(b.vault, a);
        if (args.action === "gender") return setGender(b.vault, String(a.slug), a.gender);
        throw new LinkHttpError(400, "Unknown family change.");
      }
      case "work": {
        const b = await this.vaultOf(link);
        await b.vault.refresh();
        return handleWork(b.vault, {
          method: String(args.method ?? "GET"), path: String(args.path ?? "/"),
          query: new URLSearchParams(String(args.query ?? "")), body: async () => args.body ?? {},
        });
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
        return { unlocked: true, ttl_minutes: res.ttl_minutes };
      }
      case "lock": {
        const b = await this.vaultOf(link);
        if (b.vault.session.unlocked) {
          b.vault.session.lock();
          this.opts.audit?.record({ event: "lock", origin: "link", ip, reason: `"${link.name}"` });
        }
        return { unlocked: false };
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
