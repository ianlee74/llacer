// Packaging: llacer in a container behind a TLS-ending proxy (LLACER_BEHIND_PROXY), /healthz,
// and the logs. The proxy is played by plain HTTP requests carrying the headers a proxy adds.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, writeFile } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tempVault } from "./helpers.ts";
import { selfSigned } from "./fixtures/self-signed.ts";
import { SoftAuthenticator } from "./fixtures/soft-authenticator.ts";
import { generateKeypair, protectIdentity } from "../src/core/crypto.ts";
import { UnlockPrompt } from "../src/core/unlock.ts";
import { McpContext } from "../src/mcp/tools.ts";
import { LlacerServer } from "../src/server/server.ts";
import { remoteSettings } from "../src/server/settings.ts";
import { AuditLog } from "../src/server/audit.ts";
import { createEnrollment } from "../src/server/auth.ts";
import { logFormat, logger } from "../src/server/log.ts";

const HOST = "llacer.example.com";
const ORIGIN = `https://${HOST}`;
const PASSPHRASE = "correct horse battery";
const SECRET_TITLE = "Pine Lake lodge booking";
const SECRET_BODY = "Room 12, gate code 4417.";
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

interface Reply { status: number; headers: http.IncomingHttpHeaders; text: string; data: any }

/** A plain-HTTP request, as a proxy forwards it (or as anything else on the network sends it). */
function request(port: number, p: string, opts: { method?: string; headers?: Record<string, string>; body?: unknown } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const body = opts.body === undefined ? undefined : JSON.stringify(opts.body);
    const req = http.request({
      host: "127.0.0.1", port, path: p, method: opts.method ?? (body ? "POST" : "GET"), agent: false,
      headers: { ...(body ? { "content-type": "application/json" } : {}), ...opts.headers },
    }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (text += c));
      res.on("end", () => {
        let data: any = text;
        try { data = JSON.parse(text); } catch { /* not JSON */ }
        resolve({ status: res.statusCode!, headers: res.headers, text, data });
      });
    });
    req.on("error", reject);
    req.end(body);
  });
}

/** A vault with a locked private entry, served behind a (pretend) TLS-ending proxy. */
async function setup() {
  const data = await mkdtemp(path.join(os.tmpdir(), "llacer-data-"));
  process.env.LLACER_DATA = data;
  const settings = remoteSettings({ LLACER_PUBLIC_ORIGIN: ORIGIN, LLACER_BEHIND_PROXY: "true", LLACER_LISTEN_HOST: "127.0.0.1" }, {})!;
  const { identity, recipient } = await generateKeypair();
  const v = await tempVault({ recipient });
  await writeFile(v.identityPath, await protectIdentity(identity, PASSPHRASE));
  await v.createEntry({ title: SECRET_TITLE, occurred: "2026-07-04T10:00:00-05:00", body: SECRET_BODY }, { private: true });

  const lines: string[] = [];
  const log = logger("server", "json", (l) => lines.push(l));
  const audit = new AuditLog({ file: path.join(data, "unlock.log"), log });
  const context = new McpContext(v, { opened: true, unlock: new UnlockPrompt(v, { open: () => {} }) });
  const server = new LlacerServer(v, { context, remote: settings, audit, log, webRoot: path.join(data, "no-web") });
  await server.start(0);

  /** Through the proxy: the public name, X-Forwarded-Proto: https, the phone's address. */
  const proxied = (p: string, opts: { method?: string; cookie?: string; body?: unknown; csrf?: boolean; headers?: Record<string, string> } = {}) =>
    request(server.proxyPort, p, {
      method: opts.method, body: opts.body,
      headers: {
        host: HOST, "x-forwarded-proto": "https", "x-forwarded-for": "203.0.113.7",
        ...(opts.cookie ? { cookie: opts.cookie } : {}),
        ...(opts.csrf === false ? {} : { "x-llacer": "1" }),
        ...opts.headers,
      },
    });
  const passkey = new SoftAuthenticator(ORIGIN);
  const enroll = async () => {
    const { token } = await createEnrollment();
    const options = (await proxied("/api/auth/enroll/options", { body: { token } })).data.options;
    const res = await proxied("/api/auth/enroll/verify", { body: { token, response: passkey.register(options), name: "Maya's phone" } });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    return { cookie: String(res.headers["set-cookie"]).split(";")[0], setCookie: String(res.headers["set-cookie"]) };
  };
  return {
    v, server, data, lines, proxied, passkey, enroll,
    auditLog: async () => { await audit.settle(); return (await readFile(path.join(data, "unlock.log"), "utf8")).trim().split("\n").map((l) => JSON.parse(l)); },
    close: async () => { await server.stop(); v.close(); },
  };
}

