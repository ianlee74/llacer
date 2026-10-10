// `brain serve`: one process that owns the vault and serves
//   /            the web app (web/dist), no sign-in needed: it holds no data
//   /api/*       the browser API, behind the sign-in cookie
//   /worker/*    the worker's long poll (src/agent/worker.ts), behind the worker token
//   /mcp         llacer's MCP tools for the engines, behind per-conversation tokens
//   /healthz     liveness for Docker and cloud hosts: no sign-in, and nothing about the vault
// /mcp, /worker/*, /signin and /api/passkeys/link (a new enrollment link) are for this PC only.
// It listens on 127.0.0.1 over plain HTTP, where the launch link's cookie signs the PC in. With
// remote access configured (src/server/settings.ts) it also listens over HTTPS on every
// interface, for the public host name only, where browsers sign in with a passkey. Behind a
// TLS-ending reverse proxy (LLACER_BEHIND_PROXY, in a container) that second listener is plain
// HTTP from the proxy instead, with the same rules: the listener a request arrives on, not its
// address, decides who's asking, so nothing that comes through the proxy is ever "this PC".
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createServer as createHttpsServer, type Server as HttpsServer } from "node:https";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Vault } from "../core/vault.ts";
import { localIso } from "../core/time.ts";
import { atomicWrite } from "../core/util.ts";
import { appDataDir } from "../core/app-config.ts";
import { McpContext, type McpServerOptions } from "../mcp/tools.ts";
import { CSRF_HEADER, type AuthState, type ContextResponse, type ConversationDoc, type EngineId, type JobCreated, type JobEvent, type MapTiles } from "../shared/api.ts";
import { JobQueue, type Job } from "./jobs.ts";
import { ConversationLocked, ConversationStore, compactEvents } from "./conversations.ts";
import { McpTokens, handleMcp, type Grant } from "./mcp-http.ts";
import { hidesPrivate, toolResultEvent } from "./tool-events.ts";
import { peek, refs, suggestions } from "./converse.ts";
import * as explore from "./explore.ts";
import { handleWork } from "./work.ts";
import { FamilyError, addFamilyLink, familyTree, removeFamilyLink, selfSlug, setGender } from "./family.ts";
import { ContactError, updateContact } from "./contact.ts";
import { AuthError, ENROLL_MINUTES, FRESH_MS, RemoteAuth, SESSION_COOKIE, createEnrollment, type Session } from "./auth.ts";
import { AuditLog, type AuditEvent } from "./audit.ts";
import type { RemoteSettings } from "./settings.ts";
import { certProblems, readTls, watchTls } from "./tls.ts";
import { logger, type Log } from "./log.ts";
import type { JournalNudge } from "./nudges.ts";
import type { EngineJob } from "../agent/engine.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const WEB_DIST = path.join(REPO, "web", "dist");

/** Where a running server tells a standalone worker (`brain worker`) how to reach it. */
export function serverInfoPath(): string {
  return path.join(appDataDir(), "server.json");
}

export interface ServerInfo { url: string; worker_token: string; pid: number }

/**
 * The browser sign-in code. It's kept across restarts, so a browser signs in once and an old
 * link keeps working; `rotate` makes a new one, signing every browser out.
 */
export async function browserToken(rotate = false): Promise<string> {
  const file = path.join(appDataDir(), "browser-token");
  if (!rotate) {
    const saved = (await readFile(file, "utf8").catch(() => "")).trim();
    if (/^[0-9a-f]{24,}$/.test(saved)) return saved;
  }
  const token = randomBytes(12).toString("hex");
  await mkdir(appDataDir(), { recursive: true });
  await writeFile(file, token, { mode: 0o600 });
  return token;
}

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function same(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

async function body(req: IncomingMessage): Promise<any> {
  let text = "";
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 1_000_000) throw new HttpError(413, "Request too large.");
  }
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw new HttpError(400, "Expected JSON.");
  }
}

function send(res: ServerResponse, status: number, data: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers }).end(JSON.stringify(data));
}

const LOCAL_NAMES = new Set(["127.0.0.1", "localhost", "[::1]"]);
const isLoopback = (addr = "") => addr === "::1" || /^(::ffff:)?127\./.test(addr);

/** Which listener a request came in on: the PC's 127.0.0.1, HTTPS with llacer's certificate, or the TLS-ending proxy. */
type Listener = "local" | "https" | "proxy";

/**
 * The value the nearest proxy added to an X-Forwarded-* header (the last one). Earlier values
 * came from further away, possibly from the client itself, so they're never used.
 */
function lastForwarded(h: string | string[] | undefined): string {
  return String(h ?? "").split(",").pop()!.trim();
}

/** Who's asking: this PC (launch-link cookie), or another device through the public host name (passkey). */
type Caller =
  | { where: "local"; ip: string }
  | { where: "remote"; ip: string; session: (Session & { passkeyName: string }) | null; cookie?: string };


