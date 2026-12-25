// `llacer serve`: one process that owns the vaults and serves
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
import { LocalVault, isVault } from "../core/vault.ts";
import { VaultSet, addVault, addRemoteVault, removeVault, setDefaultVault, updateVault, type VaultDef } from "../core/vaults.ts";
import * as keyring from "../core/keyring.ts";
import { generateKeypair, openIdentity, protectIdentity, recoveryPhrase } from "../core/crypto.ts";
import { PasskeyUnlockError, type Rp } from "../core/passkey-unlock.ts";
import { LinkError, formatCode } from "../core/link.ts";
import { UnlockPrompt } from "../core/unlock.ts";
import { localIso } from "../core/time.ts";
import { atomicWrite } from "../core/util.ts";
import { GuideKeeper } from "../core/guides.ts";
import { appDataDir, writeAppConfig } from "../core/app-config.ts";
import { McpContext, type McpServerOptions } from "../mcp/tools.ts";
import { CSRF_HEADER, LANE_NAMES, type AuthState, type DevicesResponse, type ReminderSettings, type StartupSettings, type VaultStatus, type VaultsResponse, type ContextResponse, type ConversationDoc, type EngineId, type JobCreated, type JobEvent, type JobState, type LinkCreated, type LinksResponse, type MapTiles, type PasskeySetupStep, type PhotoUploaded, type PasskeyUnlockState, type UnlockResponse, type WorkTodo } from "../shared/api.ts";
import { LinkServer, createLink, linkAddresses, listLinks, removeLinks } from "./links.ts";
import { JobQueue, type Job } from "./jobs.ts";
import { ConversationLocked, ConversationStore, compactEvents } from "./conversations.ts";
import { McpTokens, handleMcp, type Grant } from "./mcp-http.ts";
import { hidesPrivate, readsPrivate, toolResultEvent, type ToolOutcome } from "./tool-events.ts";
import { goneEntries, withFacts } from "./entry-facts.ts";
import { peek, refs, suggestions } from "./converse.ts";
import * as explore from "./explore.ts";
import { handleWorkAcross } from "./work-vaults.ts";
import { Calendar } from "./calendar.ts";
import { handleHealth } from "./health.ts";
import { FamilyError, addFamilyLink, familyTree, removeFamilyLink, selfSlug, setGender } from "./family.ts";
import { ContactError, updateContact } from "./contact.ts";
import { AuthError, ENROLL_MINUTES, FRESH_MS, RemoteAuth, SESSION_COOKIE, createEnrollment, listPasskeys, type Session } from "./auth.ts";
import { AuditLog, type AuditEvent } from "./audit.ts";
import type { RemoteSettings } from "./settings.ts";
import { certProblems, readTls, watchTls } from "./tls.ts";
import { logger, type Log } from "./log.ts";
import { reminderSettings, saveReminderHours, type JournalNudge } from "./nudges.ts";
import type { PushService } from "./push.ts";
import { AiSettingsError, aiSettings, saveAiSettings } from "./ai-settings.ts";
import { Updates } from "./updates.ts";
import { assetLinks } from "./android.ts";
import type { EngineJob } from "../agent/engine.ts";
import { withPhotos } from "../agent/prompts.ts";
import { MAX_PHOTO_BYTES, MEDIA_DIR, PhotoError, photoTypeOf, vaultPhotoPath } from "../core/photos.ts";
import type { MemberSession, VaultReader } from "../core/union.ts";
import { BackgroundTagging } from "./tagging.ts";
import { AccountError, Accounts, callbackPage, type AccountsOptions } from "./account-signin.ts";
import { ResearchError, ResearchRunner, type ResearchRunnerOptions } from "./research.ts";
import { MAX_AUDIO_BYTES, Voice, VoiceError } from "./voice.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const WEB_DIST = path.join(REPO, "web", "dist");

/** Where a running server tells a standalone worker (`llacer worker`) how to reach it. */
export function serverInfoPath(): string {
  return path.join(appDataDir(), "server.json");
}

/** How this copy starts when the user signs in to the computer. */
export interface Startup { on(): boolean; set(on: boolean): Promise<void> }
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

/** A request's raw bytes (a photo, or speech), up to `max`; `tooBig` says what to do about more. */
async function rawBody(req: IncomingMessage, max: number, tooBig: string): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) throw new HttpError(413, tooBig);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** A photo's bytes, private to the signed-in browser. */
function sendPhoto(res: ServerResponse, data: Buffer, type: string): void {
  res.writeHead(200, { "Content-Type": type, "Cache-Control": "private, max-age=86400", "Content-Length": data.length }).end(data);
}

function send(res: ServerResponse, status: number, data: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers }).end(JSON.stringify(data));
}

/** Something the user did this recently counts as still being busy (an unlock stays open). */
const ACTIVE_MS = 60_000;
const LOCAL_NAMES = new Set(["127.0.0.1", "localhost", "[::1]"]);
const isLoopback = (addr = "") => addr === "::1" || /^(::ffff:)?127\./.test(addr);

/**
 * Which listener a request came in on: the PC's 127.0.0.1, HTTPS with llacer's certificate, the
 * TLS-ending proxy, or the link listener (other computers' llacer only: /link and /healthz).
 */
type Listener = "local" | "https" | "proxy" | "link";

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
  /** The Assistant's history (default: the app folder, per vault). */
  conversationsDir?: string;
  /** The passkey sessions' clock (tests). */
  clock?: () => number;
  audit?: AuditLog;
  log?: Log;
  /** Explore's map tiles from an external server (default: none, a plain grid). */
  mapTiles?: MapTiles | null;
  /** Starting at sign-in to the computer (the installed desktop app's). */
  startup?: Startup;
  /** The journal nudge (`llacer serve` starts it): shown in /api/context. */
  nudge?: JournalNudge | null;
  /** Where other computers' llacer reach this one's vaults, besides the public origin (src/server/links.ts). */
  linkListen?: { host: string; port: number } | null;
  /** Web Push for the journal nudge on phones (src/server/push.ts; default: none). */
  push?: PushService | null;
  /** The Android app's certificate fingerprints, for /.well-known/assetlinks.json (src/server/android.ts). */
  androidFingerprints?: string[];
  /** Calendar events among the reminders (`llacer serve` reads them from the app folder's config; default: none). */
  calendar?: Calendar;
  /** This copy's version and its updates (updates.ts; default: a copy run from source). */
  updates?: Updates;
  /** Speech to text on this PC (voice.ts). */
  voice?: Voice;
  /** Research inside llacer (`llacer serve` starts its schedule): what this process can do for it. */
  research?: Pick<ResearchRunnerOptions, "checkConnector" | "pickFolder" | "usage" | "lastSession" | "statePath" | "now" | "gitHost">;
  /** Accounts connected in llacer: tests replace the network, the clock and how sign-ins are sealed. */
  accounts?: Pick<AccountsOptions, "fetch" | "now" | "sleep" | "box" | "file">;
  /** `llacer serve --model`: it wins over Settings → AI, which then shows it as fixed. */
  claudeModel?: string;
}

export class LlacerServer {
  readonly jobs = new JobQueue();
  readonly mcpTokens = new McpTokens();
  readonly tagging: BackgroundTagging;
  readonly research: ResearchRunner;
  readonly accounts: Accounts;
  readonly context: McpContext;
  readonly browserToken: string;
  readonly workerToken = randomBytes(24).toString("hex");
  readonly remote: RemoteSettings | null;
  readonly auth: RemoteAuth | null;
  readonly audit: AuditLog;
  readonly conversations: ConversationStore;
  /** Calendar events for the reminders (calendar.ts): this server's own, not a vault's. */
  readonly calendar: Calendar;
  readonly updates: Updates;
  readonly voice: Voice;
  /** Told when Settings → AI changed (the worker reads it again). */
  onAiChanged: (() => void) | null = null;
  /** Conversations whose engine state (Claude's process or history) is alive in the worker. */
  private live = new Set<string>();
  /**
   * Live conversations that Claude was told were locked (private, and the vault was locked when
   * it picked them up): how many turns came before. They're sent with the first turn after an unlock.
   */
  private missing = new Map<string, number>();
  private server: Server | null = null;
  private https: HttpsServer | null = null;
  private proxy: Server | null = null;
  private linkServer: Server | null = null;
  /** Other computers' llacer, reaching this one's vaults (POST /link). */
  readonly links: LinkServer;
  private unwatchTls: (() => void) | null = null;
  readonly vaults: VaultSet;
  private webRoot: string;
  private opts: LlacerServerOptions;
  private log: Log;
  /** When the user last did something in the web app (POST /api/activity, or a message sent). */
  private lastActivity = 0;
  /**
   * An unlock about to run out stays open (3 minutes at a time) while the user is busy: they did
   * something in the last minute, or they're waiting for a reply.
   */
  private busy = () => Date.now() - this.lastActivity < ACTIVE_MS || this.jobs.active;
  /** Keeps the guide and index files of vaults on this computer current (when a vault turns it on). */
  private guideKeepers: GuideKeeper[] = [];
  private watch = (b: { reader: { session: MemberSession }; remote?: boolean; local?: LocalVault }) => {
    b.reader.session.lockListeners.add(this.onLocked);
    if ("keepAlive" in b.reader.session) b.reader.session.keepAlive = this.busy; // vaults on this computer
    if (b.remote === false && b.local) {
      const keeper = new GuideKeeper(b.local, (msg) => this.log(msg));
      this.guideKeepers.push(keeper);
      keeper.start();
    }
  };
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
  /** The link listener's port (opts.linkListen). */
  linkPort = 0;
  /** Behind a proxy: the plain-HTTP port it forwards to. */
  proxyPort = 0;
  readonly host = "127.0.0.1";

