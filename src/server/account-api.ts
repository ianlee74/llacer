// Everything llacer asks of a connected account's provider goes through here, and it can only read:
// one GET, to the hosts and paths listed below, and nothing else but the provider's own token and
// revoke addresses. Redirects are refused, so a token never follows one elsewhere. The lists are
// pinned by test/account-api.test.ts: adding to them is a security decision
// (docs/decisions/0156-connected-accounts.md).
//
// Tokens, codes and what a provider answered never go into an error: errors are shown and logged.
import { AccountExpired, type AppRegistration, type TokenReply } from "../core/accounts.ts";
import type { AccountProvider, AccountSourceId } from "../shared/api.ts";

/** What signing in asks for, by service. Read-only, all of it. */
export const SCOPES: Record<AccountProvider, { who: string[]; services: Partial<Record<AccountSourceId, string>> }> = {
  google: {
    who: ["openid", "email"],
    services: {
      gmail: "https://www.googleapis.com/auth/gmail.readonly",
      calendar: "https://www.googleapis.com/auth/calendar.readonly",
      google_contacts: "https://www.googleapis.com/auth/contacts.readonly",
    },
  },
};

/** Where a GET may go. No path that gives an attachment is among them. */
export const READS: readonly { host: string; path: RegExp; api: string }[] = [
  { host: "gmail.googleapis.com", path: /^\/gmail\/v1\/users\/me\/threads(\/[\w-]+)?$/, api: "Gmail API" },
  { host: "www.googleapis.com", path: /^\/calendar\/v3\/(users\/me\/calendarList|calendars\/[^/]+\/events(\/[^/]+)?)$/, api: "Google Calendar API" },
  { host: "people.googleapis.com", path: /^\/v1\/(people\/me\/connections|contactGroups)$/, api: "People API" },
];

export const ENDPOINTS: Record<AccountProvider, { signin: string; token: string; revoke: string; issuers: readonly string[] }> = {
  google: {
    signin: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    revoke: "https://oauth2.googleapis.com/revoke",
    issuers: ["https://accounts.google.com", "accounts.google.com"],
  },
};

const NAMES: Record<AccountProvider, string> = { google: "Google" };
const TIMEOUT_MS = 30_000;
const MAX_BYTES = 25_000_000;
const TRIES = 3;
/** A provider that wants a longer wait than this is left for another time. */
const MAX_WAIT_MS = 60_000;

