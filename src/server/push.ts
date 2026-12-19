// Web Push: the journal nudge on phones (and any browser that turns it on), even with llacer closed.
// The browser's push service (Google's for Chrome on Android) carries the message; it's encrypted
// for the device (RFC 8291), so the service can't read it, and signed with this server's own key
// (VAPID, RFC 8292), so no account anywhere is needed.
//
// Only nudges are pushed: their text says how long it's been, never anything from the vault.
// Subscriptions belong to the passkey that made them (or to this PC), so removing a passkey stops
// its pushes too. Kept in the app folder's push.json, with the server's VAPID key.
import { createCipheriv, createECDH, createHmac, createPrivateKey, randomBytes, sign, type KeyObject } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { appDataDir } from "../core/app-config.ts";
import type { Nudge } from "../shared/api.ts";
import type { Notifier } from "./nudges.ts";
import { logger, type Log } from "./log.ts";

const b64url = (b: Uint8Array) => Buffer.from(b).toString("base64url");
const unb64url = (s: string) => Buffer.from(s, "base64url");

// ── encryption (RFC 8291, aes128gcm) ────────────────────────────────────────

const hmac = (key: Uint8Array, data: Uint8Array) => createHmac("sha256", key).update(data).digest();
/** HKDF-Expand for one block (every length here is at most 32 bytes). */
const expand = (prk: Uint8Array, info: Uint8Array, length: number) => hmac(prk, Buffer.concat([info, Buffer.from([1])])).subarray(0, length);

export interface PushKeys {
  /** The browser's P-256 public key (65 bytes, uncompressed), base64url. */
  p256dh: string;
  /** The browser's 16-byte authentication secret, base64url. */
  auth: string;
}

/**
 * Encrypts `plaintext` for one browser (one record of up to 4096 bytes). `ephemeral` and `salt`
 * are for tests (RFC 8291's example); normally fresh ones are made for each message.
 */