  /**
   * `vaults`: the registered vaults (their default vault open), or one LocalVault that's already open.
   * Reads span the vaults the browser selects (the x-llacer-vaults header), else the enabled ones;
   * writes go to one vault (VaultSet.writeTarget).
   */
  constructor(vaults: VaultSet | LocalVault, opts: LlacerServerOptions = {}) {
    this.vaults = vaults instanceof LocalVault ? VaultSet.fromVault(vaults) : vaults;
    this.opts = opts;
    // One passphrase tries every open vault; the chat's tools still work on the default vault.
    this.context = opts.context ?? new McpContext(this.vaults, { unlock: new UnlockPrompt(() => this.unlockTargets(), { defaultId: () => this.vaults.defaultId, keyringDir: opts.authDir }) });
    this.browserToken = opts.browserToken ?? randomBytes(12).toString("hex");
    this.webRoot = opts.webRoot ?? WEB_DIST;
    this.remote = opts.remote ?? null;
    this.auth = this.remote ? new RemoteAuth(this.remote, { dir: opts.authDir, now: opts.clock }) : null;
    this.log = opts.log ?? logger("server");
    this.audit = opts.audit ?? new AuditLog({ log: this.log });
    this.links = new LinkServer(this.vaults, { dir: opts.authDir, audit: this.audit, log: (msg) => this.log(msg), unlockMinutes: this.remote?.unlockMinutes });
    // Conversations are kept with the default vault (a folder on this computer).
    this.conversations = new ConversationStore(this.vault, opts.conversationsDir);
    this.calendar = opts.calendar ?? new Calendar([]);
    this.updates = opts.updates ?? new Updates();
    this.voice = opts.voice ?? new Voice({ log: (msg) => this.log(msg, { level: "warn" }) });
    // Today's background review of an entry appended as written (tagging.ts).
    this.tagging = new BackgroundTagging(this.jobs, {
      opened: async (c, title) => { await this.conversations.begin(c, title); await this.conversations.setArchived(c, true); },
      stopped: (c) => this.mcpTokens.revoke(c),
    });
    this.accounts = new Accounts({
      ...opts.accounts, port: () => this.port,
      onConnected: (added, services) => this.research.accountConnected(added, services),
      onDisconnect: (sources) => this.research.accountGone(sources),
    });
    this.research = new ResearchRunner({
      ...opts.research, accounts: this.accounts, vaults: this.vaults, jobs: this.jobs, log: this.log, researchFor: (id) => this.context.researchFor(id),
      revoke: (c) => this.mcpTokens.revoke(c), lastActive: () => this.lastActivity,
    });
    this.jobs.onFinish = (job) => void this.recordTurn(job).catch((err) => this.log(`llacer: couldn't save a conversation turn: ${err.message}`, { level: "warn" }));
  }

  /** The default vault's LocalVault: where writes go unless one names another vault. */
  get vault(): LocalVault {
    return this.vaults.default().local;
  }

  private unlockTargets() {
    return this.vaults.unlockTargets();
  }

  /** Work answers' entries and to-dos say whether llacer is reviewing them in the background (or couldn't). */
  private withTagging(data: any): any {
    const mark = (x: any) => {
      const s = x && typeof x.id === "string" ? this.tagging.status(x.id) : undefined;
      return !s ? x : typeof x.todo_type === "string" ? { ...x, review: s } : { ...x, tagging: s };
    };
    if (!data || typeof data !== "object") return data;
    if (data.entry && typeof data.entry === "object") return { ...data, entry: mark(data.entry) };
    if (typeof data.id === "string" && (typeof data.todo_type === "string" || (typeof data.occurred === "string" && typeof data.rev === "string"))) return mark(data);
    const lists = ["entries", "unsplit", "todos", "later", "items"].filter((k) => Array.isArray(data[k]));
    return lists.length ? { ...data, ...Object.fromEntries(lists.map((k) => [k, data[k].map(mark)])) } : data;
  }

  /** A finished turn goes into its conversation's history (unless it didn't run: waiting for the OK to use API credits). */
  private async recordTurn(job: Job): Promise<void> {
    if (job.lane === "research") return; // not a conversation, and it holds other people's emails
    if (job.events.some((e) => e.t === "approval_needed")) return;
    await this.conversations.append(job.conversation, {
      at: new Date(job.created).toISOString(), answered: new Date(job.finished ?? Date.now()).toISOString(), text: job.text, voice: job.voice, opening: job.opening, photos: job.photos, events: compactEvents(job.events),
    });
  }

  get origin(): string { return `http://${this.host}:${this.port}`; }
  /**
   * Where the PC's browser opens the web app: localhost (the same listener as 127.0.0.1), since
   * passkeys need a host name, not an address (passkey + PIN unlock, src/core/passkey-unlock.ts).
   */
  get browserOrigin(): string { return `http://localhost:${this.port}`; }
  /** Opening this sets the session cookie; the code never appears in later URLs. */
  get launchUrl(): string { return `${this.browserOrigin}/signin?t=${this.browserToken}`; }
  get mcpUrl(): string { return `${this.origin}/mcp`; }

