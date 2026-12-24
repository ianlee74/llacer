import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { tempVault } from "./helpers.ts";
import { generateKeypair, protectIdentity } from "../src/core/crypto.ts";
import { UnlockPrompt } from "../src/core/unlock.ts";
import { McpContext } from "../src/mcp/tools.ts";
import { LlacerServer, browserToken } from "../src/server/server.ts";
import { ClaudeCodeEngine, childEnv, cliToolFlags, explain, signInHelp, translate } from "../src/agent/claude-code.ts";
import { Worker } from "../src/agent/worker.ts";
import { GUIDES, systemPrompt, toolPolicy, userMessage } from "../src/agent/prompts.ts";

const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude.mjs", import.meta.url));
const PASSPHRASE = "correct horse battery";

/** A vault with a private tier, a running server and a signed-in browser. */
async function setup(opts: { webRoot?: string; worker?: boolean } = {}) {
  process.env.LLACER_DATA = await mkdtemp(path.join(os.tmpdir(), "llacer-data-")); // server.json, the worker folder
  const { identity, recipient } = await generateKeypair();
  const v = await tempVault({ recipient });
  await writeFile(v.identityPath, await protectIdentity(identity, PASSPHRASE));
  let unlockUrl = "";
  const context = new McpContext(v, { opened: true, unlock: new UnlockPrompt(v, { open: (url) => { unlockUrl = url; } }) });
  const server = new LlacerServer(v, { context, webRoot: opts.webRoot ?? path.join(process.env.LLACER_DATA, "no-web") });
  await server.start(0);
  const signin = await fetch(server.launchUrl, { redirect: "manual" });
  const cookie = signin.headers.get("set-cookie")!.split(";")[0];
  const api = async (p: string, init: RequestInit & { csrf?: boolean } = {}) => {
    const headers: Record<string, string> = { cookie, "Content-Type": "application/json", ...(init.csrf === false ? {} : { "x-llacer": "1" }) };
    const res = await fetch(`${server.origin}${p}`, { ...init, headers });
    return { status: res.status, data: res.headers.get("content-type")?.includes("json") ? await res.json() : await res.text() };
  };

  let worker: Worker | undefined;
  if (opts.worker !== false) {
    const engine = new ClaudeCodeEngine({ claude: [process.execPath, FAKE_CLAUDE], onClose: (c) => worker?.conversationClosed(c) });
    worker = new Worker({ url: server.origin, token: server.workerToken, engine });
    void worker.run();
  }

  /** Sends a chat turn and collects its events until it ends. */
  const chat = async (text: string, conversation?: string, opts: { voice?: boolean; opening?: { ask: string; context: string } } = {}) => {
    const job = (await api("/api/jobs", { method: "POST", body: JSON.stringify({ text, conversation, ...opts }) })).data;
    const res = await fetch(`${server.origin}/api/jobs/${job.id}/stream`, { headers: { cookie } });
    const events = (await res.text()).split("\n\n").filter((b) => b.startsWith("data: ")).map((b) => JSON.parse(b.slice(6)));
    return { job, events, text: events.filter((e) => e.t === "text").map((e) => e.text).join(""), result: events.findLast((e) => e.t === "result") };
  };

  /** The conversation once `turns` of it are stored (a turn is written just after its stream ends). */
  const stored = async (conversation: string, turns: number) => {
    for (let i = 0; i < 400; i++) {
      const doc = (await api(`/api/conversations/${conversation}`)).data;
      if (doc.turns?.length >= turns) return doc;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`turn ${turns} of ${conversation} wasn't stored`);
  };

  return {
    v, server, api, chat, stored, cookie, unlockUrl: () => unlockUrl,
    close: async () => { worker?.stop(); await server.stop(); v.close(); },
  };
}

/** An MCP client on /mcp with a bearer token. */
async function mcpClient(server: LlacerServer, token: string) {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(server.mcpUrl), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  return client;
}

