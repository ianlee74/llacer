// Passkeys and remote sign-in. Everything here lives in the app folder (LLACER_DATA), never
// in the vault:
//   passkeys.json     the enrolled passkeys (public keys only)
//   enrollment.json   the one pending `llacer passkey add` link (its hash), valid 10 minutes
//   sessions.json     signed-in browsers (hashes of their cookies), with idle and absolute expiry
// The PC itself doesn't use any of this: on 127.0.0.1 the launch link's cookie signs it in.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type AuthenticatorTransport, type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON, type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { appDataDir } from "../core/app-config.ts";
import { atomicWrite } from "../core/util.ts";
import type { RemoteSettings } from "./settings.ts";

export const SESSION_COOKIE = "__Host-llacer";
export const ENROLL_MINUTES = 10;
/** How fresh a passkey check must be to unlock private data remotely. */
export const FRESH_MS = 60_000;
const CHALLENGE_MS = 5 * 60_000;

export interface StoredPasskey {
  /** The credential ID (base64url). */
  id: string;
  public_key: string;
  counter: number;
  transports?: string[];
  name: string;
  created: string;
  last_used?: string;
}

interface PasskeyFile {
  /** The WebAuthn user handle (base64url). One user: whoever owns this PC. */
  user_id: string;
  passkeys: StoredPasskey[];
}

export interface Session {
  /** sha256 of the cookie value. */
  hash: string;
  passkey: string;
  created: number;
  seen: number;
  /** When the passkey was last checked with user verification (sign-in, or a re-check to unlock). */
  verified: number;
}

const b64url = (b: Uint8Array) => Buffer.from(b).toString("base64url");
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const file = (name: string, dir = appDataDir()) => path.join(dir, name);

function readJson<T>(f: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(f, "utf8")) as T;
  } catch {
    return fallback;
  }
}

async function writeJson(f: string, data: unknown): Promise<void> {
  await mkdir(path.dirname(f), { recursive: true });
  await atomicWrite(f, JSON.stringify(data, null, 2) + "\n");
}

// --- For `llacer passkey` (no server needed) ------------------------------------------------

/** Starts an enrollment: a one-time token for `/enroll#<token>`, valid 10 minutes. Replaces any earlier one. */
export async function createEnrollment(opts: { name?: string; dir?: string; now?: number } = {}): Promise<{ token: string; expires: number }> {
  const token = randomBytes(18).toString("base64url");
  const expires = (opts.now ?? Date.now()) + ENROLL_MINUTES * 60_000;
  await writeJson(file("enrollment.json", opts.dir), { token_hash: sha256(token), expires, ...(opts.name ? { name: opts.name } : {}) });
  return { token, expires };
}

export function listPasskeys(dir?: string): StoredPasskey[] {
  return readJson<PasskeyFile | null>(file("passkeys.json", dir), null)?.passkeys ?? [];
}

/**
 * Removes passkeys by name or ID (prefix). Browsers signed in with them are signed out on their
 * next request. (Their PIN unlock, if any, is passkey-unlock.ts's: `llacer passkey remove` removes both.)
 */
export async function removePasskeys(match: string, dir?: string): Promise<StoredPasskey[]> {
  const f = file("passkeys.json", dir);
  const data = readJson<PasskeyFile | null>(f, null);
  if (!data) return [];
  const gone = data.passkeys.filter((p) => p.name.toLowerCase() === match.toLowerCase() || (match.length >= 6 && p.id.startsWith(match)));
  if (gone.length) await writeJson(f, { ...data, passkeys: data.passkeys.filter((p) => !gone.includes(p)) });
  return gone;
}

// --- The server side ---------------------------------------------------------------------------

export class AuthError extends Error {}

/**
 * Passkey enrollment and sign-in for the configured public origin, and the sessions they start.
 * The CLI edits passkeys.json and enrollment.json while the server runs; the server re-reads them.
 */
export class RemoteAuth {
  private challenges = new Map<string, { kind: "enroll" | "signin"; expires: number }>();
  private sessions: Session[];
  private dirty = false;
  private flushing: Promise<void> = Promise.resolve();
  private settings: RemoteSettings;
  private dir: string;
  private now: () => number;
  private passkeyCache: { mtime: number; data: PasskeyFile | null } = { mtime: -1, data: null };

