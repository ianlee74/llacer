// Turning speech into text on this PC, with Whisper: whisper.cpp's own server program
// (github.com/ggml-org/whisper.cpp, MIT), run by llacer and reached only over 127.0.0.1. The
// program and the model aren't part of llacer. They're downloaded when the user asks (Settings →
// Voice), from the project's official places, pinned by version and SHA-256, into the app folder's
// `voice` (never the vault).
//
// Audio only passes through memory: nothing here writes it, or what was said, to disk or to a log.
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { inflateRawSync } from "node:zlib";
import { appDataDir, readAppConfig, writeAppConfig } from "../core/app-config.ts";
import type { VoiceSettings } from "../shared/api.ts";

/** A file to download: exactly these bytes, or it isn't used. */
export interface Download { url: string; size: number; sha256: string }
interface Model extends Download { id: string; name: string; note: string; english: boolean }

export interface Catalog {
  /** The program, a zip, and what's taken out of it. */
  engine: Download & { version: string; page: string; exe: string };
  /** Silero's voice detector: it keeps Whisper from hearing words in silence and noise. */
  vad: Download;
  models: Model[];
}

const HF = "https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1";
/**
 * b5907 is the build that whisper.cpp's v1.9.6 release names as its own (since v1.9.4 the version
 * tags carry no files). The models' places are the ones the project's download scripts use. To move
 * to a newer build: change these, and measure again (docs/decisions/design-d4-voice.md).
 */
export const CATALOG: Catalog = {
  engine: {
    version: "1.9.6 (build b5907)",
    page: "https://github.com/ggml-org/whisper.cpp/releases/tag/b5907",
    exe: "whisper-server.exe",
    url: "https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip",
    size: 9_168_428, sha256: "ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b",
  },
  vad: {
    url: "https://huggingface.co/ggml-org/whisper-vad/resolve/9ffd54a1e1ee413ddf265af9913beaf518d1639b/ggml-silero-v6.2.0.bin",
    size: 885_098, sha256: "2aa269b785eeb53a82983a20501ddf7c1d9c48e33ab63a41391ac6c9f7fb6987",
  },
  models: [
    { id: "base.en", name: "English", note: "Quick, and good enough for everyday talk", english: true,
      url: `${HF}/ggml-base.en-q5_1.bin`, size: 59_721_011, sha256: "4baf70dd0d7c4247ba2b81fafd9c01005ac77c2f9ef064e00dcf195d0e2fdd2f" },
    { id: "small.en", name: "English, larger", note: "Better in noise and with accents; about 3 times slower", english: true,
      url: `${HF}/ggml-small.en-q5_1.bin`, size: 190_098_681, sha256: "bfdff4894dcb76bbf647d56263ea2a96645423f1669176f4844a1bf8e478ad30" },
    { id: "small", name: "Any language", note: "Follows this browser's language; about 3 times slower", english: false,
      url: `${HF}/ggml-small-q5_1.bin`, size: 190_085_487, sha256: "ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb" },
  ],
};
export const DEFAULT_MODEL = "base.en";

/** What the page sends: 16 kHz, 16-bit, mono, no header. */
const RATE = 16_000;
/** The most audio in one request (the page cuts what's longer; Whisper hears 30 s at a time). */
export const MAX_AUDIO_BYTES = 32 * RATE * 2;
/** Whisper's memory is given back after this long without speech. */
const IDLE_MS = 10 * 60_000;
const START_MS = 30_000;

/** Why it can't transcribe, in words for the user. */
export class VoiceError extends Error {}

/** Runs Whisper with one model. Tests pass a fake. */
export interface Transcriber {
  /** Ready to transcribe (it's started if it wasn't). */
  start(): Promise<void>;
  transcribe(pcm: Buffer, lang: string, signal?: AbortSignal): Promise<string>;
  stop(): Promise<void>;
}

