// Connecting an account (Settings → Research, on the PC itself): the sign-in in the system browser,
// checking, connecting again and disconnecting. What an account may be asked is in account-api.ts; how
// its sign-in is stored, in src/core/accounts.ts.
//
// The sign-in is an authorization code with PKCE. The provider sends the browser back to
// GET /oauth/callback on this PC. That browser isn't signed in to llacer when the desktop app is used,
// so the callback has no cookie: what it accepts is a `state` of 256 random bits that this server made
// in the last 10 minutes, once.
//
// No token, code or address is ever logged.
import { createHash, randomBytes } from "node:crypto";
import { AccountExpired, AccountGone, AccountStore, accountKey, type Account, type AccountStoreOptions, type AppRegistration } from "../core/accounts.ts";
import { ACCOUNT_PROVIDERS, PROVIDER_SOURCES, type AccountCheck, type AccountDisconnected, type AccountInfo, type AccountProvider, type AccountSourceId, type AccountsResponse, type SignInState } from "../shared/api.ts";
import { AccountApi, AccountApiError, ENDPOINTS, SCOPES, type AccountApiOptions, type SignInReply } from "./account-api.ts";
import { GoogleReader } from "./google.ts";

const SIGNIN_MS = 10 * 60_000;
/** Google ends the sign-ins of an app in "Testing" after 7 days. */
const SOON_MS = 8 * 86_400_000;
const NAMES: Record<AccountProvider, string> = { google: "Google" };
/** Where the user can see, and end, llacer's access. */
const MANAGE: Record<AccountProvider, string> = { google: "https://myaccount.google.com/connections" };
const CLIENT_ID = /^[\w-]{5,200}\.apps\.googleusercontent\.com$/;

export class AccountError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

interface Pending {
  provider: AccountProvider;
  state: string;
  verifier: string;
  redirect: string;
  client: AppRegistration;
  services: AccountSourceId[];
  at: number;
}

export interface AccountsOptions extends AccountApiOptions, Pick<AccountStoreOptions, "file" | "box"> {
  /** The PC's own port (127.0.0.1), for the way back from the provider. */
  port?: () => number;
  /** An account was connected; `added`: what it couldn't be read for before. Its sources are turned on. */
  onConnected?: (added: AccountSourceId[], services: AccountSourceId[]) => Promise<void>;
  /** An account is about to go: its sources are turned off, in every vault. */
  onDisconnect?: (sources: readonly AccountSourceId[]) => Promise<void>;
}

const isProvider = (v: unknown): v is AccountProvider => (ACCOUNT_PROVIDERS as readonly unknown[]).includes(v);

export class Accounts {
  readonly store: AccountStore;
  private api: AccountApi;
  private o: AccountsOptions;
  /** The sign-in under way, by provider: a new one takes its place. */
  private pending = new Map<AccountProvider, Pending>();
  private outcome = new Map<AccountProvider, SignInState>();

  constructor(o: AccountsOptions = {}) {
    this.o = o;
    this.store = new AccountStore(o);
    this.api = new AccountApi(o);
  }

  private now(): number { return (this.o.now ?? Date.now)(); }

  // --- For research --------------------------------------------------------------------------------
  /** The account a source is read from, or undefined when its provider isn't connected. */
  async forSource(source: AccountSourceId): Promise<Account | undefined> {
    return (await this.store.list()).find((a) => isProvider(a.provider) && PROVIDER_SOURCES[a.provider].includes(source));
  }

  reader(account: Pick<Account, "id" | "provider">): GoogleReader {
    return new GoogleReader((address) => this.get(account, address));
  }

  /** Reads one address as the account. A token refused before its time is replaced once; refused again, the sign-in is over. */
  private async get({ id, provider }: Pick<Account, "id" | "provider">, address: string): Promise<any> {
    if (!isProvider(provider)) throw new Error("llacer doesn't know this account's provider.");
    const token = () => this.store.accessToken(id, (s) => this.api.refresh(provider, s.client, s.refresh_token));
    for (let attempt = 1; ; attempt++) {
      if (!await this.store.get(id)) throw new AccountGone(); // a token may outlive the account
      const access = await token();
      try {
        return await this.api.get(address, access);
      } catch (err) {
        if (!(err instanceof AccountApiError) || err.status !== 401) throw err;
        this.store.forgetToken(id, access);
        if (attempt < 2) continue;
        await this.store.expire(id);
        throw new AccountExpired(`${NAMES[provider]} sign-in has expired.`);
      }
    }
  }

