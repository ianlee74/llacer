import { createServer, type Server } from "node:http";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { openIdentity } from "./crypto.ts";
import type { Vault } from "./vault.ts";

/** A brain the prompt can unlock: its id and name (for messages) and its vault. */
export interface UnlockTarget {
  id: string;
  name?: string;
  vault: Vault;
  /**
   * Once the vault opened with the passphrase: what else to unlock with it (a remote brain's server,
   * so it can change private data too). A failure there doesn't undo the unlock here.
   */
  after?: (passphrase: string, ttlMinutes: number) => Promise<void>;
}

export interface UnlockOutcome {
  /** Brains this passphrase opened. */
  unlocked: string[];
  /** Brains with a private tier that are still locked (another passphrase). */
  still_locked: string[];
}

/**
 * Out-of-band unlock: a one-time page on 127.0.0.1 where the user types the passphrase.
 * The passphrase goes from the browser straight to this process and never passes
 * through the chat or the model.
 *
 * With several brains, each keeps its own key and passphrase. A passphrase is tried against
 * every locked brain (each identity file once), so brains sharing a passphrase unlock together;
 * the brains it didn't open are reported as `still_locked`, and the page asks again for them.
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
  /** Told about each unlock: from the PC's passphrase page, or the web app's dialog (`submit`). */
  onUnlock: ((via: "page" | "dialog", ttlMinutes: number, brains: string[]) => void) | null = null;
  /**
   * `target`: one vault, or the brains to unlock (read on every call, so it follows the enabled set).
   * `open` shows the prompt page (default: the system browser; tests capture the URL instead).
   */
  constructor(target: Vault | (() => UnlockTarget[]), opts: { open?: (url: string) => void } = {}) {
    this.targets = typeof target === "function" ? target : () => [{ id: "", vault: target }];
    this.open = opts.open ?? openBrowser;
  }

  get pending(): boolean {
    return this.server !== null;
  }

  /** Brains with a private tier that are locked. */
  private locked(only?: string): UnlockTarget[] {
    return this.targets().filter((t) => (t.vault.config.recipient || existsSync(t.vault.identityPath)) && !t.vault.session.unlocked && (!only || t.id === only));
  }

  private get allUnlocked(): boolean {
    return !this.locked().length;
  }

  private names(ids: string[]): string {
    const all = this.targets();
    return ids.map((id) => all.find((t) => t.id === id)?.name ?? id).join(", ");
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
   * `brain` tries only that brain (asking again for one the first passphrase didn't open).
   */
  async submit(passphrase: string, opts: { ttlMinutes?: number; brain?: string } = {}): Promise<
    ({ ok: true; private_entries: number; ttl_minutes: number } & Partial<UnlockOutcome>) | { ok: false; error: string }
  > {
    if (Date.now() < this.lockedOutUntil) return { ok: false, error: "Too many wrong passphrases. Try again in a minute." };
    const res = await this.unlockWith(passphrase, opts.ttlMinutes, opts.brain);
    if (!res.unlocked.length) {
      if (++this.failures >= 5) {
        this.failures = 0;
        this.lockedOutUntil = Date.now() + 60_000;
        return { ok: false, error: "Too many wrong passphrases. Try again in a minute." };
      }
      return { ok: false, error: this.targets().length > 1 ? "That passphrase doesn't open any locked brain." : "That isn't the vault passphrase." };
    }
    this.failures = 0;
    this.onUnlock?.("dialog", res.ttl, res.unlocked);
    this.finish(true);
    return { ok: true, private_entries: this.loaded, ttl_minutes: res.ttl, ...this.outcome() };
  }

  private ttlOf(v: Vault): number {
    return v.config.unlock_ttl_minutes ?? 15;
  }

  /** Tries the passphrase on every locked brain (or just `only`); each identity file is opened once. */
  private async unlockWith(passphrase: string, cap = Infinity, only?: string): Promise<UnlockOutcome & { ttl: number }> {
    const tried = new Map<string, Awaited<ReturnType<typeof openIdentity>> | null>(); // identity file → its key, or null
    const unlocked: string[] = [];
    let loaded = 0;
    let ttl = Infinity;
    for (const t of this.locked(only)) {
      let file: Uint8Array;
      try {
        file = new Uint8Array(await readFile(t.vault.identityPath));
      } catch {
        continue; // no identity file: nothing to unlock with
      }
      const key = Buffer.from(file).toString("base64");
      if (!tried.has(key)) tried.set(key, await openIdentity(file, passphrase).catch(() => null));
      const identity = tried.get(key);
      if (!identity) continue;
      const minutes = Math.min(cap, this.ttlOf(t.vault));
      t.vault.session.unlock(identity, minutes);
      // Load private data now, even if nobody is still waiting on request() (it timed out,
      // or the unlock came from the web UI), so every reader of this vault sees it.
      loaded += await t.vault.loadPrivate();
      unlocked.push(t.id);
      ttl = Math.min(ttl, minutes);
      await t.after?.(passphrase, minutes).catch((err) => console.error(`llacer: ${t.name ?? t.id}: unlocked here, but not on its server: ${err.message}`));
    }
    const still_locked = this.locked().map((t) => t.id);
    if (unlocked.length) {
      this.loaded = loaded;
      this.last = { unlocked, still_locked };
    }
    return { unlocked, still_locked, ttl: Number.isFinite(ttl) ? ttl : Math.min(cap, this.ttlOf(this.targets()[0].vault)) };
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
            html(res, 200, page(this.askingFor(), `${what} for ${r.ttl} minutes. ${this.names(r.still_locked)} ${one ? "uses" : "use"} a different passphrase: enter it to unlock ${one ? "it" : "them"} too.`));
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
<p>An AI agent asked to read your private llacer entries${brains ? ` (${escapeHtml(brains)})` : ""}. Your passphrase stays on this computer.</p>
${done ? "" : `<form method="post"><input type="password" name="passphrase" autofocus autocomplete="current-password" placeholder="Passphrase" required><button type="submit">Unlock</button></form>`}
${message ? `<p class="msg">${escapeHtml(message)}</p>` : ""}
</main></body></html>`;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
