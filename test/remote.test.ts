import { test } from "node:test";
import assert from "node:assert/strict";
import { X509Certificate, createECDH } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { tempVault } from "./helpers.ts";
import { selfSigned } from "./fixtures/self-signed.ts";
import { SoftAuthenticator } from "./fixtures/soft-authenticator.ts";
import { generateKeypair, protectIdentity } from "../src/core/crypto.ts";
import { UnlockPrompt } from "../src/core/unlock.ts";
import { McpContext } from "../src/mcp/tools.ts";
import { LlacerServer } from "../src/server/server.ts";
import { remoteSettings } from "../src/server/settings.ts";
import { AuditLog } from "../src/server/audit.ts";
import { RemoteAuth, createEnrollment, listPasskeys, removePasskeys } from "../src/server/auth.ts";
import { runnerScript, taskXml } from "../src/cli/service.ts";
import { PushService } from "../src/server/push.ts";

const HOST = "llacer.example.com";
const ORIGIN = `https://${HOST}`;
const PASSPHRASE = "correct horse battery";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Reply { status: number; headers: http.IncomingHttpHeaders; data: any; fingerprint?: string }

/** A request to the HTTPS listener as a phone on the LAN would make it (Host: the public name). */
function remoteRequest(port: number, ca: string[], p: string, opts: { method?: string; host?: string; cookie?: string; body?: unknown; csrf?: boolean } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const body = opts.body === undefined ? undefined : JSON.stringify(opts.body);
    const req = https.request({
      host: "127.0.0.1", port, path: p, method: opts.method ?? (body ? "POST" : "GET"), servername: HOST, ca, agent: false,
      headers: {
        host: opts.host ?? HOST,
        ...(opts.cookie ? { cookie: opts.cookie } : {}),
        ...(body ? { "content-type": "application/json" } : {}),
        ...(opts.csrf === false ? {} : { "x-llacer": "1" }),
      },
    }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (text += c));
      res.on("end", () => {
        const fingerprint = (res.socket as any).getPeerCertificate?.()?.fingerprint256;
        let data: any = text;
        try { data = JSON.parse(text); } catch { /* not JSON */ }
        resolve({ status: res.statusCode!, headers: res.headers, data, fingerprint });
      });
    });
    req.on("error", reject);
    req.end(body);
  });
}

/** A vault with a private tier, served on 127.0.0.1 over HTTP and for llacer.example.com over HTTPS. */
async function setup(env: Record<string, string> = {}, extra: { push?: (data: string) => PushService } = {}) {
  const data = await mkdtemp(path.join(os.tmpdir(), "llacer-data-"));
  process.env.LLACER_DATA = data;
  const tls = path.join(data, "tls");
  await mkdir(tls);
  const pair = selfSigned([HOST]);
  const certFile = path.join(tls, "cert.pem"), keyFile = path.join(tls, "key.pem");
  await writeFile(certFile, pair.cert);
  await writeFile(keyFile, pair.key);
  const settings = remoteSettings({ LLACER_PUBLIC_ORIGIN: ORIGIN, LLACER_TLS_CERT: certFile, LLACER_TLS_KEY: keyFile, ...env }, {})!;

  const { identity, recipient } = await generateKeypair();
  const v = await tempVault({ recipient });
  await writeFile(v.identityPath, await protectIdentity(identity, PASSPHRASE));
  await v.createEntry({ title: "Pine Lake lodge booking", occurred: "2026-07-04T10:00:00-05:00", body: "Room 12.", private: true } as any);

  const lines: string[] = [];
  const clock = { offset: 0 };
  const audit = new AuditLog({ file: path.join(data, "unlock.log"), log: (l) => lines.push(l) });
  const context = new McpContext(v, { opened: true, unlock: new UnlockPrompt(v, { open: () => {} }) });
  const server = new LlacerServer(v, {
    context, remote: settings, httpsPort: 0, httpsHost: "127.0.0.1", tlsPollMs: 50, audit,
    clock: () => Date.now() + clock.offset, log: (l) => lines.push(l), webRoot: path.join(data, "no-web"),
    push: extra.push?.(data),
  });
  await server.start(0);
  /** The certificates the "phone" trusts (a renewal adds one). */
  const ca = [pair.cert];
  const remote = (p: string, opts: Parameters<typeof remoteRequest>[3] = {}) => remoteRequest(server.httpsPort, ca, p, opts);
  const passkey = new SoftAuthenticator(ORIGIN);

  /** `llacer passkey add`, then the enrollment page on the phone. Returns the session cookie. */
  const enroll = async (name = "Maya's phone") => {
    const { token } = await createEnrollment();
    const options = (await remote("/api/auth/enroll/options", { body: { token } })).data.options;
    const res = await remote("/api/auth/enroll/verify", { body: { token, response: passkey.register(options), name } });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    return { token, cookie: String(res.headers["set-cookie"]).split(";")[0], setCookie: String(res.headers["set-cookie"]) };
  };
  /** The passkey check: signs in, or renews the check for a remote unlock. */
  const signIn = async (cookie?: string, opts: Parameters<SoftAuthenticator["assert"]>[1] = {}) => {
    const options = (await remote("/api/auth/signin/options", { body: {}, cookie })).data;
    const res = await remote("/api/auth/signin/verify", { body: { response: passkey.assert(options, opts) }, cookie });
    return { ...res, cookie: res.headers["set-cookie"] ? String(res.headers["set-cookie"]).split(";")[0] : undefined };
  };
  return {
    v, server, data, settings, certFile, keyFile, ca, remote, passkey, enroll, signIn, lines, clock,
    auditLog: async () => { await audit.settle(); return (await readFile(path.join(data, "unlock.log"), "utf8")).trim().split("\n").map((l) => JSON.parse(l)); },
    close: async () => { await server.stop(); v.close(); },
  };
}

