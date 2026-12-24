// Settings → Assistant and About over the API: what's saved, what wins over it, that the key never comes
// back, and that only this PC changes anything. Also LLACER_VAULT giving way to the registry.
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ApiEngine } from "../src/agent/api.ts";
import { claudeSettings } from "../src/agent/claude-code.ts";
import { webFor } from "../src/agent/prompts.ts";
import { appConfigPath, readAppConfig, unpinRegisteredVault, writeAppConfig } from "../src/core/app-config.ts";
import { apiKeyPath } from "../src/core/api-key.ts";
import { LlacerServer } from "../src/server/server.ts";
import { Updates } from "../src/server/updates.ts";
import { tempVault } from "./helpers.ts";

const KEY = "sk-ant-api03-invented-key-for-tests";
beforeEach(async () => {
  process.env.LLACER_DATA = await mkdtemp(path.join(os.tmpdir(), "llacer-data-"));
  for (const k of ["ANTHROPIC_API_KEY", "LLACER_CLAUDE_MODEL", "LLACER_CLAUDE_EFFORT", "LLACER_API_MODEL", "LLACER_API_EFFORT", "LLACER_WEB", "LLACER_FOOD_WEB"]) delete process.env[k];
});

async function setup(claudeModel?: string) {
  const v = await tempVault();
  const logged: string[] = [];
  const updates = new Updates({ version: "0.1.1", build: "app", install: async () => {}, source: { latest: async () => ({ tag_name: "v0.2.0" }), async *asset() {} } });
  const server = new LlacerServer(v, { webRoot: path.join(process.env.LLACER_DATA!, "no-web"), claudeModel, updates, log: (m) => { logged.push(m); } });
  let changed = 0;
  server.onAiChanged = () => { changed++; };
  await server.start();
  const api = async (method: string, p: string, data?: unknown, headers: Record<string, string> = { "x-llacer": "1", Cookie: `llacer=${server.browserToken}` }) => {
    const res = await fetch(server.origin + p, { method, headers, body: data === undefined ? undefined : JSON.stringify(data) });
    return { status: res.status, data: await res.json() as any };
  };
  return { server, api, logged, changed: () => changed, close: async () => { await server.stop(); v.close(); } };
}

test("Settings → Assistant: saved, used by the engines, and put back to the default", async () => {
  const { api, changed, close } = await setup();
  try {
    const before = await api("GET", "/api/settings/ai");
    assert.deepEqual(before.data.claude_model, { value: "claude-sonnet-5-5", source: "default", default: "claude-sonnet-5-5", variable: "LLACER_CLAUDE_MODEL" });
    const saved = await api("PATCH", "/api/settings/ai", { claude_model: "claude-opus-5-6", claude_effort: "high", web: "off" });
    assert.equal(saved.status, 200);
    assert.deepEqual([saved.data.claude_model.value, saved.data.claude_model.source, saved.data.web.value], ["claude-opus-5-6", "saved", "off"]);
    assert.deepEqual(claudeSettings(), { model: "claude-opus-5-6", effort: "high" });
    assert.equal(webFor("claude-code"), "none");
    assert.equal(changed(), 1);
    await api("PATCH", "/api/settings/ai", { claude_model: null });
    assert.ok(!("claude_model" in readAppConfig()));
  } finally { await close(); }
});

test("Settings → Assistant: bad values change nothing, and the environment and --model win", async () => {
  process.env.LLACER_CLAUDE_EFFORT = "low";
  const { api, close } = await setup("opus");
  try {
    for (const bad of [{ api_effort: "high", web: "maybe" }, { api_model: "--dangerous" }, { api_model: "a b" }, { api_key: "hunter2" }, { claude_effort: "high" }, { claude_model: "claude-opus-5-6" }]) {
      assert.equal((await api("PATCH", "/api/settings/ai", bad)).status, 400, JSON.stringify(bad));
    }
    assert.deepEqual(readAppConfig(), {});
    const { data } = await api("GET", "/api/settings/ai");
    assert.deepEqual([data.claude_model.value, data.claude_model.source, data.claude_effort.source], ["opus", "flag", "env"]);
  } finally { await close(); }
});