export class AccountApiError extends Error {
  /** The HTTP status; 0 when there was no answer. */
  status: number;
  /** The provider's own word for it ("invalid_client"), never its text. */
  code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface AccountApiOptions {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** A provider's reply to a sign-in or a refresh. */
export interface SignInReply extends TokenReply { scope?: string; id_token?: string }

export class AccountApi {
  private o: AccountApiOptions;
  constructor(o: AccountApiOptions = {}) { this.o = o; }

  /** Reads one address of the list above, as JSON. */
  async get(address: string, token: string): Promise<any> {
    const url = new URL(address);
    const read = READS.find((r) => url.protocol === "https:" && url.port === "" && !url.username && !url.password && url.hostname === r.host && r.path.test(url.pathname));
    if (!read) throw new Error("llacer doesn't read that address.");
    const { status, data } = await this.ask("google", url.href, { method: "GET", headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
    if (status === 200) return data;
    const reasons = reasonsOf(data);
    if (reasons.some((r) => /^(accessNotConfigured|SERVICE_DISABLED)$/.test(r))) throw new AccountApiError(status, `Turn on the ${read.api} in your Google Cloud project.`);
    if (reasons.some((r) => /^(insufficientPermissions|ACCESS_TOKEN_SCOPE_INSUFFICIENT)$/.test(r))) throw new AccountApiError(status, "Not allowed. Reconnect to allow it.");
    if (status === 429 || status >= 500 || isRateLimit(status, data)) throw new AccountApiError(status, "Google is too busy to answer. llacer tries again next time.");
    throw new AccountApiError(status, `Google refused to answer (${read.api}, error ${status}).`);
  }

  /** Swaps a sign-in's code, or a refresh token, for an access token. */
  async token(provider: AccountProvider, client: AppRegistration, grant: Record<string, string>): Promise<SignInReply> {
    const { status, data } = await this.post(provider, ENDPOINTS[provider].token, { client_id: client.id, ...(client.secret ? { client_secret: client.secret } : {}), ...grant });
    if (status === 200 && typeof data?.access_token === "string") {
      return {
        access_token: data.access_token, expires_in: Number(data.expires_in) || 3600,
        ...(typeof data.refresh_token === "string" ? { refresh_token: data.refresh_token } : {}),
        ...(typeof data.scope === "string" ? { scope: data.scope } : {}),
        ...(typeof data.id_token === "string" ? { id_token: data.id_token } : {}),
      };
    }
    const code = typeof data?.error === "string" && /^[a-z_]{1,40}$/.test(data.error) ? data.error : undefined;
    throw new AccountApiError(status, `${NAMES[provider]} didn't accept the sign-in (${code ?? `error ${status}`}).`, code);
  }

  /** An access token from a refresh token. AccountExpired when the provider says that's over: revoked, too old, or its registration is gone. */
  async refresh(provider: AccountProvider, client: AppRegistration, refresh_token: string): Promise<SignInReply> {
    try {
      return await this.token(provider, client, { grant_type: "refresh_token", refresh_token });
    } catch (err) {
      if (err instanceof AccountApiError && ["invalid_grant", "invalid_client", "unauthorized_client", "deleted_client"].includes(err.code ?? "")) throw new AccountExpired(`${NAMES[provider]} sign-in has expired.`);
      throw err;
    }
  }

  /** Tells the provider to end llacer's access. Whether it did. */
  async revoke(provider: AccountProvider, token: string): Promise<boolean> {
    return this.post(provider, ENDPOINTS[provider].revoke, { token }).then((r) => r.status === 200, () => false);
  }

  private post(provider: AccountProvider, address: string, form: Record<string, string>) {
    return this.ask(provider, address, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" }, body: new URLSearchParams(form).toString() });
  }

  /** One request, asked again (three times in all) when the provider is busy. */
  private async ask(provider: AccountProvider, address: string, init: RequestInit): Promise<{ status: number; data: any }> {
    for (let attempt = 1; ; attempt++) {
      let res: Response, data: any;
      try {
        res = await (this.o.fetch ?? fetch)(address, { ...init, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
        data = await json(res);
      } catch (err) {
        if (err instanceof AccountApiError) throw err;
        throw new AccountApiError(0, `llacer couldn't reach ${NAMES[provider]}.`); // the cause may name the address
      }
      if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) throw new AccountApiError(res.status, `${NAMES[provider]} sent llacer to another address, so it stopped.`);
      const busy = res.status === 429 || res.status >= 500 || isRateLimit(res.status, data);
      const wait = busy ? this.wait(res, attempt) : 0;
      if (!busy || attempt >= TRIES || wait > MAX_WAIT_MS) return { status: res.status, data };
      await (this.o.sleep ?? ((ms) => new Promise<void>((r) => { setTimeout(r, ms); })))(wait);
    }
  }

  /** What the provider asks for (Retry-After: seconds, or a date), else longer each time. */
  private wait(res: Response, attempt: number): number {
    const after = res.headers.get("retry-after");
    if (!after) return 1000 * 2 ** (attempt - 1);
    const ms = /^\d+$/.test(after) ? Number(after) * 1000 : Date.parse(after) - (this.o.now ?? Date.now)();
    return Number.isFinite(ms) ? Math.max(0, ms) : 1000;
  }
}

/** The body as JSON (undefined when it isn't any), up to a limit. */
async function json(res: Response): Promise<any> {
  if (!res.body) return undefined;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new AccountApiError(res.status, "That's more than llacer reads at once.");
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return undefined; }
}

/** Google's words for what's wrong, from both of the ways it says it. */
function reasonsOf(data: any): string[] {
  const e = data?.error;
  return [...(Array.isArray(e?.errors) ? e.errors : []), ...(Array.isArray(e?.details) ? e.details : [])].map((x: any) => x?.reason).filter((r) => typeof r === "string");
}

const isRateLimit = (status: number, data: any) => status === 403 && reasonsOf(data).some((r) => /^(rateLimitExceeded|userRateLimitExceeded|RATE_LIMIT_EXCEEDED)$/.test(r));
