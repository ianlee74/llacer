import { createServer, type Server } from "node:http";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { openIdentity } from "./crypto.ts";
import type { Vault } from "./vault.ts";

/**
 * Out-of-band unlock: a one-time page on 127.0.0.1 where the user types the passphrase.
 * The passphrase goes from the browser straight to this process and never passes
 * through the chat or the model.
 */
export class UnlockPrompt {
  private server: Server | null = null;
  private url: string | null = null;
  private waiters: ((ok: boolean) => void)[] = [];
  private closeTimer: NodeJS.Timeout | null = null;
  /** Private entries loaded by the last unlock. */
  private loaded = 0;
  /** Wrong passphrases in a row in the web app's dialog, and the lockout they caused. */
  private failures = 0;
  private lockedOutUntil = 0;
  private vault: Vault;
  private open: (url: string) => void;
  /** Told about each unlock: from the PC's passphrase page, or the web app's dialog (`submit`). */
  onUnlock: ((via: "page" | "dialog", ttlMinutes: number) => void) | null = null;
  /** `open` shows the prompt page (default: the system browser; tests capture the URL instead). */
  constructor(vault: Vault, opts: { open?: (url: string) => void } = {}) {
    this.vault = vault;
    this.open = opts.open ?? openBrowser;
  }

  get pending(): boolean {
    return this.server !== null;
  }

  /** Opens (or reuses) the prompt and waits up to `waitMs` for a successful unlock. */
  async request(waitMs = 45_000): Promise<{ status: "unlocked" | "pending"; url?: string; private_entries?: number }> {
    if (this.vault.session.unlocked) return { status: "unlocked" };
    if (!this.server) await this.start();
    const ok = await new Promise<boolean>((resolve) => {
      const t = setTimeout(() => resolve(false), waitMs);
      this.waiters.push((v) => { clearTimeout(t); resolve(v); });
    });
    if (ok) return { status: "unlocked", private_entries: this.loaded };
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
  async wait(waitMs = 45_000): Promise<{ status: "unlocked" | "pending"; private_entries?: number }> {
    if (this.vault.session.unlocked) return { status: "unlocked" };
    const ok = await new Promise<boolean>((resolve) => {
      const t = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== done);
        resolve(false);
      }, waitMs);
      const done = (v: boolean) => { clearTimeout(t); resolve(v); };
      this.waiters.push(done);
    });
    return ok ? { status: "unlocked", private_entries: this.loaded } : { status: "pending" };
  }

  /**
   * The web app's unlock dialog. The passphrase comes over the local connection straight to
   * this process, like the page's form. Five wrong tries in a row lock it out for a minute.
   */
  async submit(passphrase: string, opts: { ttlMinutes?: number } = {}): Promise<{ ok: true; private_entries: number; ttl_minutes: number } | { ok: false; error: string }> {
    if (Date.now() < this.lockedOutUntil) return { ok: false, error: "Too many wrong passphrases. Try again in a minute." };
    const ttl = Math.min(opts.ttlMinutes ?? Infinity, this.ttlMinutes);
    try {
      await this.unlockWith(new Uint8Array(await readFile(this.vault.identityPath)), passphrase, ttl);
    } catch {
      if (++this.failures >= 5) {
        this.failures = 0;
        this.lockedOutUntil = Date.now() + 60_000;
        return { ok: false, error: "Too many wrong passphrases. Try again in a minute." };
      }
      return { ok: false, error: "That isn't the vault passphrase." };
    }
    this.failures = 0;
    this.onUnlock?.("dialog", ttl);
    this.finish(true);
    return { ok: true, private_entries: this.loaded, ttl_minutes: ttl };
  }

  private get ttlMinutes(): number {
    return this.vault.config.unlock_ttl_minutes ?? 15;
  }

  private async unlockWith(identityFile: Uint8Array, passphrase: string, ttlMinutes = this.ttlMinutes): Promise<void> {
    const identity = await openIdentity(identityFile, passphrase);
    this.vault.session.unlock(identity, ttlMinutes);
    // Load private data now, even if nobody is still waiting on request() (it timed out,
    // or the unlock came from the web UI), so every reader of this vault sees it.
    this.loaded = await this.vault.loadPrivate();
  }

  private async start(): Promise<void> {
    const token = randomBytes(16).toString("hex");
    const identityFile = new Uint8Array(await readFile(this.vault.identityPath));
    let failures = 0;
    this.server = createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname !== `/${token}`) {
        res.writeHead(404).end();
        return;
      }
      if (req.method === "GET") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }).end(page());
        return;
      }
      if (req.method === "POST") {
        let body = "";
        for await (const chunk of req) body += chunk;
        const passphrase = new URLSearchParams(body).get("passphrase") ?? "";
        try {
          await this.unlockWith(identityFile, passphrase);
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(page(`Unlocked for ${this.ttlMinutes} minutes. You can close this tab and return to Claude.`, true));
          this.onUnlock?.("page", this.ttlMinutes);
          this.finish(true);
        } catch {
          failures++;
          res.writeHead(401, { "Content-Type": "text/html; charset=utf-8" }).end(page(failures >= 5 ? "Too many attempts. Prompt closed." : "Wrong passphrase. Try again."));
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

function page(message?: string, done = false): string {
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
<p>An AI agent asked to read your private llacer entries. Your passphrase stays on this computer.</p>
${done ? "" : `<form method="post"><input type="password" name="passphrase" autofocus autocomplete="current-password" placeholder="Passphrase" required><button type="submit">Unlock</button></form>`}
${message ? `<p class="msg">${message}</p>` : ""}
</main></body></html>`;
}
