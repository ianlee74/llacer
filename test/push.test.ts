import { test } from "node:test";
import assert from "node:assert/strict";
import { createDecipheriv, createECDH, createHmac, createPublicKey, verify } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PushService, allNotifiers, encryptPush, generateVapidKeys, vapidAuthorization } from "../src/server/push.ts";

const u = (s: string) => Buffer.from(s, "base64url");

test("push: encryption matches RFC 8291's example", () => {
  // RFC 8291, section 5 and appendix A.
  const body = encryptPush(u("V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24"), {
    p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
    auth: "BTBZMqHH6r4Tts7J_aSIgg",
  }, { ephemeral: u("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"), salt: u("DGv6ra1nlYgDCS1FRnbzlw") });
  const header = u("DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8");
  const ciphertext = u("8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ");
  assert.equal(body.toString("hex"), Buffer.concat([header, ciphertext]).toString("hex"));
});

/** What a browser does with a push: decrypt it with its own private key and auth secret. */
function decrypt(body: Buffer, uaPrivate: Buffer, uaPublic: Buffer, auth: Buffer): string {
  const salt = body.subarray(0, 16), idlen = body[20], asPublic = body.subarray(21, 21 + idlen), ct = body.subarray(21 + idlen);
  const h = (k: Uint8Array, d: Uint8Array) => createHmac("sha256", k).update(d).digest();
  const ecdh = createECDH("prime256v1"); ecdh.setPrivateKey(uaPrivate);
  const ikm = h(h(auth, ecdh.computeSecret(asPublic)), Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic, Buffer.from([1])]));
  const prk = h(salt, ikm);
  const cek = h(prk, Buffer.from("Content-Encoding: aes128gcm\0\x01")).subarray(0, 16);
  const nonce = h(prk, Buffer.from("Content-Encoding: nonce\0\x01")).subarray(0, 12);
  const d = createDecipheriv("aes-128-gcm", cek, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  assert.equal(plain[plain.length - 1], 2);
  return plain.subarray(0, -1).toString();
}

function browser() {
  const ecdh = createECDH("prime256v1"); ecdh.generateKeys();
  const auth = Buffer.alloc(16, 7);
  return { priv: ecdh.getPrivateKey(), pub: ecdh.getPublicKey(), auth, keys: { p256dh: ecdh.getPublicKey().toString("base64url"), auth: auth.toString("base64url") } };
}

test("push: VAPID's JWT is for the endpoint's origin and verifies with the public key", () => {
  const keys = generateVapidKeys();
  const header = vapidAuthorization("https://fcm.googleapis.com/fcm/send/abc", keys, "https://llacer.example.com", Date.UTC(2026, 0, 1));
  const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(header)!;
  assert.ok(m);
  const claims = JSON.parse(u(m[2]).toString());
  assert.equal(claims.aud, "https://fcm.googleapis.com");
  assert.equal(claims.sub, "https://llacer.example.com");
  assert.equal(claims.exp, Date.UTC(2026, 0, 1) / 1000 + 12 * 3600);
  assert.equal(m[4], keys.publicKey);
  const pub = u(keys.publicKey);
  const key = createPublicKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: pub.subarray(1, 33).toString("base64url"), y: pub.subarray(33).toString("base64url") } });
  assert.ok(verify("sha256", Buffer.from(`${m[1]}.${m[2]}`), { key, dsaEncoding: "ieee-p1363" }, u(m[3])));
});

