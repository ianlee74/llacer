// Connecting an account (src/server/account-signin.ts) through the server, with a made-up Google.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { tempVault } from "./helpers.ts";
import { ALL, box, CLIENT, FakeGoogle } from "./fixtures/fake-google.ts";
import { selfSigned } from "./fixtures/self-signed.ts";
import { LlacerServer, type LlacerServerOptions } from "../src/server/server.ts";
import { remoteSettings } from "../src/server/settings.ts";
import type { AccountsResponse } from "../src/shared/api.ts";

const HOST = "llacer.example.com";

async function setup(opts: LlacerServerOptions = {}) {
  const data = process.env.LLACER_DATA = await mkdtemp(path.join(os.tmpdir(), "llacer-data-"));
  const v = await tempVault();
  const google = new FakeGoogle();
  const clock = { now: Date.now() };
  const lines: string[] = [];
  const server = new LlacerServer(v, { ...opts, webRoot: path.join(data, "no-web"), log: (msg) => lines.push(msg), accounts: { fetch: google.fetch, box, now: () => clock.now, sleep: async () => {} } });
  await server.start(0);
  const cookie = (await fetch(server.launchUrl, { redirect: "manual" })).headers.get("set-cookie")!.split(";")[0];
  const api = async (method: string, p: string, body?: unknown): Promise<{ status: number; data: any }> => {
    const res = await fetch(`${server.origin}/api${p}`, { method, headers: { cookie, "Content-Type": "application/json", "x-llacer": "1" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  const view = async (): Promise<AccountsResponse> => (await api("GET", "/accounts")).data;
  /** The system browser: no cookie, no header. */
  const browse = async (url: URL | string) => { const res = await fetch(url, { redirect: "manual" }); return { status: res.status, headers: res.headers, text: await res.text() }; };
  const register = () => api("PUT", "/accounts/client/google", CLIENT);
  const start = async (more: object = {}) => (await api("POST", "/accounts/connect", { provider: "google", services: ["gmail", "calendar", "google_contacts"], ...more })).data.url as string;
  const connect = async (more: object = {}) => { await register(); await browse(google.signIn(await start(more))); return (await view()).accounts[0]; };
  return { data, v, google, clock, lines, server, api, view, browse, register, start, connect, close: async () => { await server.research.stop(); await server.stop(); v.close(); } };
}

test("account sign-in: PKCE, state, only what's ticked; then its sources are on", async () => {
  const s = await setup();
  try {
    assert.deepEqual(await s.view(), { accounts: [], providers: { google: { registered: false } }, encrypted: true });
    const none = await s.api("POST", "/accounts/connect", { provider: "google", services: ["gmail"] });
    assert.deepEqual([none.status, none.data.error], [409, "Add your Google registration first."]);
    const wrong = await s.api("PUT", "/accounts/client/google", { ...CLIENT, id: "maya" });
    assert.deepEqual([wrong.status, wrong.data.error], [400, "That isn't a Google client ID. It ends in .apps.googleusercontent.com."]);
    assert.equal((await s.register()).data.providers.google.registered, true);
    assert.equal((await s.api("POST", "/accounts/connect", { provider: "google", services: [] })).status, 400);

    const url = new URL(await s.start({ services: ["gmail", "calendar"] }));
    const q = Object.fromEntries(url.searchParams);
    assert.equal(url.origin + url.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
    assert.equal(q.scope, `openid email ${ALL[0]} ${ALL[1]}`);
    assert.deepEqual([q.code_challenge_method, q.redirect_uri, q.response_type], ["S256", `${s.server.origin}/oauth/callback`, "code"]);
    assert.ok(Buffer.from(q.state, "base64url").length === 32 && Buffer.from(q.code_challenge, "base64url").length === 32);
    assert.deepEqual((await s.view()).providers.google.signin, { state: "waiting" });

    const page = await s.browse(s.google.signIn(url.href)); // the fake checks the verifier against the challenge
    assert.equal(page.status, 200);
    assert.match(page.text, /Connected\. You can close this tab/);
    const { accounts: [a], providers } = await s.view();
    assert.deepEqual({ ...a, id: "" }, { id: "", provider: "google", email: "maya@example.com", state: "ok", services: ["gmail", "calendar"] });
    assert.deepEqual(providers.google.signin, { state: "connected" });
    const sources = (await s.api("GET", "/research")).data.sources;
    assert.deepEqual(sources.filter((x: any) => x.on).map((x: any) => [x.id, x.account.email, x.account.state, x.connector]), [["gmail", "maya@example.com", "ok", undefined], ["calendar", "maya@example.com", "ok", undefined]]);

    // Nothing secret is in what the browser gets, the log, or in plain text in the file.
    const file = await readFile(path.join(s.data, "accounts.json"), "utf8");
    const shown = JSON.stringify([await s.view(), s.lines, page.text]);
    for (const secret of [CLIENT.id, CLIENT.secret, "refresh-", "access-", "code-", q.state]) assert.ok(!file.includes(secret) && !shown.includes(secret), secret);
  } finally { await s.close(); }
});

test("account sign-in: a state that's unknown, used or old changes nothing, and the page repeats nothing", async () => {
  const s = await setup();
  try {
    await s.register();
    const at = `${s.server.origin}/oauth/callback`;
    const bad = await s.browse(`${at}?state=%3Cscript%3Ealert(1)%3C/script%3E&code=abc&error=evil-text`);
    assert.equal(bad.status, 400);
    assert.match(bad.text, /That didn't work\. Go back to llacer and try again\./);
    assert.doesNotMatch(bad.text, /script|evil-text|abc/);
    assert.match(bad.headers.get("content-security-policy")!, /default-src 'none'/);
    assert.equal(bad.headers.get("cache-control"), "no-store");
    assert.equal((await s.browse(at)).status, 400, "no state at all");
    assert.equal(s.google.asked.length, 0, "Google wasn't asked");

    const old = s.google.signIn(await s.start());
    s.clock.now += 10 * 60_000;
    assert.deepEqual((await s.view()).providers.google.signin, { state: "failed", reason: "timeout", error: "That sign-in ran out." });
    assert.equal((await s.browse(old)).status, 400);
    const replaced = s.google.signIn(await s.start());
    const good = s.google.signIn(await s.start());
    assert.equal((await s.browse(replaced)).status, 400, "a new one takes its place");
    assert.equal(s.google.asked.length, 0);
    assert.equal((await fetch(good, { method: "POST" })).status, 405);
    assert.equal((await s.browse(good)).status, 200);
    const before = await readFile(path.join(s.data, "accounts.json"), "utf8");
    assert.equal((await s.browse(good)).status, 400, "used");
    assert.equal(await readFile(path.join(s.data, "accounts.json"), "utf8"), before);
  } finally { await s.close(); }
});

test("account sign-in: refused, a wrong secret, one service left out, nothing granted", async () => {
  const s = await setup();
  try {
    await s.register();
    const signin = async () => (await s.view()).providers.google.signin;
    const refused = new URL(s.google.signIn(await s.start()));
    refused.searchParams.delete("code");
    refused.searchParams.set("error", "access_denied");
    await s.browse(refused);
    assert.deepEqual(await signin(), { state: "failed", reason: "refused", error: "Google didn't give access. Nothing was saved." });
    s.google.tokenError = "invalid_client";
    await s.browse(s.google.signIn(await s.start()));
    assert.deepEqual(await signin(), { state: "failed", reason: "secret", error: "Google didn't accept the client secret." });
    s.google.tokenError = null;
    s.google.granted = [];
    await s.browse(s.google.signIn(await s.start()));
    assert.equal((await signin())!.reason, "refused");
    assert.equal(s.google.asked.at(-1)!.url.pathname, "/revoke", "and Google is told");
    assert.deepEqual((await s.view()).accounts, []);

    s.google.granted = [ALL[0]];
    await s.browse(s.google.signIn(await s.start()));
    assert.deepEqual((await s.view()).accounts[0].services, ["gmail"]);
    const calendar = async () => (await s.api("GET", "/research")).data.sources.find((x: any) => x.id === "calendar");
    assert.deepEqual([(await calendar()).account.state, (await calendar()).on], ["denied", false]);
    await s.api("PATCH", "/research", { sources: { calendar: { on: true } } });
    assert.equal((await calendar()).problem, "Not allowed. Reconnect to allow it.");
  } finally { await s.close(); }
});

test("account sign-in: reconnecting must be the same account, and Disconnect turns its sources off everywhere", async () => {
  const s = await setup();
  try {
    const a = await s.connect();
    assert.equal((await s.api("POST", "/accounts/connect", { provider: "google", services: ["gmail"] })).status, 409, "one per provider");
    s.google.sub = "2002";
    s.google.email = "theo@example.com";
    await s.browse(s.google.signIn(await s.start({ reconnect: a.id })));
    assert.equal((await s.view()).providers.google.signin!.error, "That's a different account. Disconnect this one first.");
    assert.equal((await s.view()).accounts[0].email, "maya@example.com");

    // What was off stays off when it's the same one.
    s.google.sub = "1001";
    s.google.email = "maya@example.com";
    await s.api("PATCH", "/research", { sources: { calendar: { on: false } } });
    await s.browse(s.google.signIn(await s.start({ reconnect: a.id })));
    const on = async () => (await s.api("GET", "/research")).data.sources.filter((x: any) => x.on).map((x: any) => x.id);
    assert.deepEqual([(await s.view()).accounts[0].id, await on()], [a.id, ["gmail", "google_contacts"]]);

    // Another vault's switches are kept in the same file.
    const file = path.join(s.data, "research.json");
    const all = JSON.parse(await readFile(file, "utf8"));
    await writeFile(file, JSON.stringify({ ...all, elsewhere: { sources: { gmail: { on: true }, git: { on: true, folders: ["x"] } } } }));
    const r = await s.api("DELETE", `/accounts/${a.id}`);
    assert.deepEqual([r.status, r.data.told, r.data.accounts], [200, true, []]);
    assert.deepEqual(await on(), []);
    assert.deepEqual(JSON.parse(await readFile(file, "utf8")).elsewhere.sources, { gmail: { on: false }, git: { on: true, folders: ["x"] } });
    assert.equal((await s.api("DELETE", `/accounts/${a.id}`)).status, 404);
    assert.equal((await s.api("PATCH", "/research", { sources: { google_contacts: { on: true } } })).status, 400, "it needs an account");
    // Google can't be told: it's forgotten all the same, and it says where to go.
    const b = await s.connect();
    const real = s.server.accounts as any;
    real.api.revoke = async () => false;
    const gone = (await s.api("DELETE", `/accounts/${b.id}`)).data;
    assert.deepEqual([gone.told, gone.manage, gone.accounts], [false, "https://myaccount.google.com/connections", []]);
  } finally { await s.close(); }
});

test("account sign-in: Check says what's wrong with each service, and an expiry says so", async () => {
  const s = await setup();
  try {
    const a = await s.connect();
    s.google.fail = (url) => (url.hostname.startsWith("people") ? 400 : undefined);
    let r = await s.api("POST", `/accounts/${a.id}/check`);
    assert.deepEqual(r.data.check, { gmail: null, calendar: null, google_contacts: "Google refused to answer (People API, error 400)." });
    // A token that's refused early is replaced, once.
    s.google.fail = () => 401;
    s.google.tokenError = "invalid_grant";
    s.clock.now += 6 * 86_400_000;
    r = await s.api("POST", `/accounts/${a.id}/check`);
    assert.match(r.data.check.gmail, /sign-in has expired/);
    assert.deepEqual([r.data.accounts[0].state, r.data.accounts[0].soon], ["expired", true], "within 8 days: the advice about Testing");
    assert.equal((await s.api("POST", "/accounts/01ARZ3NDEKTSV4RRFFQ69G5FAV/check")).status, 404);
  } finally { await s.close(); }
});

/** A request as the listener gets it, whatever Host it names. */
function ask(lib: typeof http | typeof https, port: number, p: string, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    lib.request({ host: "127.0.0.1", port, path: p, agent: false, headers, rejectUnauthorized: false } as https.RequestOptions, (res) => { res.resume(); resolve(res.statusCode!); }).on("error", reject).end();
  });
}

test("account sign-in: the way back and the settings are on this PC's own listener only", async () => {
  const proxied = await setup({ remote: remoteSettings({ LLACER_PUBLIC_ORIGIN: `https://${HOST}`, LLACER_BEHIND_PROXY: "true", LLACER_LISTEN_HOST: "127.0.0.1" }, {}), linkListen: { host: "127.0.0.1", port: 0 } });
  try {
    await proxied.register();
    const back = proxied.google.signIn(await proxied.start());
    const p = back.pathname + back.search;
    const via = { host: HOST, "x-forwarded-proto": "https" };
    assert.equal(await ask(http, proxied.server.proxyPort, p, via), 404);
    assert.equal(await ask(http, proxied.server.linkPort, p, { host: "127.0.0.1" }), 404);
    assert.equal(await ask(http, proxied.server.port, p, { host: "evil.example" }), 403, "the usual host check");
    assert.notEqual(await ask(http, proxied.server.proxyPort, "/api/accounts", via), 200);
    assert.equal(proxied.google.asked.length, 0);
    assert.equal((await proxied.browse(back)).status, 200, "it was still good here");
  } finally { await proxied.close(); }

  const dir = await mkdtemp(path.join(os.tmpdir(), "llacer-tls-"));
  const pair = selfSigned([HOST]);
  await writeFile(path.join(dir, "c.pem"), pair.cert);
  await writeFile(path.join(dir, "k.pem"), pair.key);
  const direct = await setup({ remote: remoteSettings({ LLACER_PUBLIC_ORIGIN: `https://${HOST}`, LLACER_TLS_CERT: path.join(dir, "c.pem"), LLACER_TLS_KEY: path.join(dir, "k.pem") }, {}), httpsPort: 0, httpsHost: "127.0.0.1" });
  try {
    await direct.register();
    const back = direct.google.signIn(await direct.start());
    assert.equal(await ask(https, direct.server.httpsPort, back.pathname + back.search, { host: HOST }), 404);
    assert.equal(direct.google.asked.length, 0);
    assert.equal(existsSync(path.join(direct.data, "accounts.json")), true);
  } finally { await direct.close(); }
});