test("remote settings: env first, then config.json; a half-done setup is an error", () => {
  assert.equal(remoteSettings({}, {}), null, "no public origin: no remote access");
  const s = remoteSettings({ LLACER_PUBLIC_ORIGIN: "https://llacer.example.com:8443/", LLACER_TLS_CERT: "c.pem" }, { tls_key: "k.pem", remote_unlock_minutes: 3 })!;
  assert.equal(s.origin, "https://llacer.example.com:8443");
  assert.equal(s.hostname, HOST);
  assert.equal(s.port, 8443);
  assert.equal(path.basename(s.key), "k.pem");
  assert.equal(s.unlockMinutes, 3);
  assert.equal(s.sessionIdleHours, 168);
  assert.equal(s.sessionMaxDays, 30);
  assert.equal(remoteSettings({ LLACER_PUBLIC_ORIGIN: ORIGIN, LLACER_TLS_CERT: "c", LLACER_TLS_KEY: "k" }, {})!.port, 443);
  assert.throws(() => remoteSettings({ LLACER_PUBLIC_ORIGIN: ORIGIN }, {}), /LLACER_TLS_CERT/);
  assert.throws(() => remoteSettings({ LLACER_TLS_CERT: "c", LLACER_TLS_KEY: "k" }, {}), /need LLACER_PUBLIC_ORIGIN/);
  assert.throws(() => remoteSettings({ LLACER_PUBLIC_ORIGIN: "http://llacer.example.com" }, {}), /https/);
  assert.throws(() => remoteSettings({ LLACER_PUBLIC_ORIGIN: "https://192.168.1.20" }, {}), /host name/);
  assert.throws(() => remoteSettings({ LLACER_PUBLIC_ORIGIN: ORIGIN, LLACER_TLS_CERT: "c", LLACER_TLS_KEY: "k", LLACER_REMOTE_UNLOCK_MINUTES: "soon" }, {}), /positive number/);
});