  // --- Settings ----------------------------------------------------------------------------------------
  async view(): Promise<AccountsResponse> {
    const providers = {} as AccountsResponse["providers"];
    for (const p of ACCOUNT_PROVIDERS) providers[p] = { registered: await this.store.hasClient(p), signin: this.signin(p) };
    return { accounts: (await this.store.list()).filter((a) => isProvider(a.provider)).map(info), providers, encrypted: this.store.box.encrypted };
  }

  private signin(p: AccountProvider): SignInState | undefined {
    const pending = this.pending.get(p);
    if (!pending) return this.outcome.get(p);
    return this.now() - pending.at < SIGNIN_MS ? { state: "waiting" } : { state: "failed", reason: "timeout", error: "That sign-in ran out." };
  }

  /** The user's own registration with Google. It's never returned. */
  async saveClient(provider: unknown, given: any): Promise<void> {
    if (provider !== "google") throw new AccountError(404, "Not found.");
    const id = typeof given?.id === "string" ? given.id.trim() : "", secret = typeof given?.secret === "string" ? given.secret.trim() : "";
    if (!CLIENT_ID.test(id)) throw new AccountError(400, "That isn't a Google client ID. It ends in .apps.googleusercontent.com.");
    if (!/^[\x21-\x7e]{5,200}$/.test(secret)) throw new AccountError(400, "That isn't a client secret. Copy it from the same page as the client ID.");
    await this.sealed(this.store.setClient(provider, { id, secret }));
  }

  async removeClient(provider: unknown): Promise<void> {
    if (provider !== "google") throw new AccountError(404, "Not found.");
    await this.store.setClient(provider, null);
  }

  /** Storing fails when Windows can't encrypt: the message says so, and nothing is stored. */
  private async sealed<T>(work: Promise<T>): Promise<T> {
    return work.catch((err) => { throw new AccountError(500, `Nothing was saved: ${err.message}`); });
  }

  /** Starts a sign-in: the provider's address, to open in the system browser. */
  async connect(given: any): Promise<{ url: string }> {
    const provider = given?.provider;
    if (!isProvider(provider)) throw new AccountError(400, "There's no such provider.");
    const services = PROVIDER_SOURCES[provider].filter((s) => Array.isArray(given.services) && given.services.includes(s));
    if (!services.length) throw new AccountError(400, "Choose what research may read.");
    const account = (await this.store.list()).find((a) => a.provider === provider);
    if (account && given.reconnect !== account.id) throw new AccountError(409, `${NAMES[provider]} is connected already. Disconnect it first.`);
    if (given.reconnect && !account) throw new AccountError(404, "That account isn't connected any more.");
    const client = await this.store.client(provider).catch(() => { throw new AccountError(409, "Your registration can't be opened on this computer. Enter it again."); });
    if (!client) throw new AccountError(409, `Add your ${NAMES[provider]} registration first.`);
    const p: Pending = {
      provider, services, client, at: this.now(), state: randomBytes(32).toString("base64url"), verifier: randomBytes(48).toString("base64url"),
      redirect: `http://127.0.0.1:${this.o.port?.() ?? 0}/oauth/callback`,
    };
    this.pending.set(provider, p);
    this.outcome.delete(provider);
    const scopes = SCOPES[provider];
    const q = new URLSearchParams({
      client_id: client.id, redirect_uri: p.redirect, response_type: "code", scope: [...scopes.who, ...services.map((s) => scopes.services[s]!)].join(" "),
      state: p.state, code_challenge: createHash("sha256").update(p.verifier).digest("base64url"), code_challenge_method: "S256",
      access_type: "offline", prompt: "consent", ...(account ? { login_hint: account.email } : {}), // offline and consent: Google then gives a refresh token
    });
    return { url: `${ENDPOINTS[provider].signin}?${q}` };
  }

  /**
   * The browser is back from the provider. Whether the account is connected: the page it gets says no
   * more than that, and Settings says why not. A `state` that's unknown, used or too old changes nothing.
   */
  async callback(q: URLSearchParams): Promise<boolean> {
    const state = q.get("state") ?? "";
    const p = [...this.pending.values()].find((x) => x.state === state);
    if (!p || this.now() - p.at >= SIGNIN_MS) return false;
    this.pending.delete(p.provider); // used, whatever comes of it
    this.outcome.set(p.provider, { state: "waiting" });
    let outcome: SignInState;
    try {
      outcome = await this.finish(p, q);
    } catch (err: any) {
      const secret = err instanceof AccountApiError && (err.code === "invalid_client" || err.code === "unauthorized_client");
      outcome = { state: "failed", reason: secret ? "secret" : "other", error: secret ? `${NAMES[p.provider]} didn't accept the client secret.` : err.message };
    }
    if (!this.pending.has(p.provider)) this.outcome.set(p.provider, outcome); // unless another was started meanwhile
    return outcome.state === "connected";
  }

