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
}

/** One recognition turn at a time. A turn ends after a pause (or on stop(), with what was heard). */
export class Listener {
  private rec: Recognition | null = null;

  get active(): boolean {
    return this.rec !== null;
  }

  /** `hold`: keep listening through pauses until stop() (push-to-talk). */
  start(h: ListenHandlers, opts: { hold?: boolean } = {}): void {
    const Recognizer = recognizer();
    if (!Recognizer) return h.onError(listenProblem()!);
    this.abort();
    const rec = new Recognizer();
    rec.lang = navigator.language || "en-US";
    rec.interimResults = true;
    rec.continuous = !!opts.hold;
    rec.maxAlternatives = 1;
    let final = "";
    let interim = "";
    let failed = false;
    rec.onresult = (e) => {
      interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) final += r[0].transcript;
        else interim += r[0].transcript;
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
      this.rec = null;
      if (failed) return;
      // Stopped mid-word: what was heard so far counts.
      const heard = (final || interim).trim();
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
    this.rec?.stop();
  }

  /** Ends the turn and drops it. */
  abort(): void {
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
export function useReadAloud(key: string | null, text: string, done: boolean, opts: { onWord?: () => void; onSay?: (text: string) => void } = {}) {
  const speaker = useRef<Speaker | null>(null);
  const feed = useRef<{ key: string | null; feed: SentenceFeed; stopped?: boolean }>({ key: null, feed: new SentenceFeed() });
  const [speaking, setSpeaking] = useState(false);
  const onWord = useRef(opts.onWord);
  onWord.current = opts.onWord;
  const onSay = useRef(opts.onSay);
  onSay.current = opts.onSay;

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
    speaker.current!.say(feed.current.feed.take(text, done));
  }, [key, text, done]);

  useEffect(() => () => speaker.current?.cancel(), []);

  return {
    speaking,
    /** Speaking, or about to (state can lag a render behind). */
    busy: () => speaker.current!.busy,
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