const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon",
  ".woff2": "font/woff2", ".woff": "font/woff", ".webmanifest": "application/manifest+json", ".txt": "text/plain; charset=utf-8",
};

export interface LlacerServerOptions {
  browserToken?: string;
  /** The built web app (default: web/dist). */
  webRoot?: string;
  /** Shares the vault's MCP context (unlock prompt, research ledger) with the /mcp endpoint. */
  context?: McpContext;
  /** Remote access: HTTPS for the public host name, passkeys (default: none). */
  remote?: RemoteSettings | null;
  /** The HTTPS port and address (default: the public origin's port, every interface). */
  httpsPort?: number;
  httpsHost?: string;
  /** How often to look for a renewed certificate (default 5 s). */
  tlsPollMs?: number;
  /** Where passkeys and sign-ins live (default: the app folder). */
  authDir?: string;
  /** Converse's history (default: the app folder, per vault). */
  conversationsDir?: string;
  /** The passkey sessions' clock (tests). */
  clock?: () => number;
  audit?: AuditLog;
  log?: Log;
  /** Explore's map tiles from an external server (default: none, a plain grid). */
  mapTiles?: MapTiles | null;
  /** The journal nudge (`brain serve` starts it): shown in /api/context. */
  nudge?: JournalNudge | null;
}

export class LlacerServer {
  readonly jobs = new JobQueue();
  readonly mcpTokens = new McpTokens();
  readonly context: McpContext;
  readonly browserToken: string;
  readonly workerToken = randomBytes(24).toString("hex");
  readonly remote: RemoteSettings | null;
  readonly auth: RemoteAuth | null;
  readonly audit: AuditLog;
  readonly conversations: ConversationStore;
  /** Conversations whose engine state (Claude's process or history) is alive in the worker. */
  private live = new Set<string>();
  private server: Server | null = null;
  private https: HttpsServer | null = null;
  private proxy: Server | null = null;
  private unwatchTls: (() => void) | null = null;
  private vault: Vault;
  private webRoot: string;
  private opts: LlacerServerOptions;
  private log: Log;
  /** Who asked for the lock that's about to happen (for the audit log). */
  private lockOrigin: Omit<AuditEvent, "event"> | null = null;
  private onLocked = (reason: "timeout" | "manual") => {
    const by = this.lockOrigin ?? { origin: "local" as const, reason: "a llacer tool" };
    this.lockOrigin = null;
    this.conversations.locked();
    this.audit.record(reason === "timeout" ? { event: "auto-lock", origin: "timer" } : { event: "lock", ...by });
  };
  port = 0;
  httpsPort = 0;
  /** Behind a proxy: the plain-HTTP port it forwards to. */
  proxyPort = 0;
  readonly host = "127.0.0.1";

  /** `vault` must already be open. */
  constructor(vault: Vault, opts: LlacerServerOptions = {}) {
    this.vault = vault;
    this.opts = opts;
    this.context = opts.context ?? new McpContext(vault, { opened: true });
    this.browserToken = opts.browserToken ?? randomBytes(12).toString("hex");
    this.webRoot = opts.webRoot ?? WEB_DIST;
    this.remote = opts.remote ?? null;
    this.auth = this.remote ? new RemoteAuth(this.remote, { dir: opts.authDir, now: opts.clock }) : null;
    this.log = opts.log ?? logger("server");
    this.audit = opts.audit ?? new AuditLog({ log: this.log });
    this.conversations = new ConversationStore(vault, opts.conversationsDir);
    this.jobs.onFinish = (job) => void this.recordTurn(job).catch((err) => this.log(`llacer: couldn't save a conversation turn: ${err.message}`, { level: "warn" }));
  }

  /** A finished turn goes into its conversation's history (unless it didn't run: waiting for the OK to use API credits). */
  private async recordTurn(job: Job): Promise<void> {
    if (job.events.some((e) => e.t === "approval_needed")) return;
    await this.conversations.append(job.conversation, {
      at: new Date(job.created).toISOString(), text: job.text, voice: job.voice, opening: job.opening, events: compactEvents(job.events),
    });
  }

  get origin(): string { return `http://${this.host}:${this.port}`; }
  /** Opening this sets the session cookie; the code never appears in later URLs. */
  get launchUrl(): string { return `${this.origin}/signin?t=${this.browserToken}`; }
  get mcpUrl(): string { return `${this.origin}/mcp`; }