export interface VoiceOptions {
  /** Default: the app folder's `voice`. */
  dir?: string;
  catalog?: Catalog;
  /** Whether whisper.cpp's Windows build runs here. */
  supported?: boolean;
  /** Reads a download's bytes. */
  fetch?: (url: string, signal: AbortSignal) => AsyncIterable<Uint8Array>;
  transcriber?: (files: { exe: string; model: string; vad: string; english: boolean }) => Transcriber;
  log?: (msg: string) => void;
}

export class Voice {
  private opts: VoiceOptions;
  private catalog: Catalog;
  private supported: boolean;
  private busy: { model: string; received: number; total: number; stop: AbortController; checking: boolean } | null = null;
  private error: string | undefined;
  private running: { id: string; t: Transcriber } | null = null;
  private idle: NodeJS.Timeout | undefined;

  constructor(opts: VoiceOptions = {}) {
    this.opts = opts;
    this.catalog = opts.catalog ?? CATALOG;
    this.supported = opts.supported ?? (process.platform === "win32" && process.arch === "x64");
  }

  private get dir(): string { return this.opts.dir ?? path.join(appDataDir(), "voice"); }
  /** Per build, so a newer one never mixes with an older one's files. */
  private get engineDir(): string { return path.join(this.dir, `engine-${this.catalog.engine.sha256.slice(0, 12)}`); }
  private get exe(): string { return path.join(this.engineDir, this.catalog.engine.exe); }
  private get vad(): string { return this.fileOf(this.catalog.vad); }
  private fileOf(d: Download): string { return path.join(this.dir, d.url.split("/").pop()!); }
  /** The checksum was checked before the file got its name; the size catches one cut short since. */
  private has(d: Download): boolean {
    try { return statSync(this.fileOf(d)).size === d.size; } catch { return false; }
  }

  /** The model in use: the one chosen, else any that's here. */
  private get model(): Model | undefined {
    const here = this.catalog.models.filter((m) => this.has(m));
    return here.find((m) => m.id === readAppConfig().voice_model) ?? here[0];
  }

  get ready(): boolean {
    return this.supported && !!this.model && this.has(this.catalog.vad) && existsSync(this.exe);
  }

  settings(): Omit<VoiceSettings, "editable"> {
    const { engine, vad, models } = this.catalog;
    return {
      supported: this.supported,
      ready: this.ready,
      model: this.ready ? this.model!.id : null,
      models: models.map((m) => ({ id: m.id, name: m.name, note: m.note, bytes: m.size, english: m.english, installed: this.has(m), recommended: m.id === DEFAULT_MODEL, source: m.url.split("/").slice(0, 5).join("/") })),
      engine: { version: engine.version, bytes: engine.size + vad.size, source: engine.page, installed: existsSync(this.exe) && this.has(vad) },
      ...(this.busy ? { downloading: { model: this.busy.model, progress: Math.min(1, this.busy.received / this.busy.total), checking: !!this.busy.checking } } : {}),
      ...(this.error ? { error: this.error } : {}),
    };
  }

  private find(id: unknown): Model {
    const m = this.catalog.models.find((x) => x.id === id);
    if (!m) throw new VoiceError("There's no such model.");
    return m;
  }

  /** Downloads a model (and, the first time, the program), then uses it. settings() follows it. */
  download(id: unknown): void {
    if (!this.supported) throw new VoiceError("Transcribing on the PC works only on Windows (x64) so far.");
    const m = this.find(id);
    if (this.busy) throw new VoiceError("Something is already downloading.");
    const { engine, vad } = this.catalog;
    const todo: Download[] = [...(existsSync(this.exe) ? [] : [engine]), ...[vad, m].filter((d) => !this.has(d))];
    const busy: NonNullable<Voice["busy"]> = this.busy = { model: m.id, received: 0, total: todo.reduce((n, d) => n + d.size, 0) || 1, stop: new AbortController(), checking: false };
    this.error = undefined;
    void (async () => {
      try {
        await mkdir(this.dir, { recursive: true });
        for (const d of todo) {
          const part = await this.fetch(d, busy);
          if (d === engine) await this.unpack(part);
          else await rename(part, this.fileOf(d));
        }
        // Started once now, so a PC it can't run on is found out here and not in the middle of a sentence.
        busy.checking = true;
        await this.stopRunning();
        await writeAppConfig({ voice_model: m.id });
        await this.run().start();
        this.keepWarm();
      } catch (err: any) {
        if (busy.stop.signal.aborted) return;
        this.error = err instanceof VoiceError ? err.message : `Couldn't download it: ${err.message}`;
        this.opts.log?.(`Voice: ${this.error}`);
      } finally {
        this.busy = null;
      }
    })();
  }

