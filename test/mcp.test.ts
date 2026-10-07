import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { indexPathOf, tempVault } from "./helpers.ts";

const SERVER = fileURLToPath(new URL("../src/mcp/server.ts", import.meta.url));

test("MCP server: tools round-trip over stdio", async () => {
  const v = await tempVault();
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [SERVER], env: { ...process.env, LLACER_VAULT: v.root, LLACER_INDEX: indexPathOf(v) } as any }));
  const call = async (name: string, args: any = {}) => {
    const res: any = await client.callTool({ name, arguments: args });
    if (res.isError) throw new Error(res.content[0].text);
    return JSON.parse(res.content[0].text);
  };
  try {
    const tools = (await client.listTools()).tools.map((t) => t.name);
    for (const t of ["create_entry", "timeline", "resolve_place", "set_role", "request_unlock", "scan_local", "merge_tags", "merge_topics", "delete_topic", "add_todo", "interview_agenda"]) assert.ok(tools.includes(t), t);

    await call("upsert_topic", { type: "people", slug: "jane-doe", title: "Jane Doe" });
    const created = await call("create_entry", {
      title: "Talked with Jane",
      occurred: "2026-10-04T19:40:00-05:00",
      tags: ["family"],
      people: ["jane-doe"],
      events: [{ date: "2009-11-02", precision: "day", kind: "death", summary: "Grandma died", source: { said_by: "jane-doe" } }],
    });
    const tl = await call("timeline", { from: "2009-01-01", to: "2009-12-31" });
    assert.equal(tl.total, 1);
    assert.equal(tl.items[0].entry_id, created.id);
    const q = await call("add_todo", { todo_type: "question", title: "What was grandma's full name?", author: "agent", about_entries: [created.id], about_topics: ["jane-doe"] });
    assert.equal((await call("read_entry", { id: created.id })).open_todos[0].id, q.id);
    assert.equal((await call("read_topic", { slug: "jane-doe" })).open_todos.length, 1);
    const ctx = await call("get_context");
    assert.equal(ctx.counts.entries, 1);
    assert.equal(ctx.todos.questions, 1);
    await call("resolve_todo", { id: q.id, answer: "Mary Doe", changed: ["grandma-doe"] });
    assert.equal((await call("list_todos", {})).total, 0);
    assert.equal((await call("read_todo", { id: q.id })).meta.answer, "Mary Doe");
    for (const t of ["read_private", "list_private", "create_private_entry"]) assert.ok(!tools.includes(t), `${t} is folded into the regular tools`);
    assert.deepEqual((await call("list_entries", {})).entries.map((e: any) => e.id), [created.id]);
  } finally {
    await client.close();
  }
});

test("MCP server: --vault picks the vault, and every tool is there", async () => {
  const v = await tempVault();
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [SERVER, "--vault", v.root], env: { ...process.env, LLACER_VAULT: "", LLACER_INDEX: indexPathOf(v) } as any }));
  try {
    const res: any = await client.callTool({ name: "get_context", arguments: {} });
    assert.equal(JSON.parse(res.content[0].text).vault, v.root);
    const tools = (await client.listTools()).tools.map((t) => t.name);
    assert.ok(tools.includes("delete_topic") && tools.includes("research_begin"), "stdio has no policy");
  } finally {
    await client.close();
  }
});
