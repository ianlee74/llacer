// Voice in and out with the browser's own speech: the Web Speech API's recognition for what
// the user says, and speechSynthesis for llacer's replies. Both are feature-detected; without
// them, everything still works by typing. Recognition needs a secure context (localhost now,
// the HTTPS hostname once remote access lands).
import { useEffect, useRef, useState } from "react";

/* The Web Speech API's recognition isn't in TypeScript's DOM types yet. */
interface RecognitionResult { isFinal: boolean; 0: { transcript: string } }
interface RecognitionEvent { resultIndex: number; results: ArrayLike<RecognitionResult> }
interface Recognition {
  lang: string; interimResults: boolean; continuous: boolean; maxAlternatives: number;
  onresult: ((e: RecognitionEvent) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  onspeechstart?: (() => void) | null;
  start(): void; stop(): void; abort(): void;
}
type RecognitionCtor = new () => Recognition;

/** Looked up when needed, not once at load. */
const recognizer = (): RecognitionCtor | undefined =>
  typeof window === "undefined" ? undefined : (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;

export const canListen = !!recognizer() && typeof window !== "undefined" && window.isSecureContext;
export const canSpeak = typeof window !== "undefined" && "speechSynthesis" in window;

/** Why voice input isn't available here, or null when it is. */
export function listenProblem(): string | null {
  if (typeof window !== "undefined" && !window.isSecureContext) return "Voice needs a secure connection (localhost, or HTTPS once remote access is set up). Type instead.";
  if (!recognizer()) return "This browser doesn't do speech recognition. Try Chrome or Edge, or type instead.";
  return null;
}

/** A recognition error in words, or null for the ones that just mean "nothing was said". */
export function recognitionError(code: string): string | null {
  switch (code) {
    case "no-speech": case "aborted": return null;
    case "not-allowed": case "service-not-allowed": return "The microphone is blocked. Allow it for this site in the browser's settings.";
    case "audio-capture": return "No microphone was found.";
    case "network": return "Speech recognition couldn't reach the browser's speech service.";
    case "language-not-supported": return "Speech recognition doesn't support this browser's language.";
    default: return `Speech recognition failed (${code}).`;
  }
}

export interface ListenHandlers {
  /** Everything heard so far in this turn, final and interim. */
  onInterim(text: string): void;
  /** The turn ended with words. */
  onFinal(text: string): void;
  /** The turn ended without words (silence, or stopped). */
  onEmpty(): void;
  onError(message: string): void;
  /** Sound that may be speech started (before any words are recognized), where the browser says so. */
  onSpeechStart?(): void;
}

/** One recognition turn at a time. A turn ends after a pause (or on stop(), with what was heard). */
export class Listener {
  private rec: Recognition | null = null;
  private endTimer: ReturnType<typeof setTimeout> | undefined;
  /** This turn ends on its own timer (`endAfterMs`), not the recognizer's end of speech. */
  timed = false;

  get active(): boolean {
    return this.rec !== null;
  }

  /**
   * `hold`: keep listening through pauses until stop() (push-to-talk). `endAfterMs`: keep
   * listening through pauses, and end the turn (keeping what was heard) this long after the
   * last result. Before any result, the recognizer's own end still ends it with nothing.
   */
  start(h: ListenHandlers, opts: { hold?: boolean; endAfterMs?: number } = {}): void {
    const Recognizer = recognizer();
    if (!Recognizer) return h.onError(listenProblem()!);
    this.abort();
    const rec = new Recognizer();
    rec.lang = navigator.language || "en-US";
    rec.interimResults = true;
    rec.continuous = !!opts.hold || !!opts.endAfterMs;
    rec.maxAlternatives = 1;
    this.timed = !!opts.endAfterMs;
    let final = "";
    let interim = "";
    let failed = false;
    rec.onspeechstart = () => { if (this.rec === rec) h.onSpeechStart?.(); };
    rec.onresult = (e) => {
      interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) final += r[0].transcript;
        else interim += r[0].transcript;
      }
      if (opts.endAfterMs) {
        clearTimeout(this.endTimer);
        this.endTimer = setTimeout(() => { if (this.rec === rec) this.stop(); }, opts.endAfterMs);
      }
      h.onInterim(`${final}${interim}`.trim());
    };
    rec.onerror = (e) => {
      const message = recognitionError(e.error);
      if (message) {
        failed = true;
        h.onError(message);
      }
    };
    rec.onend = () => {
      if (this.rec !== rec) return; // aborted
      clearTimeout(this.endTimer);
      this.rec = null;
      if (failed) return;
      // Stopped mid-word: what was heard so far counts.
      // Timed (continuous): words still interim when the timer stopped it come after the final ones.
      const heard = (opts.endAfterMs ? `${final}${interim}` : final || interim).trim();
      if (heard) h.onFinal(heard);
      else h.onEmpty();
    };
    this.rec = rec;
    try {
      rec.start();
    } catch (err) {
      this.rec = null;
      h.onError((err as Error).message);
    }
  }

