// Voice in and out. In: the browser's own speech recognition (Web Speech API), or Whisper on the PC
// llacer runs on (pcListener.ts, src/server/voice.ts) where the browser has none, in the desktop
// app, and on any device that asks for it (Settings → Voice). Out: the browser's speechSynthesis.
// Without either, everything still works by typing. Listening needs a secure context (localhost, or
// HTTPS from another device).
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { VoiceSettings } from "../../src/shared/api.ts";
import { Microphone } from "./mic.ts";
import { PcListener, type PcSpeech } from "./pcListener.ts";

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

export const canSpeak = typeof window !== "undefined" && "speechSynthesis" in window;

/*
 * Which one listens. The desktop app's window has the browser's recognition only in name: there's no
 * speech service behind it.
 */
const inDesktopApp = () => typeof navigator !== "undefined" && /\bElectron\//.test(navigator.userAgent ?? "");
/** The browser can turn speech into text itself (most send the sound to their maker's servers for it). */
export const browserListens = () => !!recognizer() && !inDesktopApp();

/** The PC's side of it, once the app has asked (voiceSetup.ts): what's set up there, and how to reach it. */
let pc: { settings: VoiceSettings; speech: Omit<PcSpeech, "mic" | "errorText"> } | null = null;
const watchers = new Set<() => void>();
const changed = () => { for (const w of watchers) w(); };
export function setPc(next: typeof pc): void {
  pc = next;
  changed();
}

const ON_PC_KEY = "llacer.voice.onPc";
/** This device asked for the PC to transcribe, though its browser could. */
export function onPcSetting(): boolean {
  try { return localStorage.getItem(ON_PC_KEY) === "on"; } catch { return false; }
}
export function setOnPc(on: boolean): void {
  try {
    if (on) localStorage.setItem(ON_PC_KEY, "on");
    else localStorage.removeItem(ON_PC_KEY);
  } catch { /* blocked storage: not kept */ }
  changed();
}

/** What listens here now: null when nothing can (listenProblem says why). Never the browser when the PC was asked for. */
export function listensWith(): "browser" | "pc" | null {
  if (typeof window === "undefined" || !window.isSecureContext) return null;
  if (browserListens() && !onPcSetting()) return "browser";
  return pc?.settings.ready ? "pc" : null;
}

/** Voice would work here after a download, and this browser may start it. */
export const needsVoiceSetup = () => window.isSecureContext && listensWith() === null && !!pc?.settings.supported && pc.settings.editable;

/** Why voice input isn't available here, or null when it is. */
export function listenProblem(): string | null {
  if (typeof window !== "undefined" && !window.isSecureContext) return "Voice needs a secure connection (localhost, or HTTPS from another device). Type instead.";
  if (listensWith()) return null;
  if (!pc) return "Voice isn't ready yet. Try again in a moment.";
  if (!pc.settings.supported) return `The PC llacer runs on can't turn speech into text (that needs Windows, x64).${browserListens() ? " Settings → Voice has this browser do it." : " Try Chrome or Edge, or type instead."}`;
  if (pc.settings.downloading) return "Voice is still being set up.";
  return pc.settings.editable ? "Voice needs a download first: Settings → Voice." : "Voice isn't set up yet: on the PC llacer runs on, open Settings → Voice.";
}

