// The microphone as frames of sound, for transcribing on the PC (pcListener.ts). Voice mode starts
// and stops listening several times a minute, so the microphone stays on for a moment in between,
// and what it hears then goes to whoever listens next: a word said just as llacer finishes isn't lost.
import { FRAME, FRAME_MS, RATE, type Mic } from "./pcListener.ts";

/** How long it stays on with nobody listening; what it hears then is kept. */
const LINGER_MS = 2500;
const KEEP = Math.ceil(LINGER_MS / FRAME_MS);

/** A microphone error by the names speech.ts has words for (recognitionError). */
const codeOf = (err: unknown) => {
  const name = (err as Error)?.name;
  return name === "NotAllowedError" || name === "SecurityError" ? "not-allowed" : name === "NotFoundError" || name === "NotReadableError" || name === "OverconstrainedError" ? "audio-capture" : (err as Error)?.message || "microphone";
};

export class Microphone implements Mic {
  private stream: MediaStream | null = null;
  private audio: AudioContext | null = null;
  private opening: Promise<void> | null = null;
  private on: ((frame: Float32Array) => void) | null = null;
  private onLost: ((code: string) => void) | null = null;
  private unheard: Float32Array[] = [];
  private linger: ReturnType<typeof setTimeout> | undefined;

  listen(on: (frame: Float32Array) => void, onLost: (code: string) => void): (back?: number) => void {
    clearTimeout(this.linger);
    this.on = on;
    this.onLost = onLost;
    const missed = this.unheard;
    this.unheard = [];
    for (const f of missed) if (this.on === on) on(f);
    this.open().catch((err) => {
      if (this.on !== on) return;
      this.release();
      onLost(codeOf(err));
    });
    const recent: Float32Array[] = [];
    if (this.on === on) this.on = (f) => { recent.push(f); if (recent.length > KEEP) recent.shift(); on(f); };
    const mine = this.on;
    return (back = 0) => {
      if (this.on !== mine) return;
      this.on = this.onLost = null;
      this.unheard = back > 0 ? recent.slice(-back) : [];
      this.linger = setTimeout(() => this.release(), LINGER_MS);
    };
  }

  private open(): Promise<void> {
    return this.opening ??= (async () => {
      // "all" (newer Chromium) also takes out what other programs and the system's voice play; elsewhere it counts as true.
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: { ideal: "all" } as unknown as boolean, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
      if (!this.opening) { stop(stream); return; } // released meanwhile
      this.stream = stream;
      const audio = this.audio = new AudioContext({ sampleRate: RATE });
      await audio.audioWorklet.addModule(new URL("./mic-worklet.js", import.meta.url));
      if (this.audio !== audio) return;
      const tap = new AudioWorkletNode(audio, "llacer-mic", { numberOfOutputs: 0, channelCount: 1, channelCountMode: "explicit" });
      tap.port.onmessage = (e: MessageEvent<Float32Array>) => this.frame(e.data);
      audio.createMediaStreamSource(stream).connect(tap);
      stream.getAudioTracks()[0].onended = () => { const lost = this.onLost; this.release(); lost?.("audio-capture"); }; // unplugged
      if (audio.state === "suspended") await audio.resume();
    })();
  }

  private frame(f: Float32Array): void {
    if (f.length !== FRAME) return;
    if (this.on) return this.on(f);
    this.unheard.push(f);
    if (this.unheard.length > KEEP) this.unheard.shift();
  }

  /** Off, now. */
  release(): void {
    clearTimeout(this.linger);
    this.on = this.onLost = null;
    this.unheard = [];
    this.opening = null;
    if (this.stream) stop(this.stream);
    this.stream = null;
    void this.audio?.close().catch(() => {});
    this.audio = null;
  }
}

function stop(stream: MediaStream): void {
  for (const t of stream.getTracks()) { t.onended = null; t.stop(); }
}
