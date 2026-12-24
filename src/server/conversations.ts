// The Assistant's history: every conversation's turns, on disk in the app folder, so the list survives
// a restart and is the same on the PC and a phone. A conversation that touched private data (a
// tool ran while unlocked, or wrote something private) is encrypted to the vault's key from then
// on, its earlier turns and title included: it's listed by date, and reading it needs an unlock.
// Writing never does, so a private conversation carries on while locked.
//
//   <app folder>/conversations-<hash of the vault path>/index.json     the list
//   <app folder>/conversations-<hash>/<id>/0001.json | 0001.age        one file per turn
//
// Turns are read back into memory when opened (and kept for resuming the conversation with
// Claude); private ones are dropped again when the vault locks.
import { createHash } from "node:crypto";
import { readdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import type { LocalVault } from "../core/vault.ts";
import { decryptText, encryptText } from "../core/crypto.ts";
import { appDataDir } from "../core/app-config.ts";
import { atomicWrite } from "../core/util.ts";
import type { ConversationInfo, ConversationTurn, JobEvent } from "../shared/api.ts";

interface Meta {
  id: string;
  /** Plain conversations only. */
  title?: string;
  /** A private conversation's title, age-encrypted (base64). */
  secret_title?: string;
  created: string;
  updated: string;
  turns: number;
  archived?: boolean;
  private?: boolean;
}

export class ConversationLocked extends Error {
  constructor() { super("This conversation is private. Unlock to read it."); }
}

const ID = /^[\w-]{1,100}$/;
const TITLE_MAX = 90;

export function defaultConversationsDir(vaultRoot: string): string {
  const hash = createHash("sha1").update(path.resolve(vaultRoot).toLowerCase()).digest("hex").slice(0, 12);
  return path.join(appDataDir(), `conversations-${hash}`);
}

/** A turn's events as stored: text merged, passing status lines dropped. */
export function compactEvents(events: JobEvent[]): JobEvent[] {
  const out: JobEvent[] = [];
  for (const e of events) {
    if (e.t === "status") continue;
    const last = out[out.length - 1];
    if (e.t === "text" && last?.t === "text") out[out.length - 1] = { t: "text", text: last.text + e.text };
    else out.push(e);
  }
  return out;
}

export class ConversationStore {
  private metas: Map<string, Meta> | null = null;
  /** Turns read or written in this process. Private ones only while unlocked. */
  private cache = new Map<string, ConversationTurn[]>();
  /** Decrypted titles of private conversations, while unlocked. */
  private titles = new Map<string, string>();
  /** Every change runs in order, so a turn written right after "make private" is encrypted. */
  private chain: Promise<unknown> = Promise.resolve();

  private vault: LocalVault;
  readonly dir: string;

  constructor(vault: LocalVault, dir?: string) {
    this.vault = vault;
    this.dir = dir ?? defaultConversationsDir(vault.root);
  }

  private get key(): string | null { return this.vault.session.unlocked ? this.vault.session.key() : null; }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => {});
    return run;
  }

  private async load(): Promise<Map<string, Meta>> {
    if (this.metas) return this.metas;
    let list: Meta[] = [];
    try {
      list = JSON.parse(await readFile(path.join(this.dir, "index.json"), "utf8")).conversations ?? [];
    } catch {
      // No history yet (or an unreadable index: start a new one).
    }
    this.metas ??= new Map(list.filter((m) => ID.test(m.id)).map((m) => [m.id, m]));
    return this.metas;
  }

  private async saveIndex(): Promise<void> {
    const conversations = [...(await this.load()).values()];
    await atomicWrite(path.join(this.dir, "index.json"), JSON.stringify({ conversations }, null, 1));
  }

  private async encrypt(text: string): Promise<Uint8Array> {
    return encryptText(text, this.vault.config.recipient!);
  }

  /** The vault locked: forget what was decrypted. */
  locked(): void {
    this.titles.clear();
    for (const m of this.metas?.values() ?? []) if (m.private) this.cache.delete(m.id);
  }

  async list(): Promise<ConversationInfo[]> {
    const metas = [...(await this.load()).values()].sort((a, b) => b.updated.localeCompare(a.updated));
    const key = this.key;
    const out: ConversationInfo[] = [];
    for (const m of metas) {
      let title = m.title ?? null;
      if (m.private && key && m.secret_title) {
        title = this.titles.get(m.id) ?? null;
        if (title === null) {
          try {
            title = await decryptText(new Uint8Array(Buffer.from(m.secret_title, "base64")), key);
            this.titles.set(m.id, title);
          } catch {
            // Encrypted to another key: leave it untitled.
          }
        }
      }
      out.push(this.info(m, title));
    }
    return out;
  }

  private info(m: Meta, title: string | null): ConversationInfo {
    return {
      id: m.id, title, created: m.created, updated: m.updated, turns: m.turns,
      archived: m.archived || undefined, private: m.private || undefined,
    };
  }

  async get(id: string): Promise<ConversationInfo | null> {
    const m = (await this.load()).get(id);
    if (!m) return null;
    return (await this.list()).find((i) => i.id === id) ?? null;
  }

  /** A message was sent: the conversation is listed from now on (titled by its first message). */
  begin(id: string, text: string): Promise<void> {
    return this.serial(async () => {
      const metas = await this.load();
      const now = new Date().toISOString();
      const m = metas.get(id);
      const flat = text.replace(/\s+/g, " ").trim();
      const title = flat.length > TITLE_MAX ? `${flat.slice(0, TITLE_MAX).replace(/\s+\S*$/, "")}…` : flat;
      if (m) {
        m.updated = now;
        m.archived = undefined; // talking in it brings it back
        // Made private before its first message: its title is encrypted from the start.
        if (m.private && !m.secret_title) {
          m.secret_title = Buffer.from(await this.encrypt(title)).toString("base64");
          if (this.key) this.titles.set(id, title);
        }
      } else {
        metas.set(id, { id, title, created: now, updated: now, turns: 0 });
      }
      await this.saveIndex();
    });
  }

  /**
   * The conversation touched private data, or the user asked: encrypt its title and the turns
   * written so far, and every turn after. Nothing to do without a private tier (there's no private
   * data then). `create`: the user asked before the first message, so the conversation is
   * private from the start. Resolves to whether it's private now.
   */
  markPrivate(id: string, opts: { create?: boolean } = {}): Promise<boolean> {
    return this.serial(async () => {
      const metas = await this.load();
      if (!this.vault.config.recipient) return false;
      if (!metas.has(id) && opts.create) {
        const now = new Date().toISOString();
        metas.set(id, { id, created: now, updated: now, turns: 0, private: true });
        await this.saveIndex();
        return true;
      }
      const m = metas.get(id);
      if (!m) return false;
      if (m.private) return true;
      if (m.title) {
        m.secret_title = Buffer.from(await this.encrypt(m.title)).toString("base64");
        if (this.key) this.titles.set(id, m.title);
      }
      m.title = undefined;
      m.private = true;
      const folder = path.join(this.dir, id);
      for (const f of await files(folder)) {
        if (!f.endsWith(".json")) continue;
        const plain = await readFile(path.join(folder, f), "utf8");
        await atomicWrite(path.join(folder, f.replace(/\.json$/, ".age")), await this.encrypt(plain));
        await rm(path.join(folder, f), { force: true });
      }
      if (!this.key) this.cache.delete(id);
      await this.saveIndex();
      return true;
    });
  }

  /** Stores a finished turn. A conversation deleted meanwhile stays deleted. */
  append(id: string, turn: ConversationTurn): Promise<void> {
    return this.serial(async () => {
      const m = (await this.load()).get(id);
      if (!m) return;
      const n = String(m.turns + 1).padStart(4, "0");
      const json = JSON.stringify(turn);
      const file = path.join(this.dir, id, m.private ? `${n}.age` : `${n}.json`);
      await atomicWrite(file, m.private ? await this.encrypt(json) : json);
      m.turns++;
      m.updated = new Date().toISOString();
      const cached = this.cache.get(id);
      if (cached) cached.push(turn);
      else if (m.turns === 1 && (!m.private || this.key)) this.cache.set(id, [turn]);
      await this.saveIndex();
    });
  }

  /** Every turn, oldest first. Throws ConversationLocked for a private one while locked. */
  async turns(id: string): Promise<ConversationTurn[]> {
    const m = (await this.load()).get(id);
    if (!m) return [];
    const cached = this.cache.get(id);
    if (cached && (!m.private || this.key)) return cached;
    const key = this.key;
    if (m.private && !key) throw new ConversationLocked();
    const folder = path.join(this.dir, id);
    const out: ConversationTurn[] = [];
    for (const f of (await files(folder)).sort()) {
      const file = path.join(folder, f);
      try {
        if (f.endsWith(".json")) out.push(JSON.parse(await readFile(file, "utf8")));
        else if (f.endsWith(".age") && key) out.push(JSON.parse(await decryptText(new Uint8Array(await readFile(file)), key)));
      } catch {
        // A damaged turn (or one encrypted to another key) is left out.
      }
    }
    this.cache.set(id, out);
    return out;
  }

  /** How many turns it has (readable while locked). */
  async count(id: string): Promise<number> {
    return (await this.load()).get(id)?.turns ?? 0;
  }

  /** The turns so far for resuming with Claude, or "locked" when they're private and locked. */
  async history(id: string): Promise<ConversationTurn[] | "locked"> {
    if (!(await this.load()).get(id)?.turns) return []; // nothing said yet (made private before the first message)
    try {
      return await this.turns(id);
    } catch (err) {
      if (err instanceof ConversationLocked) return "locked";
      throw err;
    }
  }

  setArchived(id: string, archived: boolean): Promise<boolean> {
    return this.serial(async () => {
      const m = (await this.load()).get(id);
      if (!m) return false;
      m.archived = archived || undefined;
      await this.saveIndex();
      return true;
    });
  }

  /** Deletes the conversation and its turns for good. */
  remove(id: string): Promise<boolean> {
    return this.serial(async () => {
      const metas = await this.load();
      if (!metas.delete(id)) return false;
      this.cache.delete(id);
      this.titles.delete(id);
      await rm(path.join(this.dir, id), { recursive: true, force: true });
      await this.saveIndex();
      return true;
    });
  }
}

async function files(folder: string): Promise<string[]> {
  try {
    return await readdir(folder);
  } catch {
    return [];
  }
}