  /**
   * `port` is the PC's 127.0.0.1 port; behind a proxy it's the port the proxy forwards to
   * instead (a container's PORT), and 127.0.0.1 gets a free port for the worker and engines.
   */
  async start(port = 0): Promise<void> {
    const handler = (via: Listener) => (req: IncomingMessage, res: ServerResponse) => {
      this.handle(req, res, via).catch((err) => {
        if (res.headersSent) { res.end(); return; }
        send(res, err instanceof HttpError ? err.status : err instanceof AuthError ? 400 : 500, { error: err.message });
      });
    };
    const behindProxy = this.remote?.proxy;
    this.server = createServer(handler("local"));
    await new Promise<void>((resolve, reject) => {
      this.server!.once("error", reject);
      this.server!.listen(behindProxy ? 0 : port, this.host, resolve);
    });
    this.port = (this.server.address() as any).port;
    if (behindProxy) {
      this.proxy = createServer(handler("proxy"));
      await new Promise<void>((resolve, reject) => {
        this.proxy!.once("error", reject);
        this.proxy!.listen(port, behindProxy.host, resolve);
      });
      this.proxyPort = (this.proxy.address() as any).port;
    } else if (this.remote) {
      await this.startHttps(handler("https"));
    }
    this.vault.session.lockListeners.add(this.onLocked);
    this.context.unlock.onUnlock = (via, minutes) => {
      if (via === "page") this.audit.record({ event: "unlock", origin: "unlock page", minutes });
    };
    const info: ServerInfo = { url: this.origin, worker_token: this.workerToken, pid: process.pid };
    await mkdir(path.dirname(serverInfoPath()), { recursive: true });
    await atomicWrite(serverInfoPath(), JSON.stringify(info, null, 2));
  }

