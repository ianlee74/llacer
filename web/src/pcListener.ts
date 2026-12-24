// Listening with Whisper on the PC (src/server/voice.ts) in place of the browser's speech service:
// the same turns and handlers as speech.ts's Listener. The page hears when someone talks and when
// they pause; the PC turns the sound into words.
//
// Whisper takes a stretch of sound, not a stream, so while someone talks the stretch so far is sent
// again and again (one request at a time), which gives the words as they come. At a short pause it's
// sent once more. A turn ends after a longer pause, and by then that answer is usually in: ending a
// turn costs little beyond the pause itself. Long talk is settled piece by piece.
//
// All times are counted in sound received, so nothing here has a timer. Tests feed it frames.
import type { ListenHandlers } from "./speech.ts";

export const RATE = 16_000;
/** Samples in a frame, and how long that is. */
export const FRAME = 512;
export const FRAME_MS = FRAME / (RATE / 1000);

/** Between the words shown while someone talks. */
const INTERIM_MS = 600;
/** A pause this long gets the stretch transcribed as if it were over. */
export const PAUSE_MS = 350;
/** The turn is over after this long a pause, when the caller doesn't say. */
const END_MS = 700;
/** With nothing said at all, the turn ends empty, as a browser's does. */
export const NOTHING_MS = 8000;
/** A stretch is settled at a pause once it's this long, and cut without one at MOST_MS (Whisper hears 30 s at a time). */
const SETTLE_MS = 12_000;
const MOST_MS = 25_000;
/** On llacer's turn, stretches are kept short: they may be llacer's own voice, which mustn't pile up. */
export const WATCH_MS = 6000;
/** Sound kept from before the first loud frame, so a soft start isn't cut off. */
const LEAD = 10;
/** Of a dropped turn, how much the next one hears again when someone was talking. */
const BACK = 20;

export interface Mic {
  /**
   * Hears from now on (the microphone opens if it wasn't). `onLost` gets a recognition error's code.
   * The result stops hearing; `back`: how many of the last frames the next listener hears again.
   */
  listen(on: (frame: Float32Array) => void, onLost: (code: string) => void): (back?: number) => void;
  /** The microphone goes off now. */
  release(): void;
}

export interface PcSpeech {
  mic: Mic;
  /** Starts Whisper ahead of the first words. */
  warm(): void;
  transcribe(pcm: Int16Array<ArrayBuffer>, signal: AbortSignal): Promise<string>;
  /** A microphone error's code in words. */
  errorText(code: string): string;
}

/** Tells sound worth a look from the room's own hum: louder than what the quiet moments have been lately. */
export class Loudness {
  private floor = 0.002;

  loud(frame: Float32Array): boolean {
    const v = level(frame);
    this.floor = v < this.floor ? Math.max(0.0005, this.floor + (v - this.floor) * 0.3) : Math.min(0.05, this.floor * 1.004);
    return v > Math.max(0.005, this.floor * 3);
  }

  /** This was only noise: that's how loud the room is. */
  noise(frames: Float32Array[]): void {
    const levels = frames.map(level).sort((a, b) => a - b);
    this.floor = Math.min(0.05, Math.max(this.floor, (levels[levels.length >> 1] ?? 0) * 0.7));
  }
}

function level(frame: Float32Array): number {
  let sum = 0;
  for (const s of frame) sum += s * s;
  return Math.sqrt(sum / frame.length);
}

export function toPcm(frames: Float32Array[]): Int16Array<ArrayBuffer> {
  const out = new Int16Array(frames.reduce((n, f) => n + f.length, 0));
  let at = 0;
  for (const f of frames) for (const s of f) out[at++] = Math.max(-1, Math.min(1, s)) * 0x7fff;
  return out;
}

const hasWords = (s: string) => /[\p{L}\p{N}]/u.test(s);

/** One turn's listening. */
class Turn {
  over = false;
  /** The turn is ending: nothing more is heard, only the last words are waited for. */
  private ending = false;
  private stopMic: (back?: number) => void = () => {};
  private now = 0;
  private lastLoud = 0;
  private lead: { frame: Float32Array; loud: boolean }[] = [];
  /** The stretch being talked. */
  private stretch: Float32Array[] = [];
  /** Settled stretches before it, in order; null while its words aren't in yet. */
  private settled: { text: string | null; done: Promise<void> }[] = [];
  /** The latest words for the stretch, and the last loud moment they cover. */
  private words = "";
  private covers = -1;
  private asked: { covers: number; abort: AbortController; done: Promise<void> } | null = null;
  private lastAsk = 0;
  private aborts = new Set<AbortController>();

  private s: PcSpeech;
  private h: ListenHandlers;
  private opts: { hold?: boolean; endAfterMs?: number };
  private room: Loudness;
  private onOver: () => void;

  constructor(s: PcSpeech, h: ListenHandlers, opts: { hold?: boolean; endAfterMs?: number }, room: Loudness, onOver: () => void) {
    this.s = s;
    this.h = h;
    this.opts = opts;
    this.room = room;
    this.onOver = onOver;
  }

  begin(): void {
    this.s.warm();
    const stop = this.s.mic.listen((f) => this.frame(f), (code) => this.fail(this.s.errorText(code)));
    this.stopMic = stop;
    if (this.over || this.ending) stop();
  }

