// Passkey unlock: the everyday way to open the private tier, with the passphrase kept for
// recovery. A passkey's PRF extension gives a secret only that authenticator can produce (after
// its own face, fingerprint or device PIN check); with the llacer PIN, if this passkey has one,
// it opens a key of this passkey's own, and the vaults' identities are kept encrypted to that key.
// So nothing on disk opens anything without the authenticator, and the passphrase keeps working.
//
// The llacer PIN is optional, per passkey, and can be added, changed or removed later (with the
// passkey, and the current PIN): it guards against someone who can pass the device's own check
// (they know its PIN), since a Windows Hello PIN is also the Windows sign-in PIN.
//
// Everything lives in the app folder, never in the vault:
//   passkey-unlock.json        the passkeys (public keys), each with its PRF salt, its key's
//                              recipient, that key wrapped with PRF secret (+ PIN), and wrong PINs
//   passkey-unlock/<vault>.age a vault's identity, encrypted to every passkey's recipient
//
// The server checks the passkey's assertion (a fresh challenge, user verification) before it
// tries the PIN, so guessing PINs needs the authenticator each time; five wrong PINs in a row
// delete that passkey's wrapped key, and the recovery passphrase is needed to set it up again.
//
// A passkey belongs to a host name (its RP ID): "localhost" for the PC's web app and its unlock
// page, the public host name for other devices (where the sign-in passkey is reused).
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, readdir, rm } from "node:fs/promises";
import path from "node:path";
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type AuthenticatorTransport, type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON, type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { appDataDir } from "./app-config.ts";
import { decryptText, encryptToAll, generateKeypair, openIdentity, protectIdentity, recipientOf } from "./crypto.ts";
import { atomicWrite } from "./util.ts";

/** Wrong PINs in a row before a passkey's unlock is deleted. */
export const MAX_WRONG_PINS = 5;
const CHALLENGE_MS = 5 * 60_000;
const PIN = /^\d{4,12}$/;
/** A passkey answer to a challenge this process no longer has: it restarted, or the answer came too late. */
const STALE = "That took too long, or llacer restarted meanwhile (its challenges last 5 minutes). Start again.";

export interface UnlockPasskey {
  /** The credential ID (base64url). */
  id: string;
  /** The host name it belongs to: "localhost" (this PC) or the public host name. */
  rp_id: string;
  name: string;
  public_key: string;
  counter: number;
  transports?: string[];
  /** The PRF input (base64url). */
  salt: string;
  /** This passkey's own key: its recipient, and its identity wrapped with PRF secret + PIN (base64 age file). */
  recipient: string;
  wrapped: string;
  /** Whether a llacer PIN is part of the wrapping (missing: yes, as every passkey had one at first). */
  pin?: boolean;
  wrong_pins: number;
  created: string;
  last_used?: string;
}

interface Store {
  /** The WebAuthn user handle for passkeys made here (base64url). */
  user_id: string;
  passkeys: UnlockPasskey[];
  /** Each vault's key file, and the recipients it was last encrypted to. */
  vaults: Record<string, string[]>;
}

/** What the web app shows: no keys or salts. */
export interface UnlockPasskeyInfo { id: string; rp_id: string; name: string; pin: boolean; created: string; last_used?: string }

const hasPin = (p: UnlockPasskey) => p.pin !== false;
const info = (p: UnlockPasskey): UnlockPasskeyInfo =>
  ({ id: p.id, rp_id: p.rp_id, name: p.name, pin: hasPin(p), created: p.created, ...(p.last_used ? { last_used: p.last_used } : {}) });

/** A passkey being set up: its credential, and the PRF salt it will use. */
interface Candidate { rp_id: string; cred: { id: string; public_key: string; counter: number; transports?: string[] }; salt: string; expires: number }

export class PasskeyUnlockError extends Error {
  readonly status: number;
  /** Too many wrong PINs: this passkey's unlock was deleted. */
  readonly removed: boolean;
  constructor(message: string, status = 403, removed = false) {
    super(message);
    this.status = status;
    this.removed = removed;
  }
}

/** Where a ceremony happens: the page's origin and the passkey's host name. */
export interface Rp { origin: string; rpId: string }

/** The PRF secret and PIN ("" without one) together open a passkey's key (age scrypt, as the passphrase does). */
const secretOf = (prf: string, pin: string) => `${prf}:${pin}`;

