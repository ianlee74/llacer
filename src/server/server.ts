// `brain serve`: one process that owns the vault and serves
//   /            the web app (web/dist), no sign-in needed: it holds no data
//   /api/*       the browser API, behind the sign-in cookie
//   /worker/*    the worker's long poll (src/agent/worker.ts), behind the worker token
//   /mcp         llacer's MCP tools for the engines, behind per-conversation tokens
// It listens on 127.0.0.1 only. Remote access (HTTPS, passkeys) comes later.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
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
import { CSRF_HEADER, type ContextResponse, type EngineId, type JobCreated, type JobEvent } from "../shared/api.ts";
import { JobQueue } from "./jobs.ts";
import { McpTokens, handleMcp, type Grant } from "./mcp-http.ts";
import { hidesPrivate, toolResultEvent } from "./tool-events.ts";
import { peek, refs, suggestions } from "./converse.ts";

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

function send(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }).end(JSON.stringify(data));
}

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
}

export class LlacerServer {
  readonly jobs = new JobQueue();
  readonly mcpTokens = new McpTokens();
  readonly context: McpContext;
  readonly browserToken: string;
  readonly workerToken = randomBytes(24).toString("hex");
  private server: Server | null = null;
  private vault: Vault;
  private webRoot: string;
  port = 0;
  readonly host = "127.0.0.1";

  /** `vault` must already be open. */
  constructor(vault: Vault, opts: LlacerServerOptions = {}) {
    this.vault = vault;
    this.context = opts.context ?? new McpContext(vault, { opened: true });
    this.browserToken = opts.browserToken ?? randomBytes(12).toString("hex");
    this.webRoot = opts.webRoot ?? WEB_DIST;
  }

  get origin(): string { return `http://${this.host}:${this.port}`; }
  /** Opening this sets the session cookie; the code never appears in later URLs. */
  get launchUrl(): string { return `${this.origin}/signin?t=${this.browserToken}`; }
  get mcpUrl(): string { return `${this.origin}/mcp`; }

  async start(port = 0): Promise<void> {
    this.server = createServer((req, res) => {
      this.handle(req, res).catch((err) => {
        if (res.headersSent) { res.end(); return; }
        send(res, err instanceof HttpError ? err.status : 500, { error: err.message });
      });
    });
    await new Promise<void>((resolve, reject) => {
      this.server!.once("error", reject);
      this.server!.listen(port, this.host, resolve);
    });
    this.port = (this.server.address() as any).port;
    const info: ServerInfo = { url: this.origin, worker_token: this.workerToken, pid: process.pid };
    await mkdir(path.dirname(serverInfoPath()), { recursive: true });
    await atomicWrite(serverInfoPath(), JSON.stringify(info, null, 2));
  }

  async stop(): Promise<void> {
    await rm(serverInfoPath(), { force: true });
    this.jobs.close();
    this.server?.closeAllConnections();
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // Only answer to our own address, so another website can't reach us by DNS rebinding.
    const host = req.headers.host ?? "";
    if (![`127.0.0.1:${this.port}`, `localhost:${this.port}`].includes(host)) throw new HttpError(403, "Bad host.");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    const url = new URL(req.url ?? "/", this.origin);
    const p = url.pathname;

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
      if (!this.authorized(req)) throw new HttpError(401, "Not signed in. Open the link `brain serve` printed.");
      if (req.method !== "GET" && req.headers[CSRF_HEADER] !== "1") throw new HttpError(403, `Missing the ${CSRF_HEADER} header.`);
      return this.handleApi(req, res, url);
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
        this.jobs.note(conversation, toolResultEvent(this.vault, tool, args, outcome));
        void hidesPrivate(this.vault, tool, args, outcome).then((hidden) => {
          if (hidden) this.jobs.note(conversation, { t: "unlock_needed", tool });
        }, () => {});
      },
    };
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
      if (path.extname(p)) throw new HttpError(404, "Not found.");
      file = path.join(this.webRoot, "index.html");
    }
    const immutable = /[\\/]assets[\\/]/.test(file.slice(this.webRoot.length));
    res.writeHead(200, {
      "Content-Type": TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream",
      "Cache-Control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
    }).end(await readFile(file));
  }

  // --- Browser API ------------------------------------------------------------------
  private async handleApi(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const v = this.vault;
    const p = url.pathname;
    const GET = req.method === "GET", POST = req.method === "POST";
    let m: RegExpExecArray | null;

    if (GET && p === "/api/context") {
      await v.refresh();
      const ctx: ContextResponse = {
        now: localIso(),
        private_tier: v.config.recipient ? (v.session.unlocked ? "unlocked" : "locked") : "not set up",
        unlock_seconds_left: v.session.remaining,
        counts: { entries: v.allEntries(false).length, topics: v.allTopics().length, tags: Object.keys(v.tags.tags).length },
        todos: await v.todos.counts() as unknown as Record<string, number>,
        engine: this.jobs.engine,
      };
      return send(res, 200, ctx);
    }
    // Unlock takes the passphrase from the web app's dialog (the server only listens on this PC
    // for now; remote unlock will need a fresh passkey check first). Without one, it opens the
    // passphrase page on this PC. Either way it unlocks the one Vault, which the chat's tools
    // (/mcp) read too, and a request_unlock waiting in a conversation carries on.
    if (POST && p === "/api/unlock") {
      if (!existsSync(v.identityPath)) throw new HttpError(400, "Private tier not set up. Run `brain init`.");
      const { passphrase } = await body(req);
      if (typeof passphrase !== "string") return send(res, 200, await this.context.unlock.request(1_000));
      const r = await this.context.unlock.submit(passphrase);
      if (!r.ok) throw new HttpError(403, r.error);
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
    if (POST && p === "/api/lock") {
      v.session.lock();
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
      const created: JobCreated = { id: job.id, conversation: job.conversation, mode: job.mode, engine: this.jobs.engine };
      return send(res, 200, created);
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
      const mcp = { url: this.mcpUrl, token: this.mcpTokens.issue(job.conversation, job.mode) };
      return send(res, 200, { id: job.id, conversation: job.conversation, mode: job.mode, text: job.text, voice: job.voice, api_approved: job.api_approved, mcp });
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
