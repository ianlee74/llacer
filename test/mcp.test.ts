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
    for (const t of ["create_entry", "timeline", "resolve_place", "set_role", "request_unlock", "scan_local", "merge_tags"]) assert.ok(tools.includes(t), t);

    await call("upsert_topic", { type: "people", slug: "jane-doe", title: "Jane Doe" });
    const created = await call("create_entry", {
      title: "Talked with Jane",
      occurred: "2026-10-04T19:40:00-05:00",
      tags: ["family"],
      people: ["jane-doe"],
      events: [{ date: "2009-11-02", precision: "day", kind: "death", summary: "Grandma died", source: { said_by: "jane-doe" } }],
    });
    const tl = await call("timeline", { from: "2000-01-01", to: "2000-12-31" });
    assert.equal(tl.total, 1);
    assert.equal(tl.items[0].entry_id, created.id);
    const ctx = await call("get_context");
    assert.equal(ctx.counts.entries, 1);
    await assert.rejects(call("read_private", { id: "x" }), /locked|not set up|Private/i);
  } finally {
    await client.close();
  }
});