type Kind = "register" | "enroll" | "unlock" | "pin";

export class PasskeyUnlock {
  private dir: string;
  private now: () => number;
  private challenges = new Map<string, { kind: Kind; expires: number }>();
  private candidates = new Map<string, Candidate>();

  constructor(opts: { dir?: string; now?: () => number } = {}) {
    this.dir = opts.dir ?? appDataDir();
    this.now = opts.now ?? Date.now;
  }

  private get file() { return path.join(this.dir, "passkey-unlock.json"); }
  private keyFile(vault: string) { return path.join(this.dir, "passkey-unlock", `${vault}.age`); }

  private read(): Store {
    try {
      const s = JSON.parse(readFileSync(this.file, "utf8")) as Store & { brains?: Store["vaults"] };
      return { user_id: s.user_id, passkeys: s.passkeys ?? [], vaults: s.vaults ?? s.brains ?? {} }; // `brains`: saved when vaults were called brains
    } catch {
      return { user_id: randomBytes(16).toString("base64url"), passkeys: [], vaults: {} };
    }
  }

  private async write(s: Store): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    await atomicWrite(this.file, JSON.stringify(s, null, 2) + "\n");
  }

  list(rpId?: string): UnlockPasskeyInfo[] {
    return this.read().passkeys.filter((p) => !rpId || p.rp_id === rpId).map(info);
  }

  /** Whether a passkey can unlock here (`rpId`), or anywhere. */
  any(rpId?: string): boolean {
    return this.read().passkeys.some((p) => !rpId || p.rp_id === rpId);
  }

  // --- Setting one up -------------------------------------------------------------------------

  /** A new passkey on this PC (Windows Hello, a security key): registration options for "localhost". */
  async registrationOptions(rp: Rp, name: string): Promise<PublicKeyCredentialCreationOptionsJSON> {
    const s = this.read();
    const options = await generateRegistrationOptions({
      rpName: "llacer",
      rpID: rp.rpId,
      userID: Buffer.from(s.user_id, "base64url"),
      userName: "llacer unlock",
      userDisplayName: `llacer unlock (${name})`,
      attestationType: "none",
      excludeCredentials: s.passkeys.filter((p) => p.rp_id === rp.rpId).map((p) => ({ id: p.id, transports: p.transports as AuthenticatorTransport[] | undefined })),
      authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
      extensions: { prf: {} } as any,
    });
    if (!existsSync(this.file)) await this.write(s); // keep the user handle the options carry
    this.challenge(options.challenge, "register");
    return options;
  }

  /** Checks the new passkey; then `enrollOptions` asks it for its PRF secret. */
  async verifyRegistration(response: RegistrationResponseJSON, rp: Rp): Promise<PublicKeyCredentialRequestOptionsJSON> {
    let result;
    let stale = false;
    try {
      result = await verifyRegistrationResponse({
        response, expectedChallenge: (c) => !(stale = !this.takeChallenge(c, "register")),
        expectedOrigin: rp.origin, expectedRPID: rp.rpId, requireUserVerification: true,
      });
    } catch (err) {
      throw new PasskeyUnlockError(stale ? STALE : `The passkey wasn't accepted: ${(err as Error).message}`, 400);
    }
    if (!result.verified) throw new PasskeyUnlockError("The passkey wasn't accepted.", 400);
    const { credential } = result.registrationInfo;
    return this.enrollOptions(rp, { id: credential.id, public_key: Buffer.from(credential.publicKey).toString("base64url"), counter: credential.counter, transports: credential.transports });
  }

  /**
   * Asks a passkey for its PRF secret, to set up unlocking with it: one just made here, or (on
   * another device) the passkey that device signs in with.
   */
  async enrollOptions(rp: Rp, cred: Candidate["cred"]): Promise<PublicKeyCredentialRequestOptionsJSON> {
    const salt = randomBytes(32).toString("base64url");
    this.prune();
    this.candidates.set(cred.id, { rp_id: rp.rpId, cred, salt, expires: this.now() + CHALLENGE_MS });
    const options = await generateAuthenticationOptions({
      rpID: rp.rpId, userVerification: "required",
      allowCredentials: [{ id: cred.id, transports: cred.transports as AuthenticatorTransport[] | undefined }],
      extensions: { prf: { evalByCredential: { [cred.id]: { first: salt } } } } as any,
    });
    this.challenge(options.challenge, "enroll");
    return options;
  }

  /**
   * Finishes setting up: checks the passkey's answer, makes this passkey's key, wraps it with
   * the PRF secret and the PIN (if one is given: "" for none), and encrypts each vault's identity
   * (`identities`, from the recovery passphrase) to it too.
   */
  async enroll(opts: { response: AuthenticationResponseJSON; prf: string; pin?: string; name: string; identities: Map<string, string> } & Rp): Promise<UnlockPasskeyInfo> {
    const pin = opts.pin ?? "";
    if (pin && !PIN.test(pin)) throw new PasskeyUnlockError("The PIN is 4 to 12 digits.", 400);
    if (!validPrf(opts.prf)) throw new PasskeyUnlockError("This passkey can't unlock llacer: its authenticator doesn't support the PRF extension. Use another passkey (a current phone, Windows Hello, or a security key), or the passphrase.", 400);
    if (!opts.identities.size) throw new PasskeyUnlockError("That isn't the passphrase of any vault here.", 400);
    const c = this.candidates.get(opts.response?.id);
    this.candidates.delete(opts.response?.id);
    if (!c || c.expires < this.now() || c.rp_id !== opts.rpId) throw new PasskeyUnlockError(STALE, 400);
    const counter = await this.verify(opts.response, c.cred, opts, "enroll");
    const key = await generateKeypair();
    const s = this.read();
    const at = new Date(this.now()).toISOString();
    const passkey: UnlockPasskey = {
      id: c.cred.id, rp_id: c.rp_id, name: opts.name.trim().slice(0, 60) || `Passkey ${at.slice(0, 10)}`,
      public_key: c.cred.public_key, counter, transports: c.cred.transports, salt: c.salt,
      recipient: key.recipient, wrapped: Buffer.from(await protectIdentity(key.identity, secretOf(opts.prf, pin))).toString("base64"),
      pin: !!pin, wrong_pins: 0, created: at, last_used: at,
    };
    s.passkeys = [...s.passkeys.filter((p) => !(p.id === passkey.id && p.rp_id === passkey.rp_id)), passkey];
    await this.write(s);
    for (const [vault, identity] of opts.identities) await this.cover(vault, identity);
    return info(passkey);
  }

  // --- Unlocking ------------------------------------------------------------------------------

  /** Options for unlocking on `rpId`: any of its passkeys, each asked for its own PRF secret. */
  async unlockOptions(rp: Rp): Promise<PublicKeyCredentialRequestOptionsJSON> {
    const mine = this.read().passkeys.filter((p) => p.rp_id === rp.rpId);
    if (!mine.length) throw new PasskeyUnlockError("No passkey unlocks llacer here yet. Unlock with the passphrase, then set one up.", 400);
    const options = await generateAuthenticationOptions({
      rpID: rp.rpId, userVerification: "required",
      allowCredentials: mine.map((p) => ({ id: p.id, transports: p.transports as AuthenticatorTransport[] | undefined })),
      extensions: { prf: { evalByCredential: Object.fromEntries(mine.map((p) => [p.id, { first: p.salt }])) } } as any,
    });
    this.challenge(options.challenge, "unlock");
    return options;
  }

  /**
   * Checks the passkey's answer, then opens its key with PRF secret + PIN and, with it, the
   * vaults' identities. A wrong PIN counts; the fifth in a row deletes this passkey's unlock.
   */
  async unlock(opts: { response: AuthenticationResponseJSON; prf: string; pin?: string } & Rp): Promise<{ passkey: string; identities: Map<string, string> }> {
    const s = this.read();
    const p = s.passkeys.find((x) => x.id === opts.response?.id && x.rp_id === opts.rpId);
    if (!p) throw new PasskeyUnlockError("That passkey doesn't unlock llacer (any more). Use the passphrase.");
    p.counter = await this.verify(opts.response, p, opts, "unlock");
    p.last_used = new Date(this.now()).toISOString();
    const key = await this.openKey(s, p, opts.prf, opts.pin ?? "");
    await this.write(s);
    const identities = new Map<string, string>();
    for (const vault of Object.keys(s.vaults)) {
      try {
        identities.set(vault, (await decryptText(new Uint8Array(await readFile(this.keyFile(vault))), key)).trim());
      } catch { /* not encrypted to this passkey yet (it was locked when the passkey was set up) */ }
    }
    return { passkey: p.name, identities };
  }

  /**
   * Opens a passkey's key with its PRF secret and PIN. A wrong PIN counts (an empty one for a
   * passkey that has a PIN doesn't: it's asked for); the fifth in a row deletes this passkey's
   * unlock. The caller writes the store.
   */
  private async openKey(s: Store, p: UnlockPasskey, prf: string, pin: string): Promise<string> {
    if (hasPin(p) && !pin) throw new PasskeyUnlockError(`Type the llacer PIN of "${p.name}".`, 400);
    try {
      if (!validPrf(prf)) throw new Error("no PRF");
      const key = await openIdentity(new Uint8Array(Buffer.from(p.wrapped, "base64")), secretOf(prf, hasPin(p) ? pin : ""));
      p.wrong_pins = 0;
      return key;
    } catch {
      p.wrong_pins++;
      const what = hasPin(p) ? "Wrong PIN" : "The passkey's answer didn't open llacer's key";
      if (p.wrong_pins >= MAX_WRONG_PINS) {
        await this.remove(p.id, p.rp_id);
        throw new PasskeyUnlockError(`${what} ${MAX_WRONG_PINS} times: this passkey no longer unlocks llacer. Unlock with your recovery passphrase, then set the passkey up again.`, 403, true);
      }
      await this.write(s);
      const left = MAX_WRONG_PINS - p.wrong_pins;
      throw new PasskeyUnlockError(`${what}. ${left} more ${left === 1 ? "try" : "tries"} before this passkey stops unlocking llacer.`);
    }
  }

  // --- The llacer PIN, later ------------------------------------------------------------------

  /** Options to change one passkey's PIN: that passkey, asked for its PRF secret. */
  async pinOptions(rp: Rp, id: string): Promise<PublicKeyCredentialRequestOptionsJSON> {
    const p = this.read().passkeys.find((x) => x.id === id && x.rp_id === rp.rpId);
    if (!p) throw new PasskeyUnlockError("That passkey can't be changed here: use it on its own device.", 404);
    const options = await generateAuthenticationOptions({
      rpID: rp.rpId, userVerification: "required",
      allowCredentials: [{ id: p.id, transports: p.transports as AuthenticatorTransport[] | undefined }],
      extensions: { prf: { evalByCredential: { [p.id]: { first: p.salt } } } } as any,
    });
    this.challenge(options.challenge, "pin");
    return options;
  }

  /**
   * Adds, changes or removes a passkey's llacer PIN (`newPin` "" removes it): checks the passkey's
   * answer, opens its key with the current PIN (wrong ones count, as when unlocking), and wraps it
   * again with the new one. The vaults' key files don't change.
   */
  async changePin(opts: { response: AuthenticationResponseJSON; prf: string; pin?: string; newPin: string } & Rp): Promise<UnlockPasskeyInfo> {
    if (opts.newPin && !PIN.test(opts.newPin)) throw new PasskeyUnlockError("The PIN is 4 to 12 digits.", 400);
    const s = this.read();
    const p = s.passkeys.find((x) => x.id === opts.response?.id && x.rp_id === opts.rpId);
    if (!p) throw new PasskeyUnlockError("That passkey doesn't unlock llacer (any more).");
    p.counter = await this.verify(opts.response, p, opts, "pin");
    const key = await this.openKey(s, p, opts.prf, opts.pin ?? "");
    p.wrapped = Buffer.from(await protectIdentity(key, secretOf(opts.prf, opts.newPin))).toString("base64");
    p.pin = !!opts.newPin;
    await this.write(s);
    return info(p);
  }

  // --- Keeping the vaults' keys --------------------------------------------------------------

  /**
   * Encrypts a vault's identity to every passkey (when they changed since): after setting one up,
   * for a new vault, and at each passphrase unlock (a vault locked when a passkey was set up).
   */
  async cover(vault: string, identity: string): Promise<void> {
    const s = this.read();
    const recipients = s.passkeys.map((p) => p.recipient).sort();
    if (!recipients.length) return;
    if (sameList(s.vaults[vault], recipients) && existsSync(this.keyFile(vault))) return;
    await mkdir(path.dirname(this.keyFile(vault)), { recursive: true });
    await atomicWrite(this.keyFile(vault), await encryptToAll(identity, recipients));
    // Read again: another process may have written meanwhile; only this vault's line changes.
    const now = this.read();
    now.vaults[vault] = recipients;
    await this.write(now);
  }

  /** A vault was unregistered: its key file goes. */
  async forgetVault(vault: string): Promise<void> {
    const s = this.read();
    if (!(vault in s.vaults)) return;
    delete s.vaults[vault];
    await this.write(s);
    await rm(this.keyFile(vault), { force: true });
  }

  /**
   * Removes a passkey's unlock (by ID, or by name). The vaults' key files are encrypted again
   * without it at their next unlock; with no passkeys left they go now.
   */
  async remove(match: string, rpId?: string): Promise<UnlockPasskeyInfo[]> {
    const s = this.read();
    const gone = s.passkeys.filter((p) => (p.id === match || (match.length >= 6 && p.id.startsWith(match)) || p.name.toLowerCase() === match.toLowerCase()) && (!rpId || p.rp_id === rpId));
    if (!gone.length) return [];
    s.passkeys = s.passkeys.filter((p) => !gone.includes(p));
    if (!s.passkeys.length) {
      s.vaults = {};
      await rm(path.join(this.dir, "passkey-unlock"), { recursive: true, force: true });
    }
    await this.write(s);
    return gone.map(info);
  }

  /** The vaults with a key file (tests, diagnostics). */
  async coveredVaults(): Promise<string[]> {
    try {
      return (await readdir(path.join(this.dir, "passkey-unlock"))).filter((n) => n.endsWith(".age")).map((n) => n.slice(0, -4)).sort();
    } catch {
      return [];
    }
  }

  // --- WebAuthn ---------------------------------------------------------------------------------

  /** Checks an assertion (user verified, this challenge); returns the new signature counter. */
  private async verify(response: AuthenticationResponseJSON, cred: Candidate["cred"], rp: Rp, kind: Kind): Promise<number> {
    let result;
    let stale = false;
    try {
      // The PRF secret travels beside the response, never inside it.
      const clean = { ...response, clientExtensionResults: {} };
      result = await verifyAuthenticationResponse({
        response: clean, expectedChallenge: (c) => !(stale = !this.takeChallenge(c, kind)),
        expectedOrigin: rp.origin, expectedRPID: rp.rpId,
        credential: { id: cred.id, publicKey: Buffer.from(cred.public_key, "base64url"), counter: cred.counter, transports: cred.transports as AuthenticatorTransport[] | undefined },
        requireUserVerification: true,
      });
    } catch (err) {
      throw new PasskeyUnlockError(stale ? STALE.replace("Start again", "Try again") : `The passkey wasn't accepted: ${(err as Error).message}`, stale ? 400 : 403);
    }
    if (!result.verified || !result.authenticationInfo.userVerified) throw new PasskeyUnlockError("The passkey wasn't accepted.");
    return result.authenticationInfo.newCounter;
  }

  private prune(): void {
    const t = this.now();
    for (const [k, v] of this.challenges) if (v.expires < t) this.challenges.delete(k);
    for (const [k, v] of this.candidates) if (v.expires < t) this.candidates.delete(k);
    while (this.challenges.size >= 100) this.challenges.delete(this.challenges.keys().next().value!);
    while (this.candidates.size >= 20) this.candidates.delete(this.candidates.keys().next().value!);
  }

  private challenge(c: string, kind: Kind): void {
    this.prune();
    this.challenges.set(c, { kind, expires: this.now() + CHALLENGE_MS });
  }

  /** A challenge is good once, for its own kind, before it expires. */
  private takeChallenge(c: string, kind: Kind): boolean {
    const found = this.challenges.get(c);
    this.challenges.delete(c);
    return !!found && found.kind === kind && found.expires >= this.now();
  }
}

/** A PRF result: 32 bytes, base64url. */
function validPrf(prf: unknown): prf is string {
  return typeof prf === "string" && /^[A-Za-z0-9_-]{43}$/.test(prf);
}

function sameList(a: string[] | undefined, b: string[]): boolean {
  return !!a && a.length === b.length && [...a].sort().every((x, i) => x === b[i]);
}

/** Checks an identity belongs to a vault (its recipient) before using it. */
export async function belongsTo(identity: string, recipient: string | undefined): Promise<boolean> {
  try {
    return !!recipient && (await recipientOf(identity)) === recipient;
  } catch {
    return false;
  }
}
