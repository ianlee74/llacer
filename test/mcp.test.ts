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
    await call("update_todo", { id: q.id, flags: ["Maiden name or married name?"] });
    const flagged = await call("read_todo", { id: q.id });
    assert.deepEqual(flagged.meta.flags, ["Maiden name or married name?"]);
    assert.match(flagged.body, /⚑ Questions from llacer:\n- Maiden name or married name\?/);
    assert.deepEqual((await call("list_todos", {})).items[0].flags, ["Maiden name or married name?"]);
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

test("MCP server: work tools — project on entries, edit with history, project pages, templates, P1–P3", async () => {
  const v = await tempVault();
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [SERVER], env: { ...process.env, LLACER_VAULT: v.root, LLACER_INDEX: indexPathOf(v) } as any }));
  const call = async (name: string, args: any = {}) => {
    const res: any = await client.callTool({ name, arguments: args });
    if (res.isError) throw new Error(res.content[0].text);
    return JSON.parse(res.content[0].text);
  };
  try {
    await call("upsert_topic", { type: "projects", slug: "q4-offsite", title: "Q4 offsite" });
    const e = await call("create_entry", { title: "Venue call", body: "Pine Lake lodge has room.", project: "q4-offsite", type: "meeting" });
    assert.equal((await call("read_entry", { id: e.id })).meta.project, "q4-offsite");
    await call("edit_entry", { id: e.id, body: "Pine Lake lodge has room for 40." });
    const hist = await call("entry_history", { id: e.id });
    assert.equal(hist.versions.length, 1);
    assert.match((await call("entry_history", { id: e.id, file: hist.versions[0].file })).body, /has room\./);

    const page = await call("write_project_page", { project: "q4-offsite", title: "Goals", body: "- Book the lodge" });
    await call("write_project_page", { project: "q4-offsite", page: page.slug, body: "- Book the lodge\n- Plan the bus" });
    assert.deepEqual((await call("list_project_pages", { project: "q4-offsite" })).pages.map((p: any) => p.title), ["Goals"]);
    assert.match((await call("read_project_page", { project: "q4-offsite", page: page.slug })).body, /Plan the bus/);
    assert.ok((await call("list_templates")).templates.some((t: any) => t.name === "Meeting"));

    const a = await call("add_todo", { todo_type: "task", title: "Book the bus", priority: "P1", about_topics: ["q4-offsite"] });
    const b = await call("add_todo", { todo_type: "task", title: "Old style", priority: 2 });
    assert.equal(a.todo.priority, "P1");
    assert.equal(b.todo.priority, "P3");
    await call("reorder_todos", { ids: [b.id, a.id] });
    assert.deepEqual((await call("list_todos", { sort: "order" })).items.map((t: any) => t.title), ["Old style", "Book the bus"]);
    assert.deepEqual((await call("list_todos", { about: "q4-offsite" })).items.map((t: any) => t.id), [a.id]);
  } finally {
    await client.close();
  }
});