test("push: sends to live subscriptions, drops gone ones and those of removed passkeys", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "llacer-push-"));
  try {
    const phone = browser(), old = browser(), removed = browser();
    const calls: { url: string; headers: Record<string, string>; body: Buffer }[] = [];
    const fetchStub = (async (url: string, init: RequestInit) => {
      calls.push({ url, headers: init.headers as Record<string, string>, body: init.body as Buffer });
      return new Response("", { status: url.includes("old") ? 410 : 201 });
    }) as unknown as typeof fetch;
    const push = new PushService({ dir, subject: "https://llacer.example.com", fetch: fetchStub, livePasskeys: () => new Set(["pk-phone", "pk-old"]) });
    await push.subscribe({ endpoint: "https://push.example/phone", keys: phone.keys }, "pk-phone", "Pixel");
    await push.subscribe({ endpoint: "https://push.example/old", keys: old.keys }, "pk-old");
    await push.subscribe({ endpoint: "https://push.example/removed", keys: removed.keys }, "pk-removed");
    await assert.rejects(push.subscribe({ endpoint: "http://push.example/x", keys: phone.keys }, "pk-phone"), /https/);
    await assert.rejects(push.subscribe({ endpoint: "https://push.example/x", keys: { p256dh: "AAAA", auth: phone.keys.auth } }, "pk-phone"), /p256dh/);

    const nudge = { kind: "journal" as const, title: "Time to journal", message: "No journal entry for 5 hours.", since: null, raised_at: "" };
    await allNotifiers(null, push.notifier(() => "https://llacer.example.com/?journal"))!.show(nudge);
    assert.deepEqual(calls.map((c) => c.url), ["https://push.example/phone", "https://push.example/old"]);
    const sent = calls[0];
    assert.equal(sent.headers["content-encoding"], "aes128gcm");
    assert.equal(sent.headers.topic, "journal");
    assert.deepEqual(JSON.parse(decrypt(sent.body, phone.priv, phone.pub, phone.auth)),
      { tag: "journal", title: "Time to journal", body: "No journal entry for 5 hours.", url: "https://llacer.example.com/?journal" });

    // The 410 and the removed passkey's subscription are gone, and that's saved.
    const saved = JSON.parse(readFileSync(path.join(dir, "push.json"), "utf8"));
    assert.deepEqual(saved.subscriptions.map((s: any) => s.endpoint), ["https://push.example/phone"]);
    const again = new PushService({ dir });
    assert.equal(again.publicKey, push.publicKey);
    assert.ok(again.has("pk-phone", "https://push.example/phone"));
    assert.equal(await again.unsubscribe("https://push.example/phone", "someone-else"), false);
    assert.equal(await again.unsubscribe("https://push.example/phone", "pk-phone"), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("push: the API subscribes this PC's browser, tests it and unsubscribes it", async () => {
  const { tempVault } = await import("./helpers.ts");
  const { LlacerServer } = await import("../src/server/server.ts");
  const dir = mkdtempSync(path.join(os.tmpdir(), "llacer-push-api-"));
  process.env.LLACER_DATA = dir;
  const v = await tempVault();
  const pushed: string[] = [];
  const push = new PushService({ dir, fetch: (async (url: string) => { pushed.push(url); return new Response("", { status: 201 }); }) as unknown as typeof fetch });
  const server = new LlacerServer(v, { push, webRoot: path.join(dir, "no-web") });
  await server.start(0);
  try {
    const cookie = (await fetch(server.launchUrl, { redirect: "manual" })).headers.get("set-cookie")!.split(";")[0];
    const api = async (p: string, body?: object) => {
      const res = await fetch(`${server.origin}${p}`, { method: body ? "POST" : "GET", headers: { cookie, "content-type": "application/json", "x-llacer": "1" }, body: body && JSON.stringify(body) });
      return { status: res.status, data: await res.json() };
    };
    assert.equal((await api("/api/push")).data.public_key, push.publicKey);
    const phone = browser();
    const subscription = { endpoint: "https://push.example/pc", keys: phone.keys };
    assert.equal((await api("/api/push/test", { endpoint: subscription.endpoint })).status, 400); // not on yet
    assert.deepEqual((await api("/api/push/subscribe", { subscription })).data, { subscribed: true });
    assert.ok(push.has("local", subscription.endpoint));
    assert.deepEqual((await api("/api/push/test", { endpoint: subscription.endpoint })).data, { sent: 1 });
    assert.deepEqual(pushed, ["https://push.example/pc"]);
    assert.equal((await api("/api/push/subscribe", { subscription: { endpoint: "nope" } })).status, 400);
    assert.deepEqual((await api("/api/push/unsubscribe", { endpoint: subscription.endpoint })).data, { subscribed: false, removed: true });
    assert.equal(push.has("local", subscription.endpoint), false);
  } finally {
    await server.stop();
    v.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