  constructor(settings: RemoteSettings, opts: { dir?: string; now?: () => number } = {}) {
    this.settings = settings;
    this.dir = opts.dir ?? appDataDir();
    this.now = opts.now ?? Date.now;
    this.sessions = readJson<Session[]>(file("sessions.json", this.dir), []).filter((s) => this.alive(s));
  }

  get passkeyCount(): number {
    return this.passkeys()?.passkeys.length ?? 0;
  }

  // --- Enrollment (the link from `llacer passkey add`) ---

  /** Whether an enrollment token is the pending one and still valid. */
  enrollment(token: string): { name?: string } | null {
    const e = readJson<{ token_hash: string; expires: number; name?: string } | null>(file("enrollment.json", this.dir), null);
    if (!e || typeof token !== "string" || !token || this.now() > e.expires) return null;
    const a = Buffer.from(sha256(token)), b = Buffer.from(e.token_hash);
    return a.length === b.length && timingSafeEqual(a, b) ? { name: e.name } : null;
  }

  async enrollOptions(token: string): Promise<PublicKeyCredentialCreationOptionsJSON> {
    if (!this.enrollment(token)) throw new AuthError("This enrollment link has expired or was already used. Run `llacer passkey add` on the PC for a new one.");
    const data = this.passkeys() ?? { user_id: b64url(randomBytes(16)), passkeys: [] };
    const options = await generateRegistrationOptions({
      rpName: "llacer",
      rpID: this.settings.hostname,
      userID: Buffer.from(data.user_id, "base64url"),
      userName: "llacer",
      userDisplayName: `llacer (${this.settings.hostname})`,
      attestationType: "none",
      excludeCredentials: data.passkeys.map((p) => ({ id: p.id, transports: p.transports })),
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
    });
    this.challenge(options.challenge, "enroll");
    if (!this.passkeys()) await this.savePasskeys(data); // keep the user handle the options carry
    return options;
  }

  /** Saves the new passkey, uses up the link, and signs this browser in. Returns the cookie value. */
  async enrollVerify(token: string, response: RegistrationResponseJSON, name?: string): Promise<string> {
    const pending = this.enrollment(token);
    if (!pending) throw new AuthError("This enrollment link has expired or was already used. Run `llacer passkey add` on the PC for a new one.");
    let result;
    try {
      result = await verifyRegistrationResponse({
        response,
        expectedChallenge: (c) => this.takeChallenge(c, "enroll"),
        expectedOrigin: this.settings.origin,
        expectedRPID: this.settings.hostname,
        requireUserVerification: true,
      });
    } catch (err) {
      throw new AuthError(`The passkey wasn't accepted: ${(err as Error).message}`);
    }
    if (!result.verified) throw new AuthError("The passkey wasn't accepted.");
    const { credential } = result.registrationInfo;
    const data = this.passkeys()!;
    const at = new Date(this.now()).toISOString();
    const label = (name?.trim() || pending.name || "").slice(0, 60) || `Passkey ${at.slice(0, 10)}`;
    data.passkeys.push({ id: credential.id, public_key: b64url(credential.publicKey), counter: credential.counter, transports: credential.transports, name: label, created: at, last_used: at });
    await this.savePasskeys(data);
    await rm(file("enrollment.json", this.dir), { force: true });
    return this.startSession(credential.id);
  }

  // --- Sign-in, and the fresh check before a remote unlock ---

  async signInOptions(): Promise<PublicKeyCredentialRequestOptionsJSON> {
    if (!this.passkeyCount) throw new AuthError("No passkeys yet. Run `llacer passkey add` on the PC to add one.");
    const options = await generateAuthenticationOptions({ rpID: this.settings.hostname, userVerification: "required" });
    this.challenge(options.challenge, "signin");
    return options;
  }

  /**
   * Checks a passkey assertion (with user verification) and starts a new session; `previous`
   * (the cookie it replaces) ends. Returns the new cookie value.
   */
  async signInVerify(response: AuthenticationResponseJSON, previous?: string): Promise<string> {
    const data = this.passkeys();
    const stored = data?.passkeys.find((p) => p.id === response?.id);
    if (!data || !stored) throw new AuthError("That passkey isn't enrolled here (any more). Run `llacer passkey add` on the PC.");
    let result;
    try {
      result = await verifyAuthenticationResponse({
        response,
        expectedChallenge: (c) => this.takeChallenge(c, "signin"),
        expectedOrigin: this.settings.origin,
        expectedRPID: this.settings.hostname,
        credential: { id: stored.id, publicKey: Buffer.from(stored.public_key, "base64url"), counter: stored.counter, transports: stored.transports as AuthenticatorTransport[] | undefined },
        requireUserVerification: true,
      });
    } catch (err) {
      throw new AuthError(`The passkey wasn't accepted: ${(err as Error).message}`);
    }
    if (!result.verified || !result.authenticationInfo.userVerified) throw new AuthError("The passkey wasn't accepted.");
    stored.counter = result.authenticationInfo.newCounter;
    stored.last_used = new Date(this.now()).toISOString();
    await this.savePasskeys(data);
    if (previous) this.endSession(previous);
    return this.startSession(stored.id);
  }