test("behind a proxy: an explicit opt-in that needs the public origin and no certificate files", () => {
  const s = remoteSettings({ LLACER_PUBLIC_ORIGIN: ORIGIN, LLACER_BEHIND_PROXY: "true" }, {})!;
  assert.deepEqual(s.proxy, { host: "0.0.0.0" });
  assert.equal(s.cert, "");
  assert.equal(s.origin, ORIGIN);
  assert.deepEqual(remoteSettings({ LLACER_PUBLIC_ORIGIN: ORIGIN, LLACER_BEHIND_PROXY: "1", LLACER_LISTEN_HOST: "10.0.0.4" }, {})!.proxy, { host: "10.0.0.4" });
  assert.deepEqual(remoteSettings({ LLACER_PUBLIC_ORIGIN: ORIGIN }, { behind_proxy: true })!.proxy, { host: "0.0.0.0" }, "config.json works too");
  // Not set, or set to false: no proxy listener, so the certificate files are needed as before.
  assert.equal(remoteSettings({ LLACER_PUBLIC_ORIGIN: ORIGIN, LLACER_TLS_CERT: "c", LLACER_TLS_KEY: "k" }, {})!.proxy, null);
  assert.equal(remoteSettings({ LLACER_PUBLIC_ORIGIN: ORIGIN, LLACER_TLS_CERT: "c", LLACER_TLS_KEY: "k", LLACER_BEHIND_PROXY: "false" }, {})!.proxy, null);
  assert.throws(() => remoteSettings({ LLACER_PUBLIC_ORIGIN: ORIGIN, LLACER_BEHIND_PROXY: "0" }, {}), /LLACER_TLS_CERT/);
  assert.equal(remoteSettings({}, {}), null, "nothing set: 127.0.0.1 only");
  // A half-done or contradictory setup stops `llacer serve` at start.
  assert.throws(() => remoteSettings({ LLACER_BEHIND_PROXY: "true" }, {}), /needs LLACER_PUBLIC_ORIGIN/);
  assert.throws(() => remoteSettings({ LLACER_PUBLIC_ORIGIN: ORIGIN, LLACER_BEHIND_PROXY: "true", LLACER_TLS_CERT: "c", LLACER_TLS_KEY: "k" }, {}), /leave LLACER_TLS_CERT/);
  assert.throws(() => remoteSettings({ LLACER_PUBLIC_ORIGIN: ORIGIN, LLACER_BEHIND_PROXY: "maybe" }, {}), /true or false/);
  assert.throws(() => remoteSettings({ LLACER_LISTEN_HOST: "0.0.0.0" }, {}), /for LLACER_BEHIND_PROXY/);
  assert.throws(() => remoteSettings({ LLACER_PUBLIC_ORIGIN: ORIGIN, LLACER_TLS_CERT: "c", LLACER_TLS_KEY: "k", LLACER_LISTEN_HOST: "0.0.0.0" }, {}), /for LLACER_BEHIND_PROXY/);
  assert.throws(() => remoteSettings({ LLACER_PUBLIC_ORIGIN: "http://llacer.example.com", LLACER_BEHIND_PROXY: "true" }, {}), /https/);
});