test("HTTPS for the public name, plain HTTP on localhost, and the certificate reloads when renewed", async () => {
  const t = await setup();
  try {
    // The PC: plain HTTP on 127.0.0.1, no certificate, the launch link as before.
    const signin = await fetch(t.server.launchUrl, { redirect: "manual" });
    assert.equal(signin.status, 303);
    const local = await fetch(`${t.server.origin}/api/context`, { headers: { cookie: String(signin.headers.get("set-cookie")).split(";")[0] } });
    assert.equal(local.status, 200);
    assert.deepEqual((await local.json()).access, { where: "local" });

    // Another device: HTTPS with the certificate for llacer.example.com, signed out at first.
    const first = await t.remote("/api/context");
    assert.equal(first.status, 401);
    assert.match(String(first.headers["strict-transport-security"]), /max-age=/);
    const auth = (await t.remote("/api/auth")).data;
    assert.deepEqual(auth, { where: "remote", signed_in: false, passkeys: 0, remote_origin: ORIGIN });
    const before = first.fingerprint;
    assert.equal(before, new X509Certificate(readFileSync(t.certFile)).fingerprint256);

    // An ACME client renews: a new certificate and key on disk are served without a restart.
    const renewed = selfSigned([HOST]);
    t.ca.push(renewed.cert);
    await writeFile(t.keyFile, renewed.key);
    await writeFile(t.certFile, renewed.cert);
    let after: string | undefined = before;
    for (let i = 0; i < 60 && after === before; i++) {
      await sleep(50);
      after = (await t.remote("/api/auth")).fingerprint;
    }
    assert.equal(after, new X509Certificate(renewed.cert).fingerprint256, "the renewed certificate is served");
    assert.ok(t.lines.some((l) => /loaded the renewed certificate/.test(l)));

    // A half-written renewal (a certificate without its key) keeps the working pair.
    await writeFile(t.certFile, selfSigned([HOST]).cert);
    await sleep(400);
    const still = await t.remote("/api/auth");
    assert.equal(still.fingerprint, after);
    assert.ok(t.lines.some((l) => /don't load yet/.test(l)));

    // A certificate for another name is served, with a warning.
    const other = selfSigned(["other.example.com"]);
    t.ca.push(other.cert);
    await writeFile(t.keyFile, other.key);
    await writeFile(t.certFile, other.cert);
    for (let i = 0; i < 40 && !t.lines.some((l) => /isn't for llacer\.example\.com/.test(l)); i++) await sleep(50);
    assert.ok(t.lines.some((l) => /isn't for llacer\.example\.com/.test(l)));
  } finally {
    await t.close();
  }
});

test("host check: only 127.0.0.1, localhost and the public name; local-only routes stay local", async () => {
  const t = await setup();
  try {
    const plain = (host: string, p = "/api/auth") => new Promise<number>((resolve) => {
      http.get(`${t.server.origin}${p}`, { headers: { host } }, (r) => { r.resume(); resolve(r.statusCode!); });
    });
    assert.equal(await plain(`127.0.0.1:${t.server.port}`), 200);
    assert.equal(await plain(`localhost:${t.server.port}`), 200);
    assert.equal(await plain("evil.example"), 403, "DNS rebinding on the PC's port");
    assert.equal(await plain(HOST), 403, "the public name is HTTPS only");
    // HTTPS with someone else's name.
    assert.equal((await t.remote("/api/auth", { host: "evil.example" })).status, 403);
    assert.equal((await t.remote("/api/auth", { host: `${HOST}:8443` })).status, 200, "a port in Host is fine");
    // The worker, the engines' MCP endpoint and the launch link aren't reachable remotely.
    for (const p of ["/mcp", "/worker/next", `/signin?t=${t.server.browserToken}`]) assert.equal((await t.remote(p)).status, 404, p);
    // The launch link's cookie means nothing remotely.
    assert.equal((await t.remote("/api/context", { cookie: `llacer=${t.server.browserToken}` })).status, 401);
    // Passkeys are for the public name only.
    const localEnroll = await fetch(`${t.server.origin}/api/auth/signin/options`, { method: "POST", headers: { "x-llacer": "1" } });
    assert.equal(localEnroll.status, 400);
    assert.match((await localEnroll.json()).error, /This PC doesn't need one/);
    assert.equal((await t.remote("/api/auth/signin/options", { body: {}, csrf: false })).status, 403, "CSRF header on auth calls too");
  } finally {
    await t.close();
  }
});

test("Settings and About: another device reads them, and changes nothing", async () => {
  const t = await setup();
  try {
    const { cookie } = await t.enroll();
    for (const p of ["/api/settings/ai", "/api/about"]) {
      assert.equal((await t.remote(p)).status, 401);
      const seen = await t.remote(p, { cookie });
      assert.deepEqual([seen.status, seen.data.editable], [200, false]);
    }
    assert.equal((await t.remote("/api/settings/ai", { method: "PATCH", body: { web: "off" }, cookie })).status, 404);
    assert.equal((await t.remote("/api/about", { method: "PATCH", body: { auto_check: false }, cookie })).status, 404);
    const reminders = await t.remote("/api/settings/reminders", { cookie });
    assert.deepEqual([reminders.status, reminders.data.editable], [200, false], "the reminder's hours: to look at");
    assert.equal((await t.remote("/api/settings/reminders", { method: "PATCH", body: { hours: null }, cookie })).status, 404);
    for (const [method, p] of [["GET", "/api/startup"], ["PATCH", "/api/startup"], ["GET", "/api/passkeys"]]) {
      assert.equal((await t.remote(p, { method, cookie, body: method === "PATCH" ? { on: true } : undefined })).status, 404, `${method} ${p}`);
    }
    // Research and its GitHub accounts: nothing at all.
    for (const [method, p] of [["GET", "/api/research"], ["POST", "/api/research/git/accounts"], ["GET", "/api/research/git/accounts/a1/repos"], ["PUT", "/api/research/git/accounts/a1/token"], ["PATCH", "/api/research/git/accounts/a1"], ["DELETE", "/api/research/git/accounts/a1"]]) {
      assert.equal((await t.remote(p, { method, cookie, body: method === "GET" || method === "DELETE" ? undefined : { token: "github_pat_x" } })).status, 404, `${method} ${p}`);
    }
    for (const p of ["/api/about/check", "/api/about/install"]) assert.equal((await t.remote(p, { body: {}, cookie })).status, 404);
  } finally {
    await t.close();
  }
});

test("enrollment link from the PC's web app: local and signed in only, never remote, never logged", async () => {
  const t = await setup();
  try {
    const local = async (opts: { cookie?: boolean; csrf?: boolean; method?: string; body?: string; host?: string } = {}) => {
      const res = await fetch(`${t.server.origin}/api/passkeys/link`, {
        method: opts.method ?? "POST", body: opts.method === "GET" ? undefined : (opts.body ?? "{}"),
        headers: {
          ...(opts.cookie === false ? {} : { cookie: `llacer=${t.server.browserToken}` }),
          ...(opts.csrf === false ? {} : { "x-llacer": "1" }),
        },
      });
      return { status: res.status, cache: res.headers.get("cache-control"), data: await res.json().catch(() => null) };
    };
    // Refused: no launch-link cookie, no CSRF header, a GET.
    assert.equal((await local({ cookie: false })).status, 401);
    assert.equal((await local({ csrf: false })).status, 403);
    assert.equal((await local({ method: "GET" })).status, 404);
    // Refused from afar, signed in with a passkey or not, with or without the launch-link cookie.
    const { cookie } = await t.enroll();
    for (const opts of [{}, { cookie }, { cookie: `llacer=${t.server.browserToken}` }, { cookie, csrf: false }]) {
      const res = await t.remote("/api/passkeys/link", { body: {}, ...opts });
      assert.equal(res.status, 404, JSON.stringify(opts));
      assert.ok(!JSON.stringify(res.data).includes("/enroll#"));
    }
    assert.equal((await t.remote("/api/passkeys/link", { method: "GET", cookie })).status, 404);
    // A DNS-rebound request on the PC's port is refused by the host check.
    const rebound = await new Promise<number>((resolve) => {
      const req = http.request(`${t.server.origin}/api/passkeys/link`, { method: "POST", headers: { host: "evil.example", cookie: `llacer=${t.server.browserToken}`, "x-llacer": "1" } }, (r) => { r.resume(); resolve(r.statusCode!); });
      req.end("{}");
    });
    assert.equal(rebound, 403);

    // On the PC, signed in: a link for the public origin, not stored by browsers or caches.
    const made = await local({ body: JSON.stringify({ name: "  June's tablet  " }) });
    assert.equal(made.status, 200);
    assert.equal(made.cache, "no-store");
    assert.equal(made.data.minutes, 10);
    const m = /^https:\/\/llacer\.example\.com\/enroll#([A-Za-z0-9_-]+)$/.exec(made.data.url);
    assert.ok(m, made.data.url);
    assert.ok(Date.parse(made.data.expires) > Date.now() + 9 * 60_000);
    // The phone opens it: the name is pre-filled, and it enrolls once.
    const token = m[1];
    const opened = await t.remote("/api/auth/enroll/options", { body: { token } });
    assert.equal(opened.data.name, "June's tablet");
    const res = await t.remote("/api/auth/enroll/verify", { body: { token, response: t.passkey.register(opened.data.options) } });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.ok(listPasskeys().some((p) => p.name === "June's tablet"));
    assert.equal((await t.remote("/api/auth/enroll/options", { body: { token } })).status, 400, "good once");
    // A new link replaces the last one.
    const first = /#(.+)$/.exec((await local()).data.url)![1];
    const second = /#(.+)$/.exec((await local()).data.url)![1];
    assert.notEqual(first, second);
    assert.equal((await t.remote("/api/auth/enroll/options", { body: { token: first } })).status, 400);
    assert.equal((await t.remote("/api/auth/enroll/options", { body: { token: second } })).status, 200);
    // The link is a secret: not in the server's output or the audit log.
    const logged = t.lines.join("\n") + JSON.stringify(await t.auditLog());
    for (const secret of [token, first, second]) assert.ok(!logged.includes(secret));
  } finally {
    await t.close();
  }
});

test("passkeys: enroll with the one-time link, sign in, sessions, sign out, removal", async () => {
  const t = await setup();
  try {
    assert.equal((await t.remote("/api/auth/signin/options", { body: {} })).status, 400, "no passkeys yet");
    const { token, cookie, setCookie } = await t.enroll();
    assert.match(setCookie, /^__Host-llacer=[\w-]+; HttpOnly; Secure; SameSite=Strict; Path=\/; Max-Age=2592000$/);
    const ctx = await t.remote("/api/context", { cookie });
    assert.equal(ctx.status, 200);
    assert.equal(ctx.data.access.where, "remote");
    assert.equal(ctx.data.access.passkey, "Maya's phone");
    assert.equal(ctx.data.access.unlock_minutes, 5);
    const [stored] = listPasskeys();
    assert.equal(stored.name, "Maya's phone");
    assert.ok(!JSON.stringify(stored).includes("private"), "only the public key is stored");
    assert.ok(!(await readFile(path.join(t.data, "sessions.json"), "utf8")).includes(cookie.split("=")[1]), "sessions are stored hashed");

    // The link works once.
    const again = await t.remote("/api/auth/enroll/options", { body: { token } });
    assert.equal(again.status, 400);
    assert.match(again.data.error, /expired or was already used/);
    // A bad token, and a link from another site's origin, are refused.
    const { token: t2 } = await createEnrollment();
    assert.equal((await t.remote("/api/auth/enroll/options", { body: { token: "nope" } })).status, 400);
    const opts2 = (await t.remote("/api/auth/enroll/options", { body: { token: t2 } })).data.options;
    const phished = await t.remote("/api/auth/enroll/verify", { body: { token: t2, response: new SoftAuthenticator("https://evil.example").register(opts2) } });
    assert.equal(phished.status, 400);
    assert.match(phished.data.error, /wasn't accepted/);
    assert.equal(listPasskeys().length, 1);

    // Sign in on another browser: no user verification, wrong origin, replayed challenge: refused.
    const noUv = await t.signIn(undefined, { uv: false });
    assert.equal(noUv.status, 400);
    assert.equal((await t.signIn(undefined, { origin: "https://evil.example" })).status, 400);
    const options = (await t.remote("/api/auth/signin/options", { body: {} })).data;
    const response = t.passkey.assert(options);
    const ok = await t.remote("/api/auth/signin/verify", { body: { response } });
    assert.equal(ok.status, 200);
    assert.equal((await t.remote("/api/auth/signin/verify", { body: { response } })).status, 400, "a challenge is good once");
    const laptop = String(ok.headers["set-cookie"]).split(";")[0];
    assert.equal((await t.remote("/api/context", { cookie: laptop })).status, 200);

    // Sign out ends that session only.
    const out = await t.remote("/api/auth/signout", { body: {}, cookie: laptop });
    assert.match(String(out.headers["set-cookie"]), /Max-Age=0/);
    assert.equal((await t.remote("/api/context", { cookie: laptop })).status, 401);
    assert.equal((await t.remote("/api/context", { cookie })).status, 200);

    // `llacer passkey remove` signs its browsers out.
    assert.deepEqual((await removePasskeys("maya's phone")).map((p) => p.name), ["Maya's phone"]);
    assert.equal((await t.remote("/api/context", { cookie })).status, 401);
    const events = (await t.auditLog()).map((e) => `${e.event}/${e.origin}`);
    assert.deepEqual(events, ["enroll/remote", "signin/remote", "signout/remote"]);
  } finally {
    await t.close();
  }
});

test("sessions: idle and absolute expiry; enrollment links expire after 10 minutes", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "llacer-auth-"));
  const settings = remoteSettings({ LLACER_PUBLIC_ORIGIN: ORIGIN, LLACER_TLS_CERT: "c", LLACER_TLS_KEY: "k", LLACER_SESSION_IDLE_HOURS: "2", LLACER_SESSION_MAX_DAYS: "1" }, {})!;
  let now = Date.parse("2026-10-08T09:00:00Z");
  const auth = new RemoteAuth(settings, { dir, now: () => now });
  const passkey = new SoftAuthenticator(ORIGIN);

  const { token } = await createEnrollment({ dir, now });
  now += 11 * 60_000;
  await assert.rejects(auth.enrollOptions(token), /expired/);
  const fresh = await createEnrollment({ dir, now });
  const cookie = await auth.enrollVerify(fresh.token, passkey.register(await auth.enrollOptions(fresh.token)));
  assert.ok(auth.session(cookie));
  assert.ok(auth.fresh(auth.session(cookie)!));
  now += 61_000;
  assert.ok(!auth.fresh(auth.session(cookie)!), "the passkey check counts for a minute");

  // Used every hour: alive until the absolute limit (1 day), even though it's never idle 2 hours.
  for (let h = 0; h < 23; h++) { now += 3_600_000; assert.ok(auth.session(cookie), `hour ${h}`); }
  now += 3_600_000;
  assert.equal(auth.session(cookie), null, "absolute expiry");

  // Idle for more than 2 hours: gone. Sessions survive a server restart (the file).
  const c2 = await auth.signInVerify(passkey.assert(await auth.signInOptions()));
  await auth.settle();
  const restarted = new RemoteAuth(settings, { dir, now: () => now });
  assert.ok(restarted.session(c2), "kept across restarts");
  now += 2 * 3_600_000 + 1;
  assert.equal(restarted.session(c2), null, "idle expiry");
});

test("remote unlock: a fresh passkey check, then the passphrase; a shorter window; every unlock and lock logged", async () => {
  const t = await setup({ LLACER_REMOTE_UNLOCK_MINUTES: String(0.4 / 60) }); // 400 ms, to watch it lock again
  try {
    let { cookie } = await t.enroll();
    const ctx = (await t.remote("/api/context", { cookie })).data;
    assert.ok(ctx.access.passkey_fresh_seconds > 50 && ctx.access.passkey_fresh_seconds <= 60);

    // A minute later the sign-in no longer counts: the passkey is needed again first.
    t.clock.offset = 61_000;
    const stale = await t.remote("/api/unlock", { body: { passphrase: PASSPHRASE }, cookie });
    assert.equal(stale.status, 403);
    assert.equal(stale.data.passkey_needed, true);
    assert.equal(t.v.session.unlocked, false);
    assert.equal((await t.remote("/api/unlock", { body: {}, cookie })).status, 400, "no PC unlock page from afar");

    // Passkey check (with user verification), then the passphrase. A wrong one is logged too.
    const check = await t.signIn(cookie);
    assert.equal(check.status, 200);
    const old = cookie;
    cookie = check.cookie!;
    assert.equal((await t.remote("/api/context", { cookie: old })).status, 401, "the check replaces the session");
    assert.equal((await t.remote("/api/unlock", { body: { passphrase: "wrong" }, cookie })).status, 403);
    const ok = await t.remote("/api/unlock", { body: { passphrase: PASSPHRASE }, cookie });
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
    assert.equal(ok.data.ttl_minutes, 0.4 / 60);
    assert.equal(t.v.session.unlocked, true);
    assert.equal(t.v.allEntries(true).length, 1);

    // The remote window runs out by itself.
    await sleep(600);
    assert.equal((await t.remote("/api/context", { cookie })).data.private_tier, "locked");

    // Lock now, from the phone; and the PC unlocks without a passkey, for the vault's own window.
    await t.signIn(cookie).then((r) => { cookie = r.cookie!; });
    assert.equal((await t.remote("/api/unlock", { body: { passphrase: PASSPHRASE }, cookie })).status, 200);
    assert.equal((await t.remote("/api/lock", { body: {}, cookie })).status, 200);
    assert.equal(t.v.session.unlocked, false);
    const signin = await fetch(t.server.launchUrl, { redirect: "manual" });
    const local = await fetch(`${t.server.origin}/api/unlock`, {
      method: "POST", body: JSON.stringify({ passphrase: PASSPHRASE }),
      headers: { cookie: String(signin.headers.get("set-cookie")).split(";")[0], "x-llacer": "1", "content-type": "application/json" },
    });
    assert.equal((await local.json()).ttl_minutes, 15);
    t.v.session.lock();

    const log = (await t.auditLog()).map((e) => [e.event, e.origin, e.passkey ?? "", e.minutes ?? "", e.ip ? "ip" : ""].join(" ").trim());
    assert.deepEqual(log, [
      "enroll remote Maya's phone  ip",
      "unlock-refused remote Maya's phone  ip",
      "unlock-refused remote Maya's phone  ip",
      `unlock remote Maya's phone ${0.4 / 60} ip`,
      "auto-lock timer",
      `unlock remote Maya's phone ${0.4 / 60} ip`,
      "lock remote Maya's phone  ip",
      "unlock local  15",
      "lock local",
    ]);
    assert.ok(t.lines.some((l) => /^\[llacer\] unlock .*\(remote, passkey "Maya's phone", /.test(l)));
  } finally {
    await t.close();
  }
});

test("remote passkey unlock: the passkey the phone signs in with, plus a PIN; the remote window; logged", async () => {
  const t = await setup();
  try {
    const { cookie } = await t.enroll();
    // Set it up: the passkey this phone signed in with is asked for its PRF secret, and the vault passphrase once.
    const { get } = (await t.remote("/api/unlock/passkeys/new", { body: { passphrase: PASSPHRASE }, cookie })).data;
    assert.deepEqual(get.allowCredentials.map((c: any) => c.id), [t.passkey.id.toString("base64url")]);
    const set = await t.remote("/api/unlock/passkeys/enroll", { body: { response: t.passkey.assert(get), prf: t.passkey.prf(get), pin: "2468", passphrase: PASSPHRASE }, cookie });
    assert.equal(set.status, 200, JSON.stringify(set.data));
    assert.equal(set.data.name, "Maya's phone");
    assert.equal(t.v.session.unlocked, false, "setting up doesn't unlock");
    assert.equal((await t.remote(`/api/unlock/passkeys/${t.passkey.id.toString("base64url")}`, { method: "DELETE", cookie })).status, 403, "removed on the PC only");

    // An hour later (no fresh sign-in): the passkey + PIN is the check, and it unlocks for the remote window.
    t.clock.offset = 3_600_000;
    const o = (await t.remote("/api/unlock/passkey/options", { body: {}, cookie })).data;
    const ok = await t.remote("/api/unlock/passkey", { body: { response: t.passkey.assert(o), prf: t.passkey.prf(o), pin: "2468" }, cookie });
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
    assert.equal(ok.data.ttl_minutes, t.settings.unlockMinutes);
    assert.equal(t.v.session.unlocked, true);
    assert.equal(t.v.allEntries(true).length, 1);
    t.v.session.lock();

    // Without user verification it isn't accepted, whatever the PIN.
    const o2 = (await t.remote("/api/unlock/passkey/options", { body: {}, cookie })).data;
    assert.equal((await t.remote("/api/unlock/passkey", { body: { response: t.passkey.assert(o2, { uv: false }), prf: t.passkey.prf(o2), pin: "2468" }, cookie })).status, 403);

    const log = (await t.auditLog()).map((e) => [e.event, e.origin, e.method ?? "", e.unlock_passkey ?? ""].join(" ").trim());
    assert.deepEqual(log, [
      "enroll remote",
      "unlock-passkey-added remote  Maya's phone",
      "unlock remote passkey Maya's phone",
      "lock local",
      "unlock-refused remote passkey",
    ]);
  } finally {
    await t.close();
  }
});

test("Explore over HTTPS: behind the passkey session, and nothing private while locked", async () => {
  const { v, remote, enroll, close } = await setup();
  try {
    await v.createEntry({ title: "Aldo Ferretti's surprise", occurred: "2025-02-14", body: "Quillfeather cake.", people: [] }, { private: true });
    for (const p of ["/api/explore/river", "/api/explore/graph", "/api/explore/search?q=room", "/api/explore/date?d=2025-02-14"]) {
      assert.equal((await remote(p)).status, 401, p);
    }
    const { cookie } = await enroll();
    const river = await remote("/api/explore/river", { cookie });
    assert.equal(river.status, 200);
    assert.equal(river.headers["cache-control"], "no-store");
    assert.deepEqual(river.data.years.map((y: any) => y.year), [2026], "the private 2025 entry isn't counted");
    assert.equal(river.data.hidden_private, 1);
    const graph = await remote("/api/explore/graph", { cookie });
    const found = await remote("/api/explore/search?q=quillfeather", { cookie });
    assert.deepEqual([found.data.hits, found.data.private_skipped], [[], true]);
    assert.deepEqual((await remote("/api/explore/date?d=2025-02-14", { cookie })).data.items, []);
    assert.doesNotMatch(JSON.stringify([river.data, graph.data, found.data.hits]), /surprise|Quillfeather|2025-02-14/);
  } finally {
    await close();
  }
});

test("push over HTTPS: a phone's subscription is its passkey's, and goes when the passkey does", async () => {
  const sent: string[] = [];
  let push!: PushService;
  const { remote, enroll, data, close } = await setup({}, {
    push: (dir) => (push = new PushService({ dir, livePasskeys: () => new Set(listPasskeys().map((p) => p.id)),
      fetch: (async (url: string) => { sent.push(url); return new Response("", { status: 201 }); }) as unknown as typeof fetch })),
  });
  try {
    const ecdh = createECDH("prime256v1"); ecdh.generateKeys();
    const subscription = { endpoint: "https://push.example/phone", keys: { p256dh: ecdh.getPublicKey().toString("base64url"), auth: Buffer.alloc(16, 1).toString("base64url") } };
    assert.equal((await remote("/api/push/subscribe", { body: { subscription } })).status, 401, "signed in only");
    const { cookie } = await enroll();
    assert.equal((await remote("/api/push", { cookie })).data.public_key, push.publicKey);
    assert.equal((await remote("/api/push/subscribe", { cookie, body: { subscription } })).status, 200);
    const [pk] = listPasskeys();
    assert.ok(push.has(pk.id, subscription.endpoint));
    const saved = JSON.parse(readFileSync(path.join(data, "push.json"), "utf8"));
    assert.equal(saved.subscriptions[0].device, "Maya's phone");
    assert.deepEqual((await remote("/api/push/test", { cookie, body: { endpoint: subscription.endpoint } })).data, { sent: 1 });

    await removePasskeys("Maya's phone");
    assert.deepEqual(await push.send({ title: "x" }), { sent: 0, dropped: 1, failed: 0 });
    assert.deepEqual(sent, ["https://push.example/phone"], "nothing goes to a removed passkey's phone");
  } finally {
    await close();
  }
});

test("Work over HTTPS: reads and edits need the passkey session, and edits the CSRF header", async () => {
  const { v, remote, enroll, close } = await setup();
  try {
    await v.upsertTopic({ type: "projects", slug: "q4-offsite", title: "Q4 offsite" });
    const { id } = await v.createEntry({ title: "Venue call", body: "Lodge has room.", project: "q4-offsite" });
    assert.equal((await remote("/api/work/today")).status, 401);
    assert.equal((await remote(`/api/work/entries/${id}`, { method: "PATCH", body: { body: "x" } })).status, 401);
    const { cookie } = await enroll();
    const e = (await remote(`/api/work/entries/${id}`, { cookie })).data;
    assert.equal(e.project, "q4-offsite");
    assert.equal((await remote(`/api/work/entries/${id}`, { cookie, method: "PATCH", body: { body: "x" }, csrf: false })).status, 403);
    const edited = await remote(`/api/work/entries/${id}`, { cookie, method: "PATCH", body: { body: "Lodge has room for 40.", expected_rev: e.rev } });
    assert.equal(edited.status, 200);
    assert.equal(edited.data.body, "Lodge has room for 40.");
    assert.equal((await remote("/api/work/projects/q4-offsite", { cookie })).data.entries, 1);
  } finally {
    await close();
  }
});

test("service: a sign-in task that runs llacer serve as the user, with no time limit", () => {
  const cmd = { node: "C:\\Program Files\\nodejs\\node.exe", script: "C:\\Users\\Maya Ortiz\\llacer\\src\\cli\\llacer.ts", args: ["--no-open", "--vault", "C:\\Users\\Maya Ortiz\\llacer-vault"], cwd: "C:\\Users\\Maya Ortiz\\llacer" };
  const script = runnerScript(cmd, "C:\\Users\\Maya Ortiz\\AppData\\Local\\llacer\\service");
  assert.match(script, /Start-Process -FilePath 'C:\\Program Files\\nodejs\\node.exe' -ArgumentList '"C:\\Users\\Maya Ortiz\\llacer\\src\\cli\\llacer.ts" serve --no-open --vault "C:\\Users\\Maya Ortiz\\llacer-vault"'/);
  assert.match(script, /-RedirectStandardOutput/);
  assert.match(script, /if \(\$p\.ExitCode -eq 0\) \{ exit 0 \}/, "restarts only after a crash");
  assert.equal(runnerScript({ ...cmd, cwd: "C:\\it's" }).includes("'C:\\it''s'"), true, "quotes are escaped");

  const xml = taskXml({ user: "PINELAKE\\maya", script: "C:\\Users\\Maya Ortiz\\AppData\\Local\\llacer\\service\\run.ps1", cwd: cmd.cwd });
  assert.match(xml, /<LogonTrigger>[\s\S]*<UserId>PINELAKE\\maya<\/UserId>/);
  assert.match(xml, /<LogonType>InteractiveToken<\/LogonType>/);
  assert.match(xml, /<RunLevel>LeastPrivilege<\/RunLevel>/);
  assert.doesNotMatch(xml, /SYSTEM|S-1-5-18|HighestAvailable/);
  assert.match(xml, /<ExecutionTimeLimit>PT0S<\/ExecutionTimeLimit>/);
  assert.match(xml, /<DisallowStartIfOnBatteries>false/);
  assert.match(xml, /-WindowStyle Hidden -ExecutionPolicy Bypass -File "C:\\Users\\Maya Ortiz\\AppData\\Local\\llacer\\service\\run.ps1"/);
  assert.equal(taskXml({ user: "a&b", script: "x", cwd: "y" }).includes("a&amp;b"), true);
});

test("PWA service worker: caches the shell, never the API; offline navigation gets the cached app", async () => {
  const source = readFileSync(new URL("../web/sw.js", import.meta.url), "utf8")
    .replace("__LLACER_VERSION__", "v1").replace("__LLACER_SHELL__", JSON.stringify(["/", "/assets/index-1.js", "/manifest.webmanifest"])).replace("__LLACER_DESKTOP__", JSON.stringify(["/assets/desktop-1.js"]));
  const stored = new Map<string, string>();
  const cache = {
    addAll: async (urls: string[]) => { for (const u of urls) stored.set(u, `cached ${u}`); },
    add: async (u: string) => { stored.set(u, `cached ${u}`); },
    match: async (req: any) => stored.get(typeof req === "string" ? req : new URL(req.url).pathname),
    put: async (req: any, res: any) => { stored.set(new URL(req.url).pathname, `cached ${await res.text()}`); },
  };
  let online = true;
  const fetched: string[] = [];
  const listeners: Record<string, (e: any) => void> = {};
  const scope: any = {
    location: new URL("https://llacer.example.com/sw.js"),
    addEventListener: (type: string, fn: any) => { listeners[type] = fn; },
    skipWaiting: async () => {}, clients: { claim: async () => {} },
    caches: { open: async () => cache, keys: async () => ["llacer-shell-old", "llacer-shell-v1"], match: async (r: string) => cache.match(r), delete: async () => true },
    fetch: async (req: any) => {
      fetched.push(new URL(req.url).pathname);
      if (!online) throw new TypeError("offline");
      return { ok: true, clone() { return this; }, text: async () => "net" };
    },
    Response: { error: () => "error" }, URL,
  };
  scope.self = scope;
  vm.runInNewContext(source, scope);
  const run = async (type: string, e: any) => {
    let waited: any, responded: any;
    listeners[type]({ ...e, waitUntil: (p: any) => { waited = p; }, respondWith: (p: any) => { responded = p; } });
    await waited;
    return responded === undefined ? undefined : await responded;
  };
  await run("install", {});
  assert.deepEqual([...stored.keys()], ["/", "/assets/index-1.js", "/manifest.webmanifest"], "what only a wide window loads isn't fetched");
  await run("message", { data: { type: "keep-desktop" } });
  assert.ok(stored.has("/assets/desktop-1.js"), "until one asks");

  const get = (p: string, mode = "cors") => run("fetch", { request: { url: `https://llacer.example.com${p}`, method: "GET", mode } });
  assert.equal(await get("/api/context"), undefined, "the API isn't touched");
  assert.equal(await get("/api/jobs/1/stream"), undefined);
  assert.equal(await run("fetch", { request: { url: "https://llacer.example.com/api/unlock", method: "POST", mode: "cors" } }), undefined);
  assert.equal(await run("fetch", { request: { url: "https://llacer.example.com/api/passkeys/link", method: "POST", mode: "cors" } }), undefined, "enrollment links aren't cached");
  assert.equal(await get("/assets/index-1.js"), "cached /assets/index-1.js");
  online = false;
  assert.equal(await get("/", "navigate"), "cached /", "offline: the cached shell");
  assert.equal(await get("/assets/font-1.woff2").catch(() => "failed"), "failed");
  assert.ok(![...stored.keys()].some((k) => k.startsWith("/api")), "nothing from the API is stored");

  // A push shows the notification it carries; tapping it opens its page in llacer's window.
  const shown: any[] = [];
  scope.registration = { showNotification: async (title: string, o: any) => { shown.push({ title, ...o }); } };
  await run("push", { data: { json: () => ({ tag: "journal", title: "Time to journal", body: "No entry for 5 hours.", url: "/?journal" }) } });
  assert.deepEqual([shown[0].title, shown[0].body, shown[0].tag, shown[0].data.url], ["Time to journal", "No entry for 5 hours.", "journal", "/?journal"]);
  const navigated: string[] = [];
  const opened: string[] = [];
  let controlled = true;
  scope.clients.openWindow = async (u: string) => { opened.push(u); };
  scope.clients.matchAll = async () => [{ url: "https://llacer.example.com/", focus: async () => {},
    navigate: async (u: string) => { if (!controlled) throw new TypeError("not controlled"); navigated.push(u); return {}; } }];
  let closed = false;
  await run("notificationclick", { notification: { data: { url: "/?journal" }, close: () => { closed = true; } } });
  assert.ok(closed);
  assert.deepEqual(navigated, ["https://llacer.example.com/?journal"]);
  await run("notificationclick", { notification: { data: { url: "https://evil.example/" }, close: () => {} } });
  assert.equal(navigated.length, 1, "a notification never opens another site");
  assert.deepEqual(opened, []);
  controlled = false;
  await run("notificationclick", { notification: { data: { url: "/" }, close: () => {} } });
  assert.deepEqual(opened, ["https://llacer.example.com/"], "a window the worker doesn't control: a new one");
});
