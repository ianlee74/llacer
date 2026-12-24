// How sure research must be before it adds something by itself, and how that line moves.
// Every entry research makes carries a number (`confidence_pct`, 0-100). At or above the line it's
// saved as approved; below it, it waits for the user with one question. What the user keeps and
// rejects moves the line. Pure functions: the vault's files are read in research.ts.

/** Older entries, and sessions that only say high, medium or low. */
const BAND_PCT = { high: 90, medium: 65, low: 35 } as const;
export type Band = keyof typeof BAND_PCT;

export function validPct(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 100 ? Math.round(v) : undefined;
}

/** An entry's confidence as a number: its own, else its band's. */
export function confidencePct(m: { confidence_pct?: unknown; confidence?: unknown }): number | undefined {
  return validPct(m.confidence_pct) ?? (typeof m.confidence === "string" && Object.hasOwn(BAND_PCT, m.confidence) ? BAND_PCT[m.confidence as Band] : undefined);
}

/** The word that goes with a number, for everything that reads `confidence`. */
export function bandOf(pct: number): Band {
  return pct >= 80 ? "high" : pct >= 50 ? "medium" : "low";
}

export const DEFAULT_LINE = 80;
/** The line tunes itself only between these; Settings can pin it anywhere from MIN_PINNED to 100. */
export const FLOOR = 65;
export const CEILING = 95;
export const MIN_PINNED = 50;
/** Looked at after every this many answers to what research asked about. */
const EVERY = 5;
/** How many of the latest answers count. */
const LAST = 10;
const STEP = 2;
/** One item it added by itself and the user took out costs this much. */
const WRONG = 4;

export interface ReviewSettings {
  /** Where the line starts (tuning) or stays (pinned). */
  line: number;
  tune: boolean;
  /** Only answers after this move the line: set whenever the user sets it. */
  since?: string;
}

/** One answer from the user, as kept in decisions.jsonl. Never a title or a reason: the file isn't encrypted. */
export interface ReviewDecision {
  at: string;
  entry: string;
  /** undo: a rejected entry was brought back, so that answer doesn't count. */
  did: "keep" | "reject" | "undo";
  /** It was waiting for the user; false: research had added it by itself. */
  asked: boolean;
  /** A private or sensitive one, which always waits: says nothing about the line. */
  held?: boolean;
  pct?: number;
  run?: string;
}

export interface ReviewLine {
  line: number;
  tune: boolean;
  /** One sentence saying why the line is where it is. */
  reason: string;
}

const clamp = (n: number) => Math.min(CEILING, Math.max(FLOOR, n));

/** The answers that count: each entry's last one, undone ones and always-held ones left out. */
export function counted(log: ReviewDecision[], since?: string): ReviewDecision[] {
  const last = new Map<string, ReviewDecision>();
  for (const d of log) {
    if (since && Date.parse(d.at) < Date.parse(since)) continue;
    last.delete(d.entry); // the last answer also takes its place in the order
    if (d.did !== "undo") last.set(d.entry, d);
  }
  return [...last.values()].filter((d) => !d.held);
}

/**
 * Where the line is now. After every 5 answers, the last 10 decide: at least 80% kept moves it
 * down 2, under half kept moves it up 2. Each item it added by itself that the user takes out moves
 * it up 4 at once. It stays between 65 and 95.
 */
export function reviewLine(settings: ReviewSettings, log: ReviewDecision[]): ReviewLine {
  if (!settings.tune) return { line: settings.line, tune: false, reason: "you set this yourself, so it stays put" };
  let line = clamp(settings.line);
  let reason = "it moves as you keep and reject things";
  const asked: boolean[] = [];
  for (const d of counted(log, settings.since)) {
    const was = line;
    if (!d.asked) {
      if (d.did !== "reject") continue;
      line = clamp(line + WRONG);
      reason = `you took out something it added by itself, so it ${line > was ? "now asks more" : "asks about nearly everything"}`;
      continue;
    }
    asked.push(d.did === "keep");
    if (asked.length % EVERY) continue;
    const recent = asked.slice(-LAST);
    const kept = recent.filter(Boolean).length;
    const share = kept / recent.length;
    const said = `you kept ${kept} of the last ${recent.length} it asked about`;
    if (share >= 0.8) {
      line = clamp(line - STEP);
      reason = line < was ? `${said}, so it now asks less` : `${said}, and it asks as little as it's allowed to`;
    } else if (share < 0.5) {
      line = clamp(line + STEP);
      reason = line > was ? `${said}, so it now asks more` : `${said}, and it already asks about nearly everything`;
    } else reason = `${said}, so it stays where it was`;
  }
  return { line, tune: true, reason };
}

/** Why something waits whatever its confidence. */
export const HELD_REASON = "private or sensitive, so it waits for you";

/**
 * Whether research may add something by itself. llacer decides this, not the model: a source can
 * claim anything, a certainty of 100 included. Private and sensitive items always wait.
 */
export function reviewFor(x: { pct: number; private?: boolean; sensitive?: boolean; line: number }): { review: "approved" | "pending"; held?: true } {
  if (x.private || x.sensitive) return { review: "pending", held: true };
  return { review: x.pct >= x.line ? "approved" : "pending" };
}
