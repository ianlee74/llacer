// Whether research may use the Claude subscription now, without spending a model call: how much of
// its limits is used, and whether someone is working in Claude Code. Used by research inside llacer
// (src/server/research.ts) and by scripts/research-gate.ts, for sessions outside it.
//
// The usage endpoint is undocumented and its shape comes from third-party reports. Anything it
// can't read counts as "unknown", which a scheduled run treats as no.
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

/** Claude Code's name for a folder under ~/.claude/projects. */
export const projectFolder = (dir: string) => path.resolve(dir).replace(/[^a-zA-Z0-9]/g, "-");

/**
 * Newest session-transcript write under <config>/projects, ignoring the scratch workspaces that
 * scheduled tasks run in (so the journal nudges and research itself don't block research) and the
 * folders in `ignore` (where llacer runs its own Claude).
 */
export function lastSessionActivity(projectsDir: string, ignore: string[] = []): number | null {
  let newest: number | null = null;
  let dirs: string[];
  try { dirs = readdirSync(projectsDir); } catch { return null; }
  const skip = new Set(ignore.map((p) => projectFolder(p).toLowerCase()));
  for (const d of dirs) {
    if (/scratch/i.test(d) || skip.has(d.toLowerCase())) continue;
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

export async function fetchUsage(): Promise<unknown> {
  const res = await fetch("https://api.anthropic.com/api/oauth/usage", {
    headers: { Authorization: `Bearer ${readToken()}`, "anthropic-beta": "oauth-2025-04-20" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`usage request failed: HTTP ${res.status}`);
  return res.json();
}

/** A run the user started may go on until this much of either limit is used. */
export const ASKED_MAX_USED_PERCENT = 90;

/**
 * Whether research inside llacer may go on. A scheduled run leaves plenty for the chat (at most 80%
 * of either limit used), waits while someone is working, and
 * doesn't run when the usage can't be read. One the user started runs up to 90%, and when the usage
 * can't be read.
 */
export function researchGate(o: { usage: Usage | null; now: number; lastActivity: number | null; asked: boolean }): Decision {
  const { usage, now, lastActivity, asked } = o;
  if (!usage) return asked ? { go: true, reason: "usage unknown" } : { go: false, reason: "llacer can't read how much of your Claude limits is used" };
  const max = asked ? ASKED_MAX_USED_PERCENT : MAX_USED_PERCENT;
  // A window that has reset since is empty again.
  const five = usage.fiveHour.resetsAt > now ? usage.fiveHour.usedPercent : 0;
  const week = usage.sevenDay.resetsAt > now ? usage.sevenDay.usedPercent : 0;
  if (week > max) return { go: false, reason: `${Math.round(week)}% of your weekly Claude limit is used (research stops at ${max}%)` };
  if (five > max) return { go: false, reason: `${Math.round(five)}% of your 5-hour Claude limit is used (research stops at ${max}%)` };
  if (!asked && lastActivity !== null && now - lastActivity < ACTIVE_WITHIN_MS) return { go: false, reason: "Claude is in use on this PC" };
  return { go: true, reason: `${Math.round(five)}% of the 5-hour limit used` };
}
