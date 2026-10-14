import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { generateKeypair, openIdentity, protectIdentity, recoveryPhrase } from "../src/core/crypto.ts";
import { MAX_WRONG_PINS, PasskeyUnlock } from "../src/core/passkey-unlock.ts";
import { UnlockPrompt, type UnlockTarget } from "../src/core/unlock.ts";
import { writeRegistry } from "../src/core/app-config.ts";
import { VaultSet } from "../src/core/vaults.ts";
import { LlacerServer } from "../src/server/server.ts";
import type { LocalVault } from "../src/core/vault.ts";
import { tempVault } from "./helpers.ts";
import { SoftAuthenticator } from "./fixtures/soft-authenticator.ts";

process.env.LLACER_DATA = mkdtempSync(path.join(os.tmpdir(), "llacer-data-"));

const RP = { origin: "http://localhost:4823", rpId: "localhost" };

async function privateVault(passphrase: string): Promise<LocalVault> {
  const { identity, recipient } = await generateKeypair();
  const v = await tempVault({ recipient });
  await writeFile(v.identityPath, await protectIdentity(identity, passphrase));
  await v.createEntry({ title: `Secret ${passphrase}`, body: "hidden", occurred: "2024-01-01" }, { private: true });
  return v;
}

/** Makes a passkey on "this PC" and sets it up to unlock `identities` with `pin`. */
async function setUp(store: PasskeyUnlock, identities: Map<string, string>, pin = "2468", key = new SoftAuthenticator(RP.origin)) {
  const create = await store.registrationOptions(RP, "this PC");
  assert.ok((create as any).extensions?.prf, "asks whether the passkey supports PRF");
  const get = await store.verifyRegistration(key.register(create), RP);
  await store.enroll({ ...RP, response: key.assert(get), prf: key.prf(get)!, pin, name: "Windows Hello", identities });
  return key;
}

/** One passkey + PIN unlock attempt. */
async function attempt(store: PasskeyUnlock, key: SoftAuthenticator, pin: string) {
  const o = await store.unlockOptions(RP);
  return store.unlock({ ...RP, response: key.assert(o), prf: key.prf(o) ?? "", pin });
}

test("recovery phrase: 24 base32 characters in six groups, different each time", () => {
  const a = recoveryPhrase(), b = recoveryPhrase();
  assert.match(a, /^([0-9A-HJKMNP-TV-Z]{4}-){5}[0-9A-HJKMNP-TV-Z]{4}$/);
  assert.notEqual(a, b);
});

test("passkey unlock: a passkey and PIN open the vaults' identities; nothing on disk does alone", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "llacer-pk-"));
  const store = new PasskeyUnlock({ dir });
  const a = await generateKeypair(), b = await generateKeypair();
  const key = await setUp(store, new Map([["a", a.identity]]));
  assert.deepEqual(store.list().map((p) => [p.name, p.rp_id]), [["Windows Hello", "localhost"]]);
  assert.ok(store.any("localhost") && !store.any("llacer.example.com"));

  const stored = await readFile(path.join(dir, "passkey-unlock.json"), "utf8");
  assert.ok(!stored.includes(a.identity) && !stored.includes("2468"), "neither the identity nor the PIN is stored");
  assert.ok(!(await readFile(path.join(dir, "passkey-unlock", "a.age"), "latin1")).includes("AGE-SECRET-KEY"), "the vault's key file is encrypted");

  const opened = await attempt(store, key, "2468");
  assert.equal(opened.passkey, "Windows Hello");
  assert.equal(opened.identities.get("a"), a.identity);

  // A vault made later is encrypted to the passkey too, with nothing but the public key.
  await store.cover("b", b.identity);
  assert.deepEqual([...(await attempt(store, key, "2468")).identities.keys()].sort(), ["a", "b"]);

  // Another authenticator can't answer for this one, even with the right PIN.
  const other = new SoftAuthenticator(RP.origin);
  const o = await store.unlockOptions(RP);
  const forged = { ...key.assert(o), response: other.assert(o).response };
  await assert.rejects(store.unlock({ ...RP, response: forged, prf: key.prf(o)!, pin: "2468" }), /wasn't accepted/);
  // A replayed answer doesn't work either: each challenge is good once.
  const o2 = await store.unlockOptions(RP);
  const once = key.assert(o2);
  await store.unlock({ ...RP, response: once, prf: key.prf(o2)!, pin: "2468" });
  await assert.rejects(store.unlock({ ...RP, response: once, prf: key.prf(o2)!, pin: "2468" }), /Try again/);
});

