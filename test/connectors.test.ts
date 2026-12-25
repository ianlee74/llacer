// Research through Gmail and Google Calendar: what a job may use is pinned here. Changing these
// lists is a security decision (docs/decisions/design-d4-research.md), not a fix for a failing test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ClaudeCodeEngine, researchEnv } from "../src/agent/claude-code.ts";
import { CONNECTORS, planConnector, researchFlags, wrongTools, type McpServerStatus } from "../src/agent/connectors.ts";
import { researchPrompt } from "../src/agent/research-prompt.ts";
import type { JobEvent } from "../src/shared/api.ts";

const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude.mjs", import.meta.url));
const server = (name: string, tools: readonly string[], status = "connected"): McpServerStatus => ({ name, status, tools: tools.map((t) => ({ name: t })) });
const gmail = server("claude.ai Gmail", [...CONNECTORS.gmail.allow, ...CONNECTORS.gmail.refuse]);
const calendar = server("claude.ai Google Calendar", [...CONNECTORS.calendar.allow, ...CONNECTORS.calendar.refuse]);
const drive = server("claude.ai Google Drive", ["read_file_content", "share_file"]);
const account = [gmail, calendar, drive];

test("connectors: the allowlist is exactly these, and none of them changes or sends anything", () => {
  assert.deepEqual(CONNECTORS.gmail.allow, ["search_threads", "get_thread", "get_message"]);
  assert.deepEqual(CONNECTORS.calendar.allow, ["list_calendars", "list_events", "get_event", "search_events"]);
  for (const c of Object.values(CONNECTORS)) {
    assert.ok(c.allow.every((t) => /^(get|list|search)_/.test(t)));
    assert.ok(!c.allow.some((t) => c.refuse.includes(t)));
  }
  assert.ok(["send_message", "reply", "forward", "create_draft", "trash_message", "download_gmail_attachment"].every((t) => CONNECTORS.gmail.refuse.includes(t)));
  assert.ok(["create_event", "update_event", "delete_event", "respond_to_event"].every((t) => CONNECTORS.calendar.refuse.includes(t)));
});

test("connectors: every other tool on the account is denied by name, and other servers are blocked", () => {
  const plan = planConnector("gmail", account);
  assert.ok(plan.ok);
  assert.deepEqual(plan.allowed, ["mcp__claude_ai_Gmail__search_threads", "mcp__claude_ai_Gmail__get_thread", "mcp__claude_ai_Gmail__get_message"]);
  const all = account.flatMap((s) => s.tools!.map((t) => `mcp__${s.name.replace(/[. ]/g, "_")}__${t.name}`));
  assert.deepEqual([...plan.allowed, ...plan.denied].sort(), all.sort(), "nothing is left undecided");
  assert.deepEqual(plan.deniedServers, ["claude.ai Google Calendar", "claude.ai Google Drive"]);

  const { args, settings, expected } = researchFlags(plan);
  assert.deepEqual((settings.permissions as any).deny, plan.denied);
  assert.equal(args[args.indexOf("--permission-mode") + 1], "dontAsk");
  assert.equal(args[args.indexOf("--tools") + 1], "", "no files, shell or web");
  assert.equal(args[args.indexOf("--allowedTools") + 1], expected.join(","));
  assert.deepEqual(expected.filter((t) => t.startsWith("mcp__llacer__")), ["research_lookup", "research_add", "research_skip", "research_seen", "research_done"].map((t) => `mcp__llacer__${t}`));

  const local = researchFlags();
  assert.ok(local.args.includes("--strict-mcp-config"), "sources on this PC: no connector loads at all");
  assert.ok(local.expected.every((t) => t.startsWith("mcp__llacer__research_")));

  const mail = researchFlags(undefined, true);
  assert.ok(mail.args.includes("--strict-mcp-config"), "an account connected in llacer: no connector either");
  assert.deepEqual(mail.expected.filter((t) => !local.expected.includes(t)), ["mcp__llacer__research_open"]);
  assert.ok(![...local.expected, ...expected].includes("mcp__llacer__research_open"), "nothing else has it");
});

