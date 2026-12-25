// What llacer may ask of a connected account's provider is pinned here. Adding a scope, a host or a
// path is a security decision (docs/decisions/0156-connected-accounts.md), not a fix for a failing test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { AccountExpired } from "../src/core/accounts.ts";
import { AccountApi, AccountApiError, ENDPOINTS, READS, SCOPES } from "../src/server/account-api.ts";

const TOKEN = "access-secret-token";
const PROFILE = "https://gmail.googleapis.com/gmail/v1/users/me/threads";
type Answer = Response | (() => Response) | Error;

/** An AccountApi whose provider gives these answers, the last one again and again. */
function api(...answers: Answer[]) {
  const asked: { url: string; init: RequestInit }[] = [];
  const waits: number[] = [];
  const fake = (async (url: string, init: RequestInit) => {
    asked.push({ url, init });
    const a = answers.length > 1 ? answers.shift()! : answers[0];
    if (a instanceof Error) throw a;
    return typeof a === "function" ? a() : a;
  }) as unknown as typeof fetch;
  return { asked, waits, api: new AccountApi({ fetch: fake, sleep: async (ms) => { waits.push(ms); }, now: () => 0 }) };
}
const reply = (status: number, data: unknown = {}, headers: Record<string, string> = {}) => () => new Response(JSON.stringify(data), { status, headers });
const google = (status: number, reason: string) => reply(status, { error: { code: status, message: `about ${TOKEN}`, errors: [{ reason }] } });

test("account api: the scopes are exactly these, and only read", () => {
  assert.deepEqual(SCOPES, {
    google: {
      who: ["openid", "email"],
      services: {
        gmail: "https://www.googleapis.com/auth/gmail.readonly",
        calendar: "https://www.googleapis.com/auth/calendar.readonly",
        google_contacts: "https://www.googleapis.com/auth/contacts.readonly",
      },
    },
  });
});

test("account api: the hosts, paths and addresses are exactly these", () => {
  assert.deepEqual(READS.map((r) => [r.host, r.path.source]), [
    ["gmail.googleapis.com", "^\\/gmail\\/v1\\/users\\/me\\/threads(\\/[\\w-]+)?$"],
    ["www.googleapis.com", "^\\/calendar\\/v3\\/(users\\/me\\/calendarList|calendars\\/[^/]+\\/events(\\/[^/]+)?)$"],
    ["people.googleapis.com", "^\\/v1\\/(people\\/me\\/connections|contactGroups)$"],
  ]);
  assert.deepEqual(Object.values(ENDPOINTS).flatMap((e) => [e.signin, e.token, e.revoke]), [
    "https://accounts.google.com/o/oauth2/v2/auth", "https://oauth2.googleapis.com/token", "https://oauth2.googleapis.com/revoke",
  ]);
});