test("passkey unlock: wrong PINs count, a right one resets them, and the fifth in a row removes the passkey", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "llacer-pk-"));
  const store = new PasskeyUnlock({ dir });
  const a = await generateKeypair();
  const key = await setUp(store, new Map([["a", a.identity]]), "13579");
  await assert.rejects(attempt(store, key, "0000"), /Wrong PIN\. 4 more tries/);
  await assert.rejects(attempt(store, key, "1111"), /Wrong PIN\. 3 more tries/);
  assert.equal((await attempt(store, key, "13579")).identities.get("a"), a.identity);
  for (let i = 1; i < MAX_WRONG_PINS; i++) await assert.rejects(attempt(store, key, "9999"), /Wrong PIN/);
  await assert.rejects(attempt(store, key, "9999"), (err: any) => err.removed === true && /no longer unlocks/.test(err.message));
  assert.equal(store.any(), false);
  assert.equal(existsSync(path.join(dir, "passkey-unlock")), false, "with no passkeys left, the vaults' key files go");
  await assert.rejects(attempt(store, key, "13579"), /No passkey unlocks llacer here/);
});

test("passkey unlock: an answer to a challenge this process no longer has says to start again", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "llacer-pk-"));
  const key = new SoftAuthenticator(RP.origin);
  const create = await new PasskeyUnlock({ dir }).registrationOptions(RP, "x");
  // llacer restarted between the options and the answer: a new instance, without the challenge.
  await assert.rejects(new PasskeyUnlock({ dir }).verifyRegistration(key.register(create), RP), /llacer restarted meanwhile.*Start again/);
  const store = new PasskeyUnlock({ dir });
  await setUp(store, new Map([["a", (await generateKeypair()).identity]]), "", key);
  const o = await store.unlockOptions(RP);
  await assert.rejects(new PasskeyUnlock({ dir }).unlock({ ...RP, response: key.assert(o), prf: key.prf(o)! }), /llacer restarted meanwhile.*Try again/);
});

test("passkey unlock: set-up needs a PRF-capable passkey and a 4–12 digit PIN", async () => {
  const store = new PasskeyUnlock({ dir: await mkdtemp(path.join(os.tmpdir(), "llacer-pk-")) });
  const ids = new Map([["a", (await generateKeypair()).identity]]);
  const key = new SoftAuthenticator(RP.origin).withoutPrf();
  const create = await store.registrationOptions(RP, "x");
  const get = await store.verifyRegistration(key.register(create), RP);
  await assert.rejects(store.enroll({ ...RP, response: key.assert(get), prf: key.prf(get) ?? "", pin: "1234", name: "x", identities: ids }), /doesn't support the PRF extension/);
  await assert.rejects(store.enroll({ ...RP, response: key.assert(get), prf: "x".repeat(43), pin: "12", name: "x", identities: ids }), /4 to 12 digits/);
  assert.equal(store.any(), false);
});

test("passkey unlock: the llacer PIN is optional, and can be added, changed and removed later", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "llacer-pk-"));
  const store = new PasskeyUnlock({ dir });
  const a = await generateKeypair();
  const key = await setUp(store, new Map([["a", a.identity]]), "");
  assert.deepEqual(store.list().map((p) => p.pin), [false]);
  assert.equal((await attempt(store, key, "")).identities.get("a"), a.identity, "the passkey alone opens it");
  assert.equal((await attempt(store, key, "9999")).identities.get("a"), a.identity, "a PIN typed for a passkey without one is ignored");

  const change = async (pin: string, newPin: string) => {
    const o = await store.pinOptions(RP, key.id.toString("base64url"));
    assert.deepEqual((o.allowCredentials ?? []).map((c) => c.id), [key.id.toString("base64url")], "only that passkey");
    return store.changePin({ ...RP, response: key.assert(o), prf: key.prf(o)!, pin, newPin });
  };
  await assert.rejects(change("", "12"), /4 to 12 digits/);
  assert.equal((await change("", "1357")).pin, true, "PIN added");
  await assert.rejects(attempt(store, key, ""), /Type the llacer PIN of "Windows Hello"/);
  await assert.rejects(attempt(store, key, "0000"), /Wrong PIN\. 4 more tries/);
  assert.equal((await attempt(store, key, "1357")).identities.get("a"), a.identity, "a right PIN resets the count");

  await assert.rejects(change("0000", "2468"), /Wrong PIN\. 4 more tries/, "changing needs the current PIN, and wrong ones count");
  assert.equal((await change("1357", "2468")).pin, true, "PIN changed");
  await assert.rejects(attempt(store, key, "1357"), /Wrong PIN/);
  assert.equal((await attempt(store, key, "2468")).identities.get("a"), a.identity);

  assert.equal((await change("2468", "")).pin, false, "PIN removed");
  assert.equal((await attempt(store, key, "")).identities.get("a"), a.identity);
  // Another rp's passkey can't be changed from here.
  await assert.rejects(store.pinOptions({ origin: "https://llacer.example.com", rpId: "llacer.example.com" }, key.id.toString("base64url")), /on its own device/);
});