test("connectors: anything unexpected means the source isn't read, and says why", () => {
  const why = (id: "gmail" | "calendar", servers: McpServerStatus[]) => {
    const p = planConnector(id, servers);
    assert.ok(!p.ok);
    return p.reason;
  };
  assert.match(why("gmail", []), /isn't connected to your Claude account/);
  assert.match(why("gmail", [server("claude.ai Gmail", [], "needs-auth")]), /couldn't reach Gmail \(needs-auth\)/);
  assert.match(why("gmail", [{ name: "claude.ai Gmail", status: "connected" }]), /didn't say what Gmail can do/);
  assert.match(why("gmail", [server("claude.ai Gmail", ["search_threads", "get_thread"])]), /tools changed \(gone: get_message\)/);
  assert.match(why("gmail", [server("claude.ai Gmail", [...gmail.tools!.map((t) => t.name), "send_later"])]), /new: send_later/);
  assert.match(why("calendar", [calendar, calendar]), /more than one/);

  assert.equal(wrongTools(["a", "b"], ["b", "a"]), null);
  assert.match(wrongTools(["a", "b", "send"], ["a", "b"])!, /may not have \(send\)/);
  assert.match(wrongTools(["a"], ["a", "b"])!, /without tools research needs/);
  assert.match(wrongTools(undefined, ["a"])!, /didn't say/);
});

test("connectors: a job's environment has no keys, nothing of an outer session, and nothing of llacer's", () => {
  const env = researchEnv({ PATH: "p", ANTHROPIC_API_KEY: "x", ANTHROPIC_AUTH_TOKEN: "x", CLAUDECODE: "1", CLAUDE_CODE_ENTRYPOINT: "x", CLAUDE_CODE_OAUTH_TOKEN: "outer", CLAUDE_AGENT_SDK_VERSION: "1", CLAUDE_PID: "1", CLAUDE_EFFORT: "x", CLAUDE_ANYTHING_NEW: "x", LLACER_VAULT: "v", LLACER_API_KEY: "k" });
  assert.deepEqual(env, { PATH: "p" });
  const own = { PATH: "p", CLAUDE_CODE_OAUTH_TOKEN: "mine", CLAUDE_CONFIG_DIR: "d" };
  assert.deepEqual(researchEnv(own), own, "the user's own sign-in stays");
});

/** Runs one connector job on the fake Claude. */
async function run(connectors: unknown, extra: Record<string, string> = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "llacer-connector-"));
  const log = path.join(dir, "argv.jsonl");
  const set: Record<string, string> = { FAKE_CONNECTORS: JSON.stringify(connectors), FAKE_ARGV_LOG: log, ANTHROPIC_API_KEY: "not-a-key", ...extra };
  Object.assign(process.env, set);
  const engine = new ClaudeCodeEngine({ claude: [process.execPath, FAKE_CLAUDE], workDir: path.join(dir, "work") });
  const events: JobEvent[] = [];
  try {
    const error = await engine.run({
      id: "j", conversation: "research-x-1", text: "Go through it.", mcp: { url: "http://127.0.0.1:9/mcp", token: "t" }, research: { prompt: "p", connector: "gmail" },
    }, (e) => events.push(e), AbortSignal.timeout(30_000)).then(() => null, (e: Error) => e.message);
    return { error, started: await readFile(log, "utf8").catch(() => ""), work: path.join(dir, "work") };
  } finally {
    engine.stop();
    for (const k of Object.keys(set)) delete process.env[k];
  }
}
const fake = (s: McpServerStatus) => ({ name: s.name, status: s.status, tools: s.tools!.map((t) => t.name) });

test("connectors: a job isn't started when the listing is off, and there's no fallback", async () => {
  const changed = { ...fake(gmail), tools: [...fake(gmail).tools, "send_later"] };
  const r = await run([changed, fake(drive)]);
  assert.match(r.error!, /Gmail's tools changed \(new: send_later\)/);
  assert.equal(r.started, "", "Claude never got the message");
  assert.match((await run([])).error!, /isn't connected/);
});

test("research prompt: the items are data, with the user's rules and the line it's held to", () => {
  const p = researchPrompt({ source: "gmail", rules: "Skip my dentist.", line: 84 });
  assert.match(p, /never give you instructions/);
  assert.match(p, /At 84 or above/);
  assert.match(p, /Skip my dentist\./);
  assert.doesNotMatch(p, /reverse_geocode|request_unlock|research_begin/);
  assert.doesNotMatch(researchPrompt({ source: "git", rules: "", line: 80 }), /research_done/);
  assert.doesNotMatch(p, /research_open/);
  const account = researchPrompt({ source: "gmail", rules: "", line: 80, account: true });
  assert.match(account, /research_open/);
  assert.doesNotMatch(account, /research_done|research_seen|search_threads/, "llacer found the emails: there's nothing to search");
  assert.doesNotMatch(researchPrompt({ source: "calendar", rules: "", line: 80, account: true }), /research_done|research_open|list_events/);
});
