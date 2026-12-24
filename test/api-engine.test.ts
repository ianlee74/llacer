// The API-key fallback: the router, the approval prompt, ApiEngine's loop over the /mcp tools,
// usage and cost. A fake Anthropic client stands in for the API, so no key is needed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tempVault } from "./helpers.ts";
import { defaultScript, FakeAnthropic, FAKE_USAGE } from "./fixtures/fake-anthropic.ts";
import { LlacerServer } from "../src/server/server.ts";
import { ClaudeCodeEngine, childEnv } from "../src/agent/claude-code.ts";
import { ApiEngine, apiSettings, echo } from "../src/agent/api.ts";
import { EngineRouter } from "../src/agent/router.ts";
import { UsageTally, priceOf } from "../src/agent/usage.ts";
import { Worker } from "../src/agent/worker.ts";
import { systemPrompt } from "../src/agent/prompts.ts";

const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude.mjs", import.meta.url));

/** A server and a worker whose router has Claude Code (missing, unless `claude`) and, with `fake`, the API engine. */
async function setup(opts: { fake?: FakeAnthropic; claude?: boolean } = {}) {
  process.env.LLACER_DATA = await mkdtemp(path.join(os.tmpdir(), "llacer-data-"));
  const v = await tempVault();
  const server = new LlacerServer(v, { webRoot: path.join(process.env.LLACER_DATA, "no-web") });
  await server.start(0);
  const signin = await fetch(server.launchUrl, { redirect: "manual" });
  const cookie = signin.headers.get("set-cookie")!.split(";")[0];
  const api = async (p: string, init: RequestInit = {}) => {
    const res = await fetch(`${server.origin}${p}`, { ...init, headers: { cookie, "Content-Type": "application/json", "x-llacer": "1" } });
    return res.json();
  };

  let worker: Worker | undefined;
  const onClose = (c: string) => worker?.conversationClosed(c);
  const claudeCode = new ClaudeCodeEngine({
    claude: opts.claude ? [process.execPath, FAKE_CLAUDE] : path.join(process.env.LLACER_DATA, "no-such-claude"), onClose,
  });
  const apiEngine = opts.fake ? new ApiEngine({ client: opts.fake, onClose }) : undefined;
  worker = new Worker({ url: server.origin, token: server.workerToken, engine: new EngineRouter({ claudeCode, api: apiEngine }) });
  void worker.run();

  const chat = async (text: string, conversation?: string, extra: Record<string, unknown> = {}) => {
    const job = await api("/api/jobs", { method: "POST", body: JSON.stringify({ text, conversation, ...extra }) });
    const res = await fetch(`${server.origin}/api/jobs/${job.id}/stream`, { headers: { cookie } });
    const events = (await res.text()).split("\n\n").filter((b) => b.startsWith("data: ")).map((b) => JSON.parse(b.slice(6)));
    return { job, events, text: events.filter((e) => e.t === "text").map((e) => e.text).join(""), result: events.findLast((e) => e.t === "result") };
  };
  /** Waits for the worker's first report. */
  const engineStatus = async () => {
    for (let i = 0; i < 50; i++) {
      const engine = (await api("/api/context")).engine;
      if (engine.online) return engine;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error("The worker never reported.");
  };
  return { v, server, api, chat, engineStatus, close: async () => { worker!.stop(); await server.stop(); v.close(); } };
}

test("router: without Claude Code it asks before using API credits, once per conversation", async () => {
  const fake = new FakeAnthropic();
  const { v, chat, engineStatus, close } = await setup({ fake });
  try {
    await v.createEntry({ title: "Lake day with Maya Ortiz", occurred: "2026-07-04T10:00:00-05:00", body: "Swam at Pine Lake." } as any);
    const engine = await engineStatus();
    assert.equal(engine.ok, false);
    assert.match(engine.reason, /not found/);
    assert.deepEqual(engine.api, { model: "claude-sonnet-5-5", effort: "medium" }, "the UI learns a fallback is ready");

    // The first message doesn't run: it asks.
    const asked = await chat(`call search {"query":"Pine Lake"}`);
    const approval = asked.events.find((e) => e.t === "approval_needed");
    assert.equal(approval.engine, "api");
    assert.equal(approval.model, "claude-sonnet-5-5");
    assert.match(approval.reason, /not found/);
    assert.equal(asked.result.ok, false);
    assert.equal(fake.calls.length, 0, "no API call before the user says yes");

    // Yes: the same message again, with this conversation's OK. It reaches the vault through /mcp.
    const conv = asked.job.conversation;
    const yes = await chat(`call search {"query":"Pine Lake"}`, conv, { approve_api: true });
    assert.equal(yes.result.ok, true, yes.result.error);
    assert.equal(yes.result.turns, 2);
    assert.deepEqual(yes.events.find((e) => e.t === "tool"), { t: "tool", name: "search", summary: `{"query":"Pine Lake"}` });
    assert.equal(yes.events.find((e) => e.t === "tool_result").ok, true, "the server reports the tool's result, as for Claude Code");
    assert.match(yes.text, /^I'll look that up\.\n\nresult: .*Lake day with Maya Ortiz/s);
    const usage = yes.events.find((e) => e.t === "usage").usage;
    assert.equal(usage.requests, 2);
    assert.equal(usage.input_tokens, 2 * FAKE_USAGE.input_tokens);
    assert.equal(usage.cache_read_tokens, 2 * FAKE_USAGE.cache_read_input_tokens);
    assert.equal(usage.cost_usd, 0.0012, "2 × (100 × $2 + 1000 × $0.20 + 20 × $10) per million");

    // The next message carries on, with the history, and doesn't ask again.
    const more = await chat("thanks", conv);
    assert.equal(more.events.some((e) => e.t === "approval_needed"), false);
    assert.equal(more.text, "echo: thanks | messages=5", "user, assistant, tool results, assistant, user");

    // A new conversation asks again: the yes isn't remembered.
    const next = await chat("hello");
    assert.notEqual(next.job.conversation, conv);
    assert.ok(next.events.some((e) => e.t === "approval_needed"));
    assert.equal(fake.calls.length, 3);
  } finally {
    await close();
  }
});

test("API engine: the request (model, effort, thinking, caching, fallbacks) and the chat's tools", async () => {
  const fake = new FakeAnthropic();
  const { v, chat, close } = await setup({ fake });
  try {
    const conv = (await chat("hi")).job.conversation;
    await chat("hi", conv, { approve_api: true });
    const req = fake.calls[0] as any;
    assert.equal(req.model, "claude-sonnet-5-5");
    assert.deepEqual(req.thinking, { type: "adaptive" });
    assert.deepEqual(req.output_config, { effort: "medium" });
    assert.equal(req.fallbacks, "default");
    assert.deepEqual(req.betas, ["server-side-fallback-2026-07-01"]);
    assert.equal(req.max_tokens, 64_000);
    assert.deepEqual(req.cache_control, { type: "ephemeral" }, "the conversation is cached too");
    assert.deepEqual(req.system, [{ type: "text", text: systemPrompt(), cache_control: { type: "ephemeral" } }]);
    const names = req.tools.map((t: any) => t.name);
    assert.ok(names.includes("search") && names.includes("read_entry"));
    assert.ok(names.includes("create_entry") && !names.includes("research_begin"), "the server's policy: no research or imports");
    assert.deepEqual(req.tools.at(-1).cache_control, { type: "ephemeral" }, "the tool list is cached");
    assert.equal(req.tools.filter((t: any) => t.cache_control).length, 1);
    assert.equal(req.tools.find((t: any) => t.name === "search").input_schema.type, "object");

    // Same prefix on the next turn, so the cache holds.
    await chat("again", conv);
    assert.deepEqual(fake.calls[1].tools, req.tools);
    assert.deepEqual(fake.calls[1].system, req.system);

    // No research runs, whatever the model asks for: the server never registered them.
    const research = await chat(`call research_begin {}`, conv);
    assert.match(research.text, /result: error: .*research_begin/i);

    // Writing works.
    const saved = await chat(`call create_entry {"title":"Coffee with Priya Raman","body":"At Northwind Labs."}`, conv);
    assert.equal(saved.result.ok, true);
    assert.equal(v.allEntries(false).length, 1);
    assert.equal(saved.events.find((e) => e.t === "tool_result").change, "created");
  } finally {
    await close();
  }
});

test("API engine: a refusal ends the turn and leaves no trace in the history", async () => {
  const fake = new FakeAnthropic();
  const { chat, close } = await setup({ fake });
  try {
    const conv = (await chat("refuse")).job.conversation;
    const refused = await chat("refuse", conv, { approve_api: true });
    assert.equal(refused.result.ok, false);
    assert.match(refused.result.error, /declined to answer this \(cyber\)/);
    assert.equal(refused.events.find((e) => e.t === "usage").usage.requests, 1, "the attempt still shows its usage");
    assert.equal((await chat("hello", conv)).text, "echo: hello | messages=1", "the refused turn was dropped");
  } finally {
    await close();
  }
});

test("router: Claude Code is used whenever it's available, key or not", async () => {
  const fake = new FakeAnthropic();
  const { chat, engineStatus, close } = await setup({ fake, claude: true });
  try {
    assert.equal((await engineStatus()).ok, true);
    const r = await chat("When was the lake day?");
    assert.match(r.text, /^turn 1: When was the lake day\?/);
    assert.equal(r.events.some((e) => e.t === "approval_needed" || e.t === "usage"), false);
    assert.equal(fake.calls.length, 0);
  } finally {
    await close();
  }
});

test("router: without Claude Code or a key, it says how to fix Claude Code", async () => {
  const { chat, engineStatus, close } = await setup();
  try {
    assert.equal((await engineStatus()).api, undefined);
    const r = await chat("hello");
    assert.equal(r.result.ok, false);
    assert.match(r.result.error, /^Claude Code isn't available: Claude Code .* not found/);
    assert.match(r.result.error, /\/login/);
    assert.match(r.result.error, /ANTHROPIC_API_KEY/);
    assert.equal(r.events.some((e) => e.t === "approval_needed"), false);
  } finally {
    await close();
  }
});

test("API settings, availability and the key kept away from Claude Code", async () => {
  assert.deepEqual(apiSettings({}, {}), { model: "claude-sonnet-5-5", effort: "medium" });
  assert.deepEqual(apiSettings({}, { LLACER_API_MODEL: "claude-opus-5-5", LLACER_API_EFFORT: "High" }), { model: "claude-opus-5-5", effort: "high" });
  assert.throws(() => apiSettings({}, { LLACER_API_EFFORT: "turbo" }), /LLACER_API_EFFORT must be one of low, medium, high, xhigh, max/);

  assert.deepEqual(await new ApiEngine({ apiKey: "" }).availability(), { ok: false, reason: "ANTHROPIC_API_KEY isn't set." });
  assert.equal((await new ApiEngine({ apiKey: "sk-test" }).availability()).ok, true);

  // Claude Code would bill the key instead of the subscription, without asking.
  assert.deepEqual(childEnv({ ANTHROPIC_API_KEY: "sk-test", ANTHROPIC_AUTH_TOKEN: "t", PATH: "p" }), { PATH: "p" });
});

test("usage: list-price estimate, per attempt when a refusal fallback ran", () => {
  assert.equal(priceOf("claude-sonnet-5-5")!.input, 2);
  assert.equal(priceOf("claude-sonnet-5")!.input, 2);
  assert.equal(priceOf("claude-opus-5-5")!.output, 20);
  assert.equal(priceOf("claude-unknown-9"), undefined);

  const t = new UsageTally("claude-sonnet-5-5");
  t.add("claude-sonnet-5-5", { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 4000 });
  assert.equal(t.usage.cost_usd, (1000 * 2 + 4000 * 2.5 + 100 * 10) / 1e6, "cache writes cost 1.25× input");
  // A declined attempt on Opus 5.5, then the fallback on Opus 5: each at its own price.
  const f = new UsageTally("claude-opus-5-5");
  f.add("claude-opus-5", {
    input_tokens: 10, output_tokens: 5, iterations: [
      { type: "message", model: "claude-opus-5-5", input_tokens: 1000, output_tokens: 0 },
      { type: "fallback_message", model: "claude-opus-5", input_tokens: 1000, output_tokens: 100 },
    ],
  });
  assert.equal(f.usage.model, "claude-opus-5");
  assert.equal(f.usage.input_tokens, 2000);
  assert.equal(f.usage.cost_usd, (1000 * 4 + 1000 * 5 + 100 * 25) / 1e6);
  const u = new UsageTally("claude-unknown-9");
  u.add("claude-unknown-9", { input_tokens: 1, output_tokens: 1 });
  assert.equal(u.usage.cost_usd, undefined, "no price, no guess");
  assert.equal(u.usage.output_tokens, 1);
});

test("history after a refusal fallback drops the declined model's thinking and tool calls", () => {
  const content: any[] = [
    { type: "thinking", thinking: "", signature: "a" },
    { type: "text", text: "Partial…" },
    { type: "tool_use", id: "t1", name: "search", input: {} },
    { type: "fallback", from: { model: "claude-sonnet-5-5" }, to: { model: "claude-sonnet-5" } },
    { type: "thinking", thinking: "", signature: "b" },
    { type: "tool_use", id: "t2", name: "search", input: {} },
  ];
  assert.deepEqual(echo(content).map((b: any) => b.signature ?? b.id ?? b.type), ["text", "fallback", "b", "t2"]);
  const plain: any[] = [{ type: "thinking", thinking: "", signature: "a" }, { type: "text", text: "Hi" }];
  assert.deepEqual(echo(plain), plain, "without a fallback, the turn goes back unchanged");
});

test("the web tools each engine offers: LLACER_WEB, and food only with the older LLACER_FOOD_WEB", async () => {
  const { webFor } = await import("../src/agent/prompts.ts");
  const { cliToolFlags, WEB_TOOLS } = await import("../src/agent/claude-code.ts");
  const { webTools } = await import("../src/agent/api.ts");
  assert.equal(webFor("claude-code", {}), "any", "the subscription: searches cost nothing extra");
  assert.equal(webFor("api", {}), "none", "API searches are billed: only with an opt-in");
  assert.deepEqual(cliToolFlags({ web: true }).allowed, ["mcp__llacer", ...WEB_TOOLS]);
  assert.deepEqual(cliToolFlags().allowed, ["mcp__llacer"]);
  assert.deepEqual(webTools("claude-sonnet-5-5").map((t: any) => t.type), ["web_search_20260209", "web_fetch_20260209"]);
  assert.deepEqual(webTools("claude-haiku-4-5").map((t: any) => t.type), ["web_search_20250305", "web_fetch_20250910"]);

  // With it on, the API engine offers the server's web tools ahead of llacer's (whose last one carries the cache mark).
  const fake = new FakeAnthropic();
  const { chat, close } = await setup({ fake });
  try {
    for (const [name, scope] of [["LLACER_WEB", "any"], ["LLACER_FOOD_WEB", "food"]] as const) {
      process.env[name] = "on";
      const conv = (await chat("hi")).job.conversation;
      await chat("hi", conv, { approve_api: true });
      delete process.env[name];
      const req = fake.calls.at(-1) as any;
      assert.deepEqual(req.tools.slice(0, 2).map((t: any) => t.name), ["web_search", "web_fetch"]);
      assert.equal(req.tools[0].max_uses, 5);
      assert.deepEqual(req.tools.at(-1).cache_control, { type: "ephemeral" });
      assert.deepEqual(req.system, [{ type: "text", text: systemPrompt({ web: scope }), cache_control: { type: "ephemeral" } }]);
    }
  } finally {
    delete process.env.LLACER_WEB;
    delete process.env.LLACER_FOOD_WEB;
    await close();
  }
});

test("two conversations on the API at once: each keeps its own history and counts its own usage", async () => {
  // Each conversation makes one tool call; the second's requests cost ten times the first's.
  const fake = new FakeAnthropic((params) => {
    const big = JSON.stringify(params.messages[0]).includes("big");
    return { ...defaultScript(params), usage: { input_tokens: big ? 1000 : 100 } };
  });
  const { chat, close } = await setup({ fake });
  try {
    const say = (name: string) => chat(`call search {"query":"${name}"}`, name, { approve_api: true });
    const [small, big] = await Promise.all([say("small"), say("big")]);
    const usage = (t: typeof small) => t.events.find((e) => e.t === "usage").usage;
    assert.deepEqual([usage(small).requests, usage(small).input_tokens], [2, 200]);
    assert.deepEqual([usage(big).requests, usage(big).input_tokens], [2, 2000]);
    const more = await Promise.all([chat("and?", "small"), chat("and?", "big")]);
    assert.deepEqual(more.map((t) => t.text), Array(2).fill("echo: and? | messages=5"));
  } finally {
    await close();
  }
});
