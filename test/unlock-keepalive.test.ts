import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { tempVault } from "./helpers.ts";
import { generateKeypair, UnlockSession } from "../src/core/crypto.ts";
import { LlacerServer } from "../src/server/server.ts";

test("unlock: runs out unless the user is busy, then extends 3 minutes at a time; a manual lock always locks", () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  try {
    const s = new UnlockSession();
    const locks: string[] = [];
    s.lockListeners.add((why) => locks.push(why));
    let busy = true;
    s.keepAlive = () => busy;

    s.unlock("identity", 15);
    mock.timers.tick(15 * 60_000);
    assert.equal(s.unlocked, true, "busy when it ran out: extended");
    assert.equal(s.remaining, 180);
    mock.timers.tick(3 * 60_000);
    assert.equal(s.unlocked, true, "still busy: extended again");

    busy = false;
    mock.timers.tick(3 * 60_000);
    assert.equal(s.unlocked, false, "quiet: locked");
    assert.deepEqual(locks, ["timeout"]);

    busy = true;
    s.unlock("identity", 15);
    s.lock();
    assert.equal(s.unlocked, false, "the lock button doesn't wait");
    assert.deepEqual(locks, ["timeout", "manual"]);
  } finally {
    mock.timers.reset();
  }
});

test("unlock: the server counts the web app's activity and sent messages as busy", async () => {
  process.env.LLACER_DATA = await mkdtemp(path.join(os.tmpdir(), "llacer-data-"));
  const { recipient } = await generateKeypair();
  const v = await tempVault({ recipient });
  const server = new LlacerServer(v, { webRoot: path.join(process.env.LLACER_DATA, "no-web") });
  await server.start(0);
  try {
    const cookie = (await fetch(server.launchUrl, { redirect: "manual" })).headers.get("set-cookie")!.split(";")[0];
    const post = (p: string, body: unknown) =>
      fetch(`${server.origin}${p}`, { method: "POST", body: JSON.stringify(body), headers: { cookie, "Content-Type": "application/json", "x-llacer": "1" } });

    assert.ok(v.session.keepAlive, "wired to the vault's unlock");
    assert.equal(v.session.keepAlive!(), false, "nothing going on");
    assert.equal((await post("/api/activity", {})).status, 200);
    assert.equal(v.session.keepAlive!(), true, "the user did something in the last minute");

    await server.stop();
    assert.equal(v.session.keepAlive, null, "unwired when the server stops");
  } finally {
    await server.stop().catch(() => {});
    v.close();
  }
});