  /**
   * `port` is the PC's 127.0.0.1 port; behind a proxy it's the port the proxy forwards to
   * instead (a container's PORT), and 127.0.0.1 gets a free port for the worker and engines.
   */
  async start(port = 0): Promise<void> {
    const handler = (via: Listener) => (req: IncomingMessage, res: ServerResponse) => {
      this.handle(req, res, via).catch((err) => {
        if (res.headersSent) { res.end(); return; }
        // A LinkError says why a vault on another computer couldn't answer (503 while it's off).
        send(res, err instanceof HttpError || err instanceof PasskeyUnlockError ? err.status : err instanceof AuthError ? 400 : err instanceof LinkError && err.offline ? 503 : 500, { error: err.message });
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
    if (this.opts.linkListen) {
      const { host, port: linkPort } = this.opts.linkListen;
      this.linkServer = createServer(handler("link"));
      await new Promise<void>((resolve, reject) => {
        this.linkServer!.once("error", reject);
        this.linkServer!.listen(linkPort, host, resolve);
      });
      this.linkPort = (this.linkServer.address() as any).port;
    }
    for (const b of this.vaults.openVaults()) this.watch(b);
    this.vaults.onOpen = (b) => this.watch(b);
    this.context.unlock.onUnlock = (via, minutes, _vaults, passkey) => {
      if (via === "page") this.audit.record({ event: "unlock", origin: "unlock page", minutes, ...(passkey ? { method: "passkey" as const, unlock_passkey: passkey } : {}) });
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
    for (const b of this.vaults.openVaults()) {
      b.reader.session.lockListeners.delete(this.onLocked);
      if ("keepAlive" in b.reader.session) b.reader.session.keepAlive = null;
    }
    this.vaults.onOpen = null;
    for (const k of this.guideKeepers) k.stop();
    this.guideKeepers = [];
    this.unwatchTls?.();
    this.jobs.close();
    this.links.close();
    await this.voice.stop();
    const servers = [this.server, this.https, this.proxy, this.linkServer];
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

  /**
   * Speech to text on this PC (voice.ts). Any signed-in browser may send speech, a phone's too: it
   * stays between the user's own devices, and is gone once it's text. Only this PC sets it up.
   */
  private async handleVoice(req: IncomingMessage, res: ServerResponse, p: string, url: URL, who: Caller): Promise<void> {
    const local = who.where === "local";
    const settings = () => send(res, 200, { ...this.voice.settings(), editable: local });
    if (req.method === "GET" && p === "/api/voice") return settings();
    if (req.method !== "POST") throw new HttpError(404, "Not found.");
    try {
      if (p === "/api/voice/warm") {
        await this.voice.warm();
        return send(res, 200, { ok: true });
      }
      if (p === "/api/voice/transcribe") {
        const lang = url.searchParams.get("lang") ?? "en";
        if (!/^[a-z]{2,3}$/.test(lang)) throw new HttpError(400, "lang must be a language code, like en.");
        const pcm = await rawBody(req, MAX_AUDIO_BYTES, "That's more than half a minute of speech at once.");
        // The page gave up on this one (it has more to send): so does Whisper.
        const gone = new AbortController();
        res.once("close", () => gone.abort());
        const text = await this.voice.transcribe(pcm, lang, gone.signal).catch((err) => { if (!gone.signal.aborted) throw err; });
        if (text !== undefined && !res.destroyed) send(res, 200, { text });
        return;
      }
      if (!local) throw new HttpError(404, "Not found.");
      if (p === "/api/voice/cancel") this.voice.cancel();
      else if (p === "/api/voice/download") this.voice.download((await body(req)).model);
      else if (p === "/api/voice/use") await this.voice.use((await body(req)).model);
      else if (p === "/api/voice/delete") await this.voice.remove((await body(req)).model);
      else throw new HttpError(404, "Not found.");
      return settings();
    } catch (err: any) {
      throw err instanceof VoiceError ? new HttpError(409, err.message) : err;
    }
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
    // Other computers' llacer: every request is sealed with a link's key, so no host check (a
    // browser can't make one) and no cookie. Any listener; the link listener serves nothing else.
    if (p === "/link") {
      const ip = req.socket.remoteAddress ?? "";
      if (via === "local" && !isLoopback(ip)) throw new HttpError(403, "Bad host.");
      return this.links.handle(req, res, ip);
    }
    if (via === "link") throw new HttpError(404, "Not found.");
    // Only answer to our own names, so another website can't reach us by DNS rebinding.
    const who = this.caller(req, via);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    if (who.where === "remote") res.setHeader("Strict-Transport-Security", "max-age=31536000");

    // The engines, the worker, the launch link, new enrollment links and the way back from an
    // account's sign-in are for this PC only.
    const localOnly = p === "/mcp" || p.startsWith("/worker/") || p === "/signin" || p === "/api/passkeys/link" || p === "/oauth/callback";
    if (localOnly && who.where !== "local") throw new HttpError(404, "Not found.");
    // The one GET that changes something without the cookie: the system browser comes back here from
    // Google, and isn't signed in to llacer. Its `state` is the check (account-signin.ts), and the
    // page is fixed: nothing of the address is in it.
    if (p === "/oauth/callback") {
      if (req.method !== "GET") throw new HttpError(405, "Use GET.");
      const connected = await this.accounts.callback(url.searchParams).catch(() => false);
      res.writeHead(connected ? 200 : 400, {
        "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      }).end(callbackPage(connected));
      return;
    }
    // The Android app's proof that this site is its own (src/server/android.ts): public, like any site's.
    if (p === "/.well-known/assetlinks.json" && (req.method === "GET" || req.method === "HEAD")) {
      if (!this.opts.androidFingerprints?.length) throw new HttpError(404, "Not found.");
      return send(res, 200, assetLinks(this.opts.androidFingerprints));
    }
    if (p === "/mcp") return handleMcp(req, res, this.mcpTokens, this.context, (grant) => this.mcpHooks(grant), (c) => this.research.batchOf(c));
    if (p.startsWith("/worker/")) return this.handleWorker(req, res, p, url);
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
        throw new HttpError(401, who.where === "local" ? "Not signed in. Open the link `llacer serve` printed." : "Not signed in. Sign in with your passkey.");
      }
      return this.handleApi(req, res, url, who);
    }
    if (req.method === "GET" || req.method === "HEAD") return this.serveStatic(res, p);
    // Something shared to llacer (the manifest's share_target) reaches the server only when the
    // service worker didn't take it, so it's lost: open the app anyway.
    if (req.method === "POST" && p === "/share") {
      req.resume();
      res.writeHead(303, { Location: "/" }).end();
      return;
    }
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
      onResult: async (tool, args, outcome, ms) => {
        // Private data may now be in the conversation: from here on its history is encrypted.
        if (this.vault.session.unlocked || args?.private === true || JSON.stringify(args ?? {}).includes("<private>")) {
          void this.conversations.markPrivate(conversation).catch(() => {});
        }
        this.jobs.note(conversation, toolResultEvent(this.entryOwner(args, outcome), tool, args, outcome, ms));
        // Noted now, before Claude says anything about it: read-aloud stops from here (not the `unlocked` test above, which marks every call).
        if (readsPrivate(this.vault, tool, args, outcome)) this.jobs.note(conversation, { t: "private_read", tool });
        // Awaited: this may read the disk, and once Claude has the result the turn can end, which drops later notes.
        const hidden = await hidesPrivate(this.vault, tool, args, outcome).catch(() => false);
        if (hidden) this.jobs.note(conversation, { t: "unlock_needed", tool });
      },
    };
  }

  /** The vault with the entry a call wrote (default: the default vault), for its card. */
  private entryOwner(args: any, outcome: ToolOutcome): Pick<VaultReader, "getEntry" | "getTopic"> {
    const ids = [(outcome.ok ? outcome.result as any : undefined)?.id, args?.id, args?.entry_id, String(args?.event_id ?? "").split("#")[0]].filter((x): x is string => typeof x === "string" && !!x);
    return this.vaults.openVaults().find((b) => ids.some((id) => b.reader.getEntry(id)))?.reader ?? this.vault;
  }

  // --- Passkeys: enrollment (the link from `llacer passkey add`), sign-in and sign-out -------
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
      // A missing file is a 404, but Explore's and Projects' routes are the app's even with a dot in them (/explore/st.-louis).
      if (path.extname(p) && !/^\/(explore|projects|work)\//.test(p)) throw new HttpError(404, "Not found.");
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
    // Which vaults reads span: the browser's selection, else the enabled ones.
    const selection = this.selection(req);
    const view = async () => {
      await this.vaults.open(this.vaults.select(selection));
      const u = this.vaults.view(selection);
      await u.refresh();
      return u;
    };

    // `llacer passkey add` from the PC's web app (its "Add a device" QR code). Local only (above),
    // behind the launch-link cookie and the CSRF header. The link is a secret: it's never logged.
    if (POST && p === "/api/passkeys/link") {
      if (who.where !== "local") throw new HttpError(404, "Not found.");
      if (!this.remote) throw new HttpError(400, "Remote access isn't set up (LLACER_PUBLIC_ORIGIN). See docs/remote-access.md.");
      const { name } = await body(req);
      const { token, expires } = await createEnrollment({ name: typeof name === "string" && name.trim() ? name.trim().slice(0, 60) : undefined, dir: this.opts.authDir, now: this.opts.clock?.() });
      return send(res, 200, { url: `${this.remote.origin}/enroll#${token}`, expires: new Date(expires).toISOString(), minutes: ENROLL_MINUTES });
    }
    // Settings → Devices, as `llacer passkey list`. Removing one stays with the command line.
    if (GET && p === "/api/passkeys") {
      if (who.where !== "local") throw new HttpError(404, "Not found.");
      const out: DevicesResponse = { devices: listPasskeys(this.opts.authDir).map(({ name, created, last_used }) => ({ name, created, last_used })) };
      return send(res, 200, out);
    }
    if (GET && p === "/api/context") {
      const u = await view();
      await v.refresh();
      const read = u.vaultIds();
      const tiers = read.map((id) => this.vaults.reader(id)).filter((x) => x.config.recipient);
      const open = tiers.filter((x) => x.session.unlocked);
      const ctx: ContextResponse = {
        now: localIso(),
        private_tier: !tiers.length ? "not set up" : tiers.every((x) => x.session.unlocked) ? "unlocked" : "locked",
        unlock_seconds_left: open.length ? Math.min(...open.map((x) => x.session.remaining)) : 0, // the first to lock again
        counts: { entries: u.allEntries(false).length, topics: u.allTopics().length, tags: Object.keys(u.tags.tags).length },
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
        vaults: this.vaultStatuses(read, who),
        default_vault: this.vaults.defaultId,
        selection: read,
        ...(who.where === "local" ? { research: { waiting: await this.research.waiting() } } : {}),
        ...(who.where === "local" && this.updates.available ? { update: this.updates.available } : {}),
      };
      return send(res, 200, ctx);
    }
    // Settings → AI and About: any signed-in browser reads them, this PC changes them.
    if (p === "/api/settings/ai") {
      const local = who.where === "local";
      if (req.method === "PATCH" && local) {
        try {
          await saveAiSettings(await body(req), this.opts.claudeModel);
        } catch (err: any) {
          throw err instanceof AiSettingsError ? new HttpError(400, err.message) : err;
        }
        this.onAiChanged?.();
      } else if (!GET) throw new HttpError(404, "Not found.");
      return send(res, 200, { ...aiSettings(this.opts.claudeModel), editable: local });
    }
    // Settings → Notifications: likewise.
    if (p === "/api/settings/reminders") {
      const local = who.where === "local";
      if (req.method === "PATCH" && local) {
        const { hours } = await body(req);
        if (hours !== null && !(typeof hours === "number" && hours > 0 && hours <= 168)) throw new HttpError(400, "hours must be a number from 1 to 168, or null for never.");
        if (reminderSettings().source === "env") throw new HttpError(400, "LLACER_JOURNAL_NUDGE_HOURS sets this, and wins over Settings. Unset it and restart llacer to change it here.");
        await saveReminderHours(hours);
        await this.opts.nudge?.setHours(hours);
      } else if (!GET) throw new HttpError(404, "Not found.");
      return send(res, 200, { ...reminderSettings(), editable: local } satisfies ReminderSettings);
    }
    // Settings → General: this PC only.
    if (p === "/api/startup") {
      if (who.where !== "local") throw new HttpError(404, "Not found.");
      const { startup } = this.opts;
      if (req.method === "PATCH" && startup) {
        const { on } = await body(req);
        if (typeof on !== "boolean") throw new HttpError(400, "on must be true or false.");
        await startup.set(on);
      } else if (!GET) throw new HttpError(404, "Not found.");
      return send(res, 200, { available: !!startup, on: startup?.on() ?? false } satisfies StartupSettings);
    }
    if (p === "/api/about" || p.startsWith("/api/about/")) {
      const local = who.where === "local";
      const about = () => ({ ...this.updates.about(), editable: local });
      if (GET && p === "/api/about") return send(res, 200, about());
      if (!local) throw new HttpError(404, "Not found.");
      if (req.method === "PATCH" && p === "/api/about") {
        const { auto_check } = await body(req);
        if (typeof auto_check !== "boolean") throw new HttpError(400, "auto_check must be true or false.");
        await writeAppConfig({ update_check: auto_check ? undefined : false });
        return send(res, 200, about());
      }
      if (POST && p === "/api/about/check") {
        await this.updates.check();
        return send(res, 200, about());
      }
      if (POST && p === "/api/about/install") {
        const refused = this.updates.startInstall();
        if (refused) throw new HttpError(409, refused);
        return send(res, 200, about());
      }
      throw new HttpError(404, "Not found.");
    }
    if (p === "/api/research" || p.startsWith("/api/research/")) {
      if (who.where !== "local") throw new HttpError(404, "Not found."); // it reads this PC's folders
      return this.handleResearch(req, res, p);
    }
    if (p === "/api/accounts" || p.startsWith("/api/accounts/")) {
      if (who.where !== "local") throw new HttpError(404, "Not found."); // the sign-ins stay on this PC
      return this.handleAccounts(req, res, p);
    }
    if (p === "/api/voice" || p.startsWith("/api/voice/")) return this.handleVoice(req, res, p, url, who);
    // The vault registry: list (any signed-in browser), change (this PC only).
    if (p === "/api/vaults" || p.startsWith("/api/vaults/")) return this.handleVaults(req, res, p, who, selection);
    // Connection codes for other computers (this PC only).
    if (p === "/api/links" || p.startsWith("/api/links/")) return this.handleLinks(req, res, p, who);
    // Unlock takes the passphrase from the web app's dialog. From another device it also needs a
    // passkey check (with user verification) from the last minute, and lasts the shorter remote
    // window. On this PC, without a passphrase, it opens the passphrase page instead. Either way
    // it unlocks the one LocalVault, which the chat's tools (/mcp) read too, and a request_unlock
    // waiting in a conversation carries on.
    if (p === "/api/unlock/passkey" || p.startsWith("/api/unlock/passkey")) return this.handlePasskeyUnlock(req, res, p, who);
    if (POST && p === "/api/unlock") {
      await this.vaults.open(this.vaults.select(selection));
      if (!this.vaults.openVaults().some((b) => (b.remote ? !!b.reader.config.recipient : existsSync(b.local.identityPath)))) throw new HttpError(400, "Private tier not set up. Run `llacer init`.");
      const { passphrase, vault, remember } = await body(req);
      if (vault !== undefined && (typeof vault !== "string" || !this.vaults.has(vault))) throw new HttpError(400, "No such vault.");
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
      const r = await this.context.unlock.submit(passphrase, { ...(who.where === "remote" ? { ttlMinutes: this.remote!.unlockMinutes } : {}), vault, remember: remember === true });
      if (!r.ok) {
        this.audit.record({ event: "unlock-refused", ...by, reason: r.error });
        throw new HttpError(403, r.error);
      }
      this.audit.record({ event: "unlock", ...by, minutes: r.ttl_minutes });
      const out: UnlockResponse = { status: "unlocked", private_entries: r.private_entries, ttl_minutes: r.ttl_minutes, unlocked: r.unlocked, still_locked: r.still_locked, unreachable: r.unreachable, forgotten: r.forgotten, remembered: r.remembered, can_remember: this.context.unlock.canRemember };
      return send(res, 200, out);
    }

    // Converse: suggested prompts, and what a reply's llacer: links point to.
    if (GET && p === "/api/suggestions") {
      // The selected vaults: the default one first (its story), the others' to-dos too.
      const read = (await view()).vaultIds();
      const first = read.length && !this.vaults.isRemote(read[0]) ? this.vaults.vault(read[0]) : v;
      const rest = read.filter((id) => this.vaults.reader(id) !== first).map((id) => this.vaults.reader(id));
      return send(res, 200, { items: await suggestions(first, 6, rest) });
    }
    if (GET && p === "/api/refs") {
      const u = await view();
      const list = (k: string) => (url.searchParams.get(k) ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      const ids = list("entries").slice(0, 200);
      const found = await withFacts(u, refs(u, list("topics"), ids));
      // Said only when every vault could be looked in: an entry in a closed one isn't gone.
      const missing = ids.filter((id) => !found.entries[id]);
      if (missing.length && this.vaults.defs.every((d) => !d.enabled || this.vaults.isOpen(d.id))) {
        const gone = await goneEntries(this.vaults.openVaults().map((b) => b.reader), missing).catch(() => []);
        if (gone.length) found.gone = gone;
      }
      return send(res, 200, found);
    }
    if (GET && p === "/api/peek") {
      const found = await peek(await view(), url.searchParams.get("ref") ?? "");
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
      const v = await view();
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
      if (p === "/api/explore/spine") return send(res, 200, await explore.spine(v));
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
      if (p === "/api/explore/search") return send(res, 200, await explore.search(v, q("q")));
      if (p === "/api/explore/mentions") return send(res, 200, await explore.mentions(v, q("q")));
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
      if (p === "/api/explore/people") return send(res, 200, await explore.people(v, Math.min(500, Math.max(1, Number(q("limit")) || 150))));
      throw new HttpError(404, "Not found.");
    }
    // Contacts: the record panel's contact card edits a contact record (see contact.ts). The change
    // goes to the vault that has the record; for a vault on another computer, to its server.
    if ((m = /^\/api\/contacts\/([^/]+)$/.exec(p)) && req.method === "PUT") {
      let slug: string;
      try { slug = decodeURIComponent(m[1]); } catch { throw new HttpError(400, "Bad address."); }
      await view();
      const patch = await body(req);
      let b: ReturnType<typeof this.vaults.writeTarget>;
      try {
        b = this.vaults.writeTarget({ slug, selection });
      } catch (err: any) {
        throw new HttpError(409, err.message);
      }
      try {
        return send(res, 200, this.vaults.isRemote(b.def.id) ? await this.vaults.remote(b.def.id).forward("contact", { slug, patch }) : await updateContact(b.local, slug, patch));
      } catch (err: any) {
        if (err instanceof ContactError || typeof err?.status === "number") throw new HttpError(err.status, err.message);
        throw err;
      }
    }
    // Family: a person's family tree, and the Family lens's editor (see family.ts).
    if (p === "/api/family" || p.startsWith("/api/family/")) {
      const u = await view();
      // A change goes to the vault that has the person (the default vault for a new one); for a
      // vault on another computer, to its server.
      const target = (slug: unknown) => {
        try {
          return this.vaults.writeTarget({ slug: typeof slug === "string" ? slug : undefined, selection });
        } catch (err: any) {
          throw new HttpError(409, err.message);
        }
      };
      const change = async (slug: unknown, action: "add" | "remove" | "gender", args: any, local: (v: LocalVault) => Promise<unknown>) => {
        const b = target(slug);
        try {
          return send(res, 200, this.vaults.isRemote(b.def.id) ? await this.vaults.remote(b.def.id).forward("family", { action, args }) : await local(b.local));
        } catch (err: any) {
          if (err instanceof FamilyError || typeof err?.status === "number") throw new HttpError(err.status, err.message);
          throw err;
        }
      };
      if (POST && p === "/api/family/links") { const b = await body(req); return change(b.person, "add", b, (v) => addFamilyLink(v, b)); }
      if (req.method === "DELETE" && p === "/api/family/links") { const b = await body(req); return change(b.on, "remove", b, (v) => removeFamilyLink(v, b)); }
      if ((m = /^\/api\/family\/([^/]+)\/gender$/.exec(p)) && req.method === "PUT") {
        const slug = decodeURIComponent(m[1]);
        const { gender } = await body(req);
        return change(slug, "gender", { slug, gender }, (v) => setGender(v, slug, gender));
      }
      // /api/family alone: the vault owner's (the record with relationship: self).
      if (GET && (m = /^\/api\/family(?:\/([^/]+))?$/.exec(p))) {
        let slug: string;
        try { slug = m[1] ? decodeURIComponent(m[1]) : (selfSlug(u) ?? ""); } catch { throw new HttpError(400, "Bad address."); }
        const tree = familyTree(u, slug);
        if (!tree) throw new HttpError(404, "Not found.");
        return send(res, 200, tree);
      }
      throw new HttpError(404, "Not found.");
    }
    // Work: today's log, drafts, templates, project hubs and pages, to-dos (see work.ts), across
    // the selected vaults (work-vaults.ts).
    if (p.startsWith("/api/work/")) {
      await view();
      // An entry's background review (Today, after "Append as written"), or its breakdown into
      // moments (`what: "moments"`, Today's "By when it happened"): start it (over), or stop it.
      if ((m = /^\/api\/work\/entries\/([0-9A-Z]{26})\/tagging$/.exec(p)) && (POST || req.method === "DELETE")) {
        const id = m[1];
        if (req.method === "DELETE") return send(res, 200, { stopped: this.tagging.stop(id) });
        const { vault, what } = await body(req).catch(() => ({} as any));
        if (vault !== undefined && (typeof vault !== "string" || !this.vaults.has(vault))) throw new HttpError(400, "No such vault.");
        if (what !== undefined && what !== "tag" && what !== "moments") throw new HttpError(400, "what must be tag or moments.");
        this.lastActivity = Date.now();
        await this.tagging.start(id, vault ? [vault] : selection, what);
        return send(res, 200, { tagging: this.tagging.status(id) ?? null });
      }
      // The user opening a to-do to edit it, or changing it (saving it, ticking it off, a new
      // priority, deleting it), stops llacer's look over it, so that never writes over theirs;
      // nothing starts it again.
      if ((m = /^\/api\/work\/todos\/([0-9A-Z]{26})\/review$/.exec(p)) && req.method === "DELETE") return send(res, 200, { stopped: this.tagging.stop(m[1]) });
      if ((m = /^\/api\/work\/todos\/([0-9A-Z]{26})$/.exec(p)) && (req.method === "PATCH" || req.method === "DELETE")) this.tagging.stop(m[1]);
      const r = await handleWorkAcross(this.vaults, selection, { method: req.method ?? "GET", path: p.slice("/api/work".length), query: url.searchParams, body: () => body(req) }, this.calendar);
      // A to-do just added: llacer looks it over, once, in the background (todoMessage, tagging.ts).
      const added = POST && p === "/api/work/todos" && r.status === 200 ? (r.data as WorkTodo) : undefined;
      if (added?.added) {
        await this.tagging.start(added.id, added.vault ? [added.vault] : selection, "todo")
          .catch((err) => this.log(`llacer: couldn't start looking over to-do ${added.id}: ${err.message}`, { level: "warn" }));
      }
      return send(res, r.status, r.status === 200 ? this.withTagging(r.data) : r.data);
    }
    // Health: food, exercise and weight, and the food library (see health.ts). It reads one vault on
    // this computer: the default one when it's selected, else the first selected.
    if (p === "/api/health" || p.startsWith("/api/health/")) {
      await view();
      const picked = this.vaults.select(selection).filter((b) => !this.vaults.isRemote(b.def.id));
      const b = picked.find((x) => x.def.id === this.vaults.defaultId) ?? picked[0];
      if (!b) throw new HttpError(409, "The Health view reads a vault on this computer; select one.");
      await b.local.refresh();
      // A kept photo (an entry's meal photo, a food's label), by its vault path under media/.
      if (GET && p === "/api/health/photo") {
        const rel = url.searchParams.get("path") ?? "";
        const file = rel.startsWith(`${MEDIA_DIR}/`) ? vaultPhotoPath(b.local.root, rel) : undefined;
        const type = file && photoTypeOf(file);
        if (!file || !type) throw new HttpError(400, "Not a kept photo.");
        const data = await readFile(file).catch(() => null);
        if (!data) throw new HttpError(404, "No such photo.");
        return sendPhoto(res, data, type);
      }
      const r = await handleHealth(b.local, { method: req.method ?? "GET", path: p.slice("/api/health".length), query: url.searchParams, body: () => body(req) });
      return send(res, r.status, r.data);
    }
    // Notifications on this device (Web Push): the key to subscribe with, then the subscription,
    // which belongs to this browser's passkey (or to this PC). A test sends to this device only.
    if (p === "/api/push" || p.startsWith("/api/push/")) {
      const push = this.opts.push;
      if (!push) throw new HttpError(404, "Notifications aren't available on this server.");
      const owner = who.where === "local" ? "local" : who.session!.passkey;
      if (GET && p === "/api/push") return send(res, 200, { public_key: push.publicKey });
      const b = await body(req);
      const endpoint = typeof b.subscription?.endpoint === "string" ? b.subscription.endpoint : typeof b.endpoint === "string" ? b.endpoint : "";
      if (POST && p === "/api/push/subscribe") {
        try {
          await push.subscribe(b.subscription ?? {}, owner, who.where === "local" ? "this PC" : who.session!.passkeyName);
        } catch (err: any) {
          throw new HttpError(400, err.message);
        }
        return send(res, 200, { subscribed: true });
      }
      if (POST && p === "/api/push/unsubscribe") return send(res, 200, { subscribed: false, removed: await push.unsubscribe(endpoint, owner) });
      if (POST && p === "/api/push/test") {
        if (!push.has(owner, endpoint)) throw new HttpError(400, "Notifications aren't on for this device.");
        const r = await push.send({ tag: "test", title: "llacer", body: "Notifications work on this device.", url: "/" }, { endpoint });
        if (!r.sent) throw new HttpError(502, "The push service didn't accept the notification. See llacer's log.");
        return send(res, 200, { sent: r.sent });
      }
      throw new HttpError(404, "Not found.");
    }
    if (POST && p === "/api/lock") {
      const { vault } = await body(req).catch(() => ({} as any));
      if (vault !== undefined && (typeof vault !== "string" || !this.vaults.has(vault))) throw new HttpError(400, "No such vault.");
      const by: Omit<AuditEvent, "event"> = who.where === "local" ? { origin: "local" } : { origin: "remote", ip: who.ip, passkey: who.session!.passkeyName };
      for (const b of this.vaults.openVaults()) {
        if (vault && b.def.id !== vault) continue;
        if (!b.reader.session.unlocked) continue;
        this.lockOrigin = by;
        b.reader.session.lock();
      }
      this.lockOrigin = null;
      return send(res, 200, { unlocked: false });
    }

    // The user is doing something (typing, tapping, talking): an unlock about to run out stays open.
    if (POST && p === "/api/activity") {
      this.lastActivity = Date.now();
      return send(res, 200, { ok: true });
    }

    // Photos to send with a message: uploaded first, then named in the job's `photos`.
    if (POST && p === "/api/uploads") {
      const taken = typeof req.headers["x-photo-taken"] === "string" ? req.headers["x-photo-taken"] : undefined;
      const data = await rawBody(req, MAX_PHOTO_BYTES, "The photo is over 5 MB. Send a smaller one.");
      try {
        const photo = await v.photos.stage.add(data, { taken });
        const uploaded: PhotoUploaded = { id: photo.id, type: photo.type, bytes: photo.bytes };
        return send(res, 200, uploaded);
      } catch (err: any) {
        throw err instanceof PhotoError ? new HttpError(400, err.message) : err;
      }
    }
    if (GET && (m = /^\/api\/uploads\/(p_[0-9a-f]{12})$/.exec(p))) {
      const photo = await v.photos.stage.read(m[1]);
      if (!photo) throw new HttpError(404, "That photo is no longer kept.");
      return sendPhoto(res, photo.data, photo.meta.type);
    }

    // Chat: queue a turn for the worker.
    if (POST && p === "/api/jobs") {
      this.lastActivity = Date.now();
      let job;
      try {
        const b = await body(req);
        // The turn's tools read what the page reads: its own `vaults`, else the tab's selection.
        if (b.vaults !== undefined && (!Array.isArray(b.vaults) || b.vaults.some((x: unknown) => typeof x !== "string" || !this.vaults.has(x)))) {
          throw new HttpError(400, "vaults: ids of registered vaults.");
        }
        // A message sent again after losing the server (`resend`): the turn already queued or
        // running in the conversation is the one it was waiting for.
        const pending = b.resend === true && typeof b.conversation === "string" ? this.jobs.pending(b.conversation) : undefined;
        const already = pending?.text === String(b.text ?? "").trim() ? pending : undefined;
        if (Array.isArray(b.photos)) {
          for (const id of b.photos) if (typeof id !== "string" || !(await v.photos.stage.info(id))) throw new HttpError(400, "A photo with the message is no longer here. Attach it again.");
        }
        if (already) return send(res, 200, { id: already.id, conversation: already.conversation, engine: this.jobs.engine, created: already.created, attempt: already.attempt } satisfies JobCreated);
        job = this.jobs.add({ ...b, vaults: b.vaults ?? selection });
      } catch (err: any) {
        throw err instanceof HttpError ? err : new HttpError(400, err.message);
      }
      await this.conversations.begin(job.conversation, job.opening?.ask ?? (job.text || "Photo"));
      const created: JobCreated = { id: job.id, conversation: job.conversation, engine: this.jobs.engine, created: job.created, attempt: job.attempt };
      return send(res, 200, created);
    }

    // The Assistant's history: the list, one conversation's turns, archive, delete.
    if (GET && p === "/api/conversations") {
      const items = (await this.conversations.list())
        .map((c) => (this.jobs.pending(c.id) ? { ...c, running: true } : c))
        .filter((c) => c.turns > 0 || c.running);
      return send(res, 200, { items });
    }
    // Make a conversation private by hand (it can't be made public again). Before its first message too.
    if (POST && (m = /^\/api\/conversations\/([\w-]{1,100})\/private$/.exec(p))) {
      if (!v.config.recipient) throw new HttpError(400, "The private tier isn't set up. Run `llacer init`.");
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
        const doc: ConversationDoc = { info: job ? { ...info, running: true } : info, turns, pending: job ? { job: job.id, text: job.text, voice: job.voice, opening: job.opening, photos: job.photos, created: job.created, attempt: job.attempt } : undefined };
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
    // Whether a turn is still known, and which attempt at it is running (the web app asks after losing the server).
    if (GET && (m = /^\/api\/jobs\/([^/]+)$/.exec(p))) {
      const job = this.jobs.get(m[1]);
      if (!job) throw new HttpError(404, "No such job (finished jobs are kept for an hour).");
      const state: JobState = { id: job.id, conversation: job.conversation, status: job.status, created: job.created, attempt: job.attempt };
      return send(res, 200, state);
    }
    if (GET && (m = /^\/api\/jobs\/([^/]+)\/stream$/.exec(p))) {
      if (!this.jobs.get(m[1])) throw new HttpError(404, "No such job (finished jobs are kept for an hour).");
      return this.jobs.stream(m[1], res);
    }
    throw new HttpError(404, "Not found.");
  }

  // --- Vaults ---------------------------------------------------------------------------
  /** The x-llacer-vaults header: the vaults this browser tab reads (absent: the enabled ones). */
  private selection(req: IncomingMessage): string[] | undefined {
    const raw = req.headers["x-llacer-vaults"];
    const ids = (Array.isArray(raw) ? raw.join(",") : raw ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    if (!ids.length) return undefined;
    const unknown = ids.filter((id) => !this.vaults.has(id));
    if (unknown.length) throw new HttpError(400, `No vault ${unknown.map((u) => `"${u}"`).join(", ")}.`);
    return ids;
  }

  private vaultStatuses(selected: string[], who: Caller): VaultStatus[] {
    return this.vaults.defs.map((d) => {
      const open = this.vaults.isOpen(d.id);
      const r = open ? this.vaults.reader(d.id) : undefined;
      const tier: VaultStatus["private_tier"] = !r
        ? "locked"
        : !r.config.recipient ? "not set up" : r.session.unlocked ? "unlocked" : "locked";
      return {
        id: d.id, name: d.name, color: d.color, enabled: d.enabled, default: d.id === this.vaults.defaultId,
        selected: selected.includes(d.id), open,
        private_tier: tier,
        unlock_seconds_left: r?.session.unlocked ? r.session.remaining : 0,
        counts: r ? { entries: r.allEntries(false).length, topics: r.allTopics().length, tags: Object.keys(r.tags.tags).length } : undefined,
        path: who.where === "local" ? d.path : undefined,
        exists: d.url ? this.vaults.remote(d.id).vault.ready : isVault(d.path!),
        ...(d.url ? { remote: { url: d.url, ...this.vaults.remote(d.id).vault.status } } : {}),
        ...(this.vaults.problems.has(d.id) ? { problem: this.vaults.problems.get(d.id) } : {}),
        ...(who.where === "local" ? { remembered: keyring.remembered(d.id, this.opts.authDir) } : {}),
      };
    });
  }

  /**
   * Checks a vault's passphrase before remembering it: a vault on another computer is unlocked on
   * its server over the link (and locked again at once, unless it was unlocked already); a folder
   * vault's identity file is opened with it. Throws when it's wrong or the server can't be reached.
   */
  private async checkPassphrase(id: string, passphrase: string): Promise<void> {
    const b = this.vaults.get(id);
    if (b.remote) {
      const r = this.vaults.remote(id);
      const was = r.vault.session.unlocked;
      await r.forward("unlock", { passphrase, minutes: 1 }).catch((err) => { throw new HttpError(err.status === 403 ? 400 : 502, err.status === 403 ? `That isn't the passphrase of "${b.def.name}".` : err.message); });
      if (!was) await r.forward("lock").catch(() => {});
      return;
    }
    const file = await readFile(b.local.identityPath).catch(() => { throw new HttpError(400, `"${b.def.name}" has no private tier.`); });
    await openIdentity(new Uint8Array(file), passphrase).catch(() => { throw new HttpError(400, `That isn't the passphrase of "${b.def.name}".`); });
  }

  /** Remembers a vault's passphrase (checked first), encrypted to the default vault's key. */
  private async rememberPassphrase(id: string, passphrase: string): Promise<void> {
    if (id === this.vaults.defaultId) throw new HttpError(400, "That's the default vault: its passphrase is the one you type; the others are remembered under its key.");
    if (!this.context.unlock.canRemember) throw new HttpError(400, "The default vault has no private tier, so there is no key to keep other passphrases under. Run `llacer init` for it first.");
    await this.checkPassphrase(id, passphrase);
    await this.context.unlock.remember(id, passphrase);
  }

  /**
   * GET /api/links: the connection codes made here, and the addresses other computers can use.
   * POST /api/links {name, vault}: a new one (its codes are shown once). DELETE /api/links/<id>.
   */
  private async handleLinks(req: IncomingMessage, res: ServerResponse, p: string, who: Caller): Promise<void> {
    if (who.where !== "local") throw new HttpError(404, "Not found.");
    const dir = this.opts.authDir;
    const addresses = () => linkAddresses({ publicOrigin: this.remote?.origin, linkPort: this.linkPort || undefined, linkHost: this.opts.linkListen?.host, localPort: this.port });
    if (req.method === "GET" && p === "/api/links") {
      const out: LinksResponse = { links: await listLinks(dir), addresses: addresses() };
      return send(res, 200, out);
    }
    if (req.method === "POST" && p === "/api/links") {
      const b = await body(req);
      const vault = typeof b.vault === "string" ? b.vault : this.vaults.defaultId;
      if (!this.vaults.has(vault)) throw new HttpError(400, "No such vault.");
      if (this.vaults.isRemote(vault)) throw new HttpError(400, "That vault is a copy of one on another computer. Make the code on that computer.");
      const { link, token } = await createLink({ name: typeof b.name === "string" ? b.name : "", vault, dir });
      const { key: _, ...info } = link;
      const out: LinkCreated = { link: info, codes: addresses().map((a) => ({ label: a.label, code: formatCode(a.url, token) })) };
      return send(res, 200, out);
    }
    const m = /^\/api\/links\/([^/]+)$/.exec(p);
    if (req.method === "DELETE" && m) {
      const gone = await removeLinks(decodeURIComponent(m[1]), dir);
      if (!gone.length) throw new HttpError(404, "No such link.");
      return send(res, 200, { links: await listLinks(dir), addresses: addresses() } satisfies LinksResponse);
    }
    throw new HttpError(405, "Not allowed.");
  }

  /**
   * GET /api/vaults: every registered vault. Changing the registry is for this PC only:
   * POST /api/vaults {path, name?, color?, create?} registers a folder (create: a new, empty
   * vault there, without a private tier; `llacer init` adds one); {code, name?, color?,
   * passphrase?} connects a vault on another computer (its passphrase, checked there, is
   * remembered). PATCH /api/vaults/<id> {name?, color?, enabled?}, POST /api/vaults/<id>/default,
   * DELETE /api/vaults/<id> (the files stay where they are). POST /api/vaults/<id>/passphrase
   * {passphrase} remembers a vault's passphrase (checked first); DELETE it to forget.
   */
  private async handleVaults(req: IncomingMessage, res: ServerResponse, p: string, who: Caller, selection?: string[]): Promise<void> {
    const list = (): VaultsResponse => {
      const read = this.vaults.view(selection).vaultIds();
      return { vaults: this.vaultStatuses(read, who), default_vault: this.vaults.defaultId, pinned: this.vaults.ephemeral };
    };
    if (req.method === "GET" && p === "/api/vaults") return send(res, 200, list());
    if (who.where !== "local") throw new HttpError(404, "Not found.");
    if (this.vaults.ephemeral) throw new HttpError(409, "llacer was started with --vault (or LLACER_VAULT names a folder that isn't registered), so it uses that one folder. Restart it without to manage vaults.");
    const change = async (f: () => Promise<unknown>, after?: () => Promise<unknown>, extra: object = {}) => {
      try {
        await f();
      } catch (err: any) {
        throw err instanceof HttpError ? err : new HttpError(400, err.message);
      }
      this.vaults.reload();
      await this.vaults.open();
      await after?.();
      return send(res, 200, { ...list(), ...extra });
    };
    const b = req.method === "GET" || req.method === "DELETE" ? {} : await body(req);
    const str = (x: unknown) => (typeof x === "string" && x.trim() ? x.trim() : undefined);
    if (req.method === "POST" && p === "/api/vaults" && str(b.code)) {
      // Another computer's vault, from its connection code: that server is asked first. Its
      // passphrase, if given, is checked there and remembered.
      let def: VaultDef | undefined;
      const pass = typeof b.passphrase === "string" && b.passphrase ? b.passphrase : undefined;
      return change(async () => { def = await addRemoteVault({ code: str(b.code)!, name: str(b.name), color: str(b.color) }); }, async () => {
        if (!pass || !def) return;
        try {
          await this.rememberPassphrase(def.id, pass);
        } catch (err: any) {
          throw new HttpError(err.status ?? 400, `Connected "${def.name}", but its passphrase wasn't remembered: ${err.message} Enter it when unlocking and tick Remember.`);
        }
      });
    }
    if (req.method === "POST" && p === "/api/vaults") {
      const folder = str(b.path);
      if (!folder || !path.isAbsolute(folder)) throw new HttpError(400, "Give the vault's full folder path.");
      // A new vault gets a private tier with a generated recovery passphrase (shown once): the
      // passkeys set up to unlock open it too, and so does the default vault's passphrase.
      let made: { identity: string; phrase: string } | undefined;
      let def: VaultDef | undefined;
      const extra: { recovery_phrase?: string; passkey_unlock?: boolean; remembered?: boolean } = {};
      return change(async () => {
        if (!isVault(folder)) {
          if (b.create !== true) throw new HttpError(400, `No llacer vault in ${folder}. Ask to create one, or run \`llacer init "${folder}"\`.`);
          let recipient: string | undefined;
          if (b.private !== false) {
            const kp = await generateKeypair();
            made = { identity: kp.identity, phrase: recoveryPhrase() };
            await mkdir(path.join(folder, ".llacer"), { recursive: true });
            await atomicWrite(new LocalVault(folder).identityPath, await protectIdentity(kp.identity, made.phrase));
            recipient = kp.recipient;
          }
          (await LocalVault.init(folder, { recipient })).close();
        }
        def = await addVault({ path: folder, name: str(b.name), color: str(b.color) });
      }, async () => {
        if (!made || !def) return;
        extra.recovery_phrase = made.phrase;
        await this.context.unlock.passkeys.cover(def.id, made.identity);
        extra.passkey_unlock = this.context.unlock.passkeys.any();
        extra.remembered = await this.context.unlock.remember(def.id, made.phrase).catch(() => false);
      }, extra);
    }
    const m = /^\/api\/vaults\/([^/]+)(\/default|\/passphrase)?$/.exec(p);
    if (!m || !this.vaults.has(decodeURIComponent(m[1]))) throw new HttpError(404, "No such vault.");
    const id = decodeURIComponent(m[1]);
    if (m[2] === "/passphrase") {
      if (req.method === "POST") {
        if (typeof b.passphrase !== "string" || !b.passphrase) throw new HttpError(400, "Give the passphrase.");
        await this.rememberPassphrase(id, b.passphrase);
        return send(res, 200, list());
      }
      if (req.method === "DELETE") {
        await keyring.forget(id, this.opts.authDir);
        return send(res, 200, list());
      }
      throw new HttpError(405, "Not allowed.");
    }
    if (req.method === "POST" && m[2]) {
      // The remembered passphrases follow the default vault's key: re-encrypted while the old
      // default is unlocked, forgotten otherwise (the answer says which).
      const old = this.vaults.default();
      const identity = old.local.session.unlocked ? old.local.session.key() : null;
      let recipient: string | undefined;
      if (!this.vaults.isRemote(id)) {
        await this.vaults.open([this.vaults.get(id)]);
        recipient = this.vaults.vault(id).config.recipient;
      }
      let moved: { kept: string[]; forgotten: string[] } = { kept: [], forgotten: [] };
      return change(async () => { moved = (await setDefaultVault(id, { identity, recipient })).passphrases; }, async () => {
        if (moved.forgotten.length) this.log(`llacer: the remembered passphrases of ${moved.forgotten.join(", ")} were forgotten (the default vault changed while locked); enter them again.`);
      });
    }
    if (req.method === "PATCH" && !m[2]) {
      return change(() => updateVault(id, { name: str(b.name), color: str(b.color), enabled: typeof b.enabled === "boolean" ? b.enabled : undefined }));
    }
    if (req.method === "DELETE" && !m[2]) return change(async () => { await removeVault(id); await this.context.unlock.passkeys.forgetVault(id); });
    throw new HttpError(405, "Not allowed.");
  }

  /** The passphrase given to set up a passkey: the identities it opens, or a refusal (logged). */
  private async passphraseCheck(passphrase: string, by: Omit<AuditEvent, "event">): Promise<Map<string, string>> {
    try {
      return await this.context.unlock.passphraseIdentities(passphrase);
    } catch (err) {
      this.audit.record({ event: "unlock-refused", ...by, reason: "wrong passphrase setting up a passkey" });
      throw err;
    }
  }

  /** Where a passkey ceremony happens: the PC's web app at localhost, or the public host name. */
  private passkeyRp(req: IncomingMessage, who: Caller): Rp | null {
    if (who.where === "remote") return { origin: this.remote!.origin, rpId: this.remote!.hostname };
    const port = /^localhost:(\d+)$/.exec((req.headers.host ?? "").toLowerCase())?.[1];
    return port ? { origin: `http://localhost:${port}`, rpId: "localhost" } : null;
  }

  /**
   * Passkey + PIN unlock (src/core/passkey-unlock.ts). GET /api/unlock/passkeys lists them.
   * Setting one up: POST …/passkeys/new {name} (on the PC: options to make a passkey, then
   * …/passkeys/created {response}; elsewhere: the passkey this device signed in with), then
   * …/passkeys/enroll {response, prf, pin?, passphrase, name}: the recovery passphrase is needed
   * to set one up, even while unlocked; the llacer PIN is optional. A passkey's PIN is added,
   * changed or removed with POST …/passkeys/pin/options {id}, then …/passkeys/pin {response, prf,
   * pin (current, if any), new_pin ("" removes it)}, on the passkey's own device. DELETE …/passkeys/<id> (this PC only). Unlocking:
   * POST /api/unlock/passkey/options, then /api/unlock/passkey {response, prf, pin}; from another
   * device that passkey check is the fresh one a remote unlock needs.
   */
  private async handlePasskeyUnlock(req: IncomingMessage, res: ServerResponse, p: string, who: Caller): Promise<void> {
    const unlock = this.context.unlock;
    const store = unlock.passkeys;
    const rp = this.passkeyRp(req, who);
    const by: Omit<AuditEvent, "event"> = who.where === "local" ? { origin: "local" } : { origin: "remote", ip: who.ip, passkey: who.session!.passkeyName };
    const needRp = (): Rp => {
      if (!rp) throw new HttpError(400, `Passkeys need llacer opened at localhost: ${this.browserOrigin}/`);
      return rp;
    };
    if (req.method === "GET" && p === "/api/unlock/passkeys") {
      const out: PasskeyUnlockState = {
        passkeys: store.list().filter((x) => who.where === "local" || x.rp_id === rp?.rpId).map((x) => ({ ...x, here: x.rp_id === rp?.rpId })),
        available: !!rp,
        ...(rp ? {} : { localhost_url: this.launchUrl }),
      };
      return send(res, 200, out);
    }
    if (req.method !== "POST" && req.method !== "DELETE") throw new HttpError(405, "Not allowed.");
    const b = req.method === "POST" ? await body(req) : {};
    if (req.method === "DELETE") {
      const m = /^\/api\/unlock\/passkeys\/([^/]+)$/.exec(p);
      if (!m) throw new HttpError(404, "Not found.");
      if (who.where !== "local") throw new HttpError(403, "Remove passkeys on the PC.");
      const gone = await store.remove(decodeURIComponent(m[1]));
      if (!gone.length) throw new HttpError(404, "No such passkey.");
      for (const g of gone) this.audit.record({ event: "unlock-passkey-removed", ...by, unlock_passkey: g.name });
      return send(res, 200, { removed: gone.map((g) => g.name) });
    }
    if (p === "/api/unlock/passkeys/new") {
      const r = needRp();
      // The passphrase first, so a wrong one is said before the device asks for anything.
      if (typeof b.passphrase !== "string" || !b.passphrase) throw new HttpError(400, "Type your vault passphrase: it's needed once to set up a passkey.");
      await this.passphraseCheck(b.passphrase, by);
      if (who.where === "local") {
        const step: PasskeySetupStep = { create: await store.registrationOptions(r, typeof b.name === "string" && b.name.trim() ? b.name.trim().slice(0, 60) : "this PC") };
        return send(res, 200, step);
      }
      // Another device: the passkey it signed in with.
      const cred = listPasskeys(this.opts.authDir).find((x) => x.id === who.session!.passkey);
      if (!cred) throw new HttpError(400, "Sign in again with your passkey first.");
      const step: PasskeySetupStep = { get: await store.enrollOptions(r, { id: cred.id, public_key: cred.public_key, counter: cred.counter, transports: cred.transports }) };
      return send(res, 200, step);
    }
    if (p === "/api/unlock/passkeys/created") {
      if (who.where !== "local") throw new HttpError(404, "Not found.");
      const step: PasskeySetupStep = { get: await store.verifyRegistration(b.response, needRp()) };
      return send(res, 200, step);
    }
    if (p === "/api/unlock/passkeys/enroll") {
      const r = needRp();
      await this.vaults.open(this.vaults.select());
      if (typeof b.passphrase !== "string" || !b.passphrase) throw new HttpError(400, "Type your vault passphrase: it's needed once to set up a passkey.");
      const identities = await this.passphraseCheck(b.passphrase, by);
      const name = typeof b.name === "string" && b.name.trim() ? b.name : who.where === "remote" ? who.session!.passkeyName : "This PC";
      const added = await store.enroll({ ...r, response: b.response, prf: b.prf, pin: String(b.pin ?? ""), name, identities });
      this.audit.record({ event: "unlock-passkey-added", ...by, unlock_passkey: added.name });
      return send(res, 200, { ok: true, name: added.name, vaults: [...identities.keys()] });
    }
    if (p === "/api/unlock/passkeys/pin/options") {
      if (typeof b.id !== "string") throw new HttpError(400, "Which passkey?");
      return send(res, 200, await store.pinOptions(needRp(), b.id));
    }
    if (p === "/api/unlock/passkeys/pin") {
      const changed = await store.changePin({ ...needRp(), response: b.response, prf: b.prf, pin: String(b.pin ?? ""), newPin: String(b.new_pin ?? "") });
      this.audit.record({ event: "unlock-passkey-pin", ...by, unlock_passkey: changed.name, reason: changed.pin ? "PIN set" : "PIN removed" });
      return send(res, 200, { ok: true, name: changed.name, pin: changed.pin });
    }
    if (p === "/api/unlock/passkey/options") return send(res, 200, await store.unlockOptions(needRp()));
    if (p === "/api/unlock/passkey") {
      const r = needRp();
      await this.vaults.open(this.vaults.select());
      const out = await unlock.submitPasskey({ ...r, response: b.response, prf: b.prf, pin: String(b.pin ?? ""), ...(who.where === "remote" ? { ttlMinutes: this.remote!.unlockMinutes } : {}) });
      if (!out.ok) {
        this.audit.record({ event: "unlock-refused", ...by, method: "passkey", reason: out.error });
        throw new HttpError(403, out.error);
      }
      this.audit.record({ event: "unlock", ...by, method: "passkey", unlock_passkey: out.passkey, minutes: out.ttl_minutes });
      const resp: UnlockResponse = { status: "unlocked", private_entries: out.private_entries, ttl_minutes: out.ttl_minutes, unlocked: out.unlocked, still_locked: out.still_locked, unreachable: out.unreachable, forgotten: out.forgotten, can_remember: unlock.canRemember };
      return send(res, 200, resp);
    }
    throw new HttpError(404, "Not found.");
  }

  /** Settings → Research, Accounts. No answer ever holds a token, a client id or a secret. */
  private async handleAccounts(req: IncomingMessage, res: ServerResponse, p: string): Promise<void> {
    const a = this.accounts;
    const { method } = req;
    try {
      if (method === "GET" && p === "/api/accounts") return send(res, 200, await a.view());
      if (method === "POST" && p === "/api/accounts/connect") return send(res, 200, await a.connect(await body(req)));
      let m = /^\/api\/accounts\/client\/([a-z]+)$/.exec(p);
      if (m && (method === "PUT" || method === "DELETE")) {
        await (method === "PUT" ? a.saveClient(m[1], await body(req)) : a.removeClient(m[1]));
        return send(res, 200, await a.view());
      }
      m = /^\/api\/accounts\/([0-9A-Z]{26})(\/check)?$/.exec(p);
      if (m?.[2] && method === "POST") return send(res, 200, await a.check(m[1]));
      if (m && !m[2] && method === "DELETE") return send(res, 200, await a.disconnect(m[1]));
    } catch (err) {
      throw err instanceof AccountError ? new HttpError(err.status, err.message) : err;
    }
    throw new HttpError(404, "Not found.");
  }

  /** The Research tab and Settings → Research. */
  private async handleResearch(req: IncomingMessage, res: ServerResponse, p: string): Promise<void> {
    const r = this.research;
    const POST = req.method === "POST";
    const view = async () => send(res, 200, await r.view());
    try {
      if (p === "/api/research") {
        if (req.method === "PATCH") await r.configure(await body(req));
        else if (req.method !== "GET") throw new HttpError(404, "Not found.");
        return await view();
      }
      const act = POST ? ({ run: () => r.runNow(), pause: () => r.pause(), resume: () => r.resume(), stop: () => r.cancel() } as Record<string, () => Promise<void>>)[p.slice("/api/research/".length)] : undefined;
      if (act) {
        await act();
        return await view();
      }
      if (POST && p === "/api/research/pick-folder") return send(res, 200, { folder: await r.pickFolder() });
      // GitHub accounts: the token comes in here, and never goes out again.
      if (POST && p === "/api/research/git/accounts") {
        await r.connectGit((await body(req))?.token);
        return await view();
      }
      const git = /^\/api\/research\/git\/accounts\/([a-z0-9]{1,40})(\/token|\/repos)?$/.exec(p);
      if (git) {
        const [, id, part] = git;
        if (part === "/repos" && req.method === "GET") return send(res, 200, await r.gitRepos(id));
        if (part === "/token" && req.method === "PUT") await r.reconnectGit(id, (await body(req))?.token);
        else if (!part && req.method === "PATCH") await r.chooseGit(id, (await body(req)) ?? {});
        else if (!part && req.method === "DELETE") await r.disconnectGit(id);
        else throw new HttpError(404, "Not found.");
        return await view();
      }
      const m = /^\/api\/research\/entries\/([0-9A-Z]{26})\/(keep|reject|undo|why)$/.exec(p);
      if (POST && m) {
        const { reason } = (await body(req)) ?? {};
        if (m[2] === "keep") await r.keep(m[1]);
        else if (m[2] === "undo") await r.undo(m[1]);
        else if (m[2] === "why") {
          if (typeof reason !== "string" || !reason.trim()) throw new HttpError(400, "Give a reason.");
          await r.why(m[1], reason.trim().slice(0, 300));
        } else await r.reject(m[1], typeof reason === "string" ? reason.slice(0, 300) : undefined);
        return await view();
      }
    } catch (err) {
      throw err instanceof ResearchError ? new HttpError(err.status, err.message) : err;
    }
    throw new HttpError(404, "Not found.");
  }

  // --- Worker API: the worker long-polls for jobs and posts back what Claude does ----
  private async handleWorker(req: IncomingMessage, res: ServerResponse, p: string, url: URL): Promise<void> {
    const auth = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    if (!auth || !same(auth, this.workerToken)) throw new HttpError(401, "Bad worker token.");
    let m: RegExpExecArray | null;
    const id = req.headers["x-llacer-worker"];
    const workerId = typeof id === "string" ? id : undefined;
    if (req.method === "GET" && p === "/worker/next") {
      const gone = new AbortController();
      res.on("close", () => { if (!res.writableEnded) gone.abort(); });
      const asked = url.searchParams.get("lane");
      const lane = LANE_NAMES.find((l) => l === (asked ?? "chat"));
      if (!lane) throw new HttpError(400, `No lane "${asked}".`);
      const job = await this.jobs.next(lane, { worker: workerId, gone: gone.signal });
      if (gone.signal.aborted && job) return this.jobs.requeue(job); // the worker hung up while we waited
      if (!job) { res.writeHead(204).end(); return; }
      if (lane === "research") {
        const research = this.research.jobOf(job.conversation);
        if (!research) { // its run ended while it was queued
          this.jobs.finish(job.id, false, "This research job is over.");
          res.writeHead(204).end();
          return;
        }
        return send(res, 200, { id: job.id, conversation: job.conversation, text: job.text, api_approved: job.api_approved, research, mcp: { url: this.mcpUrl, token: this.mcpTokens.issue(job.conversation, undefined, true) } } satisfies EngineJob);
      }
      const mcp = { url: this.mcpUrl, token: this.mcpTokens.issue(job.conversation, job.vaults) };
      // Claude no longer holds this conversation (it went idle, or the server restarted): send what was said.
      // It was told the start was locked: send that start once the vault is unlocked.
      let history: EngineJob["history"];
      let earlier: true | undefined;
      const c = job.conversation;
      const before = this.missing.get(c);
      if (!this.live.has(c) || before !== undefined) {
        const turns = await this.conversations.history(c).catch(() => []);
        if (turns === "locked") {
          if (!this.live.has(c)) {
            history = "locked";
            this.missing.set(c, await this.conversations.count(c));
          }
        } else {
          const shown = before === undefined ? turns : turns.slice(0, before);
          history = shown.length ? shown.map((t) => ({ opening: t.opening?.ask, text: withPhotos(t.text, t.photos), reply: replyText(t.events) })) : undefined;
          if (before !== undefined && history) earlier = true;
          this.missing.delete(c);
          // A private conversation's earlier turns go to Claude decrypted: what it says may draw on them.
          if (history && this.vault.session.unlocked && (await this.conversations.get(c))?.private) {
            this.jobs.note(c, { t: "private_read", tool: "history" });
          }
        }
        this.live.add(c);
      }
      // The photos themselves go along (the worker may be on another process); one that's gone is left out.
      const photos: EngineJob["photos"] = [];
      for (const id of job.photos ?? []) {
        const photo = await this.vault.photos.stage.read(id);
        if (photo) photos.push({ id, type: photo.meta.type, data: photo.data.toString("base64") });
      }
      return send(res, 200, { id: job.id, conversation: c, text: job.text, voice: job.voice, photos: job.photos ? photos : undefined, opening: job.opening, api_approved: job.api_approved, interrupted: job.interrupted, history, history_earlier: earlier, mcp });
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
      this.missing.delete(decodeURIComponent(m[1]));
      return send(res, 200, { ok: true });
    }
    if (req.method === "POST" && (m = /^\/worker\/jobs\/([^/]+)\/events$/.exec(p))) {
      const going = this.jobs.push(m[1], ((await body(req)).events ?? []) as JobEvent[]);
      return send(res, 200, going ? { ok: true } : { ok: true, stop: true });
    }
    // The worker is stopping mid-turn: the turn goes back in the queue, and Claude's state for
    // every conversation went with the worker, so each is sent its history next time.
    if (req.method === "POST" && (m = /^\/worker\/jobs\/([^/]+)\/interrupted$/.exec(p))) {
      if (workerId) this.jobs.leave(workerId);
      this.jobs.interrupt(m[1]);
      this.live.clear();
      this.missing.clear();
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
