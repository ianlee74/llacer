// Nudges: gentle reminders `llacer serve` raises by itself. Today there's one kind, "journal":
// no journal entry for a while (4 hours by default). It shows as an indicator in the web app
// (GET /api/context) and, on Windows, as a toast. Nudges of one kind never stack: there's at
// most one active, the latest, and its toast replaces the one before it (same tag). Writing an
// entry, or adding to one, clears it, toast included. Still nothing hours later, it's raised again (replacing it).
import { stat } from "node:fs/promises";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import path from "node:path";
import type { LocalVault } from "../core/vault.ts";
import { readAppConfig, type AppConfig } from "../core/app-config.ts";
import { localIso } from "../core/time.ts";
import type { Nudge } from "../shared/api.ts";
import { logger, type Log } from "./log.ts";

export const DEFAULT_JOURNAL_HOURS = 4;

/**
 * LLACER_JOURNAL_NUDGE_HOURS (else config.json's `journal_nudge_hours`): hours without an entry
 * before the journal nudge. 0 or "off" turns it off (null).
 */
export function journalNudgeHours(env: NodeJS.ProcessEnv = process.env, config: AppConfig = readAppConfig()): number | null {
  const raw = (env.LLACER_JOURNAL_NUDGE_HOURS?.trim() || String(config.journal_nudge_hours ?? "")).trim().toLowerCase();
  if (!raw) return DEFAULT_JOURNAL_HOURS;
  if (["0", "off", "false", "no"].includes(raw)) return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`LLACER_JOURNAL_NUDGE_HOURS must be a positive number of hours, or off (got "${raw}").`);
  return n;
}

/**
 * When the user last journaled (ms), or null if never: the last time they wrote, added to or
 * rewrote one of their entries (author "me"; research's entries don't count). The daily
 * check-in appends to one entry all day, so an append resets the clock like a new entry.
 * Metadata-only changes (`updated`: tagging, review) don't. While locked, a private entry's
 * metadata can't be read, so its file's last write stands in for it.
 */
export async function lastJournaled(vault: LocalVault): Promise<number | null> {
  await vault.refresh();
  let last: number | null = null;
  const seen = (t: number) => { if (Number.isFinite(t) && (last === null || t > last)) last = t; };
  for (const e of vault.allEntries()) {
    if ((e.meta.author ?? "me") !== "me") continue;
    for (const t of [e.meta.created, e.meta.appended, e.meta.edited]) if (t) seen(Date.parse(t));
  }
  if (!vault.session.unlocked) {
    for (const s of await vault.listPrivateStubs().catch(() => [])) {
      seen(await stat(path.join(vault.root, s.path)).then((st) => st.mtimeMs, () => NaN));
    }
  }
  return last;
}

/** Shows and clears a nudge outside the web app (a Windows toast). */
export interface Notifier {
  show(nudge: Nudge): Promise<void>;
  clear(kind: Nudge["kind"]): Promise<void>;
}

const run = promisify(execFile);
const TOAST = fileURLToPath(new URL("../core/ps/toast.ps1", import.meta.url));
const ICON = fileURLToPath(new URL("../../web/public/icon-192.png", import.meta.url));

/**
 * Windows toasts, through Windows PowerShell (WinRT). Each kind has its own tag, so a new toast
 * replaces the last one in Action Center rather than piling up. Clicking one opens `openUrl()`.
 */
export function windowsToasts(openUrl: () => string, log: Log = logger("nudges")): Notifier {
  const ps = async (args: string[]) => {
    try {
      await run("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", TOAST, ...args], { timeout: 20_000, windowsHide: true });
    } catch (err: any) {
      log(`llacer: couldn't ${args[1] === "show" ? "show" : "clear"} the ${args[3]} notification (${String(err.stderr || err.message).trim().split("\n")[0]}).`, { level: "warn" });
    }
  };
  return {
    show: (n) => ps(["-Action", "show", "-Tag", n.kind, "-Title", n.title, "-Body", n.message, "-Url", openUrl(), "-Icon", ICON]),
    clear: (kind) => ps(["-Action", "clear", "-Tag", kind]),
  };
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

/** "5 hours", "1 day 3 hours": how long it's been, roughly. */
export function sinceWords(ms: number): string {
  const hours = Math.floor(ms / 3_600_000);
  if (hours < 24) return plural(Math.max(1, hours), "hour");
  const days = Math.floor(hours / 24), rest = hours % 24;
  return rest ? `${plural(days, "day")} ${plural(rest, "hour")}` : plural(days, "day");
}

export interface JournalNudgeOptions {
  /** Hours without an entry before nudging (default 4). */
  hours?: number;
  /** How often to look (default a minute). */
  intervalMs?: number;
  notifier?: Notifier | null;
  now?: () => number;
  log?: Log;
}

/** The journal nudge: watches for a long gap since the last entry. */
export class JournalNudge {
  readonly hours: number;
  private current: (Nudge & { step: number }) | null = null;
  private timer: NodeJS.Timeout | null = null;
  private checking: Promise<void> | null = null;
  private vault: LocalVault;
  private opts: JournalNudgeOptions;

  constructor(vault: LocalVault, opts: JournalNudgeOptions = {}) {
    this.vault = vault;
    this.opts = opts;
    this.hours = opts.hours ?? DEFAULT_JOURNAL_HOURS;
  }

  /** The active nudge, if any (at most one). */
  get active(): Nudge | null {
    if (!this.current) return null;
    const { step, ...n } = this.current;
    return n;
  }

  start(): void {
    void this.check();
    this.timer = setInterval(() => void this.check(), this.opts.intervalMs ?? 60_000);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.checking;
  }

  /** Looks once: raises, replaces or clears the nudge. Overlapping calls share one look. */
  check(): Promise<void> {
    this.checking ??= this.look().catch((err) => {
      (this.opts.log ?? logger("nudges"))(`llacer: the journal nudge check failed (${err.message}).`, { level: "warn" });
    }).finally(() => { this.checking = null; });
    return this.checking;
  }

  private async look(): Promise<void> {
    const now = (this.opts.now ?? Date.now)();
    const last = await lastJournaled(this.vault);
    const gap = last === null ? Infinity : now - last;
    const every = this.hours * 3_600_000;
    if (gap < every) {
      if (this.current) {
        this.current = null;
        await this.opts.notifier?.clear("journal");
      }
      return;
    }
    // One nudge per stretch of `hours` without an entry: 4 h, 8 h, 12 h… each replacing the last.
    const step = last === null ? 1 : Math.floor(gap / every);
    const since = last === null ? null : localIso(new Date(last));
    if (this.current?.step === step && this.current.since === since) return;
    this.current = {
      kind: "journal",
      step,
      title: "Time to journal",
      message: last === null
        ? "You haven't written a journal entry yet. What's been happening?"
        : `No journal entry for ${sinceWords(gap)}. What's happened since?`,
      since,
      raised_at: localIso(new Date(now)),
    };
    await this.opts.notifier?.show(this.active!);
  }
}
