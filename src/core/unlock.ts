import { createServer, type Server } from "node:http";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { openIdentity } from "./crypto.ts";
import { LinkError } from "./link.ts";
import * as keyring from "./keyring.ts";
import { belongsTo, PasskeyUnlock, PasskeyUnlockError, type Rp } from "./passkey-unlock.ts";
import type { LocalVault } from "./vault.ts";

/** A vault the prompt can unlock: a folder on this computer (its vault), or one on another computer (through its server). */
export type UnlockTarget =
  | { id: string; name?: string; kind: "folder"; vault: LocalVault }
  | {
    id: string; name?: string; kind: "remote";
    /** Has a private tier and it's locked (as its server last said). */
    locked: () => boolean;
    /** Unlocks it on its server (the passphrase goes over the encrypted link); returns the minutes it lasts. Throws when wrong or unreachable. */
    unlock: (passphrase: string, ttlMinutes: number) => Promise<number>;
  };

export interface UnlockOutcome {
  /** Vaults this passphrase (or a remembered one) opened. */
  unlocked: string[];
  /** Vaults with a private tier that are still locked (another passphrase). */
  still_locked: string[];
  /** Vaults on other computers that couldn't be reached. */
  unreachable?: string[];
  /** Vaults whose remembered passphrase didn't work any more (ask for it again, and remember the new one). */
  forgotten?: string[];
}

export interface UnlockPromptOptions {
  /** Shows the prompt page (default: the system browser; tests capture the URL instead). */
  open?: (url: string) => void;
  /** The default vault, whose key keeps the other vaults' remembered passphrases (keyring.ts). */
  defaultId?: () => string | undefined;
  /** Where the keyring lives (default: the app folder). */
  keyringDir?: string;
  /** The passkeys that unlock with a PIN (default: kept in the keyring's folder). */
  passkeys?: PasskeyUnlock;
}

/**
 * Out-of-band unlock: a one-time page on 127.0.0.1 where the user types the passphrase.
 * The passphrase goes from the browser straight to this process and never passes
 * through the chat or the model.
 *
 * With several vaults, each keeps its own key and passphrase. A passphrase is tried against
 * every locked vault (each identity file once; a vault on another computer through its server),
 * so vaults sharing a passphrase unlock together. Once the default vault is open, the other
 * vaults' remembered passphrases (keyring.ts, encrypted to its key) are tried too. The vaults
 * still locked after that are reported as `still_locked`, and the page asks again for them.
 */
export class UnlockPrompt {
  private server: Server | null = null;
  private url: string | null = null;
  private waiters: ((ok: boolean) => void)[] = [];
  private closeTimer: NodeJS.Timeout | null = null;
  /** Private entries loaded by the last unlock. */
  private loaded = 0;
  /** The vaults the last unlock opened, and those still locked after it. */
  private last: UnlockOutcome = { unlocked: [], still_locked: [] };
  /** Wrong passphrases in a row in the web app's dialog, and the lockout they caused. */
  private failures = 0;
  private lockedOutUntil = 0;
  private targets: () => UnlockTarget[];
  private open: (url: string) => void;
  private defaultId: () => string | undefined;
  private keyringDir?: string;
  /** Passkey + PIN unlock (passkey-unlock.ts): the page offers it, and passphrase unlocks keep it current. */
  readonly passkeys: PasskeyUnlock;
  /** Told about each unlock: from the PC's passphrase page, or the web app's dialog (`submit`, `submitPasskey`). */
  onUnlock: ((via: "page" | "dialog", ttlMinutes: number, vaults: string[], passkey?: string) => void) | null = null;
  /**
   * `target`: one vault, or the vaults to unlock (read on every call, so it follows the enabled set).
   */
  constructor(target: LocalVault | (() => UnlockTarget[]), opts: UnlockPromptOptions = {}) {
    this.targets = typeof target === "function" ? target : () => [{ id: "", kind: "folder", vault: target }];
    this.open = opts.open ?? openBrowser;
    this.defaultId = opts.defaultId ?? (() => undefined);
    this.keyringDir = opts.keyringDir;
    this.passkeys = opts.passkeys ?? new PasskeyUnlock({ dir: opts.keyringDir });
  }

  get pending(): boolean {
    return this.server !== null;
  }

  private static isLocked(t: UnlockTarget): boolean {
    return t.kind === "folder"
      ? !!(t.vault.config.recipient || existsSync(t.vault.identityPath)) && !t.vault.session.unlocked
      : t.locked();
  }