/** listensWith(), kept current. */
export function useListensWith(): "browser" | "pc" | null {
  return useSyncExternalStore((on) => {
    watchers.add(on);
    window.addEventListener("storage", on);
    return () => { watchers.delete(on); window.removeEventListener("storage", on); };
  }, listensWith);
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

/** Listening with the browser's recognition. */
class BrowserListener {
  private rec: Recognition | null = null;
  private endTimer: ReturnType<typeof setTimeout> | undefined;
  get active(): boolean {
    return this.rec !== null;
  }

  start(h: ListenHandlers, opts: { hold?: boolean; endAfterMs?: number } = {}): void {
    const Recognizer = recognizer()!;
    this.abort();
    const rec = new Recognizer();
    rec.lang = navigator.language || "en-US";
    rec.interimResults = true;
    rec.continuous = !!opts.hold || !!opts.endAfterMs;
    rec.maxAlternatives = 1;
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

const microphone = new Microphone();

/** One turn at a time, with what listens here. A turn ends after a pause (or on stop(), with what was heard). */
export class Listener {
  private browser = new BrowserListener();
  private onPc = new PcListener({
    mic: microphone,
    warm: () => pc?.speech.warm(),
    transcribe: (pcm, signal) => (pc ? pc.speech.transcribe(pcm, signal) : Promise.reject(new Error(listenProblem() ?? "Voice isn't ready."))),
    errorText: (code) => recognitionError(code) ?? "The microphone stopped.",
  });
  /** This turn ends by `endAfterMs`, not at the first pause. */
  timed = false;

  get active(): boolean {
    return this.browser.active || this.onPc.active;
  }

  /**
   * `hold`: keep listening through pauses until stop() (push-to-talk). `endAfterMs`: keep
   * listening through pauses, and end the turn (keeping what was heard) this long after the
   * last words. With no words at all it ends with nothing after some seconds.
   */
  start(h: ListenHandlers, opts: { hold?: boolean; endAfterMs?: number } = {}): void {
    this.abort();
    this.timed = !!opts.endAfterMs;
    const how = listensWith();
    if (how) (how === "pc" ? this.onPc : this.browser).start(h, opts);
    else h.onError(listenProblem()!);
  }

  /** Ends the turn now, keeping what was heard. */
  stop(): void {
    this.browser.stop();
    this.onPc.stop();
  }

  /** Ends the turn and drops it. `keep`: what was just being said may be heard again by the next turn, where that's possible. */
  abort(keep = true): void {
    this.browser.abort();
    this.onPc.abort(keep);
  }

  /** abort(), and the microphone goes off at once instead of staying ready for the next turn. */
  release(): void {
    this.browser.abort();
    this.onPc.release();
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
    .replace(/<!--[\s\S]*?(-->|$)|<!-?$/g, " ") // comments, even half streamed in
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

/** Letters to change, add or drop to get from one word to the other. */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

/** Whisper writes numbers as digits, whatever was on screen. */
const NUMBERS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
const plain = (w: string) => { const n = w.replace(/^(\d+)(st|nd|rd|th)$/, "$1"); return NUMBERS[+n] ?? n; };
/** A stretch of letters has to match this well to count as the same words misheard ("the both dated the last"). */
const SAME_STRETCH = 7;
/** Once this many letters worse than at its best, a stretch is over: it mustn't reach across what the user said to more of llacer's words. */
const STRETCH_OVER = 6;

/**
 * Which letters of `heard` belong to the stretch that sounds most like a stretch of `said`: the best
 * local alignment (Smith-Waterman; a letter that fits +1, one that doesn't, or is missing, -1).
 */
function stretch(heard: string, said: string): [from: number, to: number] {
  let best = 0, at: [number, number] = [0, 0];
  let row = new Array<number>(said.length + 1).fill(0), from = new Array<number>(said.length + 1).fill(0);
  let peak = [...row]; // the best score on the way to each place
  for (let i = 1; i <= heard.length; i++) {
    const next = [0], start = [i], top = [0];
    for (let j = 1; j <= said.length; j++) {
      const diagonal = row[j - 1] + (heard[i - 1] === said[j - 1] ? 1 : -1), up = row[j] - 1, left = next[j - 1] - 1;
      let v = Math.max(0, diagonal, up, left);
      top[j] = Math.max(v, v === diagonal ? peak[j - 1] : v === up ? peak[j] : top[j - 1]);
      if (v <= top[j] - STRETCH_OVER) v = 0;
      if (v === 0) top[j] = 0;
      next[j] = v;
      start[j] = v === 0 ? i : v === diagonal ? (row[j - 1] ? from[j - 1] : i - 1) : v === up ? from[j] : start[j - 1];
      if (v > best) { best = v; at = [start[j], i]; }
    }
    row = next;
    from = start;
    peak = top;
  }
  return best >= SAME_STRETCH ? at : [0, 0];
}

/** Which of the words heard llacer said itself, or were a mishearing of its ("Ortis", "north wind"). */
function echoes(heardWords: string[], said: string): boolean[] {
  const heard = heardWords.map(plain), list = words(said).map(plain), own = new Set(list);
  for (let i = 1; i < list.length; i++) own.add(list[i - 1] + list[i]); // two words run together
  const all = [...own];
  const out = heard.map((w) => own.has(w) || (w.length >= 4 && all.some((o) => Math.abs(o.length - w.length) <= 2 && distance(o, w) <= Math.floor(w.length / 3))));
  const [from, to] = stretch(heard.join(""), list.join(""));
  let at = 0;
  heard.forEach((w, i) => {
    if ((Math.min(to, at + w.length) - Math.max(from, at)) * 2 > w.length) out[i] = true;
    at += w.length;
  });
  return out;
}

/** Said to cut in: enough alone, or right after llacer's own words. */
const CUT_IN = /(?:^|[\s.,!?…-])(stop|wait|no|yes|yeah|okay|ok|pause|quiet|thanks|thank you|hold on(?: a (?:second|minute|moment))?|never mind|skip (?:that|this|it)(?: one)?)[\s.,!?…-]*$/i;

/** The words said to cut in ("stop"), when what was heard ends with some that aren't llacer's own; else "". */
export function saysCutIn(heard: string, said: string): string {
  const cut = CUT_IN.exec(heard.trim())?.[1];
  return cut && !` ${words(said).join(" ")} `.includes(` ${words(cut).join(" ")} `) ? cut : "";
}

/**
 * Whether what was heard is the user, not llacer's own voice: words said to cut in, a couple of
 * words it didn't say (more in a long stretch), or mostly new words. While llacer's talking, one or
 * two other words don't count: its own are often misheard when only the end of one was caught, and
 * if it's the user more will follow. Once it's quiet (`quiet`) a new word or two may be the answer.
 */
export function fromUser(heard: string, said: string, quiet = false): boolean {
  if (saysCutIn(heard, said)) return true;
  const own = echoes(words(heard), said);
  // All of it, or what's left after llacer's words at the start: a lot of those would hide the user's few.
  return enoughNew(own, quiet) || enoughNew(own.slice(echoLength(own)), quiet);
}

function enoughNew(own: boolean[], quiet: boolean): boolean {
  const novel = own.filter((x) => !x).length;
  if (own.length < 3) return quiet && novel > 0;
  return novel >= Math.max(2, own.length / 4);
}

/** How many words at the start are llacer's; two or fewer may be chance. */
function echoLength(own: boolean[]): number {
  const n = own.indexOf(false);
  return n >= 3 ? n : 0;
}

/** What was heard without llacer's own words at the start (picked up before the user cut in). */
export function dropEcho(heard: string, said: string): string {
  const parts = heard.trim().split(/\s+/), own = echoes(parts.map(word), said);
  let i = 0;
  while (i < parts.length && (own[i] || !word(parts[i]))) i++;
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