test("Settings → Assistant: the key is saved apart from config.json and never returned or logged", async () => {
  const { api, logged, close } = await setup();
  try {
    const engine = new ApiEngine();
    assert.equal((await engine.availability()).ok, false);
    const saved = await api("PATCH", "/api/settings/ai", { api_key: ` ${KEY} `, api_model: "claude-opus-5-6" });
    assert.equal(saved.data.api_key, "saved");
    engine.reload();
    assert.deepEqual([(await engine.availability()).ok, engine.model], [true, "claude-opus-5-6"]);
    assert.equal(await readFile(apiKeyPath(), "utf8"), KEY);
    const seen = JSON.stringify([saved.data, (await api("GET", "/api/settings/ai")).data, (await api("GET", "/api/context")).data, logged]) + await readFile(appConfigPath(), "utf8");
    assert.ok(!seen.includes(KEY));
    const slip = await api("PATCH", "/api/settings/ai", { api_key: `${KEY} oops` });
    assert.ok(slip.status === 400 && !slip.data.error.includes(KEY));
    await api("PATCH", "/api/settings/ai", { api_key: null });
    engine.reload();
    assert.equal((await engine.availability()).ok, false);
    process.env.ANTHROPIC_API_KEY = KEY;
    assert.equal((await api("PATCH", "/api/settings/ai", { api_key: KEY })).status, 400, "the variable wins");
  } finally { await close(); }
});

test("About: the version, a check, the daily check; signed in and with the CSRF header only", async () => {
  const { api, server, close } = await setup();
  try {
    const cookie = { Cookie: `llacer=${server.browserToken}` };
    for (const p of ["/api/about", "/api/settings/ai"]) assert.equal((await api("GET", p, undefined, {})).status, 401);
    for (const [m, p] of [["POST", "/api/about/check"], ["POST", "/api/about/install"], ["PATCH", "/api/about"], ["PATCH", "/api/settings/ai"]]) assert.equal((await api(m, p, {}, cookie)).status, 403, `${m} ${p}`);
    assert.equal((await api("GET", "/api/about")).data.version, "0.1.1");
    assert.equal((await api("GET", "/api/context")).data.update, undefined);
    const checked = await api("POST", "/api/about/check", {});
    assert.deepEqual([checked.data.newer, checked.data.latest.version, checked.data.can_install], [true, "0.2.0", false], "no installer in the release");
    assert.equal((await api("GET", "/api/context")).data.update, "0.2.0");
    assert.equal((await api("POST", "/api/about/install", {})).status, 409);
    assert.equal((await api("PATCH", "/api/about", { auto_check: false })).data.auto_check, false);
    assert.equal(readAppConfig().update_check, false);
    assert.equal((await api("PATCH", "/api/about", { auto_check: true })).data.auto_check, true);
  } finally { await close(); }
});

test("LLACER_VAULT gives way to the registry when it names a registered vault", async () => {
  const mine = path.join(os.tmpdir(), "maya-vault"), other = path.join(os.tmpdir(), "elsewhere");
  const fresh = { LLACER_VAULT: mine } as NodeJS.ProcessEnv;
  assert.equal(await unpinRegisteredVault(fresh), mine, "nothing registered: it stays");
  assert.equal(await unpinRegisteredVault(fresh, { adopt: true }), undefined, "the desktop app registers it");
  assert.equal(readAppConfig().vault, path.resolve(mine));
  assert.ok(!("LLACER_VAULT" in fresh));
  await writeAppConfig({ vault: mine });
  const env = { LLACER_VAULT: mine } as NodeJS.ProcessEnv;
  assert.equal(await unpinRegisteredVault(env), undefined);
  assert.ok(!("LLACER_VAULT" in env));
  const outside = { LLACER_VAULT: other } as NodeJS.ProcessEnv;
  assert.equal(await unpinRegisteredVault(outside, { adopt: true }), other);
  assert.equal(outside.LLACER_VAULT, other, "a folder outside the registry stays pinned");
});
