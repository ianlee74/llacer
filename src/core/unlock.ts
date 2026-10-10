import { createServer, type Server } from "node:http";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { openIdentity } from "./crypto.ts";
import { LinkError } from "./link.ts";
import * as keyring from "./keyring.ts";
import type { Vault } from "./vault.ts";

/** A brain the prompt can unlock: a folder on this computer (its vault), or one on another computer (through its server). */
export type UnlockTarget =
  | { id: string; name?: string; kind: "folder"; vault: Vault }
  | {
    id: string; name?: string; kind: "remote";
    /** Has a private tier and it's locked (as its server last said). */
    locked: () => boolean;
    /** Unlocks it on its server (the passphrase goes over the encrypted link); returns the minutes it lasts. Throws when wrong or unreachable. */
    unlock: (passphrase: string, ttlMinutes: number) => Promise<number>;
  };

export interface UnlockOutcome {
  /** Brains this passphrase (or a remembered one) opened. */
  unlocked: string[];
  /** Brains with a private tier that are still locked (another passphrase). */
  still_locked: string[];
  /** Brains on other computers that couldn't be reached. */
  unreachable?: string[];
  /** Brains whose remembered passphrase didn't work any more (ask for it again, and remember the new one). */
  forgotten?: string[];
}

export interface UnlockPromptOptions {
  /** Shows the prompt page (default: the system browser; tests capture the URL instead). */
  open?: (url: string) => void;
  /** The default brain, whose key keeps the other brains' remembered passphrases (keyring.ts). */
  defaultId?: () => string | undefined;
  /** Where the keyring lives (default: the app folder). */
  keyringDir?: string;
}

/**
 * Out-of-band unlock: a one-time page on 127.0.0.1 where the user types the passphrase.
 * The passphrase goes from the browser straight to this process and never passes
 * through the chat or the model.
 *
 * With several brains, each keeps its own key and passphrase. A passphrase is tried against
 * every locked brain (each identity file once; a brain on another computer through its server),
 * so brains sharing a passphrase unlock together. Once the default brain is open, the other
 * brains' remembered passphrases (keyring.ts, encrypted to its key) are tried too. The brains
 * still locked after that are reported as `still_locked`, and the page asks again for them.
 */
export class UnlockPrompt {
  private server: Server | null = null;
  private url: string | null = null;
  private waiters: ((ok: boolean) => void)[] = [];
  private closeTimer: NodeJS.Timeout | null = null;
  /** Private entries loaded by the last unlock. */
  private loaded = 0;
  /** The brains the last unlock opened, and those still locked after it. */
  private last: UnlockOutcome = { unlocked: [], still_locked: [] };
  /** Wrong passphrases in a row in the web app's dialog, and the lockout they caused. */
  private failures = 0;
  private lockedOutUntil = 0;
  private targets: () => UnlockTarget[];
  private open: (url: string) => void;
  private defaultId: () => string | undefined;
  private keyringDir?: string;
  /** Told about each unlock: from the PC's passphrase page, or the web app's dialog (`submit`). */
  onUnlock: ((via: "page" | "dialog", ttlMinutes: number, brains: string[]) => void) | null = null;
  /**
   * `target`: one vault, or the brains to unlock (read on every call, so it follows the enabled set).
   */
  constructor(target: Vault | (() => UnlockTarget[]), opts: UnlockPromptOptions = {}) {
    this.targets = typeof target === "function" ? target : () => [{ id: "", kind: "folder", vault: target }];
    this.open = opts.open ?? openBrowser;
    this.defaultId = opts.defaultId ?? (() => undefined);
    this.keyringDir = opts.keyringDir;
  }

  get pending(): boolean {
    return this.server !== null;
  }

  private static isLocked(t: UnlockTarget): boolean {
    return t.kind === "folder"
      ? !!(t.vault.config.recipient || existsSync(t.vault.identityPath)) && !t.vault.session.unlocked
      : t.locked();
  }

  /** Brains with a private tier that are locked. */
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

  /** The default brain, when it's a folder on this computer with a private tier: its key keeps the remembered passphrases. */
  private keyholder(): (UnlockTarget & { kind: "folder" }) | undefined {
    const id = this.defaultId();
    const t = this.targets().find((x) => x.id === id);
    return t?.kind === "folder" && t.vault.config.recipient ? t : undefined;
  }

  /** Passphrases can be remembered (the default brain is here and has a private tier). */
  get canRemember(): boolean {
    return !!this.keyholder();
  }

