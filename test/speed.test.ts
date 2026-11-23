import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../src/mcp/tools.ts";
import { GUIDES, systemPrompt, toolPolicy, userMessage } from "../src/agent/prompts.ts";
import { claudeSettings } from "../src/agent/claude-code.ts";
import { TurnTimer, timingLine } from "../src/agent/timing.ts";
import { applyDraftEdit, expandReplies } from "../src/shared/draft-edit.ts";
import { tempVault } from "./helpers.ts";

test("prepare_entry looks everything up in one call; read-only tools say so", async () => {
  const v = await tempVault();
  await v.upsertTopic({ type: "people", slug: "priya-raman", title: "Priya Raman" });
  await v.upsertTopic({ type: "places", slug: "pine-cafe", title: "Pine Cafe" });
  await v.foods.upsert({ name: "Banana", serving: { label: "1 medium", g: 118 }, nutrients: { calories: 105 }, source: { type: "user" } } as any);
  await v.createEntry({ title: "Morning walk", occurred: "2026-10-09T08:00:00-05:00" });
  const timed: [string, number][] = [];
  const server = createMcpServer(v, { policy: toolPolicy(), guides: GUIDES, onResult: (t, _a, _o, ms) => timed.push([t, ms]) });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "t", version: "1" });
  await client.connect(b);
  const call = async (name: string, args: any) => {
    const r: any = await client.callTool({ name, arguments: args });
    if (r.isError) throw new Error(r.content[0].text);
    return JSON.parse(r.content[0].text);
  };
  const r = await call("prepare_entry", { occurred: "2026-10-09T12:00:00-05:00", foods: ["banana", "unheard-of stew"], names: [{ name: "Priya Raman", type: "people" }], places: ["Pine Cafe"], tags: ["friends"], plans: true });
  assert.equal(r.foods[0].matches[0].slug, "banana");
  assert.deepEqual(r.foods[1].matches, []);
  assert.equal(r.names[0].matches[0].slug, "priya-raman");
  assert.equal(r.places[0].place.slug, "pine-cafe");
  assert.deepEqual(r.same_day_entries.map((e: any) => e.title), ["Morning walk"]);
  assert.ok(Array.isArray(r.plans) || typeof r.plans === "object");
  assert.equal(timed[0][0], "prepare_entry");
  assert.equal(typeof timed[0][1], "number");
  assert.deepEqual((await call("prepare_entry", {})).foods, []);
  assert.match((await call("read_guide", { name: "journal-today" })).guide, /# journal-today/);
  const tools = new Map((await client.listTools()).tools.map((t) => [t.name, t]));
  assert.equal(tools.get("food_find")!.annotations?.readOnlyHint, true);
  for (const t of ["create_entry", "upsert_topic", "food_upsert", "photo_inbox", "request_unlock", "geocode_place"]) assert.ok(!tools.get(t)!.annotations?.readOnlyHint, t);
  await client.close();
});

test("the check-in's skill comes with its message, not in every prompt", () => {
  assert.doesNotMatch(systemPrompt(), /# journal-today/);
  assert.match(userMessage("Journal today"), /# journal-today[\s\S]*\[The user's message:\]\n\nJournal today$/);
  assert.match(userMessage("two eggs", false, [{ text: "Journal today", reply: "What did you eat?" }]), /# journal-today/);
  assert.doesNotMatch(userMessage("Journal this: today was good"), /# journal-today/);
});

test("the chat's model and effort are its own", () => {
  assert.deepEqual(claudeSettings({}, {}), { model: "claude-sonnet-5-5", effort: "medium" });
  assert.deepEqual(claudeSettings({ model: "opus" }, { LLACER_CLAUDE_MODEL: "x", LLACER_CLAUDE_EFFORT: "Low" }), { model: "opus", effort: "low" });
  assert.throws(() => claudeSettings({}, { LLACER_CLAUDE_EFFORT: "fast" }), /LLACER_CLAUDE_EFFORT/);
});

test("turn timing: model and tool time per request", () => {
  let now = 0;
  const t = new TurnTimer(() => now);
  const ev = (at: number, event: any) => { now = at; t.line({ type: "stream_event", event }); };
  assert.equal(t.result(), undefined);
  ev(1000, { type: "message_start", message: { model: "m", usage: { input_tokens: 10, cache_creation_input_tokens: 500 } } });
  ev(1500, { type: "content_block_start", content_block: { type: "tool_use", name: "mcp__llacer__prepare_entry" } });
  ev(1900, { type: "message_delta", usage: { output_tokens: 40 } });
  ev(2000, { type: "message_stop" });
  ev(2600, { type: "message_start", message: { model: "m", usage: { cache_read_input_tokens: 500 } } });
  ev(2700, { type: "content_block_start", content_block: { type: "text" } });
  ev(4600, { type: "message_stop" });
  now = 4700;
  const r = t.result()!;
  assert.deepEqual([r.total_ms, r.start_ms, r.first_text_ms, r.model_ms, r.tools_ms], [4700, 1000, 2700, 3000, 600]);
  assert.deepEqual(r.rounds[0], { model_ms: 1000, tools_ms: 600, tools: ["prepare_entry"], input: 10, cache_read: 0, cache_write: 500, output: 40 });
  assert.match(timingLine(r), /^4\.7s: 2 requests, model 3\.0s, tools 0\.6s, 1 calls/);
});

const edit = (from: string, to: string) => `<<<<\n${from}\n====\n${to}\n>>>>\n`;

test("draft edits: applied in order, and left alone when they don't fit", () => {
  const draft = "# Lunch\n\nWith Priya.\nWith Theo.\n";
  assert.equal(applyDraftEdit(draft, edit("With Priya.", "With $& Priya.") + edit("# Lunch", "# Late lunch")), "# Late lunch\n\nWith $& Priya.\nWith Theo.\n");
  assert.equal(applyDraftEdit(draft, edit("With Maya.", "")), null, "text has to match");
  assert.equal(applyDraftEdit(draft, edit("With ", "Without ")), null, "ambiguous");
  assert.equal(applyDraftEdit(draft, "just words"), null);
  const items = [
    { role: "llacer", text: `\`\`\`draft\n${draft}\`\`\`\nSave it?` },
    { role: "me", text: "it was late" },
    { role: "llacer", text: `\`\`\`draft-edit\n${edit("# Lunch", "# Late lunch")}\`\`\`\nSave it?` },
    { role: "llacer", text: `\`\`\`draft-edit\n${edit("# Late lunch", "# Very late lunch")}\`\`\`` },
    { role: "llacer", text: `\`\`\`draft-edit\n${edit("nowhere", "x")}\`\`\`` },
  ];
  const out = expandReplies(items);
  assert.equal(out[0], items[0]);
  assert.equal(out[2].text, "```draft\n# Late lunch\n\nWith Priya.\nWith Theo.\n```\nSave it?");
  assert.match(out[3].text, /^```draft\n# Very late lunch\n/);
  assert.equal(out[4], items[4]);
});