  /** Vaults with a private tier that are locked. */
  private locked(only?: string): UnlockTarget[] {
    return this.targets().filter((t) => UnlockPrompt.isLocked(t) && (!only || t.id === only));
  }

  private get allUnlocked(): boolean {
    return !this.locked().length;
  }

  private names(ids: string[]): string {
    const all = this.targets();
    return ids.map((id) => all.find((t) => t.id === id)?.name ?? id).join(", ");
  }

  /** The default vault, when it's a folder on this computer with a private tier: its key keeps the remembered passphrases. */
  private keyholder(): (UnlockTarget & { kind: "folder" }) | undefined {
    const id = this.defaultId();
    const t = this.targets().find((x) => x.id === id);
    return t?.kind === "folder" && t.vault.config.recipient ? t : undefined;
  }

  /** Passphrases can be remembered (the default vault is here and has a private tier). */
  get canRemember(): boolean {
    return !!this.keyholder();
  }

  /** Remembers a vault's passphrase, encrypted to the default vault's key. False when that isn't possible. */
  async remember(vault: string, passphrase: string): Promise<boolean> {
    const k = this.keyholder();
    if (!k || !vault || vault === k.id) return false;
    await keyring.remember(vault, passphrase, k.vault.config.recipient!, this.keyringDir);
    return true;
  }

  /** Opens (or reuses) the prompt and waits up to `waitMs` for a successful unlock. */
  async request(waitMs = 45_000): Promise<{ status: "unlocked" | "pending"; url?: string; private_entries?: number } & Partial<UnlockOutcome>> {
    if (this.allUnlocked) return { status: "unlocked" };
    if (!this.server) await this.start();
    const ok = await new Promise<boolean>((resolve) => {
      const t = setTimeout(() => resolve(false), waitMs);
      this.waiters.push((v) => { clearTimeout(t); resolve(v); });
    });
    if (ok) return { status: "unlocked", private_entries: this.loaded, ...this.outcome() };
    return { status: "pending", url: this.url ?? undefined };
  }

  /** request() and wait() calls still waiting for an unlock. */
  get waiting(): number {
    return this.waiters.length;
  }

