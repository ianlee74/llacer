// Accounts connected in llacer (Settings → Research): who they are, and their sealed sign-ins, in
// accounts.json in the app folder. Never the vault, config.json or research.json. Nothing here knows
// what an account is for: src/server/account-signin.ts signs in, src/server/google.ts reads.
//
// Plain in the file: provider, address, services, state. Sealed (secret-box.ts): the refresh token and
// the app registration it belongs to. Access tokens are only ever in memory.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { appDataDir } from "./app-config.ts";
import { secretBox, type SecretBox } from "./secret-box.ts";
import { atomicWrite, ulid } from "./util.ts";

/** An app registered with a provider: what llacer signs in as. */
export interface AppRegistration { id: string; secret?: string }

export interface AccountSecrets { refresh_token: string; client: AppRegistration }

export interface Account {
  id: string;
  provider: string;
  email: string;
  /** 8 hex characters from the provider and its stable user id: the same account, connected again, has the same. */
  key: string;
  /** What the user allowed at the provider. */
  services: string[];
  state: "ok" | "expired";
  connected: string;
  /** When it was found to be expired. */
  expired?: string;
}

interface Stored extends Account { sealed: string }
interface AccountsFile { clients: Record<string, string>; accounts: Stored[] }

/** The provider no longer accepts the sign-in, or it can't be opened here. */
export class AccountExpired extends Error {}
/** It was disconnected meanwhile. */
export class AccountGone extends Error {
  constructor() { super("The account was disconnected."); }
}

export const accountKey = (provider: string, userId: string) => createHash("sha256").update(`${provider}:${userId}`).digest("hex").slice(0, 8);

export interface TokenReply { access_token: string; expires_in: number; refresh_token?: string }

/** A token this close to its end isn't used any more. */
const MARGIN_MS = 60_000;

const withoutSecrets = ({ sealed: _, ...account }: Stored): Account => account;

export interface AccountStoreOptions { file?: string; box?: SecretBox; now?: () => number }

export class AccountStore {
  readonly box: SecretBox;
  private o: AccountStoreOptions;
  private turn: Promise<unknown> = Promise.resolve();
  private tokens = new Map<string, { token: string; until: number }>();
  private refreshing = new Map<string, Promise<string>>();

  constructor(o: AccountStoreOptions = {}) {
    this.o = o;
    this.box = o.box ?? secretBox();
  }

  private get file(): string { return this.o.file ?? path.join(appDataDir(), "accounts.json"); }
  private now(): number { return (this.o.now ?? Date.now)(); }

  private async read(): Promise<AccountsFile> {
    const text = await readFile(this.file, "utf8").catch((err) => { if (err.code === "ENOENT") return "{}"; throw err; });
    let v: any;
    // Not taken as empty: the next change would then write over sign-ins that may still be saved.
    try { v = JSON.parse(text); } catch { throw new Error("accounts.json in the app folder can't be read."); }
    return { clients: v?.clients ?? {}, accounts: Array.isArray(v?.accounts) ? v.accounts : [] };
  }

  /** Once the changes under way are written. */
  private async settled(): Promise<AccountsFile> {
    await this.turn;
    return this.read();
  }

  /** One change at a time. */
  private change<T>(edit: (f: AccountsFile) => T): Promise<T> {
    const run = this.turn.then(async () => {
      const f = await this.read();
      const out = edit(f);
      await atomicWrite(this.file, JSON.stringify(f, null, 2) + "\n", 0o600);
      return out;
    });
    this.turn = run.catch(() => {});
    return run;
  }

  async list(): Promise<Account[]> {
    return (await this.settled()).accounts.map(withoutSecrets);
  }

  async get(id: string): Promise<Account | undefined> {
    return (await this.list()).find((a) => a.id === id);
  }

  /** Adds an account, or (the same provider and key) takes the place of its earlier sign-in. */
  async save(a: Pick<Account, "provider" | "email" | "key" | "services">, secrets: AccountSecrets): Promise<Account> {
    const sealed = await this.box.seal(JSON.stringify(secrets)); // first: when it fails, nothing is stored
    const saved = await this.change((f) => {
      const at = f.accounts.findIndex((x) => x.provider === a.provider && x.key === a.key);
      const next: Stored = { id: f.accounts[at]?.id ?? ulid(), provider: a.provider, email: a.email, key: a.key, services: a.services, state: "ok", connected: new Date(this.now()).toISOString(), sealed };
      if (at >= 0) f.accounts[at] = next;
      else f.accounts.push(next);
      return next;
    });
    this.tokens.delete(saved.id);
    return withoutSecrets(saved);
  }

