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
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const RESET_WITHIN_MS = 30 * 60_000;
export const MAX_USED_PERCENT = 80;
export const ACTIVE_WITHIN_MS = 10 * 60_000;
/** Food lookups go ahead up to this much of either limit used. */
export const FOOD_MAX_USED_PERCENT = 90;

export interface Window { usedPercent: number; resetsAt: number }
export interface Usage { fiveHour: Window; sevenDay: Window }
export interface Decision { go: boolean; reason: string }

/** Accepts ISO strings, epoch seconds or epoch milliseconds; null when unusable. */
export function parseTime(v: unknown): number | null {
  if (typeof v === "string" && v.trim() !== "" && Number.isNaN(Number(v))) {
    const t = Date.parse(v);
    return Number.isNaN(t) ? null : t;
  }
  const n = typeof v === "string" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isFinite(n) || n <= 0) return null;
  return n < 1e11 ? n * 1000 : n; // seconds vs milliseconds
}

function parseWindow(w: unknown): Window | null {
  if (!w || typeof w !== "object") return null;
  const o = w as Record<string, unknown>;
  const pct = o.utilization ?? o.used_percentage;
  const resetsAt = parseTime(o.resets_at ?? o.reset_at);
  if (typeof pct !== "number" || !Number.isFinite(pct) || resetsAt === null) return null;
  return { usedPercent: pct, resetsAt }; // assumed 0-100; --probe shows the real scale
}

export function parseUsage(body: unknown): Usage | null {
  if (!body || typeof body !== "object") return null;
  const o = body as Record<string, unknown>;
  const fiveHour = parseWindow(o.five_hour);
  const sevenDay = parseWindow(o.seven_day);
  return fiveHour && sevenDay ? { fiveHour, sevenDay } : null;
}

export function decide(usage: Usage | null, lastActivity: number | null, now: number, foodsWaiting = 0): Decision {
  if (!usage) return { go: false, reason: "usage unavailable or unreadable" };
  if (foodsWaiting > 0 && usage.fiveHour.usedPercent <= FOOD_MAX_USED_PERCENT && usage.sevenDay.usedPercent <= FOOD_MAX_USED_PERCENT) {
    return { go: true, reason: `${foodsWaiting} food${foodsWaiting === 1 ? "" : "s"} waiting for a web lookup` };
  }
  const untilReset = usage.fiveHour.resetsAt - now;
  if (untilReset <= 0) return { go: false, reason: "5-hour reset time is in the past (stale data)" };
  if (untilReset > RESET_WITHIN_MS) {
    return { go: false, reason: `5-hour window resets in ${Math.round(untilReset / 60_000)} min (needs <= 30)` };
  }
  if (usage.fiveHour.usedPercent > MAX_USED_PERCENT) {
    return { go: false, reason: `5-hour limit ${usage.fiveHour.usedPercent}% used (needs <= ${MAX_USED_PERCENT})` };
  }
  if (usage.sevenDay.usedPercent > MAX_USED_PERCENT) {
    return { go: false, reason: `weekly limit ${usage.sevenDay.usedPercent}% used (needs <= ${MAX_USED_PERCENT})` };
  }
  if (lastActivity !== null && now - lastActivity < ACTIVE_WITHIN_MS) {
    return { go: false, reason: `a session was active ${Math.round((now - lastActivity) / 60_000)} min ago` };
  }
  return { go: true, reason: `resets in ${Math.round(untilReset / 60_000)} min, ${usage.fiveHour.usedPercent}% used, no active session` };
}

/** How many foods in a vault wait for a web lookup (`pending: web-lookup` in foods/<slug>.md). */
export function foodsWaiting(vaultRoot: string): number {
  const dir = path.join(vaultRoot, "foods");
  if (!existsSync(dir)) return 0;
  let n = 0;
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".md")) continue;
    try {
      const head = readFileSync(path.join(dir, name), "utf8").split(/\r?\n---/)[0];
      if (/^pending:\s*web-lookup\s*$/m.test(head)) n++;
    } catch {
      // unreadable right now (a sync client): counted next time
    }
  }
  return n;
}

/**
 * Newest session-transcript write under <config>/projects, ignoring the scratch workspaces that
 * scheduled tasks run in (so the journal nudges and research itself don't block research).
 */
export function lastSessionActivity(projectsDir: string): number | null {
  let newest: number | null = null;
  let dirs: string[];
  try { dirs = readdirSync(projectsDir); } catch { return null; }
  for (const d of dirs) {
    if (/scratch/i.test(d)) continue;
    let files: string[];
    try { files = readdirSync(path.join(projectsDir, d)); } catch { continue; }
    for (const f of files) {
      if (!f.endsWith(".jsonl")) continue;
      try {
        const t = statSync(path.join(projectsDir, d, f)).mtimeMs;
        if (newest === null || t > newest) newest = t;
      } catch { /* file vanished */ }
    }
  }
  return newest;
}

export function configDir(): string {
  return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
}

function readToken(): string {
  const env = process.env.CLAUDE_CODE_OAUTH_TOKEN;
  if (env) return env;
  const creds = JSON.parse(readFileSync(path.join(configDir(), ".credentials.json"), "utf8"));
  const token = creds?.claudeAiOauth?.accessToken;
  if (typeof token !== "string" || !token) throw new Error("no OAuth token found (set CLAUDE_CODE_OAUTH_TOKEN)");
  return token;
}

async function fetchUsage(): Promise<unknown> {
  const res = await fetch("https://api.anthropic.com/api/oauth/usage", {
    headers: { Authorization: `Bearer ${readToken()}`, "anthropic-beta": "oauth-2025-04-20" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`usage request failed: HTTP ${res.status}`);
  return res.json();
}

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