test("passkey unlock: an empty PIN for a passkey that has one is asked for, not counted", async () => {
  const store = new PasskeyUnlock({ dir: await mkdtemp(path.join(os.tmpdir(), "llacer-pk-")) });
  const key = await setUp(store, new Map([["a", (await generateKeypair()).identity]]));
  for (let i = 0; i < MAX_WRONG_PINS + 1; i++) await assert.rejects(attempt(store, key, ""), /Type the llacer PIN/);
  assert.ok(store.any(), "still set up");
  assert.ok((await attempt(store, key, "2468")).identities.size);
});

test("unlock: a passkey opens its vaults, remembered passphrases the rest, and a passphrase unlock keeps new passkeys current", async () => {
  const personal = await privateVault("personal words");
  const work = await privateVault("work words");
  const targets: UnlockTarget[] = [
    { id: "personal", name: "Personal", kind: "folder", vault: personal },
    { id: "work", name: "Work", kind: "folder", vault: work },
  ];
  const dir = await mkdtemp(path.join(os.tmpdir(), "llacer-pk-"));
  const prompt = new UnlockPrompt(() => targets, { open: () => {}, keyringDir: dir, defaultId: () => "personal" });
  const via: string[] = [];
  prompt.onUnlock = (v, _t, vaults, passkey) => via.push(`${v}:${vaults.join(",")}:${passkey ?? "passphrase"}`);

  assert.equal((await prompt.identitiesFor("wrong words")).size, 0);
  const ids = await prompt.identitiesFor("personal words");
  assert.deepEqual([...ids.keys()], ["personal"], "only the vaults this passphrase opens");
  const key = await setUp(prompt.passkeys, ids);

  // Work's passphrase is remembered under Personal's key: the passkey opens Personal, Personal opens Work.
  assert.ok(await prompt.remember("work", "work words"));
  let o = await prompt.passkeys.unlockOptions(RP);
  const r = await prompt.submitPasskey({ ...RP, response: key.assert(o), prf: key.prf(o)!, pin: "2468" });
  assert.ok(r.ok);
  assert.deepEqual(r.ok && [r.unlocked, r.still_locked, r.passkey, r.private_entries], [["personal", "work"], [], "Windows Hello", 2]);
  assert.ok(personal.session.unlocked && work.session.unlocked);

  // Unlocking Work with its passphrase encrypts its key to the passkey too.
  personal.session.lock();
  work.session.lock();
  assert.ok((await prompt.submit("work words")).ok);
  assert.deepEqual(await prompt.passkeys.coveredVaults(), ["personal", "work"]);
  work.session.lock();
  o = await prompt.passkeys.unlockOptions(RP);
  const wrong = await prompt.submitPasskey({ ...RP, response: key.assert(o), prf: key.prf(o)!, pin: "1111" });
  assert.deepEqual(wrong.ok === false && wrong.error, `Wrong PIN. ${MAX_WRONG_PINS - 1} more tries before this passkey stops unlocking llacer.`);
  assert.ok(!personal.session.unlocked);
  assert.deepEqual(via, ["dialog:personal,work:Windows Hello", "dialog:work:passphrase"]);
});