  async remove(id: string): Promise<void> {
    await this.change((f) => { f.accounts = f.accounts.filter((a) => a.id !== id); });
    this.tokens.delete(id);
  }

  /** Its sign-in, or undefined when there's none or it can't be opened. */
  async secrets(id: string): Promise<AccountSecrets | undefined> {
    const sealed = (await this.settled()).accounts.find((a) => a.id === id)?.sealed;
    return sealed ? this.box.open(sealed).then(JSON.parse).catch(() => undefined) : undefined;
  }

  // --- The user's own registration --------------------------------------------------------------
  async hasClient(provider: string): Promise<boolean> {
    return !!(await this.settled()).clients[provider];
  }

  async client(provider: string): Promise<AppRegistration | undefined> {
    const sealed = (await this.settled()).clients[provider];
    return sealed ? JSON.parse(await this.box.open(sealed)) : undefined;
  }

  /** null: forgets it. An account that's connected goes on with the one it was connected with. */
  async setClient(provider: string, client: AppRegistration | null): Promise<void> {
    const sealed = client && await this.box.seal(JSON.stringify(client));
    await this.change((f) => {
      if (sealed) f.clients[provider] = sealed;
      else delete f.clients[provider];
    });
  }

  // --- Access tokens -------------------------------------------------------------------------------
  /**
   * An access token that works now. `refresh` gets a new one from the provider; it's asked once however
   * many wait, and a refresh token that came with it is saved before the access token is used.
   * When it throws AccountExpired (the provider says the sign-in is over), the account is marked so.
   */
  accessToken(id: string, refresh: (s: AccountSecrets) => Promise<TokenReply>): Promise<string> {
    const known = this.tokens.get(id);
    if (known && known.until > this.now()) return Promise.resolve(known.token);
    let run = this.refreshing.get(id);
    if (!run) {
      run = this.renew(id, refresh).finally(() => this.refreshing.delete(id));
      this.refreshing.set(id, run);
    }
    return run;
  }

  /** The provider refused this token before its time: the next one asked for is new. */
  forgetToken(id: string, token: string): void {
    if (this.tokens.get(id)?.token === token) this.tokens.delete(id);
  }

  private async renew(id: string, refresh: (s: AccountSecrets) => Promise<TokenReply>): Promise<string> {
    const a = (await this.settled()).accounts.find((x) => x.id === id);
    if (!a) throw new AccountGone();
    let reply: TokenReply;
    let sealed = a.sealed;
    try {
      const secrets: AccountSecrets = await this.box.open(a.sealed).then(JSON.parse).catch(() => { throw new AccountExpired("The saved sign-in can't be opened on this computer."); });
      reply = await refresh(secrets);
      if (reply.refresh_token && reply.refresh_token !== secrets.refresh_token) sealed = await this.box.seal(JSON.stringify({ ...secrets, refresh_token: reply.refresh_token }));
    } catch (err) {
      if (err instanceof AccountExpired) await this.expire(id, a.sealed);
      throw err;
    }
    // Disconnected or connected again while it asked: what it got belongs to the sign-in before.
    const mine = (f: AccountsFile) => f.accounts.find((x) => x.id === id && x.sealed === a.sealed);
    const still = sealed === a.sealed
      ? !!mine(await this.settled())
      : await this.change((f) => { const x = mine(f); if (x) x.sealed = sealed; return !!x; });
    if (!still) return this.renew(id, refresh);
    this.tokens.set(id, { token: reply.access_token, until: this.now() + reply.expires_in * 1000 - MARGIN_MS });
    return reply.access_token;
  }

  /** Marks it expired. `sealed`: only if that's still its sign-in, so connecting again meanwhile stands. */
  async expire(id: string, sealed?: string): Promise<void> {
    await this.change((f) => {
      const a = f.accounts.find((x) => x.id === id && (sealed === undefined || x.sealed === sealed));
      if (a && a.state !== "expired") Object.assign(a, { state: "expired", expired: new Date(this.now()).toISOString() });
    });
    this.tokens.delete(id);
  }
}