test("behind a proxy: the public name over HTTPS only, never 'this PC', and local-only routes stay local", async () => {
  const t = await setup();
  try {
    const { server, proxied } = t;
    assert.notEqual(server.proxyPort, server.port, "the worker's 127.0.0.1 listener is separate");
    assert.equal((await proxied("/api/auth")).data.where, "remote");
    assert.match(String((await proxied("/api/auth")).headers["strict-transport-security"]), /max-age=/);

    // The host check: only the public name, whatever the proxy forwards.
    for (const host of ["evil.example", "127.0.0.1", `127.0.0.1:${server.proxyPort}`, "localhost", "[::1]"]) {
      assert.equal((await proxied("/api/auth", { headers: { host } })).status, 403, host);
    }
    // The request must have reached the proxy over HTTPS (the nearest proxy's value counts).
    assert.equal((await proxied("/api/auth", { headers: { "x-forwarded-proto": "" } })).status, 403);
    assert.equal((await proxied("/api/auth", { headers: { "x-forwarded-proto": "http" } })).status, 403);
    assert.equal((await proxied("/api/auth", { headers: { "x-forwarded-proto": "https, http" } })).status, 403, "a client can't vouch for itself");
    assert.equal((await proxied("/api/auth", { headers: { "x-forwarded-proto": "http, https" } })).status, 200);
    const direct = await request(server.proxyPort, "/api/auth", { headers: { host: HOST } });
    assert.equal(direct.status, 403, "no X-Forwarded-Proto at all");
    assert.match(direct.data.error, /X-Forwarded-Proto/);

    // A sidecar proxy connects from 127.0.0.1, but the listener decides: nothing here is local.
    for (const p of ["/mcp", "/worker/next", `/signin?t=${server.browserToken}`, "/api/passkeys/link"]) {
      assert.equal((await proxied(p)).status, 404, p);
      assert.equal((await proxied(p, { headers: { authorization: `Bearer ${server.workerToken}` } })).status, 404, p);
    }
    assert.equal((await proxied("/api/context", { cookie: `llacer=${server.browserToken}` })).status, 401, "the launch link's cookie means nothing here");
    assert.equal((await proxied("/api/auth/signin/options", { body: {} })).status, 400, "no passkeys yet, but it's the passkey path");
    assert.equal((await proxied("/api/auth/signin/options", { body: {}, csrf: false })).status, 403, "CSRF header");

    // The worker and the engines keep their own 127.0.0.1 listener, and the PC rules there.
    assert.equal((await request(server.port, "/worker/next", { headers: { host: `127.0.0.1:${server.port}` } })).status, 401, "worker token needed");
    assert.equal((await request(server.port, "/api/auth", { headers: { host: HOST } })).status, 403, "the public name isn't served on 127.0.0.1");
    const signin = await fetch(server.launchUrl, { redirect: "manual" });
    assert.equal(signin.status, 303);
  } finally {
    await t.close();
  }
});

test("behind a proxy: passkeys, sessions, remote unlock and the API all work; the audit log gets the proxy's address", async () => {
  const t = await setup();
  try {
    const { proxied, v } = t;
    for (const p of ["/api/context", "/api/explore/river", "/api/work/today"]) assert.equal((await proxied(p)).status, 401, p);
    const { cookie, setCookie } = await t.enroll();
    assert.match(setCookie, /^__Host-llacer=[\w-]+; HttpOnly; Secure; SameSite=Strict; Path=\/; Max-Age=2592000$/);

    const ctx = await proxied("/api/context", { cookie });
    assert.equal(ctx.status, 200);
    assert.equal(ctx.data.access.where, "remote");
    assert.equal(ctx.data.private_tier, "locked");
    for (const p of ["/api/suggestions", "/api/explore/river", "/api/explore/graph", "/api/explore/search?q=lodge", "/api/work/today", "/api/work/todos", "/api/work/drafts", "/api/work/templates"]) {
      const r = await proxied(p, { cookie });
      assert.equal(r.status, 200, p);
      assert.doesNotMatch(r.text, /Pine Lake lodge booking|gate code/, `${p}: nothing private while locked`);
    }
    const draft = await proxied("/api/work/drafts", { cookie, body: { body: "Call Priya Raman about the venue." } });
    assert.equal(draft.status, 200, JSON.stringify(draft.data));
    assert.equal((await proxied("/api/work/drafts", { cookie, body: {}, csrf: false })).status, 403, "state changes need the CSRF header");

    // Speech to text: another device may use it (here it isn't set up), and never download, choose or delete it.
    assert.equal((await proxied("/api/voice", { cookie })).data.editable, false);
    assert.equal((await proxied("/api/voice/transcribe", { cookie, body: {} })).status, 409);
    for (const what of ["download", "use", "delete", "cancel"]) assert.equal((await proxied(`/api/voice/${what}`, { cookie, body: { model: "base.en" } })).status, 404, what);

    // A remote unlock: the passkey check is fresh from enrolling, then the passphrase.
    const unlocked = await proxied("/api/unlock", { cookie, body: { passphrase: PASSPHRASE } });
    assert.equal(unlocked.status, 200, JSON.stringify(unlocked.data));
    assert.equal(unlocked.data.ttl_minutes, 5);
    assert.equal(v.session.unlocked, true);
    assert.equal((await proxied("/api/lock", { cookie, body: {} })).status, 200);
    assert.equal(v.session.unlocked, false);

    // The audit log keeps the address the proxy saw; a client's own X-Forwarded-For is ignored.
    await proxied("/api/auth/signout", { cookie, body: {}, headers: { "x-forwarded-for": "198.51.100.1, 203.0.113.9" } });
    const log = await t.auditLog();
    assert.deepEqual(log.map((e) => `${e.event} ${e.ip}`), ["enroll 203.0.113.7", "unlock 203.0.113.7", "lock 203.0.113.7", "signout 203.0.113.9"]);
    // A header that isn't an address falls back to the connection's.
    const odd = await proxied("/api/auth/signin/verify", { body: { response: {} }, headers: { "x-forwarded-for": "<script>" } });
    assert.equal(odd.status, 400);
  } finally {
    await t.close();
  }
});

