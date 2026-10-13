// Every unlock and lock of the private tier, with where it came from: printed, and appended to
// <app folder>/unlock.log (one JSON object per line). It never holds a passphrase or vault content.
import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { appDataDir } from "../core/app-config.ts";
import { localIso } from "../core/time.ts";
import type { Log } from "./log.ts";

export interface AuditEvent {
  event: "unlock" | "lock" | "auto-lock" | "unlock-refused" | "signin" | "enroll" | "signout" | "unlock-passkey-added" | "unlock-passkey-removed" | "unlock-passkey-pin";
  /** "local" (this PC), "remote" (signed in with a passkey), "unlock page" (the PC's passphrase page) or "link" (another computer's llacer). */
  origin: "local" | "remote" | "unlock page" | "timer" | "link";
  /** The remote address. */
  ip?: string;
  /** The passkey a remote session signed in with. */
  passkey?: string;
  minutes?: number;
  reason?: string;
  /** How it was unlocked, when not with the passphrase: "passkey" (passkey + PIN, src/core/passkey-unlock.ts). */
  method?: "passkey";
  /** The passkey that unlocked (or was set up to). */
  unlock_passkey?: string;
}

export class AuditLog {
  private file: string;
  private log: Log;
  private writing: Promise<void> = Promise.resolve();

  constructor(opts: { file?: string; log?: Log } = {}) {
    this.file = opts.file ?? path.join(appDataDir(), "unlock.log");
    this.log = opts.log ?? ((line) => console.log(line));
  }

  record(e: AuditEvent): void {
    const entry = { at: localIso(), ...e };
    const who = [e.origin, e.passkey && `passkey "${e.passkey}"`, e.ip].filter(Boolean).join(", ");
    this.log(`[llacer] ${e.event}${e.minutes ? ` for ${e.minutes} min` : ""} (${who})${e.reason ? `: ${e.reason}` : ""}`,
      { ...e, ...(e.event === "unlock-refused" ? { level: "warn" as const } : {}) });
    this.writing = this.writing
      .then(() => mkdir(path.dirname(this.file), { recursive: true }))
      .then(() => appendFile(this.file, JSON.stringify(entry) + "\n", { mode: 0o600 }))
      .catch(() => {});
  }

  async settle(): Promise<void> {
    await this.writing;
  }
}