  private async finish(p: Pending, q: URLSearchParams): Promise<SignInState> {
    const name = NAMES[p.provider];
    const refused: SignInState = { state: "failed", reason: "refused", error: `${name} didn't give access. Nothing was saved.` };
    const code = q.get("code");
    if (q.get("error") || !code) return refused;
    const reply = await this.api.token(p.provider, p.client, { grant_type: "authorization_code", code, code_verifier: p.verifier, redirect_uri: p.redirect });
    const who = identity(p, reply);
    if (!who || !reply.refresh_token) return { state: "failed", reason: "other", error: `${name} didn't say whose account it is. Nothing was saved.` };
    const granted = new Set((reply.scope ?? "").split(" "));
    const services = p.services.filter((s) => granted.has(SCOPES[p.provider].services[s]!));
    const before = (await this.store.list()).find((a) => a.provider === p.provider);
    const key = accountKey(p.provider, who.sub);
    if (before && before.key !== key) {
      await this.api.revoke(p.provider, reply.refresh_token);
      return { state: "failed", reason: "other", error: "That's a different account. Disconnect this one first." };
    }
    if (!services.length) {
      if (!before) await this.api.revoke(p.provider, reply.refresh_token); // else it would end the one that's connected
      return refused;
    }
    await this.sealed(this.store.save({ provider: p.provider, email: who.email, key, services }, { refresh_token: reply.refresh_token, client: p.client }));
    await this.o.onConnected?.(services.filter((s) => !before?.services.includes(s)), services);
    return { state: "connected" };
  }

  /** Tries each service the account allows. */
  async check(id: string): Promise<AccountCheck> {
    const a = await this.account(id);
    const reader = this.reader(a);
    const check: AccountCheck["check"] = {};
    for (const s of a.services as AccountSourceId[]) check[s] = await reader.check(s).then(() => null, (err: Error) => err.message);
    return { ...await this.view(), check };
  }

  /** Forgets an account. What research already added stays, and so does what it has reviewed. */
  async disconnect(id: string): Promise<AccountDisconnected> {
    const a = await this.account(id);
    const provider = a.provider as AccountProvider;
    this.pending.delete(provider);
    this.outcome.delete(provider);
    const secrets = await this.store.secrets(id);
    // The sources first: once the account is gone, one still on would be read through the Claude account.
    await this.o.onDisconnect?.(PROVIDER_SOURCES[provider]);
    await this.store.remove(id);
    const told = !!secrets && await this.api.revoke(provider, secrets.refresh_token);
    return { ...await this.view(), told, manage: MANAGE[provider] };
  }

  private async account(id: string): Promise<Account> {
    const a = await this.store.get(id);
    if (!a || !isProvider(a.provider)) throw new AccountError(404, "That account isn't connected any more.");
    return a;
  }
}

function info(a: Account): AccountInfo {
  return {
    id: a.id, provider: a.provider as AccountProvider, email: a.email, state: a.state, services: a.services as AccountSourceId[],
    ...(a.state === "expired" && a.expired && Date.parse(a.expired) - Date.parse(a.connected) < SOON_MS ? { soon: true as const } : {}),
  };
}

/**
 * Whose account it is, from the ID token. It came straight from the provider's token address over TLS,
 * so its signature needs no check; that it's meant for this registration does.
 */
function identity(p: Pending, reply: SignInReply): { sub: string; email: string } | null {
  try {
    const claims = JSON.parse(Buffer.from(reply.id_token!.split(".")[1], "base64url").toString("utf8"));
    if (claims.aud !== p.client.id || !ENDPOINTS[p.provider].issuers.includes(claims.iss)) return null;
    return typeof claims.sub === "string" && claims.sub && typeof claims.email === "string" ? { sub: claims.sub, email: claims.email } : null;
  } catch {
    return null;
  }
}

/** What the browser shows once it's back. Fixed: nothing from the address is ever in it. */
export function callbackPage(connected: boolean): string {
  const [title, text] = connected ? ["Connected", "Connected. You can close this tab and go back to llacer."] : ["Not connected", "That didn't work. Go back to llacer and try again."];
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title} · llacer</title><p>${text}</p></html>`;
}