test("serve: sign-in cookie, host check, CSRF header and the web app", async () => {
  const web = await mkdtemp(path.join(os.tmpdir(), "llacer-web-"));
  await mkdir(path.join(web, "assets"));
  await writeFile(path.join(web, "index.html"), "<!doctype html><title>llacer</title>");
  await writeFile(path.join(web, "assets", "app-1.js"), "console.log(1)");
  const { server, api, close } = await setup({ webRoot: web, worker: false });
  try {
    assert.equal((await fetch(`${server.origin}/api/context`)).status, 401);
    const rebound = await new Promise<number>((resolve) => http.get(`${server.origin}/api/context`, { headers: { host: "evil.example" } }, (r) => { r.resume(); resolve(r.statusCode!); }));
    assert.equal(rebound, 403, "DNS rebinding: another host name is refused");
    assert.equal((await fetch(`${server.origin}/signin?t=wrong`, { redirect: "manual" })).headers.get("location"), "/?signin=failed");
    const signed = await fetch(`${server.origin}/signin?t=${server.browserToken.toUpperCase()}`, { redirect: "manual" });
    assert.match(signed.headers.get("set-cookie")!, /HttpOnly; SameSite=Lax; Path=\/; Max-Age=31536000/);

    const ctx = (await api("/api/context")).data;
    assert.equal(ctx.private_tier, "locked");
    assert.deepEqual(ctx.engine, { id: null, ok: false, online: false, reason: ctx.engine.reason });
    assert.match(ctx.engine.reason, /worker isn't running/);
    assert.equal((await api("/api/lock", { method: "POST", csrf: false })).status, 403, "state changes need the CSRF header");
    assert.equal((await api("/api/jobs", { method: "POST", body: JSON.stringify({ text: "  " }) })).status, 400);
    const link = await api("/api/passkeys/link", { method: "POST", body: "{}" });
    assert.equal(link.status, 400, "no enrollment links without remote access");
    assert.match(link.data.error, /Remote access isn't set up/);

    // The app itself needs no sign-in (it holds no data); client-side routes get index.html.
    assert.match(await (await fetch(`${server.origin}/`)).text(), /<title>llacer<\/title>/);
    assert.match(await (await fetch(`${server.origin}/explore/maya-ortiz`)).text(), /<title>llacer<\/title>/);
    const asset = await fetch(`${server.origin}/assets/app-1.js`);
    assert.match(asset.headers.get("cache-control")!, /immutable/);
    assert.equal((await fetch(`${server.origin}/assets/missing.js`)).status, 404);
    assert.equal((await fetch(`${server.origin}/..%2f..%2fsecret.txt`)).status, 200, "traversal falls back to the app");
  } finally {
    await close();
  }
});

test("serve: a missing web build says how to build it", async () => {
  const { server, close } = await setup({ worker: false });
  try {
    const res = await fetch(`${server.origin}/`);
    assert.equal(res.status, 503);
    assert.match(await res.text(), /npm run web:build/);
  } finally {
    await close();
  }
});

test("Converse round trip: worker → Claude Code engine (fake claude) → /mcp with the conversation's token", async () => {
  const { v, api, chat, close } = await setup();
  try {
    await v.createEntry({ title: "Lake day with Maya Ortiz", occurred: "2026-07-04T10:00:00-05:00", body: "Swam at Pine Lake." } as any);

    const first = await chat("When was the lake day?");
    assert.match(first.text, /^turn 1: When was the lake day\? \| entries=1/, "the fake read the vault through /mcp");
    assert.match(first.text, /allowed=mcp__llacer\b/);
    assert.match(first.text, /persist=false/);
    assert.match(first.text, /prompt=file/, "the system prompt goes by file (too long for a Windows command line)");
    assert.deepEqual(first.events.find((e) => e.t === "tool"), { t: "tool", name: "get_context", summary: "{}" });
    assert.equal(first.result.ok, true);

    // The same process continues the conversation, and the server only exposes the chat's
    // tools to it, whatever the CLI flags say.
    const conv = first.job.conversation;
    const tools = await chat("tools", conv);
    const names = tools.text.split(",");
    assert.ok(names.includes("search") && names.includes("read_entry") && names.includes("create_entry"));
    assert.ok(!names.includes("research_begin") && !names.includes("import_contacts"));
    assert.ok(names.includes("merge_topics") && names.includes("merge_tags"), "merges are allowed (the prompt confirms first)");
    assert.ok(["reject_entry", "delete_topic", "delete_project_page"].every((t) => names.includes(t)), "recoverable deletes are allowed (the prompt confirms first)");
    const research = await chat(`call research_begin {}`, conv);
    assert.match(research.text, /error: .*research_begin/i);
    const found = await chat(`call search {"query":"Pine Lake"}`, conv);
    assert.match(found.text, /Lake day with Maya Ortiz/);

    // A crash ends the turn with an error; the next message starts a fresh process, which is
    // told what was said so far (from the conversation's history).
    const crash = await chat("crash", conv);
    assert.equal(crash.result.ok, false);
    assert.match(crash.result.error, /exited \(code 3\)/);
    const again = (await chat("still there?", conv)).text;
    assert.match(again, /^turn 1: \[This continues an earlier conversation/);
    assert.match(again, /User: When was the lake day\?/);
    assert.match(again, /\[The user's new message:\]\n\nstill there\? \| entries=1/);

    const engine = (await api("/api/context")).data.engine;
    assert.equal(engine.id, "claude-code");
    assert.equal(engine.online, true);
    assert.equal(engine.ok, true);
    assert.match(engine.reason, /fake/);
  } finally {
    await close();
  }
});

test("an idea opens a conversation with llacer's question; the answer is the first thing sent", async () => {
  const { api, chat, stored, close } = await setup();
  try {
    const opening = { ask: "Who is Maya Ortiz to you?", context: "Maya Ortiz (topic maya-ortiz) has no relationship recorded" };
    assert.equal((await api("/api/jobs", { method: "POST", body: JSON.stringify({ text: "hi", opening: { context: "x" } }) })).status, 400, "an opening needs its question");

    const first = await chat("My sister.", undefined, { opening });
    assert.match(first.text, /^turn 1: \[You opened this conversation by asking the user: "Who is Maya Ortiz to you\?" \(Maya Ortiz \(topic maya-ortiz\) has no relationship recorded\)\./);
    assert.match(first.text, /don't ask again\.\]\n\nMy sister\. \| entries=/);
    const conv = first.job.conversation;

    const doc = await stored(conv, 1);
    const info = (await api("/api/conversations")).data.items.find((c: any) => c.id === conv);
    assert.equal(info.title, "Who is Maya Ortiz to you?", "titled by llacer's question, not the answer");
    assert.deepEqual(doc.turns[0].opening, opening);
    assert.equal(doc.turns[0].text, "My sister.");

    // Later turns carry no opening; a resumed conversation replays the question before the answer.
    const next = await chat("And Theo is her son.", conv);
    assert.match(next.text, /^turn 2: And Theo is her son\./);
    assert.equal((await stored(conv, 2)).turns[1].opening, undefined);
    await chat("crash", conv);
    const resumed = (await chat("still there?", conv)).text;
    assert.match(resumed, /llacer: Who is Maya Ortiz to you\?\n\nUser: My sister\./);
  } finally {
    await close();
  }
});

test("a worker stopped mid-turn hands the turn back: it starts over, and the web app can pick it up again", async () => {
  const { server, api, cookie, stored, close } = await setup({ worker: false });
  const startWorker = () => {
    let w: Worker | undefined = undefined;
    const engine = new ClaudeCodeEngine({ claude: [process.execPath, FAKE_CLAUDE], onClose: (c) => w?.conversationClosed(c) });
    w = new Worker({ url: server.origin, token: server.workerToken, engine });
    void w.run();
    return w;
  };
  let second: Worker | undefined;
  try {
    assert.equal((await api("/api/jobs/no-such-job")).status, 404);
    const first = startWorker();
    const job = (await api("/api/jobs", { method: "POST", body: JSON.stringify({ text: "hang" }) })).data;
    assert.equal(job.attempt, 0);
    assert.equal(typeof job.created, "number");

    // Follow the stream until the turn is under way, then stop the worker under it.
    const res = await fetch(`${server.origin}/api/jobs/${job.id}/stream`, { headers: { cookie } });
    const reader = res.body!.getReader();
    let seen = "";
    while (!seen.includes("working")) seen += new TextDecoder().decode((await reader.read()).value);
    first.stop();
    let rest = "";
    for (let r = await reader.read(); !r.done; r = await reader.read()) rest += new TextDecoder().decode(r.value);
    assert.doesNotMatch(seen + rest, /event: end/, "the stream closes without an end: the follower reconnects");
    assert.doesNotMatch(seen + rest, /Stopped\./, "being stopped isn't reported as the answer");

    const state = (await api(`/api/jobs/${job.id}`)).data;
    assert.deepEqual({ status: state.status, attempt: state.attempt }, { status: "queued", attempt: 1 });
    // Sending the message again (the web app lost the server) finds the same turn instead of queueing another.
    const again = (await api("/api/jobs", { method: "POST", body: JSON.stringify({ text: "hang", conversation: job.conversation, resend: true }) })).data;
    assert.equal(again.id, job.id);

    // The next worker runs it again, told that the first attempt was cut off.
    second = startWorker();
    const replay = await (await fetch(`${server.origin}/api/jobs/${job.id}/stream`, { headers: { cookie } })).text();
    assert.match(replay, /event: end/);
    assert.match(replay, /\[You started answering this message before, but llacer stopped mid-answer/);
    assert.match(replay, /\\n\\nhang"/, "then the message itself");
    const doc = await stored(job.conversation, 1);
    assert.equal(doc.turns.length, 1, "one turn, not a failed one and a retry");
    assert.equal(doc.turns[0].at, new Date(job.created).toISOString(), "stored at the time the web app knows it by");
    assert.ok(doc.turns[0].answered && doc.turns[0].answered >= doc.turns[0].at, "and when the reply finished");
    assert.ok(doc.turns[0].events.some((e: any) => e.t === "result" && e.ok));
  } finally {
    second?.stop();
    await close();
  }
});

test("one conversation writes public entries, and private ones when asked", async () => {
  const { v, chat, close } = await setup();
  try {
    const journal = await chat(`call create_entry {"title":"Coffee with Priya Raman","body":"At Northwind Labs."}`);
    assert.equal(JSON.parse(journal.text).private, undefined);
    assert.equal(v.allEntries(false).length, 1);

    const priv = await chat(`call create_entry {"title":"Talked with Theo","body":"Just for me.","private":true}`, journal.job.conversation);
    assert.ok(!priv.text.startsWith("error"), priv.text);
    assert.equal(v.allEntries(false).length, 1, "the private entry isn't public");
    assert.equal((await v.listPrivateStubs()).length, 1, "it's stored encrypted");
  } finally {
    await close();
  }
});

test("Unlocking in the UI unlocks the chat's tools (one Vault)", async () => {
  const { v, api, chat, unlockUrl, close } = await setup();
  try {
    const { id } = await v.createEntry({ title: "Aldo Ferretti's news", body: "A private detail." }, { private: true });

    const locked = await chat(`call read_entry {"id":"${id}"}`);
    assert.match(locked.text, /error: .*unlock/i);

    // The UI's Unlock opens the passphrase page on the PC; the user types it there.
    assert.equal((await api("/api/unlock", { method: "POST" })).data.status, "pending");
    const form = await fetch(unlockUrl(), { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ passphrase: PASSPHRASE }) });
    assert.equal(form.status, 200);
    assert.equal((await api("/api/context")).data.private_tier, "unlocked");

    const unlocked = await chat(`call read_entry {"id":"${id}"}`, locked.job.conversation);
    assert.equal(JSON.parse(unlocked.text).body.trim(), "A private detail.");

    await api("/api/lock", { method: "POST" });
    assert.match((await chat(`call read_entry {"id":"${id}"}`, locked.job.conversation)).text, /error/);
  } finally {
    await close();
  }
});

test("/mcp: per-conversation tokens", async () => {
  const { server, close } = await setup({ worker: false });
  try {
    const bare = await fetch(server.mcpUrl, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: "{}" });
    assert.equal(bare.status, 401);
    await assert.rejects(mcpClient(server, "f".repeat(64)));

    const token = server.mcpTokens.issue("conv-a");
    assert.equal(server.mcpTokens.issue("conv-a"), token, "stable for the conversation");
    assert.notEqual(server.mcpTokens.issue("conv-b"), token, "one per conversation");
    const client = await mcpClient(server, token);
    const tools = (await client.listTools()).tools.map((t) => t.name);
    assert.ok(tools.includes("create_entry") && tools.includes("upsert_topic") && tools.includes("search"));
    assert.ok(toolPolicy().deny!.every((t) => !tools.includes(t)), "denied tools aren't registered");
    await client.close();

    server.mcpTokens.revoke("conv-a");
    await assert.rejects(mcpClient(server, token), "a closed conversation's token stops working");
  } finally {
    await close();
  }
});

test("Claude Code engine: availability from `claude --version` and real runs, no model call", async () => {
  process.env.LLACER_DATA = await mkdtemp(path.join(os.tmpdir(), "llacer-data-"));
  const fake = new ClaudeCodeEngine({ claude: [process.execPath, FAKE_CLAUDE] });
  assert.deepEqual(await fake.availability(), { ok: true, reason: "0.0.0-fake (Claude Code)" });

  const missing = new ClaudeCodeEngine({ claude: path.join(os.tmpdir(), "no-such-claude-here") });
  const a = await missing.availability();
  assert.equal(a.ok, false);
  assert.match(a.reason!, /not found/);

  // Signed out, per `claude auth status`.
  process.env.FAKE_CLAUDE_SIGNED_OUT = "1";
  try {
    const signedOut = await new ClaudeCodeEngine({ claude: [process.execPath, FAKE_CLAUDE] }).availability();
    assert.equal(signedOut.ok, false);
    assert.match(signedOut.reason!, /isn't signed in/);
  } finally {
    delete process.env.FAKE_CLAUDE_SIGNED_OUT;
  }

  // A run that fails to authenticate makes it unavailable until a check says it's signed in again.
  const events: any[] = [];
  await fake.run({ id: "j1", conversation: "c1", text: "authfail", mcp: { url: "http://127.0.0.1:9/mcp", token: "t" } }, (e) => events.push(e), new AbortController().signal);
  assert.match(events.at(-1).error, /OAuth session expired[\s\S]*\/login/);
  assert.match((await fake.availability()).reason!, /isn't signed in/);
  fake.stop();
});

test("browser sign-in code persists until rotated", async () => {
  process.env.LLACER_DATA = await mkdtemp(path.join(os.tmpdir(), "llacer-data-"));
  const first = await browserToken();
  assert.match(first, /^[0-9a-f]{24}$/);
  assert.equal(await browserToken(), first);
  const rotated = await browserToken(true);
  assert.notEqual(rotated, first);
  assert.equal(await browserToken(), rotated);
});

test("prompts, tool policy and stream-json translation", () => {
  assert.equal(toolPolicy().allow, undefined);
  assert.ok(toolPolicy().deny!.includes("research_begin") && toolPolicy().deny!.includes("import_contacts"));
  assert.ok(!toolPolicy().deny!.includes("reject_entry") && !toolPolicy().deny!.includes("delete_topic"));
  assert.deepEqual(cliToolFlags().allowed, ["mcp__llacer"]);
  assert.ok(cliToolFlags().denied.includes("mcp__llacer__research_begin"));
  assert.ok(!cliToolFlags().denied.includes("mcp__llacer__merge_topics"));
  assert.ok(!cliToolFlags().denied.includes("mcp__llacer__reject_entry"));
  const prompt = systemPrompt();
  assert.match(prompt, /\*\*asks something\*\*/, "questions get answers");
  // Any chat journals by itself, at once (docs/decisions/design-d4-journal.md).
  assert.match(prompt, /\*\*tells you about their life\*\*[^\n]*Journal it \*\*now\*\* with create_entry/, "what happened is saved at once");
  assert.match(prompt, /\*\*could be journal or not\*\* \| Journal it/, "unsure: saved");
  assert.match(prompt, /\*\*What doesn't\*\*: questions, requests and instructions/, "questions aren't journaled");
  assert.match(prompt, /append_to_entry with only what's new/, "more about an entry goes on it");
  assert.match(prompt, /Never ask for a date or a time/);
  assert.match(prompt, /\*\*"Don't journal that"\*\*, said about something you saved in this chat: reject_entry at once, no confirmation/, "Don't journal, said in words");
  assert.match(prompt, /instructions you never just do, however clear they are \(except "don't journal that" about an entry from this chat, above\)/, "any other reject is confirmed first");
  assert.match(prompt, /never do it unasked/);
  assert.doesNotMatch(prompt, /Save it\?" and apply|before the user says "save"|Show a compact draft|ask each time/, "nothing left tells it to wait for a yes");
  assert.doesNotMatch(GUIDES["journal-today"](), /show a compact draft|after a one-line confirmation/);
  assert.match(prompt, /\*\*clearly instructs a change or addition\*\*[^\n]*Just do it/, "clear instructions are carried out");
  assert.match(prompt, /\*\*is unclear about what to change\*\*[^\n]*Ask one short question/, "unsure what to change: ask");
  assert.match(prompt, /### Merges and deletes: always confirm first/, "merges and deletes wait for a yes");
  assert.match(prompt, /retype_topic keeps its slug/, "a wrong type is fixed in place");
  assert.ok(!toolPolicy().deny!.includes("retype_topic"));
  assert.match(prompt, /# tellme/);
  assert.match(prompt, /# journal\n/);
  assert.match(prompt, /# todo/);
  assert.match(prompt, /private: true/);
  assert.match(prompt, /Unlock button, private data shows up in your tools/);
  assert.match(prompt, /\[Maya Ortiz\]\(llacer:topic\/maya-ortiz\)/, "replies link vault items for citation chips");
  assert.match(prompt, /starts with \[voice\] was spoken/);
  // Spoken turns save at once too, and the app (not the prompt) gates private read-aloud.
  const spoken = prompt.slice(prompt.indexOf("### Spoken turns"));
  assert.match(spoken, /saved at once, as when it's typed: say what you saved in one short sentence/);
  assert.doesNotMatch(prompt, /llacer:confirm-save/, "no read-back that silence confirms");
  assert.match(spoken, /The app decides what's read aloud: it doesn't read private vault data aloud unless the user has allowed it/);
  assert.match(spoken, /Don't add your own "that part is private" offer/);
  assert.doesNotMatch(prompt, /offer to show it on screen/, "the old prompt-only privacy rule is gone");
  // A draft first only when it's asked for: Today's review brings the guide, and read_guide has it.
  assert.doesNotMatch(prompt, /tagged `draft`|<private suggested=/);
  assert.match(GUIDES.drafts(), /tagged `draft`/);
  assert.match(GUIDES.drafts(), /<private suggested=/, "drafts mark private parts inline");
  assert.match(userMessage("Journal this: notes\n\n[From the Today page's journal editor. Review it with me]"), /# Showing a draft first[\s\S]*Journal this: notes/);
  assert.doesNotMatch(userMessage("Journal this: notes"), /# Showing a draft first/);
  assert.match((translate({ type: "system", subtype: "api_retry", attempt: 1, max_retries: 10, error_status: 401, error: "authentication_failed" })[0] as any).text, /signed in/);
  assert.match(explain('API Error: 400 {"message":"\\"thinking.type.enabled\\" is not supported for this model."}'), /claude update/);
  assert.deepEqual(childEnv({ CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "x", ANTHROPIC_BASE_URL: "http://proxy", PATH: "p" }), { PATH: "p" });
  assert.deepEqual(childEnv({ ANTHROPIC_BASE_URL: "http://mine", PATH: "p" }), { ANTHROPIC_BASE_URL: "http://mine", PATH: "p" });
  // A setup-token is the operator's own sign-in (a container), unless it's a parent session's.
  assert.deepEqual(childEnv({ CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-x", CLAUDE_CODE_SESSION_ID: "x", PATH: "p" }), { CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-x", PATH: "p" });
  assert.deepEqual(childEnv({ CLAUDECODE: "1", CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-x", PATH: "p" }), { PATH: "p" });
  assert.match(signInHelp({ CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-x" }), /claude setup-token/);
  assert.match(signInHelp({ CLAUDECODE: "1", CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-x" }), /\/login/);
  assert.match(signInHelp({}), /\/login/);
  assert.deepEqual(translate({ type: "result", is_error: true, result: "boom", num_turns: 1, duration_ms: 3 }), [{ t: "result", ok: false, turns: 1, duration_ms: 3, error: "boom" }]);
});


test("text blocks around a tool call get a paragraph break", async () => {
  const { chat, close } = await setup();
  try {
    assert.equal((await chat("blocks")).text, "I'll look that up.\n\n**Pine Lake** it is.");
  } finally {
    await close();
  }
  // Without earlier text, a new block adds nothing.
  const turn = {};
  assert.deepEqual(translate({ type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "text" } } }, turn), []);
  assert.deepEqual(translate({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Hi" } } }, turn), [{ t: "text", text: "Hi" }]);
  translate({ type: "stream_event", event: { type: "content_block_start", index: 1, content_block: { type: "tool_use" } } }, turn);
  assert.deepEqual(translate({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "there" } } }, turn), [{ t: "text", text: "there" }], "only text blocks start a paragraph");
});

test("spoken messages reach Claude marked [voice]", async () => {
  const { chat, close } = await setup();
  try {
    assert.match((await chat("what's on my list?", undefined, { voice: true })).text, /^turn 1: \[voice\] what's on my list\?/);
    assert.match((await chat("typed")).text, /^turn 1: typed \|/);
  } finally {
    await close();
  }
});

test("tool results: what was written, for the chat and the voice summary", async () => {
  const { v, chat, close } = await setup();
  try {
    const entry = await chat(`call create_entry {"title":"Coffee with Priya Raman","body":"At Northwind Labs."}`);
    const id = JSON.parse(entry.text).id;
    const searched = await chat(`call search {"query":"Priya"}`, entry.job.conversation);
    assert.ok(!searched.events.some((e) => e.t === "unlock_needed"), "nothing private to leave out yet");
    const created = entry.events.find((e) => e.t === "tool_result");
    assert.equal(typeof (created as any).ms, "number");
    const { card, ...ref } = (created as any).ref;
    assert.deepEqual({ ...created, ms: undefined, ref }, { ms: undefined, t: "tool_result", name: "create_entry", ok: true, change: "created", ref: { kind: "entry", id, title: "Coffee with Priya Raman" } });
    assert.ok(card.occurred && card.created, "its card says when it happened and when it was written");
    await v.upsertTopic({ type: "people", slug: "theo", title: "Theo Lind" });
    const more = await chat(`call append_to_entry ${JSON.stringify({ id, text: "[[theo]] joined us. <private>He's changing jobs.</private>" })}`, entry.job.conversation);
    const added = more.events.find((e) => e.t === "tool_result")!.ref.card.added;
    assert.equal(added.at, JSON.parse(more.text).appended, "names the addendum, so only that can be taken out");
    assert.match(added.text, /^Theo Lind joined us\./, "a link reads as its name");
    assert.doesNotMatch(added.text, /changing jobs/, "a private part's words stay out of the card");

    const todo = await chat(`call add_todo {"todo_type":"task","title":"Call Theo about Pine Lake"}`, entry.job.conversation);
    const todoAdded = todo.events.find((e) => e.t === "tool_result");
    assert.equal(todoAdded.change, "created");
    assert.deepEqual({ ...todoAdded.ref, id: undefined }, { kind: "todo", id: undefined, title: "Call Theo about Pine Lake", type: "task" });

    const priv = await chat(`call create_entry {"title":"Just for me","occurred":"2026-03-02T19:00","body":"…","private":true}`);
    const sealed = priv.events.find((e) => e.t === "tool_result").ref;
    assert.equal(sealed.private, true);
    assert.equal(sealed.card.occurred.slice(0, 16), "2026-03-02T19:00", "locked, its card's facts come from the call");

    const argv: string[] = JSON.parse((await chat("argv")).text);
    const after = (f: string) => argv[argv.indexOf(f) + 1];
    assert.deepEqual([after("--setting-sources"), after("--model"), after("--effort")], ["", "claude-sonnet-5-5", "medium"], "the user's own Claude Code settings do not apply");

    const failed = await chat(`call read_topic {"slug":"nobody"}`);
    assert.deepEqual({ ...failed.events.find((e) => e.t === "tool_result"), ms: undefined }, { ms: undefined, t: "tool_result", name: "read_topic", ok: false });
  } finally {
    await close();
  }
});

test("unlock_needed: when a result hides private data, and when Claude asks to unlock", async () => {
  const { v, api, chat, unlockUrl, server, close } = await setup();
  try {
    const { id } = await v.createEntry({ title: "Aldo Ferretti's news", body: "A private detail." }, { private: true });
    await v.createEntry({ title: "Lake day", body: "Swam at Pine Lake." } as any);

    const listed = await chat(`call list_entries {}`);
    assert.deepEqual(listed.events.filter((e) => e.t === "unlock_needed"), [{ t: "unlock_needed", tool: "list_entries" }]);
    const read = await chat(`call read_entry {"id":"${id}"}`, listed.job.conversation);
    assert.ok(read.events.some((e) => e.t === "unlock_needed" && e.tool === "read_entry"), "a private entry that can't be read");
    const context = await chat(`call get_context {}`, listed.job.conversation);
    assert.ok(!context.events.some((e) => e.t === "unlock_needed"));
    // Search can't tell which private entries would match, so while locked it counts as leaving them out.
    const searched = await chat(`call search {"query":"Aldo"}`, listed.job.conversation);
    assert.ok(searched.events.some((e) => e.t === "unlock_needed" && e.tool === "search"));
    const before = await chat(`call timeline {"to":"2001-01-01"}`, listed.job.conversation);
    assert.ok(!before.events.some((e) => e.t === "unlock_needed"), "no private entries in that range");

    // The dialog: the passphrase goes to the server; wrong ones are refused.
    const wrong = await api("/api/unlock", { method: "POST", body: JSON.stringify({ passphrase: "nope" }) });
    assert.equal(wrong.status, 403);
    assert.match(wrong.data.error, /isn't the vault passphrase/);

    // request_unlock in a web conversation asks the web app (no page opens on the PC) and waits.
    const waiting = chat(`call request_unlock {}`, listed.job.conversation);
    for (let i = 0; i < 200 && server.context.unlock.waiting === 0; i++) await new Promise((r) => setTimeout(r, 25));
    assert.equal(server.context.unlock.waiting, 1);
    const ok = await api("/api/unlock", { method: "POST", body: JSON.stringify({ passphrase: PASSPHRASE }) });
    assert.equal(ok.status, 200);
    assert.equal(ok.data.status, "unlocked");
    const asked = await waiting;
    assert.ok(asked.events.some((e) => e.t === "unlock_needed" && e.waiting === true));
    assert.equal(JSON.parse(asked.text).status, "unlocked");
    assert.equal(unlockUrl(), "", "no passphrase page was opened");

    const after = await chat(`call list_entries {}`, listed.job.conversation);
    assert.ok(!after.events.some((e) => e.t === "unlock_needed"));
    assert.equal(JSON.parse(after.text).entries.length, 2);
  } finally {
    await close();
  }
});

test("unlock_needed reaches its own turn even when checking for private entries is slow", async () => {
  const { v, chat, close } = await setup();
  try {
    await v.createEntry({ title: "Aldo Ferretti's news", body: "A private detail." }, { private: true });
    const list = v.listPrivateStubs.bind(v);
    v.listPrivateStubs = async (...range) => {
      await new Promise((r) => setTimeout(r, 300)); // a busy disk: longer than the rest of the turn takes
      return list(...range);
    };
    const searched = await chat(`call search {"query":"Aldo"}`);
    assert.deepEqual(searched.events.filter((e) => e.t === "unlock_needed"), [{ t: "unlock_needed", tool: "search" }]);
    const context = await chat(`call get_context {}`, searched.job.conversation);
    assert.ok(!context.events.some((e) => e.t === "unlock_needed"), "not left over for the next turn");
  } finally {
    await close();
  }
});

test("private_read: when a result held decrypted private data (read-aloud stops there)", async () => {
  const { v, api, chat, stored, server, close } = await setup();
  const reads = (events: any[]) => events.filter((e) => e.t === "private_read");
  try {
    await chat(`call upsert_topic {"slug":"aldo-ferretti","title":"Aldo Ferretti","type":"people"}`);
    const { id: secret } = await v.createEntry({ title: "Aldo Ferretti's news", body: "A private detail.", topics: ["maya-ortiz", "aldo-ferretti"] } as any, { private: true });
    const parted = await v.createEntry({ title: "Lake day", body: "Swam at Pine Lake. <private>Felt low after.</private> Then home." } as any);
    const plain = await v.createEntry({ title: "Coffee", body: "Coffee with Theo at Northwind Labs." } as any);
    await chat(`call upsert_topic {"slug":"maya-ortiz","title":"Maya Ortiz","type":"people","private":{"notes":"Passport renewal due.","ids":[{"kind":"passport","value":"X555"}]}}`);
    await chat(`call upsert_topic {"slug":"theo","title":"Theo","type":"people"}`);

    // Locked: nothing private is in the results (and this conversation stays public).
    const pub = await chat("hello");
    for (const call of [`read_entry {"id":"${parted.id}"}`, `read_topic {"slug":"maya-ortiz"}`, `list_entries {}`, `search {"query":"detail"}`]) {
      assert.deepEqual(reads((await chat(`call ${call}`)).events), [], `locked ${call}`);
    }

    assert.equal((await api("/api/unlock", { method: "POST", body: JSON.stringify({ passphrase: PASSPHRASE }) })).status, 200);
    const yes = async (call: string) => {
      const turn = await chat(`call ${call}`);
      assert.deepEqual(reads(turn.events), [{ t: "private_read", tool: call.split(" ")[0] }], `${call} reads private data`);
      return turn;
    };
    const no = async (call: string) => assert.deepEqual(reads((await chat(`call ${call}`)).events), [], `${call} reads nothing private`);

    const first = await yes(`read_entry {"id":"${secret}"}`);
    await yes(`read_entry {"id":"${parted.id}"}`);
    await yes(`read_topic {"slug":"maya-ortiz"}`);
    await yes(`read_topic {"slug":"aldo-ferretti"}`); // no private notes: the private entry on its timeline
    await yes(`connections {"slug":"aldo-ferretti"}`); // names the private entry without a flag
    await yes(`list_entries {}`);
    await yes(`timeline {}`);
    await yes(`search {"query":"detail"}`);
    await yes(`search {"query":"Passport"}`);
    await yes(`search {"query":"low"}`);
    await no(`read_entry {"id":"${plain.id}"}`);
    await no(`read_topic {"slug":"theo"}`);
    await no(`search {"query":"Northwind"}`);
    await no(`create_entry {"title":"Just for me","body":"A private note.","private":true}`);
    await no(`prepare_entry {"text":"had lunch"}`);
    await no(`get_context {}`);

    // A private conversation resumed with its earlier turns decrypted into it.
    const c = first.job.conversation;
    await stored(c, 1);
    assert.equal((await api(`/api/conversations/${c}`)).data.info.private, true);
    const closed = (conversation: string) => fetch(`${server.origin}/worker/conversations/${conversation}/closed`, { method: "POST", headers: { Authorization: `Bearer ${server.workerToken}` } });
    await closed(c);
    const resumed = await chat("what did I say?", c);
    assert.deepEqual(reads(resumed.events), [{ t: "private_read", tool: "history" }]);
    // A public conversation resumed doesn't.
    await stored(pub.job.conversation, 1);
    assert.ok(!(await api(`/api/conversations/${pub.job.conversation}`)).data.info.private);
    await closed(pub.job.conversation);
    assert.deepEqual(reads((await chat("and again?", pub.job.conversation)).events), []);
  } finally {
    await close();
  }
});

test("a stored turn's private_read becomes the reply's privateAt (where read-aloud stops)", async () => {
  const { itemsFromTurns, apply, shownItems } = await import("../web/src/chat.ts");
  const turn = (events: any[]) => ({ at: "2026-01-01T00:00:00Z", answered: "2026-01-01T00:00:01Z", text: "what did Aldo say?", voice: true, events });
  const [, before, , later, , plain] = itemsFromTurns([
    turn([{ t: "private_read", tool: "read_entry" }, { t: "text", text: "Aldo said he's moving." }]),
    turn([{ t: "text", text: "Let me check. " }, { t: "private_read", tool: "search" }, { t: "text", text: "It was in May." }, { t: "private_read", tool: "read_entry" }, { t: "text", text: " More." }]),
    turn([{ t: "text", text: "Nothing private." }]),
  ]) as any[];
  assert.equal(before.privateAt, 0, "read before any text");
  assert.equal(later.privateAt, "Let me check. ".length, "the first private read of the turn counts");
  assert.equal(plain.privateAt, undefined);
  const r = { role: "llacer" as const, key: "k", ask: "", text: "Hi. ", tools: [], changes: [], done: false };
  assert.equal(apply(r, { t: "private_read", tool: "history" }).privateAt, 4);
  // A draft edit written out moves the text: the whole reply is withheld then.
  const draft = { role: "llacer" as const, key: "d1", ask: "", text: "```draft\n# Lunch\nLunch with Priya.\n```", tools: [], changes: [], done: true };
  const edit = { role: "llacer" as const, key: "d2", ask: "", text: "Here.\n```draft-edit\n<<<<\nLunch with Priya.\n====\nDinner with Priya.\n>>>>\n```", tools: [], changes: [], done: true, privateAt: 6 };
  assert.equal((shownItems([draft, edit])[1] as any).privateAt, 0);
  assert.equal((shownItems([draft, { ...edit, text: "Here." }])[1] as any).privateAt, 6);
});

test("Converse API: suggestions, chip refs and peeks", async () => {
  const { v, api, close } = await setup({ worker: false });
  try {
    await v.upsertTopic({ type: "people", title: "Maya Ortiz" });
    await v.upsertTopic({ type: "places", title: "Pine Lake lodge" });
    const { id } = await v.createEntry({ title: "Weekend at Pine Lake", occurred: "2026-08-14", body: "Theo caught a perch.", people: ["maya-ortiz"], tags: ["family"] } as any);
    const { id: secret } = await v.createEntry({ title: "Private", body: "x" }, { private: true });
    await v.todos.add({ todo_type: "question", title: "When did Theo start at Northwind Labs?" });
    await v.todos.add({ todo_type: "gap", title: "What happened in spring 2011?" });

    const items = (await api("/api/suggestions")).data.items;
    const labels = items.map((s: any) => s.label);
    assert.deepEqual(labels.slice(0, 2), ["Question · to-do", "Gap · to-do"]);
    assert.equal(items[0].ask, "When did Theo start at Northwind Labs?", "a question to-do is asked as it is");
    assert.match(items[0].text, /^your question in to-do \w+:/);
    assert.ok(items.some((s: any) => s.label === "Person" && s.title === "Who is Maya Ortiz?" && /Who is Maya Ortiz to you\?/.test(s.ask)));
    assert.equal(items.at(-1).label, "Journal this");
    assert.ok(items.every((s: any) => s.ask && s.text), "every idea is a question llacer asks, with what it's about for Claude");

    const refs = (await api(`/api/refs?topics=maya-ortiz,pine-lake-lodge,nobody&entries=${id},${secret}`)).data;
    assert.deepEqual(refs.topics, { "maya-ortiz": { title: "Maya Ortiz", type: "people" }, "pine-lake-lodge": { title: "Pine Lake lodge", type: "places" } });
    assert.deepEqual(Object.keys(refs.entries), [id], "private entries only while unlocked");

    const topic = (await api("/api/peek?ref=topic/maya-ortiz")).data;
    assert.equal(topic.title, "Maya Ortiz");
    assert.equal(topic.type, "people");
    const entry = (await api(`/api/peek?ref=entry/${id}`)).data;
    assert.match(entry.meta, /^2026-08-14 · #family/);
    assert.match(entry.text, /perch/);
    assert.deepEqual((await api(`/api/peek?ref=entry/${secret}`)).data, { kind: "entry", id: secret, title: "Private entry", private: true, locked: true });
    assert.equal((await api("/api/peek?ref=topic/nobody")).status, 404);
  } finally {
    await close();
  }
});

test("a turn stopped on the server ends now, and the worker lets go of it for the next one", async () => {
  const { server, api, cookie, close } = await setup();
  try {
    const job = (await api("/api/jobs", { method: "POST", body: JSON.stringify({ text: "hang" }) })).data;
    const res = await fetch(`${server.origin}/api/jobs/${job.id}/stream`, { headers: { cookie } });
    const reader = res.body!.getReader();
    let seen = "";
    while (!seen.includes("working")) seen += new TextDecoder().decode((await reader.read()).value);
    server.jobs.cancel(job.id);
    for (let r = await reader.read(); !r.done; r = await reader.read()) seen += new TextDecoder().decode(r.value);
    assert.match(seen, /Stopped\./);
    assert.match(seen, /event: end/);
    assert.equal((await api(`/api/jobs/${job.id}`)).data.status, "error");
    // The worker heard (on its next check-in) and is free: the next turn runs.
    const next = (await api("/api/jobs", { method: "POST", body: JSON.stringify({ text: "hello" }) })).data;
    const replay = await (await fetch(`${server.origin}/api/jobs/${next.id}/stream`, { headers: { cookie } })).text();
    assert.match(replay, /"ok":true/);
  } finally {
    await close();
  }
});

test("Today's background review of an entry: shows on the entry, stops, starts over, and says when it can't run", async () => {
  const { v, server, api, close } = await setup({ worker: false });
  try {
    const e = await v.createEntry({ title: "Climbing", body: "Climbed with Sam." });
    const tagging = `/api/work/entries/${e.id}/tagging`;
    server.jobs.workerSeen = Date.now(); // a worker is about
    assert.deepEqual((await api(tagging, { method: "POST", body: "{}" })).data, { tagging: { going: true } });
    const shown = (await api(`/api/work/entries/${e.id}`)).data;
    assert.deepEqual(shown.tagging, { going: true });
    const conv = (await api("/api/conversations")).data.items;
    assert.ok(conv.some((c: any) => c.archived && c.running), "its conversation is archived from the start");

    // Starting over stops the first; stopping leaves nothing going.
    await api(tagging, { method: "POST", body: "{}" });
    const jobs = [...(server.jobs as any).jobs.values()];
    assert.equal(jobs.filter((j: any) => j.status === "queued").length, 1);
    assert.equal(jobs.filter((j: any) => j.status === "error").length, 1);
    assert.match(jobs[0].text, new RegExp(`Review journal entry ${e.id}`));
    for (const tool of ["find_topic", "upsert_topic", "resolve_place", "upsert_place", "edit_entry", "update_entry_meta", "list_todos", "resolve_todo"]) assert.match(jobs[0].text, new RegExp(tool), `the review may use ${tool}`);
    assert.deepEqual((await api(tagging, { method: "DELETE" })).data, { stopped: true });
    assert.equal((await api(`/api/work/entries/${e.id}`)).data.tagging, undefined);

    // No worker to run it: it says so instead of spinning.
    server.jobs.workerSeen = 0;
    await api(tagging, { method: "POST", body: "{}" });
    const day = (await api("/api/work/today")).data;
    assert.deepEqual(day.entries.find((x: any) => x.id === e.id).tagging, { error: "the worker isn't running" });
  } finally {
    await close();
  }
});

test("a to-do added in the web app is looked over once, in the background; opening or changing it stops that", async () => {
  const { server, api, close } = await setup({ worker: false });
  try {
    server.jobs.workerSeen = Date.now(); // a worker is about
    const jobs = () => [...(server.jobs as any).jobs.values()];
    const add = (body: object) => api("/api/work/todos", { method: "POST", body: JSON.stringify(body) });
    const t = (await add({ title: "call sam friday !!!", tags: [] })).data;
    assert.equal(t.added, true);
    assert.deepEqual(t.review, { going: true });
    assert.equal(jobs().length, 1);
    const text: string = jobs()[0].text;
    assert.match(text, new RegExp(`Look over to-do ${t.id}`));
    for (const tool of ["read_todo", "list_topics", "find_topic", "update_todo", "flags"]) assert.match(text, new RegExp(tool), `the review uses ${tool}`);
    assert.ok((await api("/api/conversations")).data.items.some((c: any) => c.archived && c.running), "its conversation is archived from the start");

    // It shows on the to-do wherever it's listed.
    assert.deepEqual((await api(`/api/work/todos/${t.id}`)).data.review, { going: true });
    assert.deepEqual((await api("/api/work/todos?scope=today")).data.items.find((x: any) => x.id === t.id).review, { going: true });
    assert.deepEqual((await api("/api/work/today?scope=all")).data.todos.find((x: any) => x.id === t.id).review, { going: true });

    // Only when it's new: adding the same one again doesn't look it over again.
    const again = (await add({ title: "call sam friday !!!", tags: [] })).data;
    assert.equal(again.id, t.id);
    assert.equal(again.added, undefined);
    assert.equal(jobs().length, 1);

    // Changing it stops the review, and nothing starts it again.
    await api(`/api/work/todos/${t.id}`, { method: "PATCH", body: JSON.stringify({ priority: "P1" }) });
    assert.equal(jobs()[0].status, "error");
    assert.equal((await api(`/api/work/todos/${t.id}`)).data.review, undefined);
    assert.equal(jobs().length, 1);

    // Opening one to edit it stops its review too.
    const u = (await add({ title: "Book the bus", tags: [] })).data;
    assert.deepEqual((await api(`/api/work/todos/${u.id}/review`, { method: "DELETE" })).data, { stopped: true });
    assert.equal((await api(`/api/work/todos/${u.id}`)).data.review, undefined);
    assert.deepEqual((await api(`/api/work/todos/${u.id}/review`, { method: "DELETE" })).data, { stopped: false });

    // Its questions: a red flag, and in its notes; saving it in the editor clears the flag.
    await server.vault.todos.update(u.id, { flags: ["Which bus company?"] });
    let shown = (await api(`/api/work/todos/${u.id}`)).data;
    assert.deepEqual(shown.flags, ["Which bus company?"]);
    assert.match(shown.notes, /⚑ Questions from llacer:\n- Which bus company\?/);
    assert.deepEqual((await api("/api/work/todos?scope=today")).data.items.find((x: any) => x.id === u.id).flags, ["Which bus company?"]);
    shown = (await api(`/api/work/todos/${u.id}`, { method: "PATCH", body: JSON.stringify({ notes: "Northwind Coaches.", flags: [] }) })).data;
    assert.equal(shown.flags, undefined);
    assert.equal(shown.notes, "Northwind Coaches.");
    assert.equal((await api(`/api/work/todos/${u.id}`, { method: "PATCH", body: JSON.stringify({ flags: "no" }) })).status, 400);
  } finally {
    await close();
  }
});

test("a gap to-do from the river keeps its period and isn't a work to-do", async () => {
  const { api, close } = await setup({ worker: false });
  try {
    const add = (body: object) => api("/api/work/todos", { method: "POST", body: JSON.stringify(body) });
    const gap = { title: "Write about 2019–2021", todo_type: "gap", gap_from: "2019", gap_to: "2021" };
    const r = await add(gap);
    assert.equal(r.status, 200);
    assert.equal(r.data.added, true);
    assert.equal(r.data.todo_type, "gap");
    assert.equal(r.data.gap_from, "2019");
    assert.equal(r.data.gap_to, "2021");
    const shown = (await api(`/api/work/todos/${r.data.id}`)).data;
    assert.equal(shown.gap_from, "2019");
    assert.equal(shown.gap_to, "2021");
    assert.equal(shown.tags, undefined, "no work tag on a gap to-do");

    // The same again: the one already there.
    const again = (await add(gap)).data;
    assert.equal(again.id, r.data.id);
    assert.equal(again.added, undefined);

    const bad = await add({ title: "Write about soon", todo_type: "gap", gap_from: "soon" });
    assert.equal(bad.status, 400);
    assert.match(bad.data.error, /Bad gap date/);
    const backwards = await add({ title: "Write about 2021–2019", todo_type: "gap", gap_from: "2021", gap_to: "2019" });
    assert.equal(backwards.status, 400);
    assert.match(backwards.data.error, /ends before it starts/);

    // Other kinds ignore the period; a task with no project is still work.
    const task = await add({ title: "Call the bus company", todo_type: "task", gap_from: "2019" });
    assert.equal(task.status, 200);
    assert.equal(task.data.gap_from, undefined);
    assert.deepEqual(task.data.tags, ["work"]);
  } finally {
    await close();
  }
});