export function encryptPush(plaintext: Uint8Array, keys: PushKeys, opts: { ephemeral?: Uint8Array; salt?: Uint8Array } = {}): Buffer {
  const uaPublic = unb64url(keys.p256dh);
  const authSecret = unb64url(keys.auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 4) throw new Error("The subscription's p256dh key isn't an uncompressed P-256 key.");
  if (authSecret.length !== 16) throw new Error("The subscription's auth secret isn't 16 bytes.");
  if (plaintext.length > 4096 - 16 - 1) throw new Error("A push message is limited to one 4 KB record.");
  const ecdh = createECDH("prime256v1");
  if (opts.ephemeral) ecdh.setPrivateKey(opts.ephemeral);
  else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const ecdhSecret = ecdh.computeSecret(uaPublic);
  const prkKey = hmac(authSecret, ecdhSecret);
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]);
  const ikm = expand(prkKey, keyInfo, 32);
  const salt = opts.salt ?? randomBytes(16);
  const prk = hmac(salt, ikm);
  const cek = expand(prk, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = expand(prk, Buffer.from("Content-Encoding: nonce\0"), 12);
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([plaintext, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(16 + 4 + 1);
  Buffer.from(salt).copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header[20] = asPublic.length;
  return Buffer.concat([header, asPublic, body]);
}

// ── VAPID (RFC 8292) ────────────────────────────────────────────────────────

export interface VapidKeys {
  /** Uncompressed P-256 public key, base64url: what browsers subscribe with (applicationServerKey). */
  publicKey: string;
  /** The private scalar (32 bytes), base64url. */
  privateKey: string;
}

export function generateVapidKeys(): VapidKeys {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return { publicKey: b64url(ecdh.getPublicKey()), privateKey: b64url(ecdh.getPrivateKey()) };
}

function vapidKeyObject(keys: VapidKeys): KeyObject {
  const pub = unb64url(keys.publicKey);
  return createPrivateKey({
    format: "jwk",
    key: { kty: "EC", crv: "P-256", d: keys.privateKey, x: b64url(pub.subarray(1, 33)), y: b64url(pub.subarray(33, 65)) },
  });
}

/** The Authorization header for a push to `endpoint`: a JWT for its origin, signed ES256. */
export function vapidAuthorization(endpoint: string, keys: VapidKeys, subject: string, now = Date.now()): string {
  const header = b64url(Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64url(Buffer.from(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })));
  const signature = sign("sha256", Buffer.from(`${header}.${claims}`), { key: vapidKeyObject(keys), dsaEncoding: "ieee-p1363" });
  return `vapid t=${header}.${claims}.${b64url(signature)}, k=${keys.publicKey}`;
}

// ── subscriptions ───────────────────────────────────────────────────────────

export interface StoredSubscription {
  endpoint: string;
  keys: PushKeys;
  /** The passkey that subscribed (its id), or "local" for a browser on this PC. */
  owner: string;
  /** A name for the device ("Pixel 9"), from its passkey. */
  device?: string;
  created: string;
}

interface PushFile {
  vapid: VapidKeys;
  subscriptions: StoredSubscription[];
}

/** What a browser's PushSubscription.toJSON() gives. */
export interface SubscriptionJson {
  endpoint?: unknown;
  keys?: { p256dh?: unknown; auth?: unknown };
}

export interface PushOptions {
  /** The app folder (default appDataDir()). */
  dir?: string;
  /** VAPID's contact: the public origin, or a mailto: address. */
  subject?: string;
  /** Passkey ids that still exist; a subscription whose passkey is gone is dropped. */
  livePasskeys?: () => Set<string>;
  fetch?: typeof fetch;
  log?: Log;
}

/** The push subscriptions and the server's VAPID key. */
export class PushService {
  private readonly file: string;
  private data: PushFile;
  private writing: Promise<void> = Promise.resolve();
  private readonly opts: PushOptions;

  constructor(opts: PushOptions = {}) {
    this.opts = opts;
    this.file = path.join(opts.dir ?? appDataDir(), "push.json");
    this.data = this.read();
  }

  private read(): PushFile {
    try {
      const d = JSON.parse(readFileSync(this.file, "utf8")) as PushFile;
      if (d.vapid?.publicKey && d.vapid.privateKey && Array.isArray(d.subscriptions)) return d;
    } catch {
      // A new key (below); existing subscriptions were made with the old one and can't be used.
    }
    if (existsSync(this.file)) (this.opts.log ?? logger("push"))("llacer: push.json was unreadable; made a new push key (devices need to turn notifications on again).", { level: "warn" });
    const d = { vapid: generateVapidKeys(), subscriptions: [] };
    this.save(d);
    return d;
  }

  private save(d = this.data): Promise<void> {
    const text = JSON.stringify(d, null, 2);
    // A failed write is logged and doesn't stop the next one.
    this.writing = this.writing.then(async () => {
      await mkdir(path.dirname(this.file), { recursive: true });
      await writeFile(this.file, text, { mode: 0o600 });
    }).catch((err) => { (this.opts.log ?? logger("push"))(`llacer: couldn't save ${this.file} (${err.message}).`, { level: "warn" }); });
    return this.writing;
  }

  get publicKey(): string { return this.data.vapid.publicKey; }

  /** Whether this owner has a subscription for this endpoint. */
  has(owner: string, endpoint: string): boolean {
    return this.data.subscriptions.some((s) => s.owner === owner && s.endpoint === endpoint);
  }

  async subscribe(json: SubscriptionJson, owner: string, device?: string): Promise<void> {
    const endpoint = typeof json.endpoint === "string" ? json.endpoint : "";
    const p256dh = typeof json.keys?.p256dh === "string" ? json.keys.p256dh : "";
    const auth = typeof json.keys?.auth === "string" ? json.keys.auth : "";
    let url: URL;
    try { url = new URL(endpoint); } catch { throw new Error("Not a push subscription."); }
    if (url.protocol !== "https:") throw new Error("A push endpoint must be https.");
    encryptPush(new Uint8Array(0), { p256dh, auth }); // throws for malformed keys
    this.data.subscriptions = this.data.subscriptions.filter((s) => s.endpoint !== endpoint);
    this.data.subscriptions.push({ endpoint, keys: { p256dh, auth }, owner, ...(device ? { device } : {}), created: new Date().toISOString() });
    await this.save();
  }

  async unsubscribe(endpoint: string, owner?: string): Promise<boolean> {
    const before = this.data.subscriptions.length;
    this.data.subscriptions = this.data.subscriptions.filter((s) => s.endpoint !== endpoint || (owner !== undefined && s.owner !== owner));
    if (this.data.subscriptions.length === before) return false;
    await this.save();
    return true;
  }

  /** Sends `message` (JSON) to every live subscription; one that's gone (404/410) is dropped. */
  async send(message: object, opts: { topic?: string; ttlSeconds?: number; /** Only this subscription. */ endpoint?: string } = {}): Promise<{ sent: number; dropped: number; failed: number }> {
    const live = this.opts.livePasskeys?.();
    const doFetch = this.opts.fetch ?? fetch;
    const log = this.opts.log ?? logger("push");
    const subject = this.opts.subject ?? "mailto:llacer@localhost";
    const payload = Buffer.from(JSON.stringify(message));
    let sent = 0, failed = 0;
    const gone = new Set<string>();
    for (const s of this.data.subscriptions) {
      if (opts.endpoint && s.endpoint !== opts.endpoint) continue;
      if (live && s.owner !== "local" && !live.has(s.owner)) { gone.add(s.endpoint); continue; }
      try {
        const res = await doFetch(s.endpoint, {
          method: "POST",
          headers: {
            authorization: vapidAuthorization(s.endpoint, this.data.vapid, subject),
            "content-encoding": "aes128gcm",
            "content-type": "application/octet-stream",
            ttl: String(opts.ttlSeconds ?? 4 * 3600),
            urgency: "normal",
            ...(opts.topic ? { topic: opts.topic } : {}),
          },
          body: new Uint8Array(encryptPush(payload, s.keys)),
          signal: AbortSignal.timeout(15_000),
        });
        if (res.status === 404 || res.status === 410) gone.add(s.endpoint);
        else if (!res.ok) { failed++; log(`llacer: a push to ${s.device ?? "a device"} failed (${res.status} ${(await res.text().catch(() => "")).slice(0, 200)}).`, { level: "warn" }); }
        else sent++;
      } catch (err: any) {
        failed++;
        log(`llacer: a push to ${s.device ?? "a device"} failed (${err.message}).`, { level: "warn" });
      }
    }
    if (gone.size) {
      this.data.subscriptions = this.data.subscriptions.filter((s) => !gone.has(s.endpoint));
      await this.save();
    }
    return { sent, dropped: gone.size, failed };
  }

  /**
   * The journal nudge as a push. `openUrl` is a path: each device opens it on the origin it
   * subscribed from (this PC's address, or the public one). Clearing isn't pushed: browsers make every push show a
   * notification, so instead the web app closes a nudge that's over when it next opens.
   */
  notifier(openUrl: () => string): Notifier {
    return {
      show: async (n: Nudge) => {
        if (!this.data.subscriptions.length) return;
        await this.send({ tag: n.kind, title: n.title, body: n.message, url: openUrl() }, { topic: n.kind });
      },
      clear: async () => {},
    };
  }
}

/** Shows and clears a nudge with every notifier given (the desktop's, and pushes to phones). */
export function allNotifiers(...notifiers: (Notifier | null | undefined)[]): Notifier | null {
  const all = notifiers.filter((n): n is Notifier => !!n);
  if (!all.length) return null;
  return {
    show: async (n) => { await Promise.all(all.map((x) => x.show(n))); },
    clear: async (kind) => { await Promise.all(all.map((x) => x.clear(kind))); },
  };
}