  /** Remembers a brain's passphrase, encrypted to the default brain's key. False when that isn't possible. */
  async remember(brain: string, passphrase: string): Promise<boolean> {
    const k = this.keyholder();
    if (!k || !brain || brain === k.id) return false;
    await keyring.remember(brain, passphrase, k.vault.config.recipient!, this.keyringDir);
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

  /** The last unlock's brains, when there are several to tell apart. */
  private outcome(): Partial<UnlockOutcome> {
    return this.targets().length > 1 ? this.last : {};
  }

  /**
   * The web app's unlock dialog. The passphrase comes over the local connection straight to
   * this process, like the page's form. Five wrong tries in a row lock it out for a minute.
   * `brain` tries only that brain (asking again for one the first passphrase didn't open);
   * with `remember`, its passphrase is then kept for next time (keyring.ts).
   */
  async submit(passphrase: string, opts: { ttlMinutes?: number; brain?: string; remember?: boolean } = {}): Promise<
    ({ ok: true; private_entries: number; ttl_minutes: number; remembered?: boolean } & Partial<UnlockOutcome>) | { ok: false; error: string }
  > {
    if (Date.now() < this.lockedOutUntil) return { ok: false, error: "Too many wrong passphrases. Try again in a minute." };
    const res = await this.unlockWith(passphrase, opts.ttlMinutes, opts.brain);
    if (!res.unlocked.length) {
      if (++this.failures >= 5) {
        this.failures = 0;
        this.lockedOutUntil = Date.now() + 60_000;
        return { ok: false, error: "Too many wrong passphrases. Try again in a minute." };
      }
      const t = opts.brain ? this.targets().find((x) => x.id === opts.brain) : undefined;
      if (res.unreachable?.length) return { ok: false, error: `${this.names(res.unreachable)} can't be reached right now (on another computer).` };
      return { ok: false, error: t ? `That isn't the passphrase of ${t.name ?? t.id}.` : this.targets().length > 1 ? "That passphrase doesn't open any locked brain." : "That isn't the vault passphrase." };
    }
    this.failures = 0;
    let remembered: boolean | undefined;
    if (opts.remember && opts.brain && res.unlocked.includes(opts.brain)) remembered = await this.remember(opts.brain, passphrase);
    this.onUnlock?.("dialog", res.ttl, res.unlocked);
    this.finish(true);
    return { ok: true, private_entries: this.loaded, ttl_minutes: res.ttl, ...(remembered !== undefined ? { remembered } : {}), ...this.outcome() };
  }

  private ttlOf(v: Vault): number {
    return v.config.unlock_ttl_minutes ?? 15;
  }

  /**
   * Tries the passphrase on every locked brain (or just `only`): each identity file is opened
   * once; a brain on another computer is asked to unlock. Then, with the default brain open, the
   * remembered passphrases of the brains still locked.
   */
  private async unlockWith(passphrase: string, cap = Infinity, only?: string): Promise<UnlockOutcome & { ttl: number }> {
    const tried = new Map<string, Awaited<ReturnType<typeof openIdentity>> | null>(); // identity file → its key, or null
    const unlocked: string[] = [];
    const unreachable: string[] = [];
    const forgotten: string[] = [];
    let loaded = 0;
    let ttl = Infinity;
    const tryOne = async (t: UnlockTarget, pass: string): Promise<boolean> => {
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
      const minutes = Math.min(cap, this.ttlOf(t.vault));
      t.vault.session.unlock(identity, minutes);
      // Load private data now, even if nobody is still waiting on request() (it timed out,
      // or the unlock came from the web UI), so every reader of this vault sees it.
      loaded += await t.vault.loadPrivate();
      ttl = Math.min(ttl, minutes);
      return true;
    };
    for (const t of this.locked(only)) if (await tryOne(t, passphrase)) unlocked.push(t.id);
    // The default brain open (now, or earlier): the others' remembered passphrases.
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
    const html = (res: import("node:http").ServerResponse, status: number, body: string) =>
      res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }).end(body);
    this.server = createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname !== `/${token}`) {
        res.writeHead(404).end();
        return;
      }
      if (req.method === "GET") {
        html(res, 200, page(this.askingFor()));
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
            // Brains with another passphrase: keep the page open for them.
            const one = r.still_locked.length === 1;
            const why = r.unreachable?.length ? ` ${this.names(r.unreachable)} can't be reached right now.` : "";
            html(res, 200, page(this.askingFor(), `${what} for ${r.ttl} minutes. ${this.names(r.still_locked)} ${one ? "uses" : "use"} a different passphrase: enter it to unlock ${one ? "it" : "them"} too.${why}`));
            for (const w of this.waiters.splice(0)) w(true);
          } else {
            html(res, 200, page(undefined, `${what} for ${r.ttl} minutes. You can close this tab and return to Claude.`, true));
            this.finish(true);
          }
        } else {
          failures++;
          html(res, 401, page(this.askingFor(), failures >= 5 ? "Too many attempts. Prompt closed." : "Wrong passphrase. Try again.", failures >= 5));
          if (failures >= 5) this.finish(false);
        }
        return;
      }
      res.writeHead(405).end();
    });
    await new Promise<void>((resolve) => this.server!.listen(0, "127.0.0.1", resolve));
    const port = (this.server.address() as any).port;
    this.url = `http://127.0.0.1:${port}/${token}`;
    this.open(this.url);
    this.closeTimer = setTimeout(() => this.finish(false), 5 * 60_000); // prompt expires
    this.closeTimer.unref();
  }

  /** "Work, Demo": the locked brains the page is asking for (only when there are several brains). */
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

function openBrowser(url: string): void {
  const cmd = process.platform === "win32" ? "cmd" : process.platform === "darwin" ? "open" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", '""', url] : [url];
  // No browser (a server or container without xdg-open): the page's address is in the tool's answer.
  spawn(cmd, args, { detached: true, stdio: "ignore", windowsHide: true, windowsVerbatimArguments: true }).on("error", () => {}).unref();
}

function page(brains?: string, message?: string, done = false): string {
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
</style></head><body><main>
<h1>Unlock private entries</h1>
<p>An AI agent asked to read your private llacer entries${brains ? ` (${escapeHtml(brains)})` : ""}. Your passphrase stays on this computer${brains ? ", except that a brain on another computer is unlocked there over the encrypted link" : ""}.</p>
${done ? "" : `<form method="post"><input type="password" name="passphrase" autofocus autocomplete="current-password" placeholder="Passphrase" required><button type="submit">Unlock</button></form>`}
${message ? `<p class="msg">${escapeHtml(message)}</p>` : ""}
</main></body></html>`;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