  cancel(): void {
    this.busy?.stop.abort();
  }

  private async fetch(want: Download, busy: { received: number; stop: AbortController }): Promise<string> {
    const part = `${this.fileOf(want)}.part`;
    const hash = createHash("sha256");
    let size = 0, ok = false;
    const out = await open(part, "w");
    try {
      for await (const chunk of (this.opts.fetch ?? bytes)(want.url, busy.stop.signal)) {
        busy.stop.signal.throwIfAborted();
        size += chunk.length;
        busy.received += chunk.length;
        if (size > want.size) break;
        hash.update(chunk);
        await out.writeFile(chunk);
      }
      ok = size === want.size && hash.digest("hex") === want.sha256;
    } finally {
      await out.close();
      if (!ok) await rm(part, { force: true });
    }
    if (!ok) throw new VoiceError(`What came from ${new URL(want.url).host} isn't the file llacer expects (its checksum differs), so it wasn't kept. Try again.`);
    return part;
  }

  /** Takes only what's needed out of the (already checked) zip, then puts the folder in place whole. */
  private async unpack(zip: string): Promise<void> {
    const wanted = new RegExp(`^(${this.catalog.engine.exe.replace(".", "\\.")}|whisper\\.dll|ggml[\\w-]*\\.dll)$`);
    const temp = `${this.engineDir}.part`;
    await rm(temp, { recursive: true, force: true });
    await mkdir(temp, { recursive: true });
    for (const f of unzip(await readFile(zip), (name) => wanted.test(name))) await writeFile(path.join(temp, f.name), f.data);
    await rm(zip, { force: true });
    if (!existsSync(path.join(temp, this.catalog.engine.exe))) throw new VoiceError("Whisper's program wasn't in the download.");
    await rm(this.engineDir, { recursive: true, force: true });
    await rename(temp, this.engineDir);
  }

  /** Uses a model that's already here. */
  async use(id: unknown): Promise<void> {
    const m = this.find(id);
    if (!this.has(m)) throw new VoiceError("Download that model first.");
    await writeAppConfig({ voice_model: m.id });
    this.error = undefined;
    if (this.running?.id !== m.id) await this.stopRunning();
  }

  /** Deletes a model; with the last one, the program too. */
  async remove(id: unknown): Promise<void> {
    const m = this.find(id);
    if (this.busy) throw new VoiceError("Wait for the download to finish, or cancel it.");
    await this.stopRunning(); // Windows won't delete a file that's in use
    await rm(this.fileOf(m), { force: true });
    if (readAppConfig().voice_model === m.id) await writeAppConfig({ voice_model: undefined });
    if (!this.catalog.models.some((x) => this.has(x))) await rm(this.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    this.error = undefined;
  }

  private run(): Transcriber {
    const m = this.model;
    if (!this.supported || !m || !this.has(this.catalog.vad) || !existsSync(this.exe)) throw new VoiceError("Voice isn't set up on the PC yet: Settings → Voice.");
    if (this.running && this.running.id !== m.id) void this.stopRunning();
    this.running ??= { id: m.id, t: (this.opts.transcriber ?? ((f) => new WhisperServer(f)))({ exe: this.exe, model: this.fileOf(m), vad: this.vad, english: m.english }) };
    return this.running.t;
  }

  private keepWarm(): void {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => void this.stopRunning(), IDLE_MS);
    this.idle.unref();
  }