  /**
   * Waits up to `waitMs` for an unlock by any route (the web app's dialog, or a page someone
   * else opened), without opening the page. For conversations in the web app, which shows its
   * own dialog.
   */
  async wait(waitMs = 45_000): Promise<{ status: "unlocked" | "pending"; private_entries?: number } & Partial<UnlockOutcome>> {
    if (this.allUnlocked) return { status: "unlocked" };
    const ok = await new Promise<boolean>((resolve) => {
      const t = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== done);
        resolve(false);
      }, waitMs);
      const done = (v: boolean) => { clearTimeout(t); resolve(v); };
      this.waiters.push(done);
    });
    return ok ? { status: "unlocked", private_entries: this.loaded, ...this.outcome() } : { status: "pending" };
  }

  /** The last unlock's vaults, when there are several to tell apart. */
  private outcome(): Partial<UnlockOutcome> {
    return this.targets().length > 1 ? this.last : {};
  }

  /**
   * The web app's unlock dialog. The passphrase comes over the local connection straight to
   * this process, like the page's form. Five wrong tries in a row lock it out for a minute.
   * `vault` tries only that vault (asking again for one the first passphrase didn't open);
   * with `remember`, its passphrase is then kept for next time (keyring.ts).
   */
  async submit(passphrase: string, opts: { ttlMinutes?: number; vault?: string; remember?: boolean } = {}): Promise<
    ({ ok: true; private_entries: number; ttl_minutes: number; remembered?: boolean } & Partial<UnlockOutcome>) | { ok: false; error: string }
  > {
    if (Date.now() < this.lockedOutUntil) return { ok: false, error: "Too many wrong passphrases. Try again in a minute." };
    const res = await this.unlockWith(passphrase, opts.ttlMinutes, opts.vault);
    if (!res.unlocked.length) {
      if (++this.failures >= 5) {
        this.failures = 0;
        this.lockedOutUntil = Date.now() + 60_000;
        return { ok: false, error: "Too many wrong passphrases. Try again in a minute." };
      }
      const t = opts.vault ? this.targets().find((x) => x.id === opts.vault) : undefined;
      if (res.unreachable?.length) return { ok: false, error: `${this.names(res.unreachable)} can't be reached right now (on another computer).` };
      return { ok: false, error: t ? `That isn't the passphrase of ${t.name ?? t.id}.` : this.targets().length > 1 ? "That passphrase doesn't open any locked vault." : "That isn't the vault passphrase." };
    }
    this.failures = 0;
    let remembered: boolean | undefined;
    if (opts.remember && opts.vault && res.unlocked.includes(opts.vault)) remembered = await this.remember(opts.vault, passphrase);
    this.onUnlock?.("dialog", res.ttl, res.unlocked);
    this.finish(true);
    return { ok: true, private_entries: this.loaded, ttl_minutes: res.ttl, ...(remembered !== undefined ? { remembered } : {}), ...this.outcome() };
  }

  /**
   * Passkey + PIN: the passkey's answer and PRF secret, checked and opened by passkey-unlock.ts,
   * give the vaults' identities; the others then open with their remembered passphrases. A wrong
   * PIN is counted there (five delete this passkey's unlock), not here.
   */
  async submitPasskey(opts: { response: any; prf: string; pin?: string; ttlMinutes?: number; via?: "page" | "dialog" } & Rp): Promise<
    ({ ok: true; private_entries: number; ttl_minutes: number; passkey: string } & Partial<UnlockOutcome>) | { ok: false; error: string; removed?: boolean }
  > {
    let opened: Awaited<ReturnType<PasskeyUnlock["unlock"]>>;
    try {
      opened = await this.passkeys.unlock(opts);
    } catch (err) {
      return { ok: false, error: (err as Error).message, ...(err instanceof PasskeyUnlockError && err.removed ? { removed: true } : {}) };
    }
    const res = await this.unlockWith(opened.identities, opts.ttlMinutes);
    if (!res.unlocked.length) return { ok: false, error: this.allUnlocked ? "Already unlocked." : "This passkey doesn't open any locked vault yet. Unlock with the passphrase once: it's added then." };
    this.onUnlock?.(opts.via ?? "dialog", res.ttl, res.unlocked, opened.passkey);
    // The page stays open for vaults with another passphrase, as after a passphrase.
    if (opts.via === "page" && res.still_locked.length) for (const w of this.waiters.splice(0)) w(true);
    else this.finish(true);
    return { ok: true, private_entries: this.loaded, ttl_minutes: res.ttl, passkey: opened.passkey, ...this.outcome() };
  }

  /**
   * Setting up a passkey: the identities its passphrase gives (identitiesFor). Wrong passphrases
   * count with the dialog's: five in a row lock it out for a minute.
   */
  async passphraseIdentities(passphrase: string): Promise<Map<string, string>> {
    if (Date.now() < this.lockedOutUntil) throw new PasskeyUnlockError("Too many wrong passphrases. Try again in a minute.", 429);
    const ids = await this.identitiesFor(passphrase);
    if (!ids.size) {
      if (++this.failures >= 5) {
        this.failures = 0;
        this.lockedOutUntil = Date.now() + 60_000;
      }
      throw new PasskeyUnlockError("That isn't your vault passphrase: use the one you unlock with today.", 403);
    }
    this.failures = 0;
    return ids;
  }

  /**
   * The identities of the vaults this passphrase opens (folders here), and of those already
   * unlocked: what a new passkey is set up with. Opens nothing.
   */
  async identitiesFor(passphrase: string): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    let typed = false; // the passphrase itself opened one: being unlocked isn't enough to add a passkey
    for (const t of this.targets()) {
      if (t.kind !== "folder") continue;
      const identity = await readFile(t.vault.identityPath).then((f) => openIdentity(new Uint8Array(f), passphrase), () => null).catch(() => null);
      if (identity) { out.set(keyId(t), identity); typed = true; }
      else if (t.vault.session.unlocked) out.set(keyId(t), t.vault.session.key());
    }
    return typed ? out : new Map();
  }

  private ttlOf(v: LocalVault): number {
    return v.config.unlock_ttl_minutes ?? 15;
  }

  /**
   * Tries the passphrase on every locked vault (or just `only`): each identity file is opened
   * once; a vault on another computer is asked to unlock. Then, with the default vault open, the
   * remembered passphrases of the vaults still locked. `secret` may instead be the vaults'
   * identities (a passkey unlock): each is checked against its vault's key before it's used.
   */
  private async unlockWith(secret: string | Map<string, string>, cap = Infinity, only?: string): Promise<UnlockOutcome & { ttl: number }> {
    const tried = new Map<string, Awaited<ReturnType<typeof openIdentity>> | null>(); // identity file → its key, or null
    const unlocked: string[] = [];
    const unreachable: string[] = [];
    const forgotten: string[] = [];
    let loaded = 0;
    let ttl = Infinity;
    const tryOne = async (t: UnlockTarget, pass: string | Map<string, string>): Promise<boolean> => {
      if (typeof pass !== "string") {
        // A passkey unlock: the identities it opened (folder vaults only).
        const identity = t.kind === "folder" ? pass.get(keyId(t)) : undefined;
        if (t.kind !== "folder" || !identity || !(await belongsTo(identity, t.vault.config.recipient))) return false;
        return open(t, identity);
      }
      if (t.kind === "remote") {
        try {
          const minutes = await t.unlock(pass, Number.isFinite(cap) ? cap : 0);
          ttl = Math.min(ttl, minutes);
          return true;
        } catch (err) {
          if (err instanceof LinkError && err.offline) unreachable.push(t.id);
          return false;
        }
      }
      let file: Uint8Array;
      try {
        file = new Uint8Array(await readFile(t.vault.identityPath));
      } catch {
        return false; // no identity file: nothing to unlock with
      }
      const key = `${Buffer.from(file).toString("base64")}|${pass}`;
      if (!tried.has(key)) tried.set(key, await openIdentity(file, pass).catch(() => null));
      const identity = tried.get(key);
      if (!identity) return false;
      // Keeps the passkeys able to open it (one set up while this vault was locked).
      await this.passkeys.cover(keyId(t), identity).catch(() => {});
      return open(t, identity);
    };
    const open = async (t: UnlockTarget & { kind: "folder" }, identity: string): Promise<boolean> => {
      const minutes = Math.min(cap, this.ttlOf(t.vault));
      t.vault.session.unlock(identity, minutes);
      // Load private data now, even if nobody is still waiting on request() (it timed out,
      // or the unlock came from the web UI), so every reader of this vault sees it.
      loaded += await t.vault.loadPrivate();
      ttl = Math.min(ttl, minutes);
      return true;
    };
    for (const t of this.locked(only)) if (await tryOne(t, secret)) unlocked.push(t.id);
    // The default vault open (now, or earlier): the others' remembered passphrases.
    const k = this.keyholder();
    if (k && k.vault.session.unlocked) {
      const rest = this.locked().filter((t) => !unreachable.includes(t.id));
      if (rest.length) {
        const { passphrases, unreadable } = await keyring.recall(rest.map((t) => t.id), k.vault.session.key(), this.keyringDir);
        forgotten.push(...unreadable);
        for (const t of rest) {
          const pass = passphrases.get(t.id);
          if (pass === undefined) continue;
          if (await tryOne(t, pass)) unlocked.push(t.id);
          else if (!unreachable.includes(t.id)) forgotten.push(t.id);
        }
      }
    }
    const still_locked = this.locked().map((t) => t.id);
    if (unlocked.length) {
      this.loaded = loaded;
      this.last = { unlocked, still_locked, ...(unreachable.length ? { unreachable } : {}), ...(forgotten.length ? { forgotten } : {}) };
    }
    const first = this.targets().find((t) => t.kind === "folder");
    return {
      unlocked, still_locked, ...(unreachable.length ? { unreachable } : {}), ...(forgotten.length ? { forgotten } : {}),
      ttl: Number.isFinite(ttl) ? ttl : Math.min(cap, first?.kind === "folder" ? this.ttlOf(first.vault) : 15),
    };
  }

  private async start(): Promise<void> {
    const token = randomBytes(16).toString("hex");
    let failures = 0;
    // With a passkey set up on this PC the page opens at localhost: passkeys need a host name.
    // The PIN field shows when one of them has a llacer PIN.
    const here = this.passkeys.list("localhost");
    const withPasskey = here.length ? { pin: here.some((p) => p.pin) } : false;
    let port = 0;
    const html = (res: import("node:http").ServerResponse, status: number, body: string) =>
      res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }).end(body);
    this.server = createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const json = (status: number, data: unknown) => res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(data));
      // Passkey + PIN (passkey-unlock.ts), for a passkey set up on this PC: only at localhost.
      if (req.method === "POST" && (url.pathname === `/${token}/passkey-options` || url.pathname === `/${token}/passkey`)) {
        const rp = { origin: `http://localhost:${port}`, rpId: "localhost" };
        if ((req.headers.host ?? "") !== `localhost:${port}`) return json(400, { error: "Open this page at localhost to use a passkey." });
        try {
          if (url.pathname.endsWith("/passkey-options")) return json(200, await this.passkeys.unlockOptions(rp));
          let body = "";
          for await (const chunk of req) body += chunk;
          const b = JSON.parse(body || "{}");
          const r = await this.submitPasskey({ ...rp, response: b.response, prf: b.prf, pin: String(b.pin ?? ""), via: "page" });
          if (!r.ok) return json(403, { error: r.error });
          const still = this.locked();
          return json(200, { message: `${this.targets().length > 1 ? `${this.names(r.unlocked ?? [])} unlocked` : "Unlocked"} for ${r.ttl_minutes} minutes.${still.length ? ` ${this.names(still.map((t) => t.id))} still locked: use the passphrase for ${still.length === 1 ? "it" : "them"}.` : " You can close this tab and return to Claude."}`, done: !still.length });
        } catch (err) {
          return json(400, { error: (err as Error).message });
        }
      }
      if (url.pathname !== `/${token}`) {
        res.writeHead(404).end();
        return;
      }
      if (req.method === "GET") {
        html(res, 200, page(this.askingFor(), undefined, false, withPasskey));
        return;
      }
      if (req.method === "POST") {
        let body = "";
        for await (const chunk of req) body += chunk;
        const passphrase = new URLSearchParams(body).get("passphrase") ?? "";
        const r = await this.unlockWith(passphrase);
        if (r.unlocked.length) {
          const what = this.targets().length > 1 ? `${this.names(r.unlocked)} unlocked` : "Unlocked";
          this.onUnlock?.("page", r.ttl, r.unlocked);
          if (r.still_locked.length) {
            // Vaults with another passphrase: keep the page open for them.
            const one = r.still_locked.length === 1;
            const why = r.unreachable?.length ? ` ${this.names(r.unreachable)} can't be reached right now.` : "";
            html(res, 200, page(this.askingFor(), `${what} for ${r.ttl} minutes. ${this.names(r.still_locked)} ${one ? "uses" : "use"} a different passphrase: enter it to unlock ${one ? "it" : "them"} too.${why}`, false, withPasskey));
            for (const w of this.waiters.splice(0)) w(true);
          } else {
            html(res, 200, page(undefined, `${what} for ${r.ttl} minutes. You can close this tab and return to Claude.`, true));
            this.finish(true);
          }
        } else {
          failures++;
          html(res, 401, page(this.askingFor(), failures >= 5 ? "Too many attempts. Prompt closed." : "Wrong passphrase. Try again.", failures >= 5, withPasskey));
          if (failures >= 5) this.finish(false);
        }
        return;
      }
      res.writeHead(405).end();
    });
    await new Promise<void>((resolve) => this.server!.listen(0, "127.0.0.1", resolve));
    port = (this.server.address() as any).port;
    this.url = `http://${withPasskey ? "localhost" : "127.0.0.1"}:${port}/${token}`;
    this.open(this.url);
    this.closeTimer = setTimeout(() => this.finish(false), 5 * 60_000); // prompt expires
    this.closeTimer.unref();
  }

  /** "Work, Demo": the locked vaults the page is asking for (only when there are several vaults). */
  private askingFor(): string | undefined {
    return this.targets().length > 1 ? this.names(this.locked().map((t) => t.id)) : undefined;
  }

  private finish(ok: boolean): void {
    for (const w of this.waiters.splice(0)) w(ok);
    if (this.closeTimer) clearTimeout(this.closeTimer);
    const s = this.server;
    this.server = null;
    this.url = null;
    setTimeout(() => s?.close(), 1000).unref();
  }
}