test("unlock page: with a passkey set up on this PC it opens at localhost and offers passkey + PIN", async () => {
  const v = await privateVault("page words");
  const dir = await mkdtemp(path.join(os.tmpdir(), "llacer-pk-"));
  let url = "";
  const prompt = new UnlockPrompt(() => [{ id: "me", name: "Me", kind: "folder", vault: v }], { open: (u) => { url = u; }, keyringDir: dir });
  /** Opens the page (as request_unlock does); `waiting` is the agent's request. */
  const openPage = async () => {
    url = "";
    const waiting = prompt.request(5_000);
    while (!url) await new Promise((r) => setTimeout(r, 10));
    return { waiting };
  };
  // No passkey: the page is as before, at 127.0.0.1.
  let { waiting } = await openPage();
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\//);
  assert.doesNotMatch(await (await fetch(url)).text(), /Unlock with passkey/);
  await fetch(url, { method: "POST", body: new URLSearchParams({ passphrase: "page words" }) });
  await waiting;
  v.session.lock();

  // Set up in the web app on the PC (any localhost port: the same RP ID).
  const key = await setUp(prompt.passkeys, await prompt.identitiesFor("page words"), "8642");

  ({ waiting } = await openPage());
  assert.match(url, /^http:\/\/localhost:\d+\//, "passkeys need a host name");
  const page = await (await fetch(url)).text();
  assert.match(page, /Unlock with passkey/);
  assert.match(page, /or your passphrase/);
  assert.match(page, /id="pin"/, "this passkey has a llacer PIN");
  const pageKey = Object.assign(key, { origin: new URL(url).origin }); // the page's own port
  const o = await (await fetch(`${url}/passkey-options`, { method: "POST" })).json();
  const res = await (await fetch(`${url}/passkey`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ response: pageKey.assert(o), prf: pageKey.prf(o), pin: "8642" }) })).json();
  assert.deepEqual(res, { message: "Unlocked for 15 minutes. You can close this tab and return to Claude.", done: true });
  assert.equal((await waiting).status, "unlocked");
  assert.ok(v.session.unlocked);
});

