// Connected accounts' storage (src/core/accounts.ts, src/core/secret-box.ts). Everything is invented.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AccountExpired, AccountGone, AccountStore, accountKey, type AccountSecrets } from "../src/core/accounts.ts";
import { secretBox, type SecretBox } from "../src/core/secret-box.ts";

const SECRETS: AccountSecrets = { refresh_token: "refresh-one", client: { id: "client-id-x", secret: "client-secret-x" } };
const MAYA = { provider: "google", email: "maya@example.com", key: accountKey("google", "1001"), services: ["gmail"] };
const file = async () => path.join(await mkdtemp(path.join(os.tmpdir(), "llacer-accounts-")), "accounts.json");
/** Quick, and a sealed value never shows what's in it. */
const box: SecretBox = { encrypted: true, seal: async (t) => `box:${Buffer.from(t).toString("base64")}`, open: async (s) => Buffer.from(s.slice(4), "base64").toString() };

test("accounts: the real box, on this system: nothing readable on Windows, 0600 elsewhere", async () => {
  const at = await file();
  const store = new AccountStore({ file: at });
  const a = await store.save(MAYA, SECRETS);
  await store.setClient("google", SECRETS.client);
  const text = await readFile(at, "utf8");
  if (process.platform === "win32") {
    assert.equal(store.box.encrypted, true);
    for (const secret of ["refresh-one", "client-id-x", "client-secret-x"]) {
      assert.ok(!text.includes(secret) && !text.includes(Buffer.from(secret).toString("base64").slice(0, 10)), `${secret} isn't in the file`);
    }
  } else {
    assert.equal(store.box.encrypted, false);
    assert.equal((await stat(at)).mode & 0o777, 0o600);
  }
  assert.deepEqual(await store.secrets(a.id), SECRETS);
  assert.deepEqual(await store.client("google"), SECRETS.client);
  assert.doesNotMatch(JSON.stringify(await store.list()), /refresh|secret|sealed/);
});

test("accounts: a box only opens what it sealed itself", async () => {
  await assert.rejects(secretBox("win32").open("plain:x"), /wasn't encrypted on Windows/);
  await assert.rejects(secretBox("linux").open("dpapi:x"), /another computer/);
  if (process.platform === "win32") await assert.rejects(secretBox().open(`dpapi:${Buffer.from("not sealed").toString("base64")}`), /couldn't decrypt the sign-in \(\w+\)/);
});

test("accounts: when sealing fails nothing is stored", async () => {
  const at = await file();
  const store = new AccountStore({ file: at, box: { ...box, seal: async () => { throw new Error("Windows couldn't encrypt the sign-in (X)."); } } });
  await assert.rejects(store.save(MAYA, SECRETS), /couldn't encrypt/);
  await assert.rejects(store.setClient("google", SECRETS.client), /couldn't encrypt/);
  assert.equal(existsSync(at), false);
});

test("accounts: one refresh however many ask, and a new refresh token is saved before the token is used", async () => {
  const at = await file();
  let now = 1_000_000;
  const store = new AccountStore({ file: at, box, now: () => now });
  const { id } = await store.save(MAYA, SECRETS);
  const asked: string[] = [];
  const refresh = async (s: AccountSecrets) => {
    asked.push(s.refresh_token);
    await new Promise((r) => setTimeout(r, 20));
    return { access_token: `access-${asked.length}`, expires_in: 3600, refresh_token: asked.length === 1 ? "refresh-two" : undefined };
  };
  assert.deepEqual(await Promise.all([1, 2, 3].map(() => store.accessToken(id, refresh))), ["access-1", "access-1", "access-1"]);
  assert.deepEqual(asked, ["refresh-one"]);
  assert.deepEqual(await new AccountStore({ file: at, box }).secrets(id), { ...SECRETS, refresh_token: "refresh-two" }, "on disk, for the next start");
  assert.ok(!(await readFile(at, "utf8")).includes("access-1"), "an access token is never written");
  assert.equal(await store.accessToken(id, refresh), "access-1", "it's kept while it lasts");
  now += 3600_000;
  assert.equal(await store.accessToken(id, refresh), "access-2");
  assert.deepEqual(asked, ["refresh-one", "refresh-two"]);
  store.forgetToken(id, "access-2");
  assert.equal(await store.accessToken(id, refresh), "access-3");
});

test("accounts: expired only when the provider says so; connecting again keeps its id", async () => {
  const store = new AccountStore({ file: await file(), box });
  const { id } = await store.save(MAYA, SECRETS);
  await assert.rejects(store.accessToken(id, async () => { throw new Error("offline"); }), /offline/);
  assert.equal((await store.get(id))!.state, "ok", "no network isn't an expiry");
  await assert.rejects(store.accessToken(id, async () => { throw new AccountExpired("over"); }), /over/);
  assert.equal((await store.get(id))!.state, "expired");
  const again = await store.save({ ...MAYA, services: ["gmail", "calendar"] }, SECRETS);
  assert.deepEqual([again.id, again.state, again.expired, (await store.list()).length], [id, "ok", undefined, 1]);
});

test("accounts: a sign-in that can't be opened here (a copied folder) reads as expired", async () => {
  const at = await file();
  const { id } = await new AccountStore({ file: at, box }).save(MAYA, SECRETS);
  const elsewhere = new AccountStore({ file: at, box: { ...box, open: async () => { throw new Error("no"); } } });
  await assert.rejects(elsewhere.accessToken(id, async () => assert.fail("never asked")), AccountExpired);
  assert.equal((await elsewhere.get(id))!.state, "expired");
  assert.equal(await elsewhere.secrets(id), undefined);
});

test("accounts: disconnected or connected again while it asks for a token", async () => {
  const store = new AccountStore({ file: await file(), box });
  const { id } = await store.save(MAYA, SECRETS);
  await assert.rejects(store.accessToken(id, async () => { await store.remove(id); return { access_token: "late", expires_in: 3600, refresh_token: "late" }; }), AccountGone);
  assert.deepEqual(await store.list(), [], "it doesn't come back");

  const b = await store.save(MAYA, SECRETS);
  const token = await store.accessToken(b.id, async (s) => {
    if (s.refresh_token === "refresh-new") return { access_token: "new", expires_in: 3600 };
    await store.save(MAYA, { ...SECRETS, refresh_token: "refresh-new" });
    return { access_token: "old", expires_in: 3600 };
  });
  assert.equal(token, "new");
});