/** A vault's name in passkey-unlock.ts: its id, or "vault" for a lone vault with no id. */
const keyId = (t: UnlockTarget) => t.id || "vault";

function openBrowser(url: string): void {
  const cmd = process.platform === "win32" ? "cmd" : process.platform === "darwin" ? "open" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", '""', url] : [url];
  // No browser (a server or container without xdg-open): the page's address is in the tool's answer.
  spawn(cmd, args, { detached: true, stdio: "ignore", windowsHide: true, windowsVerbatimArguments: true }).on("error", () => {}).unref();
}

function page(vaults?: string, message?: string, done = false, passkey: false | { pin: boolean } = false): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Unlock llacer</title>
<style>
:root{color-scheme:light dark;--bg:#f6f5f2;--fg:#1d1d1b;--card:#fff;--accent:#3b5bdb;--muted:#6b6b66}
@media (prefers-color-scheme:dark){:root{--bg:#161615;--fg:#ecebe6;--card:#222220;--accent:#7c96ff;--muted:#a3a29b}}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--fg);font:16px/1.5 system-ui,sans-serif}
main{background:var(--card);padding:28px;border-radius:14px;width:min(360px,calc(100vw - 32px));box-shadow:0 4px 24px #0002}
h1{font-size:20px;margin:0 0 4px}p{color:var(--muted);margin:0 0 16px;font-size:14px}
input{width:100%;box-sizing:border-box;padding:10px 12px;border-radius:8px;border:1px solid #8884;background:transparent;color:inherit;font-size:16px}
button{margin-top:12px;width:100%;padding:10px;border:0;border-radius:8px;background:var(--accent);color:#fff;font-size:16px;cursor:pointer}
.msg{margin:12px 0 0;color:var(--fg)}
.or{margin:18px 0 10px;text-align:center}.alt{background:transparent;color:var(--accent);border:1px solid #8886}
</style></head><body><main>
<h1>Unlock private entries</h1>
<p>An AI agent asked to read your private llacer entries${vaults ? ` (${escapeHtml(vaults)})` : ""}. Your passphrase stays on this computer${vaults ? ", except that a vault on another computer is unlocked there over the encrypted link" : ""}.</p>
${done || !passkey ? "" : `<form id="pk">${passkey.pin ? `<input type="password" id="pin" inputmode="numeric" pattern="[0-9]{4,12}" autocomplete="off" placeholder="llacer PIN (if this passkey has one)" autofocus>` : ""}<button type="submit"${passkey.pin ? "" : " autofocus"}>Unlock with passkey</button></form>
<p class="msg" id="pkmsg" role="alert"></p><p class="or">or your passphrase</p>`}
${done ? "" : `<form method="post"><input type="password" name="passphrase" ${passkey ? "" : "autofocus "}autocomplete="current-password" placeholder="Passphrase" required><button type="submit"${passkey ? ' class="alt"' : ""}>Unlock</button></form>`}
${message ? `<p class="msg">${escapeHtml(message)}</p>` : ""}
${done || !passkey ? "" : `<script>${PASSKEY_SCRIPT}</script>`}
</main></body></html>`;
}

/** The page's passkey + PIN form: a WebAuthn assertion with the PRF extension, sent with the PIN. */
const PASSKEY_SCRIPT = String.raw`
const b2u = (s) => { s = s.replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "="; return Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); };
const u2b = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const base = location.pathname;
document.getElementById("pk").addEventListener("submit", async (e) => {
  e.preventDefault();
  const msg = document.getElementById("pkmsg"), pin = document.getElementById("pin");
  msg.textContent = "";
  try {
    const o = await (await fetch(base + "/passkey-options", { method: "POST" })).json();
    if (o.error) throw new Error(o.error);
    const evalBy = Object.fromEntries(Object.entries(o.extensions.prf.evalByCredential).map(([k, v]) => [k, { first: b2u(v.first) }]));
    const cred = await navigator.credentials.get({ publicKey: {
      challenge: b2u(o.challenge), rpId: o.rpId, timeout: o.timeout, userVerification: o.userVerification,
      allowCredentials: o.allowCredentials.map((c) => ({ type: "public-key", id: b2u(c.id), transports: c.transports })),
      extensions: { prf: { evalByCredential: evalBy } },
    } });
    const prf = cred.getClientExtensionResults().prf?.results?.first;
    if (!prf) throw new Error("This passkey can't unlock llacer (no PRF support). Use the passphrase.");
    const r = cred.response;
    const response = { id: cred.id, rawId: u2b(cred.rawId), type: cred.type, clientExtensionResults: {}, response: {
      authenticatorData: u2b(r.authenticatorData), clientDataJSON: u2b(r.clientDataJSON), signature: u2b(r.signature),
      userHandle: r.userHandle ? u2b(r.userHandle) : undefined } };
    const res = await (await fetch(base + "/passkey", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ response, prf: u2b(prf), pin: pin ? pin.value : "" }) })).json();
    if (res.error) throw new Error(res.error);
    msg.textContent = res.message;
    if (res.done) document.querySelectorAll("form, .or").forEach((f) => f.remove());
  } catch (err) {
    msg.textContent = err.name === "NotAllowedError" ? "The passkey check was cancelled." : err.message;
    pin?.select();
  }
});`;

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
