// Stands in for `claude -p --input-format stream-json --output-format stream-json` in tests.
// It connects to the MCP server named in --mcp-config (HTTP, with its headers), like Claude Code.
// Per user message:
//   "tools"              lists the MCP tools it can see
//   "call <tool> <json>" calls a tool and replies with the result (or the error)
//   "blocks"             two text blocks around a tool call, like a real "I'll look that up." turn
//   "websearch <query>"  a web search and its (made-up) result, then an answer that links its source
//   "private demo"       a journal draft with private parts (one asked for, two suggested)
//   "demo"               a Markdown reply with llacer: links to the vault's topics and entries,
//                        unsafe HTML and links that must not render, and a journal draft block
//                        (for trying the web app without spending model calls)
//   "edit demo"          a correction to the "demo" draft, as a draft-edit block
//   "argv"               the flags it was started with
//   "crash"              exits with code 3
//   "hang"               says it's working, then never finishes (until it's stopped)
//   "authfail"           fails the way an expired claude.ai login does
//   "photos …"           says which images came with the message (media type and size) and echoes the text
//   anything else        calls get_context and echoes the message and some of its flags
// Spoken messages ("[voice] …") run the same commands.
// `--version` and `auth status` answer too (FAKE_CLAUDE_SIGNED_OUT=1: signed out).
import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const args = process.argv.slice(2);
if (args.includes("--version")) {
  console.log("0.0.0-fake (Claude Code)");
  process.exit(0);
}
if (args[0] === "auth" && args[1] === "status") {
  console.log(JSON.stringify({ loggedIn: process.env.FAKE_CLAUDE_SIGNED_OUT !== "1", authMethod: "claude.ai" }));
  process.exit(0);
}
const flag = (name) => args[args.indexOf(name) + 1];
const out = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");
const say = (text) => out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text } } });
/** A whole text block, the way the CLI streams one. */
const block = (index, text) => {
  out({ type: "stream_event", event: { type: "content_block_start", index, content_block: { type: "text", text: "" } } });
  say(text);
  out({ type: "stream_event", event: { type: "content_block_stop", index } });
};

const config = args.includes("--mcp-config") ? JSON.parse(readFileSync(flag("--mcp-config"), "utf8")).mcpServers.llacer : undefined; // none: only asked what connectors there are
let client;
async function mcp() {
  if (!client) {
    client = new Client({ name: "fake-claude", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(new URL(config.url), { requestInit: { headers: config.headers } }));
  }
  return client;
}
async function call(name, input) {
  out({ type: "assistant", message: { content: [{ type: "tool_use", name: `mcp__llacer__${name}`, input }] } });
  const res = await (await mcp()).callTool({ name, arguments: input });
  return res.isError ? `error: ${res.content[0].text}` : res.content[0].text;
}

// A research job (src/agent/connectors.ts): it says at the start which tools it has, as the real
// one does. FAKE_CONNECTORS: the account's connectors ([{name, status, tools: [names]}]); they load
// unless --strict-mcp-config is given. FAKE_EXTRA_TOOL: one more tool nothing accounted for.
const settings = args.includes("--settings") ? (flag("--settings").startsWith("{") ? JSON.parse(flag("--settings")) : JSON.parse(readFileSync(flag("--settings"), "utf8"))) : undefined;
const connectors = args.includes("--strict-mcp-config") ? [] : JSON.parse(process.env.FAKE_CONNECTORS ?? "[]");
const fullName = (server, tool) => `mcp__${server.replace(/[^\w-]/g, "_")}__${tool}`;
async function startTools() {
  const own = (await (await mcp()).listTools()).tools.map((t) => fullName("llacer", t.name));
  const blocked = new Set((settings.deniedMcpServers ?? []).map((s) => s.serverName));
  const theirs = connectors.filter((s) => !blocked.has(s.name)).flatMap((s) => s.tools.map((t) => fullName(s.name, t)));
  const denied = new Set(settings.permissions?.deny ?? []);
  return [...[...own, ...theirs].filter((t) => !denied.has(t)), ...(process.env.FAKE_EXTRA_TOOL ? [process.env.FAKE_EXTRA_TOOL] : [])];
}
/**
 * Its answer to a batch: by the item's text, "sure N" adds it at that confidence, "private" adds it
 * encrypted, "leave" says nothing about it, "hang" stops there, "open" reads the email first (its
 * text then decides), and anything else is skipped.
 */
async function research(message) {
  const at = message.indexOf("\n[");
  if (at < 0) {
    await call("research_skip", { refs: ["gmail:thread0001"], note: "newsletter" });
    await call("research_done", { complete: true, nothing_older: true });
    return say("Done.");
  }
  for (const item of JSON.parse(message.slice(at))) {
    let text = JSON.stringify(item);
    if (/open/.test(item.title)) text += await call("research_open", { ref: item.ref });
    if (/hang/.test(text)) { say("working…"); return new Promise(() => {}); }
    if (/leave/.test(text)) continue;
    const sure = /sure (\d+)/.exec(text)?.[1];
    if (!sure) { await call("research_skip", { refs: [item.ref], note: "routine" }); continue; }
    await call("research_add", {
      refs: [item.ref], title: item.subjects?.[0] ?? item.title, body: `From ${item.title}.`, occurred: item.date.slice(0, 10), type: "event", confidence: Number(sure),
      question: "Did this happen?", ...(/private/.test(text) ? { private: true } : {}),
    });
  }
  say("Done.");
}

let turns = 0;
/** The images that came with the message being answered. */
let images = [];
let queue = Promise.resolve();
if (!settings) out({ type: "system", subtype: "init", session_id: "fake" });
createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.type === "control_request") {
    if (process.env.FAKE_NO_STATUS) return;
    const mcpServers = connectors.map((s) => ({ ...s, tools: s.tools.map((name) => ({ name })) }));
    return out({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response: msg.request.subtype === "mcp_status" ? { mcpServers } : {} } });
  }
  const content = msg.message.content;
  images = content.filter((c) => c.type === "image");
  queue = queue.then(() => turn(content.find((c) => c.type === "text").text));
});