test("/healthz: up or not, the same for everyone, and nothing about the vault", async () => {
  const t = await setup();
  try {
    const { server, proxied, v } = t;
    // A probe addresses the container by IP, with no proxy headers.
    const probe = (port: number, host: string, method = "GET") => request(port, "/healthz", { method, headers: { host } });
    const first = await probe(server.proxyPort, "10.0.0.12:8080");
    assert.equal(first.status, 200);
    assert.deepEqual(first.data, { status: "ok" });
    assert.equal(first.headers["cache-control"], "no-store");
    assert.equal(first.headers["set-cookie"], undefined);
    assert.equal((await probe(server.port, `127.0.0.1:${server.port}`)).text, first.text, "Docker's HEALTHCHECK, inside the container");
    assert.equal((await probe(server.port, "evil.example")).status, 403, "the PC's port keeps its host check");
    assert.equal((await probe(server.proxyPort, "10.0.0.12", "POST")).status, 405);
    const head = await probe(server.proxyPort, "10.0.0.12", "HEAD");
    assert.equal(head.status, 200);
    assert.equal(head.text, "");

    // Signed in, unlocked, more entries: byte for byte the same answer.
    const { cookie } = await t.enroll();
    await v.createEntry({ title: "Theo's recital", body: "June drove." });
    assert.equal((await proxied("/api/unlock", { cookie, body: { passphrase: PASSPHRASE } })).status, 200);
    assert.equal((await proxied("/healthz", { cookie })).text, first.text);
    assert.equal((await probe(server.proxyPort, HOST)).text, first.text);
    v.session.lock();
    assert.equal((await probe(server.proxyPort, HOST)).text, first.text);

    // The vault's folder gone (an unmounted volume): 503, still saying nothing else.
    const config = v.configPath;
    await rename(config, config + ".away");
    try {
      const down = await probe(server.proxyPort, "10.0.0.12");
      assert.equal(down.status, 503);
      assert.deepEqual(down.data, { status: "unavailable" });
    } finally {
      await rename(config + ".away", config);
    }
  } finally {
    await t.close();
  }
});

test("/healthz on the HTTPS listener answers probes by IP too", async () => {
  const data = await mkdtemp(path.join(os.tmpdir(), "llacer-data-"));
  process.env.LLACER_DATA = data;
  const tls = path.join(data, "tls");
  await mkdir(tls);
  const pair = selfSigned([HOST]);
  await writeFile(path.join(tls, "cert.pem"), pair.cert);
  await writeFile(path.join(tls, "key.pem"), pair.key);
  const remote = remoteSettings({ LLACER_PUBLIC_ORIGIN: ORIGIN, LLACER_TLS_CERT: path.join(tls, "cert.pem"), LLACER_TLS_KEY: path.join(tls, "key.pem") }, {})!;
  const v = await tempVault();
  const server = new LlacerServer(v, { remote, httpsPort: 0, httpsHost: "127.0.0.1", log: () => {}, audit: new AuditLog({ file: path.join(data, "unlock.log"), log: () => {} }) });
  await server.start(0);
  try {
    const get = (p: string, host: string) => new Promise<number>((resolve, reject) => {
      https.get({ host: "127.0.0.1", port: server.httpsPort, path: p, servername: HOST, ca: [pair.cert], agent: false, headers: { host } }, (r) => { r.resume(); resolve(r.statusCode!); }).on("error", reject);
    });
    assert.equal(await get("/healthz", "10.0.0.12"), 200);
    assert.equal(await get("/api/auth", "10.0.0.12"), 403, "everything else keeps the host check");
    assert.equal(await get("/api/auth", "localhost"), 403, "the HTTPS listener is for the public name, not this PC");
    assert.equal(await get("/api/auth", HOST), 200);
  } finally {
    await server.stop();
    v.close();
  }
});

