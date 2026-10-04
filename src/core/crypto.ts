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

  unlock(identity: string, ttlMinutes: number): void {
    this.identity = identity;
    this.expiresAt = Date.now() + ttlMinutes * 60_000;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.lock(), ttlMinutes * 60_000);
    this.timer.unref();
  }

  lock(): void {
    const wasUnlocked = this.identity !== null;
    this.identity = null;
    this.expiresAt = 0;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (wasUnlocked) this.onLock?.();
  }

  get unlocked(): boolean {
    if (this.identity && Date.now() >= this.expiresAt) this.lock();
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