  /** Gets Whisper going before the first words are in. */
  async warm(): Promise<void> {
    this.keepWarm();
    await this.run().start();
  }

  /** What was said in `pcm` ("" when nothing was). */
  async transcribe(pcm: Buffer, lang = "en", signal?: AbortSignal): Promise<string> {
    if (pcm.length % 2) throw new VoiceError("Expected 16-bit audio.");
    this.keepWarm();
    const t = this.run();
    return pcm.length < RATE / 5 ? "" : tidy(await t.transcribe(pcm, lang, signal)); // under 0.1 s: nothing to hear
  }

  private async stopRunning(): Promise<void> {
    clearTimeout(this.idle);
    const was = this.running;
    this.running = null;
    await was?.t.stop();
  }

  async stop(): Promise<void> {
    this.cancel();
    await this.stopRunning();
  }
}

async function* bytes(url: string, signal: AbortSignal): AsyncIterable<Uint8Array> {
  let res: Response;
  try {
    res = await fetch(url, { headers: { "User-Agent": "llacer" }, signal });
  } catch (err: any) {
    if (signal.aborted) throw err;
    throw new Error(`can't reach ${new URL(url).host}.`);
  }
  if (!res.ok || !res.body) throw new Error(`${new URL(url).host} answered ${res.status}.`);
  yield* res.body as unknown as AsyncIterable<Uint8Array>;
}

/**
 * Whisper's answer as one line. It comes a segment to a line; on short audio a segment is sometimes
 * given twice, and sounds are described ("[BLANK_AUDIO]", "(wind blowing)", "♪").
 */
export function tidy(text: string): string {
  const lines = text.split("\n").map((l) => l.replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*|[♪♫]/g, " ").replace(/\s+/g, " ").trim()).filter((l) => /[\p{L}\p{N}]/u.test(l));
  return lines.filter((l, i) => l !== lines[i - 1]).join(" ");
}