  /** Ends the turn now, keeping what was heard. */
  stop(): void {
    clearTimeout(this.endTimer);
    this.rec?.stop();
  }

  /** Ends the turn and drops it. */
  abort(): void {
    clearTimeout(this.endTimer);
    const rec = this.rec;
    this.rec = null;
    rec?.abort();
  }
}

/** Speaks text in order, one sentence or so at a time (long utterances get cut off in some browsers). */
export class Speaker {
  private queue: string[] = [];
  private current: SpeechSynthesisUtterance | null = null;
  private currentText = "";
  private held = false;
  /** Speech started (from silence). */
  onStart?: () => void;
  /** Everything queued has been spoken. */
  onIdle?: () => void;
  /** A word is being spoken (drives the orb). */
  onWord?: () => void;
  /** An utterance started: the words now coming out of the speaker. */
  onSay?: (text: string) => void;

  get busy(): boolean {
    return this.current !== null || this.queue.length > 0;
  }

  say(text: string): void {
    if (!canSpeak || !text.trim()) return;
    const idle = !this.busy;
    this.queue.push(text.trim());
    if (idle) this.onStart?.();
    if (!this.current && !this.held) this.next();
  }

  private next(): void {
    const text = this.queue.shift();
    if (text === undefined) {
      this.current = null;
      this.onIdle?.();
      return;
    }
    const u = new SpeechSynthesisUtterance(text);
    u.lang = navigator.language || "en-US";
    u.onboundary = () => this.onWord?.();
    u.onend = u.onerror = () => {
      if (this.current === u) this.next();
    };
    this.current = u;
    this.currentText = text;
    this.onSay?.(text);
    speechSynthesis.speak(u);
  }

  /**
   * Goes quiet but keeps what's left, the sentence it was in the middle of included, until
   * resume() (or cancel()). What's said meanwhile queues up behind it.
   */
  hold(): void {
    if (this.held) return;
    this.held = true;
    if (!this.current) return;
    this.queue.unshift(this.currentText);
    this.current = null;
    if (canSpeak) speechSynthesis.cancel();
  }

  /** Carries on after hold(), from the start of the sentence it was cut off in. */
  resume(): void {
    if (!this.held) return;
    this.held = false;
    if (!this.current && this.queue.length) this.next();
  }

  /** Stops talking and drops what's queued. */
  cancel(): void {
    const was = this.busy;
    this.queue = [];
    this.current = null;
    this.held = false;
    if (canSpeak) speechSynthesis.cancel();
    if (was) this.onIdle?.();
  }
}

/** A reply's Markdown as plain words to read aloud: links read as their text, no code or tables. */
export function speakable(md: string): string {
  return md
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]/g, (_, slug: string, text?: string) => text ?? slug.replace(/-/g, " "))
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<!--[\s\S]*?(-->|$)|<!-?$/g, " ") // comments (the confirm-save marker), even half streamed in
    .replace(/<[^>]+>/g, " ")
    .replace(/^\s*\|.*\|\s*$/gm, " ")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, "")
    .replace(/(\*\*|__|`|~~)/g, "")
    .replace(/(^|\W)[*_](\S[^*_]*?)[*_](?=\W|$)/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Takes a reply as it streams in and hands out the complete sentences not yet spoken, so
 * speaking can start before the reply is done. Never cuts inside a link or a code block.
 */
export class SentenceFeed {
  private used = 0;

  take(text: string, final: boolean): string {
    const rest = text.slice(this.used);
    let cut = final ? rest.length : 0;
    if (!final) {
      const boundary = /[.!?…](?=["”’')\]*_]*\s)|\n\s*\n/g;
      for (let m; (m = boundary.exec(rest)); ) {
        const end = m.index + m[0].length;
        if (balanced(text.slice(0, this.used + end))) cut = end;
      }
    }
    if (cut <= 0) return "";
    this.used += cut;
    return speakable(rest.slice(0, cut));
  }
}

function balanced(s: string): boolean {
  const count = (re: RegExp) => (s.match(re) ?? []).length;
  return count(/```/g) % 2 === 0 && count(/\[/g) <= count(/\]/g) && count(/\]\(/g) <= count(/\]\([^)]*\)/g);
}

