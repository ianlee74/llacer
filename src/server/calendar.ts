// Calendar events for the reminders list: read from the opt-in sources in the app folder's config
// (`calendar_ics`, docs/configuration.md#calendar), by this server only. Read-only, nothing is ever
// sent to the calendar. The events are kept in memory, never written to disk. A source is read
// again when the reminders are asked for and it's older than the refresh interval, never more
// often. A failed read keeps the last good events. Logs never show a source's address, only its
// number and host: a calendar's secret link works like a password.
import { readFile, stat } from "node:fs/promises";
import { calendarSettings, type CalendarSource } from "../core/app-config.ts";
import { expandEvents, parseIcs, type CalendarEvent, type IcsEvent } from "../core/ics.ts";

export const MAX_BYTES = 5 * 1024 * 1024;
export const TIMEOUT_MS = 10_000;

interface SourceState {
  source: CalendarSource;
  events: IcsEvent[];
  /** When it was last read (or tried). */
  readAt?: number;
  /** A file's mtime when it was last parsed. */
  mtime?: number;
  /** The warnings already logged for its current content. */
  warned?: string;
}

export interface CalendarOptions {
  refreshMinutes?: number;
  fetch?: typeof fetch;
  log?: (msg: string) => void;
  now?: () => number;
}

/** Where a source is, safe to log: the host of a link, or "a local file". */
export function redact(s: CalendarSource): string {
  if (s.kind === "file") return "a local file";
  try {
    return new URL(s.value).host;
  } catch {
    return "an address";
  }
}

class ReadError extends Error {}

export class Calendar {
  private states: SourceState[];
  private refreshMs: number;
  private fetcher: typeof fetch;
  private log: (msg: string) => void;
  private now: () => number;
  private pending: Promise<void> | null = null;

  constructor(sources: CalendarSource[], opts: CalendarOptions = {}) {
    this.states = sources.map((source) => ({ source, events: [] }));
    this.refreshMs = Math.max(5, opts.refreshMinutes ?? 15) * 60_000;
    this.fetcher = opts.fetch ?? fetch;
    this.log = opts.log ?? ((m) => console.error(m));
    this.now = opts.now ?? Date.now;
  }

  /** From the app folder's config (and its variables); warnings about refused sources are logged. */
  static fromConfig(opts: Omit<CalendarOptions, "refreshMinutes"> = {}): Calendar {
    const cfg = calendarSettings();
    const log = opts.log ?? ((m: string) => console.error(m));
    for (const w of cfg.warnings) log(`llacer: ${w}`);
    return new Calendar(cfg.sources, { ...opts, log, refreshMinutes: cfg.refreshMinutes });
  }

  /** Whether any source is set (off by default). */
  get enabled(): boolean {
    return this.states.length > 0;
  }

  /** The events on the days `from`..`to` (YYYY-MM-DD), reading sources that are due first. */
  async events(from: string, to: string): Promise<CalendarEvent[]> {
    if (!this.enabled) return [];
    await this.refresh();
    const out: CalendarEvent[] = [];
    for (const s of this.states) out.push(...expandEvents(s.events, from, to));
    // One copy of an event that two sources share.
    const seen = new Set<string>();
    return out.filter((e) => {
      const k = `${e.uid}|${e.start}|${e.day}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }

  /** Reads the sources that are due (one read at a time, shared by callers). */
  async refresh(): Promise<void> {
    this.pending ??= (async () => {
      try {
        await Promise.all(this.states.map((s, i) => this.readIfDue(s, i)));
      } finally {
        this.pending = null;
      }
    })();
    return this.pending;
  }

  private async readIfDue(s: SourceState, i: number): Promise<void> {
    if (s.readAt !== undefined && this.now() - s.readAt < this.refreshMs) return;
    s.readAt = this.now();
    try {
      let text: string | null;
      if (s.source.kind === "file") text = await this.readFileSource(s);
      else text = await this.fetchSource(s.source.value);
      if (text === null) return; // unchanged
      const { events, warnings } = parseIcs(text);
      s.events = events;
      const said = warnings.join("; ");
      if (said && said !== s.warned) this.log(`llacer: calendar: source ${i + 1} (${redact(s.source)}): ${said}.`);
      s.warned = said;
    } catch (err) {
      const why = err instanceof ReadError ? err.message : "couldn't read it";
      this.log(`llacer: calendar: source ${i + 1} failed (${redact(s.source)}: ${why}); keeping its last events.`);
    }
  }

  /** A local file, when its mtime changed since it was last parsed (else null). */
  private async readFileSource(s: SourceState): Promise<string | null> {
    let st;
    try {
      st = await stat(s.source.value);
    } catch {
      throw new ReadError("the file can't be read");
    }
    if (st.size > MAX_BYTES) throw new ReadError("over 5 MB");
    if (s.mtime === st.mtimeMs) return null;
    const text = await readFile(s.source.value, "utf8").catch(() => { throw new ReadError("the file can't be read"); });
    s.mtime = st.mtimeMs;
    return text;
  }

  /** A feed, with a time limit and a size cap enforced while reading. Errors never carry the address. */
  private async fetchSource(url: string): Promise<string> {
    let res: Response;
    try {
      res = await this.fetcher(url, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { accept: "text/calendar, */*;q=0.5" }, redirect: "follow" });
    } catch (err: any) {
      throw new ReadError(err?.name === "TimeoutError" || err?.name === "AbortError" ? "timed out" : "unreachable");
    }
    if (!res.ok) throw new ReadError(`HTTP ${res.status}`);
    if (Number(res.headers.get("content-length") ?? 0) > MAX_BYTES) throw new ReadError("over 5 MB");
    if (!res.body) return "";
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_BYTES) {
          await reader.cancel().catch(() => {});
          throw new ReadError("over 5 MB");
        }
        chunks.push(value);
      }
    } catch (err) {
      if (err instanceof ReadError) throw err;
      throw new ReadError("the download broke off");
    }
    return Buffer.concat(chunks).toString("utf8");
  }
}
