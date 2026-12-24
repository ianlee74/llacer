// What Settings asks of the server besides the AI settings: the journal reminder's hours, starting at
// sign-in, and the devices that can sign in. From another device they're read-only or not there at all.
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { readAppConfig } from "../src/core/app-config.ts";
import { JournalNudge } from "../src/server/nudges.ts";
import { LlacerServer, type LlacerServerOptions } from "../src/server/server.ts";
import { tempVault } from "./helpers.ts";

beforeEach(async () => {
  process.env.LLACER_DATA = await mkdtemp(path.join(os.tmpdir(), "llacer-data-"));
  delete process.env.LLACER_JOURNAL_NUDGE_HOURS;
});

async function setup(opts: Partial<LlacerServerOptions> = {}, hours: number | null = 4) {
  const v = await tempVault();
  const nudge = new JournalNudge(v, { hours, notifier: null });
  const server = new LlacerServer(v, { webRoot: path.join(process.env.LLACER_DATA!, "no-web"), nudge, log: () => {}, ...opts });
  await server.start();
  const api = async (method: string, p: string, data?: unknown, headers: Record<string, string> = { "x-llacer": "1", Cookie: `llacer=${server.browserToken}` }) => {
    const res = await fetch(server.origin + p, { method, headers, body: data === undefined ? undefined : JSON.stringify(data) });
    return { status: res.status, data: await res.json() as any };
  };
  return { server, api, nudge, close: async () => { await server.stop(); v.close(); } };
}

test("the journal reminder's hours change without a restart, and off takes a nudge down", async () => {
  const { api, nudge, close } = await setup();
  try {
    await nudge.check();
    assert.ok(nudge.active, "an empty vault: nothing journaled yet");
    assert.deepEqual((await api("GET", "/api/settings/reminders")).data, { hours: 4, source: "default", variable: "LLACER_JOURNAL_NUDGE_HOURS", editable: true });
    assert.deepEqual((await api("PATCH", "/api/settings/reminders", { hours: null })).data.hours, null);
    assert.equal(nudge.active, null);
    await nudge.check();
    assert.equal(nudge.active, null, "and it stays off");
    assert.equal(readAppConfig().journal_nudge_hours, "off");
    const on = await api("PATCH", "/api/settings/reminders", { hours: 6 });
    assert.deepEqual([on.data.hours, on.data.source, nudge.hours, !!nudge.active], [6, "saved", 6, true]);
    await api("PATCH", "/api/settings/reminders", { hours: 4 });
    assert.ok(!("journal_nudge_hours" in readAppConfig()), "the default stores nothing");
    for (const hours of [0, -1, 1000, "6", undefined]) assert.equal((await api("PATCH", "/api/settings/reminders", { hours })).status, 400, String(hours));
    process.env.LLACER_JOURNAL_NUDGE_HOURS = "3";
    assert.equal((await api("PATCH", "/api/settings/reminders", { hours: 6 })).status, 400, "the variable wins");
    assert.equal((await api("GET", "/api/settings/reminders")).data.source, "env");
  } finally { await close(); }
});

test("starting at sign-in is there only when the app offers it", async () => {
  const plain = await setup();
  try {
    assert.deepEqual((await plain.api("GET", "/api/startup")).data, { available: false, on: false });
    assert.equal((await plain.api("PATCH", "/api/startup", { on: true })).status, 404);
  } finally { await plain.close(); }
  let on = false;
  const { api, server, close } = await setup({ startup: { on: () => on, set: async (v) => { on = v; } } });
  try {
    assert.deepEqual((await api("PATCH", "/api/startup", { on: true })).data, { available: true, on: true });
    assert.equal((await api("PATCH", "/api/startup", { on: "no" })).status, 400);
    assert.equal((await api("PATCH", "/api/startup", { on: false }, { Cookie: `llacer=${server.browserToken}` })).status, 403, "not without the header");
    assert.equal(on, true);
  } finally { await close(); }
});

test("the devices that can sign in: names and dates, and no key", async () => {
  const dir = process.env.LLACER_DATA!;
  await writeFile(path.join(dir, "passkeys.json"), JSON.stringify({ user_id: "u", passkeys: [{ id: "secret-id", public_key: "secret-key", counter: 1, name: "Maya's phone", created: "2026-01-02T10:00:00Z", last_used: "2026-02-03T10:00:00Z" }] }));
  const { api, close } = await setup({ authDir: dir });
  try {
    assert.deepEqual((await api("GET", "/api/passkeys")).data, { devices: [{ name: "Maya's phone", created: "2026-01-02T10:00:00Z", last_used: "2026-02-03T10:00:00Z" }] });
    for (const p of ["/api/passkeys", "/api/startup", "/api/settings/reminders"]) assert.equal((await api("GET", p, undefined, {})).status, 401, p);
  } finally { await close(); }
});