/**
 * Reads a reply aloud as it streams in. `text` grows; `done` says it's complete. Returns
 * whether it's speaking, and a way to stop.
 */
export function useReadAloud(key: string | null, text: string, done: boolean, opts: {
  onWord?: () => void; onSay?: (text: string) => void;
  /** Speak only `text.slice(0, limit)` (see speakLimit); undefined speaks it all. */
  limit?: number;
  /** The reply is done and some of it wasn't read aloud (the private notice was said instead). */
  onWithheld?: () => void;
} = {}) {
  const speaker = useRef<Speaker | null>(null);
  const feed = useRef<{ key: string | null; feed: SentenceFeed; stopped?: boolean; withheld?: boolean }>({ key: null, feed: new SentenceFeed() });
  const [speaking, setSpeaking] = useState(false);
  const onWord = useRef(opts.onWord);
  onWord.current = opts.onWord;
  const onSay = useRef(opts.onSay);
  onSay.current = opts.onSay;
  const onWithheld = useRef(opts.onWithheld);
  onWithheld.current = opts.onWithheld;
  const limit = opts.limit;

  if (!speaker.current) {
    speaker.current = new Speaker();
    speaker.current.onStart = () => setSpeaking(true);
    speaker.current.onIdle = () => setSpeaking(false);
    speaker.current.onWord = () => onWord.current?.();
    speaker.current.onSay = (t) => onSay.current?.(t);
  }

  useEffect(() => {
    if (feed.current.key !== key) {
      speaker.current!.cancel();
      feed.current = { key, feed: new SentenceFeed() };
    }
    if (!key || feed.current.stopped) return;
    // Guarded: what comes before the limit is all there is to say (and it's fixed, so it's final).
    const guarded = limit !== undefined;
    speaker.current!.say(feed.current.feed.take(guarded ? text.slice(0, limit) : text, done || guarded));
    if (guarded && done && !feed.current.withheld && speakable(text.slice(limit))) {
      feed.current.withheld = true;
      speaker.current!.say(PRIVATE_NOTICE);
      onWithheld.current?.();
    }
  }, [key, text, done, limit]);

  useEffect(() => () => speaker.current?.cancel(), []);

  return {
    speaking,
    /** Speaking, or about to (state can lag a render behind). */
    busy: () => speaker.current!.busy,
    /** The rest of this reply was stopped (a cut-in, a tap). */
    stopped: () => !!feed.current.stopped,
    /** Part of this reply was withheld as private (the notice was said). */
    withheld: () => !!feed.current.withheld,
    stop: () => {
      feed.current = { ...feed.current, stopped: true }; // the rest of this reply stays unspoken
      speaker.current!.cancel();
    },
    /** Goes quiet without losing its place (see Speaker.hold). */
    hold: () => speaker.current!.hold(),
    resume: () => speaker.current!.resume(),
  };
}

/*
 * The private read-aloud guard. The server notes `private_read` when a tool result held decrypted
 * private data; nothing after that point is read aloud unless the user allowed it (the setting,
 * or "read it aloud" during a voice call). It's shown on screen instead.
 */

/** Said instead of private text. Has none of READ_PRIVATE's words, so its echo can't trigger it. */
export const PRIVATE_NOTICE = "Part of this is private, so it's on screen.";
/** Asks for the withheld part (voice mode); never sent to Claude. */
export const READ_PRIVATE = /^(please )?read (it|that|them)( out)? ?(aloud|out loud)[.!]*$/i;

/**
 * How much of `reply` may be read aloud: undefined for all of it. Private text read in one turn
 * stays in Claude's context, so once an earlier reply of the conversation read private data,
 * every later one is guarded from its start.
 */