  // --- Sessions ---

  /** The live session for a cookie value, or null. Refreshes its idle timer. */
  session(cookie: string | undefined): (Session & { passkeyName: string }) | null {
    if (!cookie) return null;
    const hash = sha256(cookie);
    const s = this.sessions.find((x) => x.hash === hash);
    const pk = s && this.passkeys()?.passkeys.find((p) => p.id === s.passkey);
    if (!s || !pk || !this.alive(s)) {
      if (s) this.drop(s);
      return null;
    }
    // Write the idle timer at most once a minute.
    if (this.now() - s.seen > 60_000) this.dirty = true;
    s.seen = this.now();
    if (this.dirty) this.flush();
    return { ...s, passkeyName: pk.name };
  }

  /** Whether the session's passkey was checked (with user verification) under a minute ago. */
  fresh(s: Session): boolean {
    return this.now() - s.verified < FRESH_MS;
  }

  endSession(cookie: string): void {
    const s = this.sessions.find((x) => x.hash === sha256(cookie));
    if (s) this.drop(s);
  }

  cookie(value: string): string {
    return `${SESSION_COOKIE}=${value}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${Math.round(this.settings.sessionMaxDays * 86_400)}`;
  }

  clearCookie(): string {
    return `${SESSION_COOKIE}=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0`;
  }

  /** Waits for pending writes (tests, shutdown). */
  async settle(): Promise<void> {
    await this.flushing;
  }

  private startSession(passkey: string): string {
    const value = randomBytes(32).toString("base64url");
    const t = this.now();
    this.sessions.push({ hash: sha256(value), passkey, created: t, seen: t, verified: t });
    this.dirty = true;
    this.flush();
    return value;
  }

  private alive(s: Session): boolean {
    const t = this.now();
    return t - s.seen < this.settings.sessionIdleHours * 3_600_000 && t - s.created < this.settings.sessionMaxDays * 86_400_000;
  }

  private drop(s: Session): void {
    this.sessions = this.sessions.filter((x) => x !== s);
    this.dirty = true;
    this.flush();
  }

  private flush(): void {
    this.flushing = this.flushing.then(async () => {
      if (!this.dirty) return;
      this.dirty = false;
      this.sessions = this.sessions.filter((s) => this.alive(s));
      await writeJson(file("sessions.json", this.dir), this.sessions);
    }).catch(() => {});
  }

  private challenge(c: string, kind: "enroll" | "signin"): void {
    const t = this.now();
    for (const [k, v] of this.challenges) if (v.expires < t) this.challenges.delete(k);
    // Asking for options needs no sign-in, so keep the map small: the oldest go first.
    while (this.challenges.size >= 100) this.challenges.delete(this.challenges.keys().next().value!);
    this.challenges.set(c, { kind, expires: t + CHALLENGE_MS });
  }

  /** A challenge is good once, for its own kind, before it expires. */
  private takeChallenge(c: string, kind: "enroll" | "signin"): boolean {
    const found = this.challenges.get(c);
    this.challenges.delete(c);
    return !!found && found.kind === kind && found.expires >= this.now();
  }

  private passkeys(): PasskeyFile | null {
    const f = file("passkeys.json", this.dir);
    let mtime = 0;
    try {
      mtime = statSync(f).mtimeMs;
    } catch {
      return null;
    }
    if (mtime !== this.passkeyCache.mtime) this.passkeyCache = { mtime, data: readJson<PasskeyFile | null>(f, null) };
    return this.passkeyCache.data;
  }

  private async savePasskeys(data: PasskeyFile): Promise<void> {
    await writeJson(file("passkeys.json", this.dir), data);
    this.passkeyCache = { mtime: -1, data: null };
  }
}