/** One vault with a private tier behind a running server; the PC's browser at localhost. */
async function serverSetup() {
  process.env.LLACER_DATA = await mkdtemp(path.join(os.tmpdir(), "llacer-data-"));
  delete process.env.LLACER_VAULT;
  const personal = await privateVault("recovery words here");
  personal.close();
  await writeRegistry({ vaults: [{ id: "personal", name: "Personal", path: personal.root, enabled: true }], default_vault: "personal" });
  const vaults = VaultSet.resolve({ indexPath: (d) => path.join(path.dirname(d.path!), `${d.id}-pk.sqlite`) });
  await vaults.open();
  const server = new LlacerServer(vaults, { webRoot: path.join(process.env.LLACER_DATA, "no-web") });
  await server.start(0);
  const local = `http://localhost:${new URL(server.origin).port}`;
  const cookie = (await fetch(server.launchUrl, { redirect: "manual" })).headers.get("set-cookie")!.split(";")[0];
  const api = async (p: string, body?: unknown, opts: { base?: string; method?: string } = {}) => {
    const res = await fetch(`${opts.base ?? local}${p}`, {
      method: opts.method ?? (body === undefined ? "GET" : "POST"),
      headers: { cookie, "Content-Type": "application/json", "x-llacer": "1" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, data: await res.json() as any };
  };
  return { server, vaults, api, local, close: async () => { await server.stop(); vaults.close(); } };
}

test("server: set up passkey unlock on the PC (needs the recovery passphrase), unlock with it, remove it", async () => {
  const { server, vaults, api, local, close } = await serverSetup();
  try {
    // At 127.0.0.1 passkeys can't work: the answer says where to go instead.
    const at127 = await api("/api/unlock/passkeys", undefined, { base: server.origin });
    assert.equal(at127.data.available, false);
    assert.match(at127.data.localhost_url, /^http:\/\/localhost:\d+\/signin\?t=/);
    assert.equal((await api("/api/unlock/passkeys/new", {}, { base: server.origin })).status, 400);

    assert.deepEqual((await api("/api/unlock/passkeys")).data, { passkeys: [], available: true });
    const key = new SoftAuthenticator(local);
    // The passphrase is checked first, before the device is asked for anything.
    const early = await api("/api/unlock/passkeys/new", { name: "Hello", passphrase: "nope" });
    assert.equal(early.status, 403);
    assert.match(early.data.error, /isn't your vault passphrase/);
    const { create } = (await api("/api/unlock/passkeys/new", { name: "Hello", passphrase: "recovery words here" })).data;
    const { get } = (await api("/api/unlock/passkeys/created", { response: key.register(create) })).data;
    const wrongPass = await api("/api/unlock/passkeys/enroll", { response: key.assert(get), prf: key.prf(get), pin: "2468", passphrase: "nope", name: "Hello" });
    assert.equal(wrongPass.status, 403);
    // The passphrase is checked before the passkey's answer: the same answer still works.
    const ok = await api("/api/unlock/passkeys/enroll", { response: key.assert(get), prf: key.prf(get), pin: "2468", passphrase: "recovery words here", name: "Hello" });
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
    assert.deepEqual(ok.data, { ok: true, name: "Hello", vaults: ["personal"] });

    const o = (await api("/api/unlock/passkey/options", {})).data;
    const bad = await api("/api/unlock/passkey", { response: key.assert(o), prf: key.prf(o), pin: "0000" });
    assert.equal(bad.status, 403);
    assert.match(bad.data.error, /Wrong PIN/);
    const o2 = (await api("/api/unlock/passkey/options", {})).data;
    const unlocked = await api("/api/unlock/passkey", { response: key.assert(o2), prf: key.prf(o2), pin: "2468" });
    assert.equal(unlocked.status, 200, JSON.stringify(unlocked.data));
    assert.equal(unlocked.data.status, "unlocked");
    assert.ok(vaults.vault("personal").session.unlocked);

    const list = (await api("/api/unlock/passkeys")).data;
    assert.deepEqual(list.passkeys.map((p: any) => [p.name, p.rp_id, p.here]), [["Hello", "localhost", true]]);
    const removed = await api(`/api/unlock/passkeys/${encodeURIComponent(list.passkeys[0].id)}`, undefined, { method: "DELETE" });
    assert.deepEqual(removed.data, { removed: ["Hello"] });
    assert.equal((await api("/api/unlock/passkey/options", {})).status, 400);
  } finally {
    await close();
  }
});

test("server: set up without a PIN, unlock with the passkey alone, then add a PIN", async () => {
  const { vaults, api, local, close } = await serverSetup();
  try {
    const key = new SoftAuthenticator(local);
    const { create } = (await api("/api/unlock/passkeys/new", { passphrase: "recovery words here" })).data;
    const { get } = (await api("/api/unlock/passkeys/created", { response: key.register(create) })).data;
    const set = await api("/api/unlock/passkeys/enroll", { response: key.assert(get), prf: key.prf(get), passphrase: "recovery words here" });
    assert.equal(set.status, 200, JSON.stringify(set.data));
    assert.deepEqual((await api("/api/unlock/passkeys")).data.passkeys.map((p: any) => p.pin), [false]);

    let o = (await api("/api/unlock/passkey/options", {})).data;
    assert.equal((await api("/api/unlock/passkey", { response: key.assert(o), prf: key.prf(o) })).status, 200);
    assert.ok(vaults.vault("personal").session.unlocked);
    vaults.vault("personal").session.lock();

    const id = key.id.toString("base64url");
    const po = (await api("/api/unlock/passkeys/pin/options", { id })).data;
    const added = await api("/api/unlock/passkeys/pin", { response: key.assert(po), prf: key.prf(po), new_pin: "8642" });
    assert.deepEqual(added.data, { ok: true, name: "This PC", pin: true });
    o = (await api("/api/unlock/passkey/options", {})).data;
    const asked = await api("/api/unlock/passkey", { response: key.assert(o), prf: key.prf(o) });
    assert.match(asked.data.error, /Type the llacer PIN of "This PC"/, "now the PIN is asked for");
    o = (await api("/api/unlock/passkey/options", {})).data;
    assert.equal((await api("/api/unlock/passkey", { response: key.assert(o), prf: key.prf(o), pin: "8642" })).status, 200);
  } finally {
    await close();
  }
});

test("server: a new vault gets a generated recovery passphrase, the passkeys open it, and the default vault remembers it", async () => {
  const { vaults, api, local, close } = await serverSetup();
  try {
    const key = new SoftAuthenticator(local);
    const { create } = (await api("/api/unlock/passkeys/new", { passphrase: "recovery words here" })).data;
    const { get } = (await api("/api/unlock/passkeys/created", { response: key.register(create) })).data;
    assert.equal((await api("/api/unlock/passkeys/enroll", { response: key.assert(get), prf: key.prf(get), pin: "2468", passphrase: "recovery words here" })).status, 200);

    const folder = path.join(await mkdtemp(path.join(os.tmpdir(), "llacer-new-")), "journal");
    const made = await api("/api/vaults", { path: folder, name: "Journal", create: true });
    assert.equal(made.status, 200, JSON.stringify(made.data));
    assert.match(made.data.recovery_phrase, /^([0-9A-Z]{4}-){5}[0-9A-Z]{4}$/);
    assert.equal(made.data.passkey_unlock, true);
    assert.equal(made.data.remembered, true);
    const id = made.data.vaults.find((b: any) => b.name === "Journal").id;
    const identity = await openIdentity(new Uint8Array(await readFile(vaults.vault(id).identityPath)), made.data.recovery_phrase);
    assert.match(identity, /^AGE-SECRET-KEY-/);

    const o = (await api("/api/unlock/passkey/options", {})).data;
    const r = await api("/api/unlock/passkey", { response: key.assert(o), prf: key.prf(o), pin: "2468" });
    assert.deepEqual(r.data.unlocked?.sort(), [id, "personal"].sort());
  } finally {
    await close();
  }
});