test("logs: JSON lines for a container, and nothing from a locked vault in them", async () => {
  assert.equal(logFormat({}), "text");
  assert.equal(logFormat({ LLACER_LOG_FORMAT: "JSON" }), "json");
  assert.throws(() => logFormat({ LLACER_LOG_FORMAT: "xml" }), /text or json/);
  const text: string[] = [];
  logger("server", "text", (l) => text.push(l))("llacer: started", { port: 1 });
  assert.deepEqual(text, ["llacer: started"]);

  const t = await setup();
  try {
    const { proxied } = t;
    const { cookie } = await t.enroll();
    // Reads while locked, a wrong passphrase, a right one, reads while unlocked, a lock.
    for (const p of ["/api/context", "/api/explore/river", "/api/explore/search?q=lodge", "/api/work/today", "/healthz"]) await proxied(p, { cookie });
    await proxied("/api/unlock", { cookie, body: { passphrase: "not the passphrase" } });
    await proxied("/api/unlock", { cookie, body: { passphrase: PASSPHRASE } });
    for (const p of ["/api/explore/search?q=lodge", "/api/work/today"]) await proxied(p, { cookie });
    await proxied("/api/lock", { cookie, body: {} });

    assert.ok(t.lines.length >= 4);
    const parsed = t.lines.map((l) => JSON.parse(l));
    for (const e of parsed) {
      assert.equal(typeof e.time, "string");
      assert.ok(["info", "warn", "error"].includes(e.level));
      assert.equal(e.source, "server");
      assert.equal(typeof e.msg, "string");
    }
    assert.deepEqual(parsed.map((e) => e.event), ["enroll", "unlock-refused", "unlock", "lock"]);
    assert.equal(parsed[1].level, "warn");
    assert.equal(parsed[2].ip, "203.0.113.7");
    const all = t.lines.join("\n") + JSON.stringify(await t.auditLog());
    for (const secret of [SECRET_TITLE, SECRET_BODY, "gate code", PASSPHRASE, "not the passphrase", cookie.split("=")[1], t.server.browserToken, t.server.workerToken]) {
      assert.ok(!all.includes(secret), `logs never hold: ${secret}`);
    }
  } finally {
    await t.close();
  }
});

test("the image: node:24-slim, web/ built, Claude Code pinned, llacer serve as a non-root user, /healthz checked, no local secrets copied", () => {
  const docker = readFileSync(path.join(REPO, "Dockerfile"), "utf8");
  const froms = [...docker.matchAll(/^FROM (\S+)/gm)].map((m) => m[1]);
  assert.ok(froms.length > 0 && froms.every((f) => f === "node:24-slim"), froms.join(", "));
  assert.match(docker, /RUN npm run build/);
  assert.match(docker, /COPY --from=web \/app\/web\/dist web\/dist/);
  assert.match(docker, /^USER node$/m);
  assert.match(docker, /^HEALTHCHECK .*\n.*\/healthz/m);
  assert.match(docker, /^ENTRYPOINT \["node", "--disable-warning=ExperimentalWarning", "src\/cli\/llacer.ts"\]$/m);
  assert.match(docker, /^CMD \["serve", "--no-open"\]$/m);
  assert.match(docker, /LLACER_LOG_FORMAT=json/);
  const code = docker.split("\n").filter((l) => !l.startsWith("#")).join("\n");
  assert.doesNotMatch(code, /ANTHROPIC_API_KEY|CLAUDE_CODE_OAUTH_TOKEN|LLACER_BEHIND_PROXY|LLACER_PUBLIC_ORIGIN/, "no key, token or remote access baked in: all are the operator's choice at run time");
  assert.match(code, /npm install -g [^\n]*@anthropic-ai\/claude-code@\$\{CLAUDE_CODE_VERSION\}/, "Claude Code is in the image, at a pinned version");
  assert.match(code, /^ARG CLAUDE_CODE_VERSION=\d+\.\d+\.\d+$/m);
  const ignore = readFileSync(path.join(REPO, ".dockerignore"), "utf8").split("\n").map((l) => l.trim());
  for (const p of [".env", "*.pem", "*.key", ".git", "**/node_modules", ".claude"]) assert.ok(ignore.includes(p), p);
});