export function speakLimit(
  reply: { key: string; privateAt?: number } | undefined,
  items: readonly { role: string; key: string; privateAt?: number }[],
  allowed: boolean,
): number | undefined {
  if (allowed || !reply) return undefined;
  const at = items.findIndex((i) => i.key === reply.key);
  const before = at < 0 ? items : items.slice(0, at);
  if (before.some((i) => i.role === "llacer" && i.key !== reply.key && i.privateAt !== undefined)) return 0;
  return reply.privateAt;
}

const READ_PRIVATE_KEY = "llacer.voice.readPrivate";
const READ_PRIVATE_EVENT = "llacer:read-private";

/** Whether the user allows private things to be read aloud (off unless they turned it on). */
export function readPrivateSetting(): boolean {
  try { return localStorage.getItem(READ_PRIVATE_KEY) === "on"; } catch { return false; }
}

export function setReadPrivate(on: boolean): void {
  try {
    if (on) localStorage.setItem(READ_PRIVATE_KEY, "on");
    else localStorage.removeItem(READ_PRIVATE_KEY);
  } catch { /* blocked storage: not kept */ }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(READ_PRIVATE_EVENT));
}

/** The read-private setting, kept in step across the app (and other tabs). */
export function useReadPrivate(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(readPrivateSetting);
  useEffect(() => {
    const sync = () => setOn(readPrivateSetting());
    window.addEventListener(READ_PRIVATE_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(READ_PRIVATE_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  return [on, setReadPrivate];
}

/*
 * Silence confirms a save. On a spoken turn Claude reads back in one sentence what it will save,
 * adds "Saving it in a few seconds." and ends the reply with CONFIRM_MARKER. Voice mode then
 * counts down 3 s; words from the user stop it (and go to Claude: "yes" saves, "no" changes it),
 * and silence sends "save".
 */
export const CONFIRM_MARKER = "<!-- llacer:confirm-save -->";
export const CONFIRM_MS = 3000;
/** The least a paused countdown resumes with. */
export const CONFIRM_RESUME_MS = 1000;
/** The longest a pause (sound that may be speech) holds the countdown without words. */
export const CONFIRM_PAUSE_MS = 1500;

/** Whether a finished reply ends with the confirm-save marker (its last non-blank line). */
export function asksToSave(text: string, done = true): boolean {
  if (!done) return false;
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return lines[lines.length - 1] === CONFIRM_MARKER;
}

/** An answer to "Saving it in a few seconds": it cancels the countdown even when it sounds like echo. */
export const ANSWER_WORDS = /(^|[^\p{L}\p{N}'’])(no|nope|nah|yes|yeah|yep|wait|stop|change|cancel|don['’]?t)(?=$|[^\p{L}\p{N}'’])/iu;

const hasWords = (s: string) => /[\p{L}\p{N}]/u.test(s);

/**
 * The 3 s countdown after a read-back. `heard()` takes what the mic hears: words from the user
 * (not llacer's echo) or an answer word cancel it. Sound that may be speech pauses it (`pause()`),
 * and `resume()` carries on with what was left, at least a second.
 */
export class ConfirmCountdown {
  state: "off" | "running" | "paused" = "off";
  private timer: ReturnType<typeof setTimeout> | undefined;
  private deadline = 0;
  private left = 0;
  private said = "";
  /** Started, paused, resumed, cancelled or fired. */
  onChange?: () => void;

  private onFire: () => void;
  readonly ms: number;

  constructor(onFire: () => void, ms = CONFIRM_MS) {
    this.onFire = onFire;
    this.ms = ms;
  }

  get active(): boolean { return this.state !== "off"; }

  /** How long until it fires. */
  remaining(): number {
    return this.state === "running" ? Math.max(0, this.deadline - Date.now()) : this.state === "paused" ? this.left : 0;
  }

  /** Starts counting; `said` is the read-back (for telling the user from its echo). */
  start(said: string): void {
    clearTimeout(this.timer);
    this.said = said;
    this.run(this.ms);
  }

  private run(ms: number): void {
    this.state = "running";
    this.left = ms;
    this.deadline = Date.now() + ms;
    this.timer = setTimeout(() => {
      this.state = "off";
      this.timer = undefined;
      this.onChange?.();
      this.onFire();
    }, ms);
    this.onChange?.();
  }

  /**
   * Sound that may be speech: wait for words. If none cancel it within CONFIRM_PAUSE_MS (a
   * cough, llacer's echo, a continuous recognizer that never ends the stretch), it resumes.
   */
  pause(): void {
    if (this.state !== "running") return;
    clearTimeout(this.timer);
    this.left = Math.max(0, this.deadline - Date.now());
    this.state = "paused";
    this.timer = setTimeout(() => this.resume(), CONFIRM_PAUSE_MS);
    this.onChange?.();
  }

  resume(): void {
    if (this.state !== "paused") return;
    clearTimeout(this.timer);
    this.run(Math.max(this.left, CONFIRM_RESUME_MS));
  }

  /**
   * What was heard: true when it cancelled the countdown (the words then go to Claude).
   * `mayBeEcho`: llacer is audible or only just stopped, so its own words may be in it; once it
   * can't be echo any more, any words cancel.
   */
  heard(text: string, mayBeEcho = true): boolean {
    if (!this.active || !hasWords(text)) return false;
    if (mayBeEcho && !fromUser(text, this.said) && !ANSWER_WORDS.test(text)) return false;
    this.cancel();
    return true;
  }

  cancel(): void {
    if (!this.active) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.state = "off";
    this.onChange?.();
  }
}

/** How long a pause ends the user's turn in voice mode. */
export const END_OF_TURN_MS = 1200;

/**
 * Holds a cut-in until the user has finished: what they say within `ms` of the last words joins
 * it, and it's sent (`onSend`) after `ms` without words, or when ended().
 */
export class EndOfTurn {
  private parts: string[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;

  private onSend: (text: string) => void;
  readonly ms: number;

  constructor(onSend: (text: string) => void, ms = END_OF_TURN_MS) {
    this.onSend = onSend;
    this.ms = ms;
  }

  get pending(): boolean { return this.parts.length > 0; }
  /** What's held so far. */
  get held(): string { return this.parts.join(" "); }

  /** Words that finished: held, and sent after `ms` unless more come. */
  heard(text: string): void {
    if (!text.trim()) return;
    this.parts.push(text.trim());
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.ended(), this.ms);
  }

  /** More words are coming in: wait for them. */
  hearing(): void {
    if (this.pending) clearTimeout(this.timer);
  }

  /** The turn is over: sends what's held, if anything. */
  ended(): void {
    clearTimeout(this.timer);
    if (!this.parts.length) return;
    const text = this.parts.join(" ");
    this.parts = [];
    this.onSend(text);
  }

  /** Drops what's held. */
  clear(): void {
    clearTimeout(this.timer);
    this.parts = [];
  }
}

/*
 * Barge-in: the microphone stays open while llacer talks, so the user can cut in. Without
 * headphones it also hears llacer itself (the browser's echo cancellation doesn't cover
 * speechSynthesis), so what's heard while llacer is audible is checked against what it just said.
 */
const word = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, "");
const words = (s: string) => s.split(/\s+/).map(word).filter(Boolean);

/** Whether what was heard is the user, not llacer's own voice: a couple of words it didn't say, or mostly new words. */
export function fromUser(heard: string, said: string): boolean {
  const own = new Set(words(said));
  const w = words(heard);
  const novel = w.filter((x) => !own.has(x)).length;
  return novel >= 2 || (w.length > 0 && novel / w.length >= 0.5);
}

/** What was heard without llacer's own words at the start (picked up before the user cut in). */
export function dropEcho(heard: string, said: string): string {
  const own = new Set(words(said));
  const parts = heard.trim().split(/\s+/);
  let i = 0;
  while (i < parts.length && (own.has(word(parts[i])) || !word(parts[i]))) i++;
  return i >= 3 ? parts.slice(i).join(" ") : heard.trim();
}

/** Keeps the screen on while `active` (screen wake lock), taking it again when the page comes back. */
export function useWakeLock(active: boolean): void {
  useEffect(() => {
    const wl = (navigator as any).wakeLock;
    if (!active || !wl) return;
    let lock: { release(): Promise<void> } | null = null;
    let gone = false;
    const take = async () => {
      try {
        lock = await wl.request("screen");
        if (gone) void lock?.release();
      } catch { /* not allowed (e.g. battery saver): the screen may dim */ }
    };
    const onVisible = () => { if (document.visibilityState === "visible") void take(); };
    void take();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      gone = true;
      document.removeEventListener("visibilitychange", onVisible);
      void lock?.release().catch(() => {});
    };
  }, [active]);
}