test("account api: it refuses any other address before asking, and only ever GETs", async () => {
  const x = api(reply(200, { ok: 1 }));
  for (const bad of [
    "http://gmail.googleapis.com/gmail/v1/users/me/threads", "https://gmail.googleapis.com:8443/gmail/v1/users/me/threads", "https://gmail.googleapis.com.example.com/gmail/v1/users/me/threads",
    "https://a:b@gmail.googleapis.com/gmail/v1/users/me/threads", "https://gmail.googleapis.com/gmail/v1/users/me/messages/abc/attachments/def", "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
    "https://gmail.googleapis.com/gmail/v1/users/me/threads/abc/trash", "https://gmail.googleapis.com/gmail/v1/users/me/threads/../messages", "https://gmail.googleapis.com/gmail/v1/users/theo@example.com/threads",
    "https://www.googleapis.com/calendar/v3/calendars/primary", "https://www.googleapis.com/drive/v3/files", "https://people.googleapis.com/v1/people/me", "https://oauth2.googleapis.com/token",
  ]) await assert.rejects(x.api.get(bad, TOKEN), /doesn't read that address/, bad);
  assert.equal(x.asked.length, 0);
  await x.api.get(`${PROFILE}?maxResults=1`, TOKEN);
  await x.api.get(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent("maya@example.com")}/events`, TOKEN);
  assert.deepEqual(x.asked.map((a) => [a.init.method, a.init.redirect]), [["GET", "manual"], ["GET", "manual"]]);
});

test("account api: a redirect is refused, so the token goes nowhere else", async () => {
  const x = api(() => new Response(null, { status: 302, headers: { location: "https://example.com/" } }));
  await assert.rejects(x.api.get(PROFILE, TOKEN), /another address/);
  assert.equal(x.asked.length, 1);
});

test("account api: a busy provider is asked three times, with the wait it asks for", async () => {
  const x = api(reply(429, {}, { "retry-after": "7" }), google(403, "userRateLimitExceeded"), reply(200, { ok: 1 }));
  assert.deepEqual(await x.api.get(PROFILE, TOKEN), { ok: 1 });
  assert.deepEqual(x.waits, [7000, 2000]);
  const down = api(reply(503));
  await assert.rejects(down.api.get(PROFILE, TOKEN), /too busy/);
  assert.equal(down.asked.length, 3);
  const long = api(reply(429, {}, { "retry-after": "3600" }));
  await assert.rejects(long.api.get(PROFILE, TOKEN), /too busy/);
  assert.deepEqual([long.asked.length, long.waits], [1, []], "an hour is for another time");
});

test("account api: what's wrong is said plainly, and no error holds a token or the provider's text", async () => {
  const say = async (a: Answer, url = PROFILE) => api(a).api.get(url, TOKEN).then(() => assert.fail("it worked"), (e: Error) => e);
  const errors = [
    [await say(google(403, "accessNotConfigured")), "Turn on the Gmail API in your Google Cloud project."],
    [await say(reply(403, { error: { details: [{ reason: "SERVICE_DISABLED" }] } }), "https://people.googleapis.com/v1/contactGroups"), "Turn on the People API in your Google Cloud project."],
    [await say(google(403, "insufficientPermissions")), "Not allowed. Reconnect to allow it."],
    [await say(google(400, "failedPrecondition")), "Google refused to answer (Gmail API, error 400)."],
    [await say(new TypeError(`fetch failed for ${TOKEN}`)), "llacer couldn't reach Google."],
    [await say(() => new Response("x".repeat(26_000_000))), "That's more than llacer reads at once."],
  ] as const;
  for (const [err, text] of errors) {
    assert.ok(err instanceof AccountApiError);
    assert.equal(err.message, text);
    assert.ok(!`${err.stack}${JSON.stringify(err)}${err.cause ?? ""}`.includes(TOKEN));
  }
});

test("account api: tokens: what's over is an expiry, and no network isn't", async () => {
  const client = { id: "id", secret: "hush" };
  const x = api(reply(200, { access_token: "a", expires_in: 10, refresh_token: "r2", scope: "s", id_token: "i", more: 1 }));
  assert.deepEqual(await x.api.refresh("google", client, "refresh-secret"), { access_token: "a", expires_in: 10, refresh_token: "r2", scope: "s", id_token: "i" });
  assert.equal(x.asked[0].url, "https://oauth2.googleapis.com/token");
  assert.deepEqual(Object.fromEntries(new URLSearchParams(String(x.asked[0].init.body))), { client_id: "id", client_secret: "hush", grant_type: "refresh_token", refresh_token: "refresh-secret" });
  await assert.rejects(api(reply(400, { error: "invalid_grant", error_description: "refresh-secret" })).api.refresh("google", client, "refresh-secret"), (e: Error) => e instanceof AccountExpired && !e.message.includes("refresh-secret"));
  for (const a of [reply(500, {}), new Error("offline")]) await assert.rejects(api(a).api.refresh("google", client, "x"), (e: Error) => !(e instanceof AccountExpired));
  assert.equal(await api(reply(200)).api.revoke("google", "x"), true);
  assert.equal(await api(new Error("offline")).api.revoke("google", "x"), false);
});