  /** HTTPS for the public host name, with the certificate reloaded when it's renewed. */
  private async startHttps(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<void> {
    const r = this.remote!;
    const pair = readTls(r);
    for (const p of certProblems(pair.cert, r.hostname)) this.log(`llacer: warning: ${p} (${r.cert}).`, { level: "warn" });
    this.https = createHttpsServer({ ...pair }, handler);
    await new Promise<void>((resolve, reject) => {
      this.https!.once("error", reject);
      this.https!.listen(this.opts.httpsPort ?? r.port, this.opts.httpsHost, resolve);
    });
    this.httpsPort = (this.https.address() as any).port;
    this.unwatchTls = watchTls(r, (next) => {
      this.https?.setSecureContext({ ...next });
      const problems = certProblems(next.cert, r.hostname);
      this.log(`llacer: loaded the renewed certificate${problems.length ? ` (warning: ${problems.join("; ")})` : ""}.`, problems.length ? { level: "warn" } : {});
    }, (err) => this.log(`llacer: the certificate files changed but don't load yet (${err.message}); keeping the current one.`, { level: "warn" }), this.opts.tlsPollMs);
  }

  async stop(): Promise<void> {
    await rm(serverInfoPath(), { force: true });
    this.vault.session.lockListeners.delete(this.onLocked);
    this.unwatchTls?.();
    this.jobs.close();
    const servers = [this.server, this.https, this.proxy];
    for (const s of servers) s?.closeAllConnections();
    await Promise.all(servers.map((s) => new Promise<void>((resolve) => (s ? s.close(() => resolve()) : resolve()))));
    await this.auth?.settle();
    await this.audit.settle();
  }

  /**
   * The host check (DNS-rebinding protection): 127.0.0.1 and localhost from this PC on its own
   * listener, and the public host name on the HTTPS or proxy listener. Anything else is refused.
   * Behind a proxy the request must also say it came over HTTPS (X-Forwarded-Proto), and the
   * address the proxy reports (X-Forwarded-For) is kept for the audit log only, never for a decision.
   */
  private caller(req: IncomingMessage, via: Listener): Caller {
    const host = (req.headers.host ?? "").toLowerCase().replace(/:\d+$/, "");
    const ip = req.socket.remoteAddress ?? "";
    if (via === "local") {
      if (LOCAL_NAMES.has(host) && isLoopback(ip)) return { where: "local", ip };
      throw new HttpError(403, "Bad host.");
    }
    if (!this.remote || host !== this.remote.hostname) throw new HttpError(403, "Bad host.");
    let from = ip;
    if (via === "proxy") {
      if (lastForwarded(req.headers["x-forwarded-proto"]).toLowerCase() !== "https") {
        throw new HttpError(403, "llacer is HTTPS only: the proxy must forward X-Forwarded-Proto: https.");
      }
      const forwarded = lastForwarded(req.headers["x-forwarded-for"]);
      if (/^[\w.:%\[\]-]{1,64}$/.test(forwarded)) from = forwarded;
    }
    const cookie = new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([A-Za-z0-9_-]+)`).exec(req.headers.cookie ?? "")?.[1];
    return { where: "remote", ip: from, cookie, session: this.auth!.session(cookie) };
  }

  /**
   * Up or not, for Docker's HEALTHCHECK and a cloud host's probes. The same answer signed in or
   * not, locked or unlocked: no counts, no lock state, no version. 503 when the vault's folder
   * has gone (an unmounted volume), since nothing else works then.
   */
  private health(req: IncomingMessage, res: ServerResponse): void {
    if (req.method !== "GET" && req.method !== "HEAD") throw new HttpError(405, "Use GET.");
    res.setHeader("X-Content-Type-Options", "nosniff");
    const up = existsSync(this.vault.configPath);
    send(res, up ? 200 : 503, { status: up ? "ok" : "unavailable" });
  }

  private async handle(req: IncomingMessage, res: ServerResponse, via: Listener): Promise<void> {
    const url = new URL(req.url ?? "/", this.origin);
    const p = url.pathname;
    if (p === "/healthz") {
      // Probes address a container by its IP, so the HTTPS and proxy listeners skip the host
      // check here; the PC's own port keeps it, so a web page can't even tell llacer is running.
      if (via === "local") this.caller(req, via);
      return this.health(req, res);
    }
    // Only answer to our own names, so another website can't reach us by DNS rebinding.
    const who = this.caller(req, via);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    if (who.where === "remote") res.setHeader("Strict-Transport-Security", "max-age=31536000");

    // The engines, the worker, the launch link and new enrollment links are for this PC only.
    const localOnly = p === "/mcp" || p.startsWith("/worker/") || p === "/signin" || p === "/api/passkeys/link";
    if (localOnly && who.where !== "local") throw new HttpError(404, "Not found.");
    if (p === "/mcp") return handleMcp(req, res, this.mcpTokens, this.context, (grant) => this.mcpHooks(grant));
    if (p.startsWith("/worker/")) return this.handleWorker(req, res, p);
    if (p === "/signin" && req.method === "GET") {
      const t = url.searchParams.get("t")?.trim().toLowerCase() ?? "";
      if (t && same(t, this.browserToken)) {
        res.writeHead(303, { Location: "/", "Set-Cookie": `llacer=${this.browserToken}; HttpOnly; SameSite=Lax; Path=/; Max-Age=31536000` }).end();
      } else {
        res.writeHead(303, { Location: "/?signin=failed" }).end();
      }
      return;
    }
    if (p.startsWith("/api/")) {
      if (req.method !== "GET" && req.headers[CSRF_HEADER] !== "1") throw new HttpError(403, `Missing the ${CSRF_HEADER} header.`);
      if (p === "/api/auth" || p.startsWith("/api/auth/")) return this.handleAuth(req, res, p, who);
      if (who.where === "local" ? !this.authorized(req) : !who.session) {
        throw new HttpError(401, who.where === "local" ? "Not signed in. Open the link `brain serve` printed." : "Not signed in. Sign in with your passkey.");
      }
      return this.handleApi(req, res, url, who);
    }
    if (req.method === "GET" || req.method === "HEAD") return this.serveStatic(res, p);
    throw new HttpError(404, "Not found.");
  }

  /**
   * What a conversation's tool calls tell the web app: what each tool wrote, and when private
   * data was left out. request_unlock shows the web app's unlock dialog (through the
   * conversation's running job) instead of opening a page on the PC.
   */
  private mcpHooks(grant: Grant): Pick<McpServerOptions, "unlock" | "onResult"> {
    const { conversation } = grant;
    const unlock = this.context.unlock;
    return {
      unlock: {
        get pending() { return unlock.waiting > 0; },
        request: async () => {
          this.jobs.note(conversation, { t: "unlock_needed", tool: "request_unlock", waiting: true });
          const res = await unlock.wait(45_000);
          return res.status === "unlocked" ? res : { ...res, advice: "llacer's web app is showing the user an Unlock dialog. Ask them to unlock there, then try again." };
        },
      },
      onResult: (tool, args, outcome) => {
        // Private data may now be in the conversation: from here on its history is encrypted.
        if (this.vault.session.unlocked || args?.private === true || JSON.stringify(args ?? {}).includes("<private>")) {
          void this.conversations.markPrivate(conversation).catch(() => {});
        }
        this.jobs.note(conversation, toolResultEvent(this.vault, tool, args, outcome));
        void hidesPrivate(this.vault, tool, args, outcome).then((hidden) => {
          if (hidden) this.jobs.note(conversation, { t: "unlock_needed", tool });
        }, () => {});
      },
    };
  }

  // --- Passkeys: enrollment (the link from `brain passkey add`), sign-in and sign-out -------
  private async handleAuth(req: IncomingMessage, res: ServerResponse, p: string, who: Caller): Promise<void> {
    if (req.method === "GET" && p === "/api/auth") {
      const state: AuthState = who.where === "local"
        ? { where: "local", signed_in: this.authorized(req), remote_origin: this.remote?.origin }
        : { where: "remote", signed_in: !!who.session, passkeys: this.auth!.passkeyCount, remote_origin: this.remote!.origin };
      return send(res, 200, state);
    }
    if (req.method !== "POST") throw new HttpError(404, "Not found.");
    if (who.where !== "remote") {
      throw new HttpError(400, this.remote
        ? `Passkeys are for ${this.remote.origin}. This PC doesn't need one.`
        : "Remote access isn't set up (LLACER_PUBLIC_ORIGIN). See docs/remote-access.md.");
    }
    const auth = this.auth!;
    const b = await body(req);
    const audit = (event: AuditEvent["event"], passkey?: string) => this.audit.record({ event, origin: "remote", ip: who.ip, passkey });
    if (p === "/api/auth/enroll/options") return send(res, 200, { options: await auth.enrollOptions(b.token), name: auth.enrollment(b.token)?.name });
    if (p === "/api/auth/enroll/verify") {
      const value = await auth.enrollVerify(b.token, b.response, typeof b.name === "string" ? b.name : undefined);
      audit("enroll", auth.session(value)?.passkeyName);
      return send(res, 200, { ok: true }, { "Set-Cookie": auth.cookie(value) });
    }
    if (p === "/api/auth/signin/options") return send(res, 200, await auth.signInOptions());
    if (p === "/api/auth/signin/verify") {
      // Also the fresh check before a remote unlock: it replaces the session with a just-verified one.
      const value = await auth.signInVerify(b.response, who.cookie);
      const s = auth.session(value)!;
      if (!who.session) audit("signin", s.passkeyName);
      return send(res, 200, { ok: true, fresh_seconds: FRESH_MS / 1000 }, { "Set-Cookie": auth.cookie(value) });
    }
    if (p === "/api/auth/signout") {
      if (who.cookie) auth.endSession(who.cookie);
      if (who.session) audit("signout", who.session.passkeyName);
      return send(res, 200, { ok: true }, { "Set-Cookie": auth.clearCookie() });
    }
    throw new HttpError(404, "Not found.");
  }

  private authorized(req: IncomingMessage): boolean {
    const cookie = /(?:^|;\s*)llacer=([0-9a-f]+)/.exec(req.headers.cookie ?? "")?.[1];
    return !!cookie && same(cookie, this.browserToken);
  }

  /** The web app's files, with index.html for client-side routes. */
  private async serveStatic(res: ServerResponse, p: string): Promise<void> {
    if (!existsSync(path.join(this.webRoot, "index.html"))) {
      res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" }).end("The web app isn't built yet. Run `npm run web:build`, or `npm run web:dev` for development.");
      return;
    }
    let file = path.resolve(this.webRoot, "." + decodeURIComponent(p));
    if (!file.startsWith(path.resolve(this.webRoot) + path.sep)) file = path.join(this.webRoot, "index.html");
    const isFile = await stat(file).then((s) => s.isFile(), () => false);
    if (!isFile) {
      // A missing file is a 404, but Explore's and Work's routes are the app's even with a dot in them (/explore/st.-louis).
      if (path.extname(p) && !/^\/(explore|work)\//.test(p)) throw new HttpError(404, "Not found.");
      file = path.join(this.webRoot, "index.html");
    }
    const immutable = /[\\/]assets[\\/]/.test(file.slice(this.webRoot.length));
    res.writeHead(200, {
      "Content-Type": TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream",
      "Cache-Control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
    }).end(await readFile(file));
  }

  // --- Browser API ------------------------------------------------------------------
  private async handleApi(req: IncomingMessage, res: ServerResponse, url: URL, who: Caller): Promise<void> {
    const v = this.vault;
    const p = url.pathname;
    const GET = req.method === "GET", POST = req.method === "POST";
    let m: RegExpExecArray | null;

    // `brain passkey add` from the PC's web app (its "Add a device" QR code). Local only (above),
    // behind the launch-link cookie and the CSRF header. The link is a secret: it's never logged.
    if (POST && p === "/api/passkeys/link") {
      if (who.where !== "local") throw new HttpError(404, "Not found.");
      if (!this.remote) throw new HttpError(400, "Remote access isn't set up (LLACER_PUBLIC_ORIGIN). See docs/remote-access.md.");
      const { name } = await body(req);
      const { token, expires } = await createEnrollment({ name: typeof name === "string" && name.trim() ? name.trim().slice(0, 60) : undefined, dir: this.opts.authDir, now: this.opts.clock?.() });
      return send(res, 200, { url: `${this.remote.origin}/enroll#${token}`, expires: new Date(expires).toISOString(), minutes: ENROLL_MINUTES });
    }
    if (GET && p === "/api/context") {
      await v.refresh();
      const ctx: ContextResponse = {
        now: localIso(),
        private_tier: v.config.recipient ? (v.session.unlocked ? "unlocked" : "locked") : "not set up",
        unlock_seconds_left: v.session.remaining,
        counts: { entries: v.allEntries(false).length, topics: v.allTopics().length, tags: Object.keys(v.tags.tags).length },
        todos: await v.todos.counts() as unknown as Record<string, number>,
        engine: this.jobs.engine,
        access: who.where === "local"
          ? { where: "local" }
          : {
            where: "remote",
            passkey: who.session!.passkeyName,
            unlock_minutes: this.remote!.unlockMinutes,
            passkey_fresh_seconds: Math.max(0, Math.round((who.session!.verified + FRESH_MS - (this.opts.clock ?? Date.now)()) / 1000)),
          },
        nudges: [this.opts.nudge?.active].filter((n) => !!n),
      };
      return send(res, 200, ctx);
    }
    // Unlock takes the passphrase from the web app's dialog. From another device it also needs a
    // passkey check (with user verification) from the last minute, and lasts the shorter remote
    // window. On this PC, without a passphrase, it opens the passphrase page instead. Either way
    // it unlocks the one Vault, which the chat's tools (/mcp) read too, and a request_unlock
    // waiting in a conversation carries on.
    if (POST && p === "/api/unlock") {
      if (!existsSync(v.identityPath)) throw new HttpError(400, "Private tier not set up. Run `brain init`.");
      const { passphrase } = await body(req);
      const by: Omit<AuditEvent, "event"> = who.where === "local" ? { origin: "local" } : { origin: "remote", ip: who.ip, passkey: who.session!.passkeyName };
      if (who.where === "remote") {
        if (typeof passphrase !== "string") throw new HttpError(400, "Type the vault passphrase.");
        if (!this.auth!.fresh(who.session!)) {
          this.audit.record({ event: "unlock-refused", ...by, reason: "no passkey check in the last minute" });
          return send(res, 403, { error: "Confirm it's you with your passkey first.", passkey_needed: true });
        }
      } else if (typeof passphrase !== "string") {
        return send(res, 200, await this.context.unlock.request(1_000));
      }
      const r = await this.context.unlock.submit(passphrase, who.where === "remote" ? { ttlMinutes: this.remote!.unlockMinutes } : {});
      if (!r.ok) {
        this.audit.record({ event: "unlock-refused", ...by, reason: r.error });
        throw new HttpError(403, r.error);
      }
      this.audit.record({ event: "unlock", ...by, minutes: r.ttl_minutes });
      return send(res, 200, { status: "unlocked", private_entries: r.private_entries, ttl_minutes: r.ttl_minutes });
    }

    // Converse: suggested prompts, and what a reply's llacer: links point to.
    if (GET && p === "/api/suggestions") {
      await v.refresh();
      return send(res, 200, { items: await suggestions(v) });
    }
    if (GET && p === "/api/refs") {
      await v.refresh();
      const list = (k: string) => (url.searchParams.get(k) ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      return send(res, 200, refs(v, list("topics"), list("entries")));
    }
    if (GET && p === "/api/peek") {
      await v.refresh();
      const found = await peek(v, url.searchParams.get("ref") ?? "");
      if (!found) throw new HttpError(404, "Not found.");
      return send(res, 200, found);
    }
    // Merging tags from the Tags lens (locked private entries are retagged at the next unlock).
    if (POST && p === "/api/explore/tags/merge") {
      await v.refresh();
      const { from, into } = await body(req);
      if (typeof from !== "string" || typeof into !== "string") throw new HttpError(400, "Say which tag to merge into which.");
      try {
        return send(res, 200, await v.mergeTags(from, into));
      } catch (err: any) {
        throw new HttpError(400, err.message);
      }
    }
    // Explore: read-only views of the vault. Private entries only while unlocked (see explore.ts).
    if (GET && p.startsWith("/api/explore/")) {
      await v.refresh();
      const q = (k: string) => url.searchParams.get(k) ?? "";
      const id = (raw: string) => {
        try { return decodeURIComponent(raw); } catch { throw new HttpError(400, "Bad address."); }
      };
      const found = <T>(x: T | null): T => {
        if (!x) throw new HttpError(404, "Not found.");
        return x;
      };
      if (p === "/api/explore/river") return send(res, 200, await explore.river(v));
      if ((m = /^\/api\/explore\/river\/(\d{4})$/.exec(p))) return send(res, 200, await explore.riverYear(v, Number(m[1])));
      if (p === "/api/explore/date") {
        try {
          return send(res, 200, explore.onDate(v, q("d")));
        } catch (err: any) {
          throw new HttpError(400, err.message);
        }
      }
      if (p === "/api/explore/graph") return send(res, 200, await explore.graph(v, Math.min(1000, Math.max(1, Number(q("limit")) || 500)), q("focus")?.split(",").filter(Boolean)));
      if (p === "/api/explore/path") return send(res, 200, found(await explore.path(v, q("from"), q("to"))));
      if ((m = /^\/api\/explore\/topic\/([^/]+)$/.exec(p))) return send(res, 200, found(await explore.topicRecord(v, id(m[1]))));
      if ((m = /^\/api\/explore\/entry\/([^/]+)$/.exec(p))) return send(res, 200, found(await explore.entryRecord(v, id(m[1]))));
      if (p === "/api/explore/search") return send(res, 200, explore.search(v, q("q")));
      if (p === "/api/explore/mentions") return send(res, 200, explore.mentions(v, q("q")));
      const list = (k: string) => q(k).split(",").map((s) => s.trim()).filter(Boolean).slice(0, 50);
      if (p === "/api/explore/timeline") {
        try {
          return send(res, 200, await explore.timelineLens(v, {
            from: q("from"), to: q("to"), people: list("people"), tags: list("tags"), places: list("places"), limit: Number(q("limit")) || undefined,
          }));
        } catch (err: any) {
          if (err instanceof HttpError) throw err;
          throw new HttpError(400, err.message);
        }
      }
      if (p === "/api/explore/places") return send(res, 200, await explore.places(v, this.opts.mapTiles ?? null));
      if (p === "/api/explore/tags") return send(res, 200, await explore.tags(v));
      throw new HttpError(404, "Not found.");
    }
    // Contacts: the record panel's contact card edits a contact record's public fields (see contact.ts).
    if ((m = /^\/api\/contacts\/([^/]+)$/.exec(p)) && req.method === "PUT") {
      let slug: string;
      try { slug = decodeURIComponent(m[1]); } catch { throw new HttpError(400, "Bad address."); }
      try {
        return send(res, 200, await updateContact(v, slug, await body(req)));
      } catch (err: any) {
        throw err instanceof ContactError ? new HttpError(err.status, err.message) : err;
      }
    }
    // Family: a person's family tree, and the Family lens's editor (see family.ts).
    if (p === "/api/family" || p.startsWith("/api/family/")) {
      await v.refresh();
      const run = async <T>(f: () => Promise<T>) => {
        try {
          return send(res, 200, await f());
        } catch (err: any) {
          throw err instanceof FamilyError ? new HttpError(err.status, err.message) : err;
        }
      };
      if (POST && p === "/api/family/links") return run(async () => addFamilyLink(v, await body(req)));
      if (req.method === "DELETE" && p === "/api/family/links") return run(async () => removeFamilyLink(v, await body(req)));
      if ((m = /^\/api\/family\/([^/]+)\/gender$/.exec(p)) && req.method === "PUT") {
        const slug = decodeURIComponent(m[1]);
        return run(async () => setGender(v, slug, (await body(req)).gender));
      }
      // /api/family alone: the vault owner's (the record with relationship: self).
      if (GET && (m = /^\/api\/family(?:\/([^/]+))?$/.exec(p))) {
        let slug: string;
        try { slug = m[1] ? decodeURIComponent(m[1]) : (selfSlug(v) ?? ""); } catch { throw new HttpError(400, "Bad address."); }
        const tree = familyTree(v, slug);
        if (!tree) throw new HttpError(404, "Not found.");
        return send(res, 200, tree);
      }
      throw new HttpError(404, "Not found.");
    }
    // Work: today's log, drafts, templates, project hubs and pages, to-dos (see work.ts).
    if (p.startsWith("/api/work/")) {
      await v.refresh();
      const r = await handleWork(v, { method: req.method ?? "GET", path: p.slice("/api/work".length), query: url.searchParams, body: () => body(req) });
      return send(res, r.status, r.data);
    }
    if (POST && p === "/api/lock") {
      this.lockOrigin = who.where === "local" ? { origin: "local" } : { origin: "remote", ip: who.ip, passkey: who.session!.passkeyName };
      v.session.lock();
      this.lockOrigin = null;
      return send(res, 200, { unlocked: false });
    }

    // Chat: queue a turn for the worker.
    if (POST && p === "/api/jobs") {
      let job;
      try {
        job = this.jobs.add(await body(req));
      } catch (err: any) {
        throw err instanceof HttpError ? err : new HttpError(400, err.message);
      }
      await this.conversations.begin(job.conversation, job.opening?.ask ?? job.text);
      const created: JobCreated = { id: job.id, conversation: job.conversation, engine: this.jobs.engine };
      return send(res, 200, created);
    }

    // Converse's history: the list, one conversation's turns, archive, delete.
    if (GET && p === "/api/conversations") {
      const items = (await this.conversations.list())
        .map((c) => (this.jobs.pending(c.id) ? { ...c, running: true } : c))
        .filter((c) => c.turns > 0 || c.running);
      return send(res, 200, { items });
    }
    // Make a conversation private by hand (it can't be made public again). Before its first message too.
    if (POST && (m = /^\/api\/conversations\/([\w-]{1,100})\/private$/.exec(p))) {
      if (!v.config.recipient) throw new HttpError(400, "The private tier isn't set up. Run `brain init`.");
      await this.conversations.markPrivate(m[1], { create: true });
      return send(res, 200, { id: m[1], private: true });
    }
    if ((m = /^\/api\/conversations\/([\w-]{1,100})$/.exec(p))) {
      const id = m[1];
      if (GET) {
        const info = await this.conversations.get(id);
        if (!info) throw new HttpError(404, "No such conversation.");
        let turns;
        try {
          turns = await this.conversations.turns(id);
        } catch (err) {
          if (err instanceof ConversationLocked) throw new HttpError(423, err.message);
          throw err;
        }
        const job = this.jobs.pending(id);
        const doc: ConversationDoc = { info: job ? { ...info, running: true } : info, turns, pending: job ? { job: job.id, text: job.text, voice: job.voice, opening: job.opening } : undefined };
        return send(res, 200, doc);
      }
      if (req.method === "PATCH") {
        const { archived } = await body(req);
        if (typeof archived !== "boolean") throw new HttpError(400, "archived (true or false) is required.");
        if (!(await this.conversations.setArchived(id, archived))) throw new HttpError(404, "No such conversation.");
        return send(res, 200, { id, archived });
      }
      if (req.method === "DELETE") {
        if (this.jobs.pending(id)) throw new HttpError(409, "llacer is still answering in this conversation. Delete it once the reply is in.");
        if (!(await this.conversations.remove(id))) throw new HttpError(404, "No such conversation.");
        return send(res, 200, { deleted: id });
      }
    }
    if (GET && (m = /^\/api\/jobs\/([^/]+)\/stream$/.exec(p))) {
      if (!this.jobs.get(m[1])) throw new HttpError(404, "No such job (finished jobs are kept for an hour).");
      return this.jobs.stream(m[1], res);
    }
    throw new HttpError(404, "Not found.");
  }

  // --- Worker API: the worker long-polls for jobs and posts back what Claude does ----
  private async handleWorker(req: IncomingMessage, res: ServerResponse, p: string): Promise<void> {
    const auth = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    if (!auth || !same(auth, this.workerToken)) throw new HttpError(401, "Bad worker token.");
    let m: RegExpExecArray | null;
    if (req.method === "GET" && p === "/worker/next") {
      let gone = false;
      res.on("close", () => { gone = !res.writableEnded; });
      const job = await this.jobs.next();
      if (gone && job) return this.jobs.requeue(job); // the worker hung up while we waited
      if (!job) { res.writeHead(204).end(); return; }
      const mcp = { url: this.mcpUrl, token: this.mcpTokens.issue(job.conversation) };
      // Claude no longer holds this conversation (it went idle, or the server restarted): send what was said.
      let history: EngineJob["history"];
      if (!this.live.has(job.conversation)) {
        const turns = await this.conversations.history(job.conversation).catch(() => []);
        history = turns === "locked" ? "locked" : turns.length ? turns.map((t) => ({ opening: t.opening?.ask, text: t.text, reply: replyText(t.events) })) : undefined;
        this.live.add(job.conversation);
      }
      return send(res, 200, { id: job.id, conversation: job.conversation, text: job.text, voice: job.voice, opening: job.opening, api_approved: job.api_approved, history, mcp });
    }
    if (req.method === "POST" && p === "/worker/status") {
      const b = await body(req);
      this.jobs.workerSeen = Date.now();
      const api = b.api && typeof b.api.model === "string" ? { model: String(b.api.model), effort: String(b.api.effort ?? "") } : undefined;
      this.jobs.engineReport = { id: (b.engine as EngineId) ?? null, ok: !!b.ok, reason: b.reason || undefined, ...(api ? { api } : {}) };
      return send(res, 200, { ok: true });
    }
    if (req.method === "POST" && (m = /^\/worker\/conversations\/([^/]+)\/closed$/.exec(p))) {
      this.mcpTokens.revoke(decodeURIComponent(m[1]));
      this.live.delete(decodeURIComponent(m[1]));
      return send(res, 200, { ok: true });
    }
    if (req.method === "POST" && (m = /^\/worker\/jobs\/([^/]+)\/events$/.exec(p))) {
      this.jobs.push(m[1], ((await body(req)).events ?? []) as JobEvent[]);
      return send(res, 200, { ok: true });
    }
    if (req.method === "POST" && (m = /^\/worker\/jobs\/([^/]+)\/done$/.exec(p))) {
      const b = await body(req);
      this.jobs.finish(m[1], !!b.ok, b.error);
      return send(res, 200, { ok: true });
    }
    throw new HttpError(404, "Not found.");
  }
}

/** A stored reply's text, for resuming the conversation with Claude. */
function replyText(events: JobEvent[]): string {
  const text = events.filter((e) => e.t === "text").map((e) => e.text).join("");
  const error = events.find((e): e is Extract<JobEvent, { t: "result" }> => e.t === "result" && !e.ok)?.error;
  return text || (error ? `(no reply: ${error})` : "");
}