async function turn(message) {
  turns++;
  if (settings) {
    try {
      out({ type: "system", subtype: "init", session_id: "fake", tools: await startTools() });
      if (process.env.FAKE_ARGV_LOG) appendFileSync(process.env.FAKE_ARGV_LOG, JSON.stringify({ args, settings, env: Object.keys(process.env), cwd: process.cwd() }) + "\n");
      await research(message);
      return out({ type: "result", subtype: "success", is_error: false, num_turns: 2, duration_ms: 5, result: "ok" });
    } catch (err) {
      return out({ type: "result", subtype: "error_during_execution", is_error: true, num_turns: 1, duration_ms: 5, result: String(err.message ?? err) });
    }
  }
  // Spoken messages arrive marked "[voice] "; commands work spoken too. The echo keeps the mark.
  const text = message.replace(/^\[voice\] /, "");
  if (text === "crash") process.exit(3);
  if (text === "hang") {
    say("working…");
    return new Promise(() => {});
  }
  if (text === "authfail") {
    out({ type: "result", subtype: "success", is_error: true, num_turns: 1, duration_ms: 5, result: "Failed to authenticate: OAuth session expired and could not be refreshed" });
    return;
  }
  try {
    if (text.startsWith("photos")) {
      say(`saw ${images.length} image(s): ${images.map((i) => `${i.source.media_type} ${Buffer.from(i.source.data, "base64").length} bytes`).join(", ")} | ${text}`);
    } else if (text === "tools") {
      say(((await (await mcp()).listTools()).tools.map((t) => t.name)).join(","));
    } else if (text === "blocks") {
      block(0, "I'll look that up.");
      await call("get_context", {});
      block(0, "**Pine Lake** it is.");
    } else if (text.startsWith("websearch ")) {
      block(0, "Let me check.");
      out({ type: "assistant", message: { content: [{ type: "tool_use", id: "toolu_web", name: "WebSearch", input: { query: text.slice("websearch ".length) } }] } });
      out({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_web", content: "Ferries: https://example.com/notice" }] } });
      block(0, "They're running, says [the operator's notice](https://example.com/notice).");
    } else if (text === "demo") {
      const topics = JSON.parse(await call("list_topics", {})).items;
      const entries = JSON.parse(await call("list_entries", { limit: 2 })).entries;
      const links = [...topics.slice(0, 4).map((t) => `[${t.title}](llacer:topic/${t.slug})`), ...entries.map((e) => `[${e.title}](llacer:entry/${e.id})`)];
      const reply = [
        `Here's what I found: ${links.join(", ") || "nothing yet"}, around [Aug 14, 2026](llacer:date/2026-08-14).\n\n`,
        "- a **bold** point\n- a [web link](https://example.com/pine-lake)\n\n",
        "| Who | Where |\n|---|---|\n| Theo | Pine Lake lodge |\n\n",
        `Unsafe bits that must not work: <img src=x onerror="alert(1)"> [a script link](javascript:alert(1)) [a data link](data:text/html,hi).\n\n`,
        "```draft\n# Coffee with Priya Raman\n**When:** today · **Tags:** #friends\n\nWe talked about her move to Northwind Labs.\n```\n\nSave it?",
      ].join("");
      for (const chunk of reply.match(/[\s\S]{1,24}/g)) {
        say(chunk);
        await new Promise((r) => setTimeout(r, 20)); // so the browser shows it streaming
      }
    } else if (text === "private demo") {
      say([
        "```draft\n# Lunch with Priya, then a quiet afternoon\n**When:** today · **Tags:** #friends\n\n",
        "Met Priya at the noodle place. <private>She told me she's thinking of leaving Theo</private>, but mostly we talked about her move.\n\n",
        "<private suggested=\"your health\">\nThe knee is worse again; the physio thinks it might need a scan.\n</private>\n\n",
        "Walked home the long way <private suggested=\"money\">after moving the bonus into savings</private>.\n```\n\n",
        "One part is private as you asked, and I suggest two more. Toggle any of them, then save.",
      ].join(""));
    } else if (text === "edit demo") {
      say("```draft-edit\n<<<<\n# Coffee with Priya Raman\n====\n# Coffee with Priya Raman and Theo\n>>>>\n```\n\nSave it?");
    } else if (text === "argv") {
      say(JSON.stringify(args));
    } else if (text.startsWith("call ")) {
      const [, name, json] = /^call (\S+)\s*(.*)$/s.exec(text);
      say(await call(name, json ? JSON.parse(json) : {}));
    } else {
      const ctx = JSON.parse(await call("get_context", {}));
      for (const chunk of [`turn ${turns}: `, message, ` | entries=${ctx.counts.entries}`, ` | allowed=${flag("--allowedTools")}`, ` | persist=${!args.includes("--no-session-persistence")}`, ` | prompt=${/# tellme/.test(readFileSync(flag("--append-system-prompt-file"), "utf8")) ? "file" : "missing"}`]) say(chunk);
    }
    out({ type: "result", subtype: "success", is_error: false, num_turns: 2, duration_ms: 5, result: "ok" });
  } catch (err) {
    out({ type: "result", subtype: "error_during_execution", is_error: true, num_turns: 1, duration_ms: 5, result: String(err.message ?? err) });
  }
}