/** The files `want`ed from a zip, by their last name (any folder is dropped, so nothing lands elsewhere). */
export function unzip(zip: Buffer, want: (name: string) => boolean): { name: string; data: Buffer }[] {
  let end = zip.length - 22;
  while (end >= 0 && zip.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error("not a zip file.");
  const out: { name: string; data: Buffer }[] = [];
  let at = zip.readUInt32LE(end + 16);
  for (let n = zip.readUInt16LE(end + 10); n > 0; n--) {
    if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error("a damaged zip file.");
    const method = zip.readUInt16LE(at + 10), size = zip.readUInt32LE(at + 20), nameLength = zip.readUInt16LE(at + 28);
    const name = zip.toString("utf8", at + 46, at + 46 + nameLength).split(/[\\/]/).pop()!;
    if (want(name)) {
      const local = zip.readUInt32LE(at + 42);
      const from = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const data = zip.subarray(from, from + size);
      if (method !== 0 && method !== 8) throw new Error("a zip file llacer can't read.");
      out.push({ name, data: method === 8 ? inflateRawSync(data) : data });
    }
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return out;
}

/** The audio with the header a .wav file has. */
export function wav(pcm: Buffer): Buffer {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(RATE, 24); h.writeUInt32LE(RATE * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

/** Windows' exit code for a program missing a DLL. */
const DLL_MISSING = 0xc0000135;
const NO_RUNTIME = "Whisper needs Microsoft's Visual C++ runtime, which this PC hasn't got. Install it from https://aka.ms/vs/17/release/vc_redist.x64.exe (Microsoft), then try again.";

/**
 * whisper.cpp's server program. It answers anyone who can reach its port, and would load any file as
 * a model when asked, so: 127.0.0.1 only, a free port, and every address under a random path that
 * only this process knows. Its output is thrown away. It gets none of llacer's environment.
 */
class WhisperServer implements Transcriber {
  private files: { exe: string; model: string; vad: string; english: boolean };
  private proc: ChildProcess | null = null;
  private url = "";
  private starting: Promise<void> | null = null;
  private kill = () => { this.proc?.kill(); };

  constructor(files: { exe: string; model: string; vad: string; english: boolean }) { this.files = files; }

  start(): Promise<void> {
    return this.starting ??= this.launch().catch((err) => { this.starting = null; throw err; });
  }

  private async launch(): Promise<void> {
    const port = await freePort();
    const secret = randomBytes(24).toString("hex");
    this.url = `http://127.0.0.1:${port}/${secret}`;
    const cwd = path.dirname(this.files.model);
    const none = path.join(cwd, "public"); // it serves a folder's files at /: an empty one
    await mkdir(none, { recursive: true });
    const env: NodeJS.ProcessEnv = {};
    for (const k of ["SystemRoot", "PATH", "TEMP", "TMP"]) if (process.env[k]) env[k] = process.env[k];
    const proc = this.proc = spawn(this.files.exe, [
      "--host", "127.0.0.1", "--port", String(port), "--request-path", `/${secret}`, "--public", none,
      "-m", this.files.model, "-vm", this.files.vad, "-t", String(Math.min(4, os.availableParallelism())), "-sns", "-nlp",
    ], { cwd, env, stdio: "ignore", windowsHide: true });
    process.once("exit", this.kill);
    let gone: Error | null = null;
    const ended = (err: Error) => {
      gone ??= err;
      process.removeListener("exit", this.kill);
      if (this.proc === proc) { this.proc = null; this.starting = null; } // the next request starts it again
    };
    proc.once("error", (err) => ended(new VoiceError(`Whisper couldn't start: ${err.message}`)));
    proc.once("exit", (code) => ended(new VoiceError((code ?? 0) >>> 0 === DLL_MISSING ? NO_RUNTIME : `Whisper stopped (${code === null ? "ended" : `0x${(code >>> 0).toString(16)}`}).`)));
    for (const until = Date.now() + START_MS; ; ) {
      if (gone) throw gone;
      const up = await fetch(`${this.url}/health`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);
      if (up && !gone) return;
      if (Date.now() > until) { proc.kill(); throw new VoiceError("Whisper took too long to start."); }
      await new Promise((r) => setTimeout(r, 40));
    }
  }

  async transcribe(pcm: Buffer, lang: string, signal?: AbortSignal): Promise<string> {
    await this.start();
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(wav(pcm))]), "speech.wav");
    const seconds = pcm.length / 2 / RATE;
    for (const [k, v] of Object.entries({
      response_format: "json", temperature: "0", language: this.files.english ? "en" : lang,
      // Only as much of its 30 s window as there is audio (50 steps a second), plus some room: several times quicker.
      audio_ctx: String(Math.min(1500, Math.ceil(seconds * 50) + 128)),
      vad: "true", vad_min_silence_duration_ms: "500", vad_speech_pad_ms: "200",
    })) form.append(k, v);
    let res: Response;
    try {
      res = await fetch(`${this.url}/inference`, { method: "POST", body: form, signal: AbortSignal.any([AbortSignal.timeout(60_000), ...(signal ? [signal] : [])]) });
    } catch (err: any) {
      if (signal?.aborted) throw err;
      throw new VoiceError("Whisper didn't answer. Try again.");
    }
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok || typeof data.text !== "string") throw new VoiceError("Whisper couldn't read that audio.");
    return data.text;
  }

  async stop(): Promise<void> {
    const proc = this.proc;
    this.proc = null;
    this.starting = null;
    if (!proc || proc.exitCode !== null) return;
    const gone = new Promise<void>((resolve) => proc.once("exit", () => resolve()));
    proc.kill();
    await Promise.race([gone, new Promise((r) => setTimeout(r, 3000))]);
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer().once("error", reject).listen(0, "127.0.0.1", () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });
}