  private frame(f: Float32Array): void {
    if (this.over || this.ending) return;
    this.now += FRAME_MS;
    const loud = this.room.loud(f);
    const endAfter = this.opts.hold ? Infinity : this.opts.endAfterMs ?? END_MS;
    if (!this.stretch.length) {
      this.lead.push({ frame: f, loud });
      if (this.lead.length > LEAD) this.lead.shift();
      if (this.lead.slice(-5).filter((x) => x.loud).length >= 3) {
        this.stretch = this.lead.map((x) => x.frame);
        this.lead = [];
        this.lastLoud = this.lastAsk = this.now;
        this.h.onSpeechStart?.();
      } else if (this.settled.length ? this.now - this.lastLoud >= endAfter : this.now >= NOTHING_MS && !this.opts.hold) this.end();
      return;
    }
    this.stretch.push(f);
    if (loud) this.lastLoud = this.now;
    const pause = this.now - this.lastLoud, length = this.stretch.length * FRAME_MS;
    const watching = !this.opts.hold && !this.opts.endAfterMs;
    if (pause >= endAfter || (watching && length >= WATCH_MS)) return this.end();
    if (length >= MOST_MS) return this.cut();
    if (pause >= PAUSE_MS) {
      if (this.covers < this.lastLoud && (this.asked?.covers ?? -1) < this.lastLoud) this.ask();
      else if (length >= SETTLE_MS && this.covers >= this.lastLoud) this.settle(this.stretch.length, this.words);
    } else if (!this.asked && this.now - this.lastAsk >= INTERIM_MS && this.lastLoud > this.covers) this.ask();
  }

  private async hear(frames: Float32Array[], abort: AbortController): Promise<string | null> {
    this.aborts.add(abort);
    try {
      return (await this.s.transcribe(toPcm(frames), abort.signal)).trim();
    } catch (err) {
      if (!abort.signal.aborted) this.fail((err as Error).message);
      return null;
    } finally {
      this.aborts.delete(abort);
    }
  }

  /** The words of the stretch so far. An earlier question still open is dropped. */
  private ask(): Promise<void> {
    this.asked?.abort.abort();
    const abort = new AbortController(), stretch = this.stretch, covers = this.lastLoud, sent = stretch.length;
    this.lastAsk = this.now;
    const asked = this.asked = {
      covers, abort,
      done: this.hear(stretch.slice(), abort).then((text) => {
        if (this.asked === asked) this.asked = null;
        if (text === null || this.over || this.stretch !== stretch) return;
        this.words = text;
        this.covers = covers;
        if (hasWords(text)) { if (!this.ending) this.h.onInterim(this.all()); }
        else if (!this.ending && sent * FRAME_MS >= 1000) { // loud, but nobody talking
          this.room.noise(stretch);
          if (this.lastLoud === covers) this.fresh();
        }
      }),
    };
    return asked.done;
  }

  /** Everything heard this turn, settled or not. */
  private all(): string {
    return [...this.settled.map((x) => x.text ?? ""), this.words].filter(hasWords).join(" ");
  }

  private fresh(rest: Float32Array[] = []): void {
    this.asked?.abort.abort();
    this.asked = null;
    this.stretch = rest;
    this.words = "";
    this.covers = -1;
    this.lead = [];
  }

  /** The stretch's first `n` frames are done with, and what comes next is a new one. */
  private settle(n: number, words?: string): void {
    const part = this.stretch.slice(0, n), rest = this.stretch.slice(n);
    const piece: { text: string | null; done: Promise<void> } = { text: words ?? null, done: Promise.resolve() };
    if (words === undefined) piece.done = this.hear(part, new AbortController()).then((t) => { piece.text = t; });
    this.settled.push(piece);
    this.fresh(rest);
  }

  /** Talked on without a pause: cut at the quietest moment of the last few seconds. */
  private cut(): void {
    const from = this.stretch.length - Math.round(4000 / FRAME_MS);
    let at = from, least = Infinity;
    for (let i = from; i < this.stretch.length - 5; i++) {
      const v = level(this.stretch[i]);
      if (v < least) { least = v; at = i; }
    }
    this.settle(at);
  }

  /** Ends the turn with what was heard. */
  end(): void {
    if (this.over || this.ending) return;
    this.ending = true;
    this.stopMic();
    void (async () => {
      if (this.stretch.length && this.covers < this.lastLoud) {
        if (this.asked?.covers !== this.lastLoud) void this.ask();
        await this.asked?.done;
      }
      await Promise.all(this.settled.map((x) => x.done));
      if (this.over) return;
      const text = this.all();
      this.finish();
      if (text) this.h.onFinal(text);
      else this.h.onEmpty();
    })();
  }

  private finish(): void {
    this.over = true;
    this.onOver();
  }

  private fail(message: string): void {
    if (this.over) return;
    this.drop();
    this.h.onError(message);
  }

  /** Drops the turn: nothing more is called. With `keep`, someone talking just then is heard by the next turn. */
  drop(keep = true): void {
    if (this.over) return;
    this.finish();
    this.stopMic(keep && this.stretch.length && this.now - this.lastLoud < PAUSE_MS ? BACK : 0);
    for (const a of this.aborts) a.abort();
  }
}

export class PcListener {
  private turn: Turn | null = null;
  private room = new Loudness();
  private s: PcSpeech;

  constructor(s: PcSpeech) { this.s = s; }

  get active(): boolean { return this.turn !== null; }

  start(h: ListenHandlers, opts: { hold?: boolean; endAfterMs?: number } = {}): void {
    this.abort();
    const turn: Turn = new Turn(this.s, h, opts, this.room, () => { if (this.turn === turn) this.turn = null; });
    this.turn = turn;
    turn.begin();
  }

  stop(): void { this.turn?.end(); }
  abort(keep = true): void { this.turn?.drop(keep); }
  /** Not listening, and the microphone off at once. */
  release(): void {
    this.abort();
    this.s.mic.release();
  }
}
