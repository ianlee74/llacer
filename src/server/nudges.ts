// Nudges: gentle reminders `llacer serve` raises by itself. Today there's one kind, "journal":
// no journal entry for a while (4 hours by default). It shows as an indicator in the web app
// (GET /api/context) and, on Windows, as a toast. Nudges of one kind never stack: there's at
// most one active, the latest, and its toast replaces the one before it (same tag). Writing an
// entry, or adding to one, clears it, toast included. Still nothing hours later, it's raised
// again, but a toast comes at most once every `hours` (default 4), across restarts and servers.
import { mkdir, open, readFile, rm, stat, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import path from "node:path";
import type { LocalVault } from "../core/vault.ts";
import { appDataDir, readAppConfig, writeAppConfig, type AppConfig } from "../core/app-config.ts";
import { localIso } from "../core/time.ts";
import type { Nudge, ReminderSettings } from "../shared/api.ts";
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

/** Settings → Notifications: the hours in force, and whether the environment fixes them. */
export function reminderSettings(): Omit<ReminderSettings, "editable"> {
  const env = !!process.env.LLACER_JOURNAL_NUDGE_HOURS?.trim();
  return { hours: journalNudgeHours(), source: env ? "env" : readAppConfig().journal_nudge_hours === undefined ? "default" : "saved", variable: "LLACER_JOURNAL_NUDGE_HOURS" };
}

/** Saves the hours (null: off) in config.json. */
export const saveReminderHours = (hours: number | null): Promise<unknown> =>
  writeAppConfig({ journal_nudge_hours: hours === null ? "off" : hours === DEFAULT_JOURNAL_HOURS ? undefined : hours });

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
  /** Hours without an entry before nudging (default 4); null: off, until setHours. */
  hours?: number | null;
  /** How often to look (default a minute). */
  intervalMs?: number;
  notifier?: Notifier | null;
  /** Where the toast's state is kept (default the app folder's nudges.json). */
  statePath?: string;
  now?: () => number;
  log?: Log;
}

/** The journal nudge: watches for a long gap since the last entry. */
export class JournalNudge {
  hours: number | null;
  private current: (Nudge & { step: number }) | null = null;
  private timer: NodeJS.Timeout | null = null;
  private checking: Promise<void> | null = null;
  private vault: LocalVault;
  private opts: JournalNudgeOptions;

  constructor(vault: LocalVault, opts: JournalNudgeOptions = {}) {
    this.vault = vault;
    this.opts = opts;
    this.hours = opts.hours === undefined ? DEFAULT_JOURNAL_HOURS : opts.hours;
  }

  /** The active nudge, if any (at most one). */
  get active(): Nudge | null {
    if (!this.current) return null;
    const { step, ...n } = this.current;
    return n;
  }

  start(): void {
    const look = () => { if (this.hours !== null) void this.check(); };
    look();
    this.timer = setInterval(look, this.opts.intervalMs ?? 60_000);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.checking;
  }

  /** Changes the hours (null: off) without a restart. A nudge that no longer applies goes at once. */
  async setHours(hours: number | null): Promise<void> {
    await this.checking; // one looking with the old hours finishes first
    this.hours = hours;
    await this.check();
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
    const every = (this.hours ?? Infinity) * 3_600_000;
    if (this.hours === null || gap < every) {
      this.current = null;
      if (this.opts.notifier) await this.toastState(async (s) => {
        if (!s.up) return false;
        await this.opts.notifier!.clear("journal");
        s.up = false;
        return true;
      });
      return;
    }
    // The app's indicator follows each stretch of `hours` without an entry: 4 h, 8 h, 12 h…
    const step = last === null ? 1 : Math.floor(gap / every);
    const since = last === null ? null : localIso(new Date(last));
    if (this.current?.step !== step || this.current.since !== since) {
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
    }
    // The toast, at most once every `hours`, however many times the server restarts or how many
    // run. That spacing also covers the toast's "Later" (a plain dismiss): hours, not minutes.
    if (this.opts.notifier) await this.toastState(async (s) => {
      if (s.shown_at !== undefined && now - s.shown_at < every && now >= s.shown_at) return false;
      await this.opts.notifier!.show(this.active!);
      s.shown_at = now;
      s.up = true;
      return true;
    });
  }

  /**
   * The toast's state, kept on disk (the app folder's nudges.json) and shared by every `llacer
   * serve`: the dev runner restarts the server on each change and pull, and a memory of the last
   * toast that died with the process let each restart show another. A lock file keeps two
   * servers from deciding at once; one that finds it held skips this look (it's back in a minute).
   */
  private async toastState(change: (s: ToastState) => Promise<boolean>): Promise<void> {
    const file = this.opts.statePath ?? path.join(appDataDir(), "nudges.json");
    const lock = `${file}.lock`;
    await mkdir(path.dirname(file), { recursive: true });
    let held;
    try {
      held = await open(lock, "wx");
    } catch (err: any) {
      if (err.code !== "EEXIST") throw err;
      const age = await stat(lock).then((s) => Date.now() - s.mtimeMs, () => 0);
      if (age < 60_000) return;
      await rm(lock, { force: true }); // left by a server that died mid-look
      return this.toastState(change);
    }
    try {
      const all: Record<string, ToastState> = await readFile(file, "utf8").then(JSON.parse, () => ({}));
      const s = all.journal ?? {};
      if (await change(s)) {
        all.journal = s;
        await writeFile(file, JSON.stringify(all, null, 2) + "\n");
      }
    } finally {
      await held.close();
      await rm(lock, { force: true });
    }
  }
}

/** One kind's toast: when it was last shown (ms), and whether it may still be up. */
interface ToastState {
  shown_at?: number;
  up?: boolean;
}
