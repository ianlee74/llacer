// Links: how one computer's llacer reaches a vault that another computer's llacer serves.
//
// The serving computer makes a connection code (`llacer link add`, or Settings → Vaults in the web
// app): its address and a secret, like `http://192.168.1.30:4824#llk1.3f9a1c20.<secret>`. The
// secret never travels again. Every request and answer is sealed with a key derived from it
// (AES-256-GCM), so the link is private and tamper-proof even over plain HTTP on a home network,
// and a request can't be replayed: each carries a time and a one-off nonce, and each answer is
// bound to its request's nonce.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

export const TOKEN_PREFIX = "llk1";

export interface LinkToken {
  /** Public: which link (the server looks up its key by it). */
  id: string;
  /** The shared secret (base64url). */
  secret: string;
}

/** A sealed request or answer, as sent over HTTP. */
export interface Sealed {
  v: 1;
  /** The link id (requests only). */
  link?: string;
  iv: string;
  data: string;
}

export interface LinkRequest {
  ts: number;
  nonce: string;
  op: string;
  args?: any;
}

/** How far a request's clock may be from the server's. */
export const CLOCK_SKEW_MS = 5 * 60_000;

export function newLinkToken(): LinkToken {
  return { id: randomBytes(4).toString("hex"), secret: randomBytes(32).toString("base64url") };
}

export function formatToken(t: LinkToken): string {
  return `${TOKEN_PREFIX}.${t.id}.${t.secret}`;
}

export function parseToken(s: string): LinkToken {
  const m = /^llk1\.([0-9a-f]{8})\.([A-Za-z0-9_-]{40,})$/.exec(s.trim());
  if (!m) throw new Error("That isn't an llacer link secret (it starts with llk1.).");
  return { id: m[1], secret: m[2] };
}

/** "http://192.168.1.30:4824#llk1.…": the server's address and the link's secret, in one line to copy. */
export function formatCode(url: string, token: LinkToken | string): string {
  return `${url.replace(/\/+$/, "")}#${typeof token === "string" ? token : formatToken(token)}`;
}

export function parseCode(code: string): { url: string; token: LinkToken } {
  const s = code.trim();
  const hash = s.indexOf("#");
  if (hash < 0) throw new Error("A connection code looks like http://host:port#llk1.… (copy all of it).");
  const url = s.slice(0, hash).replace(/\/+$/, "");
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error(`"${url}" isn't a web address.`);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("The address must start with http:// or https://.");
  if (u.pathname !== "/" && u.pathname !== "") throw new Error("The address is the server's alone, without a path.");
  return { url: u.origin, token: parseToken(s.slice(hash + 1)) };
}

/** The link's 256-bit key. The server stores this, not the secret. */
export function linkKey(t: LinkToken): Buffer {
  return Buffer.from(hkdfSync("sha256", Buffer.from(t.secret, "base64url"), "llacer-link", t.id, 32));
}

export function seal(key: Buffer, value: unknown, aad: string, link?: string): Sealed {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(aad));
  const data = Buffer.concat([c.update(JSON.stringify(value), "utf8"), c.final(), c.getAuthTag()]);
  return { v: 1, ...(link ? { link } : {}), iv: iv.toString("base64"), data: data.toString("base64") };
}

/** Opens a sealed value, or throws (wrong key, tampered with, or not for this `aad`). */
export function unseal<T = unknown>(key: Buffer, s: Sealed, aad: string): T {
  if (s?.v !== 1 || typeof s.iv !== "string" || typeof s.data !== "string") throw new Error("Not a sealed llacer message.");
  const iv = Buffer.from(s.iv, "base64");
  const data = Buffer.from(s.data, "base64");
  if (iv.length !== 12 || data.length < 16) throw new Error("Not a sealed llacer message.");
  const d = createDecipheriv("aes-256-gcm", key, iv);
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(data.subarray(data.length - 16));
  const text = Buffer.concat([d.update(data.subarray(0, data.length - 16)), d.final()]).toString("utf8");
  return JSON.parse(text) as T;
}

export const requestAad = (link: string) => `llacer-link-request:${link}`;
export const answerAad = (nonce: string) => `llacer-link-answer:${nonce}`;

/** The answer to one request: its result, or the error the server reported. */
/** The server's answer to "hello": who it is, and the vault the link reaches. */
export interface HelloAnswer {
  server: string;
  link: { id: string; name: string };
  vault?: { id: string; name: string; private_tier: string };
  /** The vault, from an llacer of when vaults were called brains. */
  brain?: { id: string; name: string; private_tier: string };
}

export const helloVault = (h: HelloAnswer) => (h.vault ?? h.brain)!;

export type LinkAnswer = { ok: true; result: any } | { ok: false; error: string; status?: number };

export class LinkError extends Error {
  /** The server couldn't be reached at all (rather than answering with an error). */
  readonly offline: boolean;
  readonly status?: number;
  constructor(message: string, opts: { offline?: boolean; status?: number } = {}) {
    super(message);
    this.offline = !!opts.offline;
    this.status = opts.status;
  }
}

/**
 * The calling side of a link: seals each request, posts it to `<url>/link` and opens the answer.
 */
export class LinkClient {
  readonly url: string;
  private token: LinkToken;
  private key: Buffer;

  constructor(url: string, token: LinkToken | string) {
    this.url = url.replace(/\/+$/, "");
    this.token = typeof token === "string" ? parseToken(token) : token;
    this.key = linkKey(this.token);
  }

  get linkId(): string {
    return this.token.id;
  }

  async call<T = any>(op: string, args?: unknown, opts: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<T> {
    const req: LinkRequest = { ts: Date.now(), nonce: randomBytes(16).toString("base64url"), op, args };
    const signals = [AbortSignal.timeout(opts.timeoutMs ?? 30_000), ...(opts.signal ? [opts.signal] : [])];
    let res: Response;
    try {
      res = await fetch(`${this.url}/link`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(seal(this.key, req, requestAad(this.token.id), this.token.id)),
        signal: AbortSignal.any(signals),
      });
    } catch (err: any) {
      if (opts.signal?.aborted) throw err;
      const why = err?.name === "TimeoutError" ? "didn't answer in time" : err?.cause?.code ?? err?.message ?? "unreachable";
      throw new LinkError(`Can't reach ${this.url} (${why}).`, { offline: true });
    }
    const text = await res.text();
    let body: any;
    try {
      body = JSON.parse(text);
    } catch {
      throw new LinkError(`${this.url} answered with something other than llacer (HTTP ${res.status}).`, { status: res.status });
    }
    if (body?.v !== 1) {
      // Refused before any key was involved: an unknown link, a clock off, not llacer at all.
      throw new LinkError(body?.error ? `${this.url}: ${body.error}` : `${this.url} answered HTTP ${res.status}.`, { status: res.status });
    }
    let answer: LinkAnswer;
    try {
      answer = unseal<LinkAnswer>(this.key, body, answerAad(req.nonce));
    } catch {
      throw new LinkError(`${this.url}'s answer couldn't be opened with this link's secret.`, { status: res.status });
    }
    if (!answer.ok) throw new LinkError(answer.error, { status: answer.status });
    return answer.result as T;
  }
}
