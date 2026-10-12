import { Decrypter, Encrypter, generateX25519Identity, identityToRecipient } from "age-encryption";

/** A fresh X25519 keypair: identity (secret) + recipient (public). */
export async function generateKeypair(): Promise<{ identity: string; recipient: string }> {
  const identity = await generateX25519Identity();
  return { identity, recipient: await identityToRecipient(identity) };
}

/** Encrypts the secret identity with a passphrase (age scrypt). */
export async function protectIdentity(identity: string, passphrase: string): Promise<Uint8Array> {
  const e = new Encrypter();
  e.setPassphrase(passphrase);
  return e.encrypt(identity);
}

/** Decrypts the identity file; throws on a wrong passphrase. */
export async function openIdentity(file: Uint8Array, passphrase: string): Promise<string> {
  const d = new Decrypter();
  d.addPassphrase(passphrase);
  try {
    return (await d.decrypt(file, "text")).trim();
  } catch {
    throw new Error("Wrong passphrase.");
  }
}

export async function encryptText(text: string, recipient: string): Promise<Uint8Array> {
  const e = new Encrypter();
  e.addRecipient(recipient);
  return e.encrypt(text);
}

/** Encrypts to several recipients: any one of their identities opens it. */
export async function encryptToAll(text: string, recipients: string[]): Promise<Uint8Array> {
  const e = new Encrypter();
  for (const r of recipients) e.addRecipient(r);
  return e.encrypt(text);
}

/** The public key (recipient) of an identity. */
export async function recipientOf(identity: string): Promise<string> {
  return identityToRecipient(identity);
}

const RECOVERY_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // Crockford base32: no I, L, O, U

/**
 * A generated recovery passphrase: 24 random base32 characters in groups of four
 * ("K7QM-2XDP-…", 120 bits). Typed rarely: it's for saving in a password manager or on paper.
 */
export function recoveryPhrase(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  const chars = [...bytes].map((b) => RECOVERY_ALPHABET[b & 31]);
  return Array.from({ length: 6 }, (_, i) => chars.slice(i * 4, i * 4 + 4).join("")).join("-");
}

export async function decryptText(data: Uint8Array, identity: string): Promise<string> {
  const d = new Decrypter();
  d.addIdentity(identity);
  return d.decrypt(data, "text");
}

/**
 * Holds the decrypted identity in memory for a limited time. JS strings cannot be
 * zeroed, so "wipe" means dropping every reference and letting GC reclaim it.
 */
export class UnlockSession {
  private identity: string | null = null;
  private expiresAt = 0;
  private timer: NodeJS.Timeout | null = null;
  onLock: (() => void) | null = null;
  /** Told about every lock that ends an unlock: "timeout" (the window ran out) or "manual". */
  readonly lockListeners = new Set<(reason: "timeout" | "manual") => void>();
  /** Told about every unlock. */
  readonly unlockListeners = new Set<() => void>();
  /**
   * Asked when the window runs out: true while the user is still busy (they did something in
   * the last minute, or a reply is on its way), and the window is extended instead of locking.
   * A manual lock always locks.
   */
  keepAlive: (() => boolean) | null = null;
  /** How long each extension lasts. */
  static readonly EXTEND_MS = 3 * 60_000;

  unlock(identity: string, ttlMinutes: number): void {
    this.identity = identity;
    this.schedule(ttlMinutes * 60_000);
    for (const l of this.unlockListeners) l();
  }

  private schedule(ms: number): void {
    this.expiresAt = Date.now() + ms;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.expire(), ms);
    this.timer.unref();
  }

  /** The window ran out: extend it while the user is busy, else lock. True when it locked. */
  private expire(): boolean {
    if (this.identity === null || Date.now() < this.expiresAt) return false;
    if (this.keepAlive?.()) {
      this.schedule(UnlockSession.EXTEND_MS);
      return false;
    }
    this.lock("timeout");
    return true;
  }

  lock(reason: "timeout" | "manual" = "manual"): void {
    const wasUnlocked = this.identity !== null;
    this.identity = null;
    this.expiresAt = 0;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (wasUnlocked) {
      this.onLock?.();
      for (const l of this.lockListeners) l(reason);
    }
  }

  get unlocked(): boolean {
    this.expire();
    return this.identity !== null;
  }

  /** Seconds left before auto-lock (0 when locked). */
  get remaining(): number {
    return this.unlocked ? Math.round((this.expiresAt - Date.now()) / 1000) : 0;
  }

  key(): string {
    if (!this.unlocked) throw new Error("Private entries are locked. Call request_unlock and enter the passphrase in the window that opens on the PC.");
    return this.identity!;
  }
}
