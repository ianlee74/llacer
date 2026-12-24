#!/usr/bin/env node
// Decides whether `llacer: research` should run, without spending any model tokens.
// Run it from a timer (Windows Task Scheduler) and start the research only when it says go.
// See docs/research-task.md.
//
//   node scripts/research-gate.ts                   exit 0 = go, 10 = skip (reason on stdout), 2 = error
//   node scripts/research-gate.ts -- <command...>   run <command> only when the gate says go
//   node scripts/research-gate.ts --probe           print the usage response's shape (never the token)
//   node scripts/research-gate.ts --vault <path>    also go when foods there wait for a web lookup
//
// Go means all of: the 5-hour limit resets within 30 minutes, at most 80% of the 5-hour and weekly
// limits used, and no other session active in the last 10 minutes. Any doubt (a failed request, a
// missing field, a reset time in the past) is a skip. With --vault (or LLACER_VAULT), foods waiting
// for a web lookup are a go whenever at most 90% of both limits is used: they're quick, and the
// day's totals rest on them.
//
// The usage endpoint is undocumented and its shape comes from third-party reports, so --probe
// exists to check it against a live response. Overrides: CLAUDE_CODE_OAUTH_TOKEN (the token),
// CLAUDE_CONFIG_DIR (default ~/.claude).
import { spawnSync } from "node:child_process";
import path from "node:path";
import { configDir, decide, fetchUsage, foodsWaiting, lastSessionActivity, parseTime, parseUsage } from "../src/core/claude-usage.ts";

export {
  ACTIVE_WITHIN_MS, FOOD_MAX_USED_PERCENT, MAX_USED_PERCENT, RESET_WITHIN_MS, configDir, decide, foodsWaiting, lastSessionActivity, parseTime, parseUsage,
  type Decision, type Usage, type Window,
} from "../src/core/claude-usage.ts";

/** Keys and value types, with numbers and timestamps shown. Strings other than timestamps are masked. */
export function shape(v: unknown, depth = 0): unknown {
  if (v === null || typeof v === "number" || typeof v === "boolean") return v;
  if (typeof v === "string") return parseTime(v) !== null && /^\d{4}-\d\d-\d\d/.test(v) ? v : `<string:${v.length}>`;
  if (Array.isArray(v)) return depth > 3 ? "<array>" : v.slice(0, 3).map((x) => shape(x, depth + 1));
  if (typeof v === "object") {
    if (depth > 3) return "<object>";
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shape(x, depth + 1)]));
  }
  return `<${typeof v}>`;
}

async function main() {
  const args = process.argv.slice(2);
  const split = args.indexOf("--");
  const command = split >= 0 ? args.slice(split + 1) : [];
  const flags = split >= 0 ? args.slice(0, split) : args;
  try {
    const body = await fetchUsage();
    if (flags.includes("--probe")) {
      console.log(JSON.stringify(shape(body), null, 2));
      const usage = parseUsage(body);
      console.log(usage ? "\nparsed OK" : "\nCOULD NOT PARSE: the gate will always skip until parseUsage matches this shape");
      return;
    }
    const vi = flags.indexOf("--vault");
    const vault = vi >= 0 ? flags[vi + 1] : process.env.LLACER_VAULT;
    const decision = decide(parseUsage(body), lastSessionActivity(path.join(configDir(), "projects")), Date.now(), vault ? foodsWaiting(vault) : 0);
    console.log(`${decision.go ? "go" : "skip"}: ${decision.reason}`);
    if (!decision.go) process.exit(10);
    if (command.length) {
      const r = spawnSync(command[0], command.slice(1), { stdio: "inherit", shell: false });
      process.exit(r.status ?? 1);
    }
  } catch (e) {
    console.error(`error: ${(e as Error).message}`);
    process.exit(2);
  }
}

if (import.meta.main) await main();
