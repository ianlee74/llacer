import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { LocalVault } from "../src/core/vault.ts";
import { tempVault } from "./helpers.ts";

const SERVER = fileURLToPath(new URL("../src/mcp/server.ts", import.meta.url));

/** Two registered vaults, personal (default) and work, and an MCP client on the stdio server. */
async function setup(args: string[] = []) {
  const data = await mkdtemp(path.join(os.tmpdir(), "llacer-data-"));
  const personal = await tempVault();
  const work = await tempVault();
  personal.close();
  work.close();
  const { writeFile, mkdir } = await import("node:fs/promises");
  await mkdir(data, { recursive: true });
  await writeFile(path.join(data, "config.json"), JSON.stringify({
    vaults: [
      { id: "personal", name: "Personal", path: personal.root, enabled: true },
      { id: "work", name: "Work", path: work.root, enabled: true },
    ],
    default_vault: "personal",
  }));
  const stderr: string[] = [];
  const transport = new StdioClientTransport({
    command: process.execPath, args: [SERVER, ...args], stderr: "pipe",
    env: { ...process.env, LLACER_DATA: data, LLACER_VAULT: "", LLACER_INDEX: path.join(data, "index.sqlite") } as any,
  });
  transport.stderr?.on("data", (d) => stderr.push(String(d)));
  const client = new Client({ name: "test", version: "1" });
  await client.connect(transport);
  const call = async (name: string, a: any = {}) => {
    const res: any = await client.callTool({ name, arguments: a });
    if (res.isError) throw new Error(res.content[0].text);
    return JSON.parse(res.content[0].text);
  };
  return { client, call, personal, work, stderr };
}

test("MCP vaults: writes go to the default vault unless they name one, and reads span both", async () => {
  const { client, call, personal, work } = await setup();
  try {
    const tools = (await client.listTools()).tools;
    const schema = (n: string) => (tools.find((t) => t.name === n)!.inputSchema as any).properties;
    assert.ok(schema("create_entry").vault && schema("timeline").vaults, "vault / vaults parameters");

    const home = await call("create_entry", { title: "Lake day", occurred: "2024-06-01", people: ["sam"] });
    assert.equal(home.vault, "personal");
    const job = await call("create_entry", { title: "Acme kickoff", occurred: "2024-07-01", people: ["sam"], vault: "work" });
    assert.equal(job.vault, "work");
    await call("upsert_topic", { type: "people", slug: "sam", title: "Sam", summary: "Friend." });
    await call("upsert_topic", { type: "people", slug: "sam", title: "Sam", summary: "Coworker.", vault: "work" });
    await assert.rejects(call("upsert_topic", { type: "people", slug: "sam", title: "Sam", summary: "?" }), /more than one vault \(personal, work\)/);

    const tl = await call("timeline", { topic: "sam" });
    assert.deepEqual(tl.items.filter((i: any) => i.item === "entry").map((i: any) => [i.title, i.vault]), [["Lake day", "personal"], ["Acme kickoff", "work"]]);
    assert.deepEqual((await call("timeline", { topic: "sam", vaults: ["work"] })).items.map((i: any) => i.title), ["Acme kickoff"]);
    const sam = await call("read_topic", { slug: "sam" });
    assert.deepEqual(sam.vaults, ["personal", "work"]);
    assert.deepEqual(sam.records.map((r: any) => r.summary), ["Friend.", "Coworker."]);

    // Changes to an entry stay in its vault.
    await call("append_to_entry", { id: job.id, text: "Follow-up call booked." });
    assert.equal((await call("read_entry", { id: job.id })).vault, "work");
    const ctx = await call("get_context");
    assert.deepEqual([ctx.counts.entries, ctx.counts.topics], [2, 1]);
    assert.deepEqual(ctx.vaults.map((b: any) => [b.id, b.read]), [["personal", true], ["work", true]]);

    // Files landed in the right vaults.
    const p = await new LocalVault(personal.root, { indexPath: path.join(path.dirname(personal.root), "check.sqlite") }).open();
    const w = await new LocalVault(work.root, { indexPath: path.join(path.dirname(work.root), "check.sqlite") }).open();
    assert.deepEqual(p.allEntries().map((e) => e.meta.title), ["Lake day"]);
    assert.deepEqual(w.allEntries().map((e) => e.meta.title), ["Acme kickoff"]);
    p.close();
    w.close();
  } finally {
    await client.close();
  }
});

test("MCP vaults: a research run's entries go to its vault; to-dos are found in any vault", async () => {
  const { client, call } = await setup();
  try {
    const run = await call("research_begin", { vault: "work" });
    assert.equal(run.vault, "work");
    const drafted = await call("create_entry", { title: "Quarterly review", occurred: "2024-09-30", research_run: run.run_id, author: "agent", review: "pending" });
    assert.equal(drafted.vault, "work", "no vault named: the run's vault");
    await call("research_end", { run_id: run.run_id });

    const q = await call("add_todo", { todo_type: "question", title: "Who ran the review?", vault: "work" });
    const t = await call("add_todo", { todo_type: "task", title: "Renew passport" });
    assert.deepEqual([q.vault, t.vault], ["work", "personal"]);
    const all = await call("list_todos", {});
    assert.deepEqual(all.items.map((i: any) => i.vault).sort(), ["personal", "work"]);
    assert.equal((await call("list_todos", { vaults: ["personal"] })).total, 1);
    await call("resolve_todo", { id: q.id, answer: "Dana" });
    assert.equal((await call("read_todo", { id: q.id })).vault, "work");
    assert.equal((await call("list_todos", {})).total, 1);
  } finally {
    await client.close();
  }
});

test("MCP vaults: drafts are found in their vault; templates are per vault", async () => {
  const { client, call } = await setup();
  try {
    const d = await call("create_draft", { title: "Standup notes", vault: "work" });
    assert.equal(d.vault, "work");
    assert.deepEqual((await call("list_drafts", {})).drafts, []);
    assert.deepEqual((await call("list_drafts", { vault: "work" })).drafts.map((x: any) => x.id), [d.id]);
    const u = await call("update_draft", { id: d.id, body: "- [ ] Ping Sam" });
    assert.equal(u.vault, "work", "found without naming the vault");
    const r = await call("append_draft", { id: d.id });
    assert.equal(r.vault, "work");
    assert.equal((await call("read_entry", { id: r.id })).vault, "work");
    assert.equal(r.todos_created.length, 1);
    assert.equal((await call("read_todo", { id: r.todos_created[0] })).vault, "work");
    assert.deepEqual((await call("list_drafts", { vault: "work" })).drafts, []);

    await call("save_template", { name: "Retro", body: "x", vault: "work" });
    assert.ok((await call("list_templates", { vault: "work" })).templates.some((t: any) => t.slug === "retro"));
    assert.ok(!(await call("list_templates", {})).templates.some((t: any) => t.slug === "retro"));
  } finally {
    await client.close();
  }
});

test("MCP vaults: --vault keeps the server to one vault, with a warning", async () => {
  const solo = await tempVault();
  solo.close();
  const { client, call, stderr } = await setup(["--vault", solo.root]);
  try {
    const tools = (await client.listTools()).tools;
    assert.ok(!(tools.find((t) => t.name === "create_entry")!.inputSchema as any).properties.vault, "no vault parameter with one vault");
    assert.equal((await call("get_context")).vault, solo.root);
    assert.match(stderr.join(""), /--vault limits this server to one vault, but 2 are registered/);
  } finally {
    await client.close();
  }
});
