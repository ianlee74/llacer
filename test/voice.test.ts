// Speech to text on the PC (src/server/voice.ts): downloading what's pinned and nothing else, choosing
// and deleting models, and the /api/voice routes. Whisper itself and the downloads are stand-ins.
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdtemp, readdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import { readAppConfig } from "../src/core/app-config.ts";
import { LlacerServer } from "../src/server/server.ts";
import { CATALOG, DEFAULT_MODEL, MAX_AUDIO_BYTES, tidy, unzip, Voice, wav, type Catalog, type Transcriber } from "../src/server/voice.ts";
import { tempVault } from "./helpers.ts";

beforeEach(async () => { process.env.LLACER_DATA = await mkdtemp(path.join(os.tmpdir(), "llacer-data-")); });

/** A small zip, made the way zip programs do. */
function zip(files: Record<string, string>): Buffer {
  const parts: Buffer[] = [], central: Buffer[] = [];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text), data = deflateRawSync(raw), n = Buffer.from(name);
    const local = Buffer.alloc(30), dir = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(crc32(raw), 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(n.length, 26);
    dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(8, 10); dir.writeUInt32LE(data.length, 20); dir.writeUInt32LE(raw.length, 24); dir.writeUInt16LE(n.length, 28); dir.writeUInt32LE(at, 42);
    parts.push(local, n, data); central.push(dir, n);
    at += 30 + n.length + data.length;
  }
  const end = Buffer.alloc(22), dirs = Buffer.concat(central);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(dirs.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, dirs, end]);
}

const FILES: Record<string, Buffer> = {
  "https://code.example/whisper.zip": zip({ "Release/whisper-server.exe": "the program", "Release/whisper.dll": "a library", "Release/ggml-cpu-x64.dll": "another", "Release/SDL2.dll": "not needed", "../../evil.exe": "no" }),
  "https://models.example/vad.bin": Buffer.from("voice detector"),
  "https://models.example/one.bin": Buffer.from("model one"),
  "https://models.example/two.bin": Buffer.from("the second model"),
};
const file = (url: string) => ({ url, size: FILES[url].length, sha256: createHash("sha256").update(FILES[url]).digest("hex") });
const catalog: Catalog = {
  engine: { ...file("https://code.example/whisper.zip"), version: "1", page: "https://code.example", exe: "whisper-server.exe" },
  vad: file("https://models.example/vad.bin"),
  models: [
    { ...file("https://models.example/one.bin"), id: "one", name: "One", note: "", english: true },
    { ...file("https://models.example/two.bin"), id: "two", name: "Two", note: "", english: false },
  ],
};

function setup(over: { files?: Record<string, Buffer>; supported?: boolean; start?: () => Promise<void> } = {}) {
  const s = { fetched: [] as string[], heard: [] as { bytes: number; lang: string }[], started: 0, stopped: 0, model: "", said: " Had lunch with Priya.\n", hold: undefined as Promise<void> | undefined, aborted: 0 };
  const voice = new Voice({
    catalog, supported: over.supported ?? true, log: () => {},
    async *fetch(url, signal) {
      s.fetched.push(url);
      await s.hold;
      signal.throwIfAborted();
      const data = (over.files ?? FILES)[url];
      yield data.subarray(0, 5);
      yield data.subarray(5);
    },
    transcriber: ({ model }): Transcriber => ({
      start: async () => { s.started++; s.model = path.basename(model); await over.start?.(); },
      transcribe: async (pcm, lang, signal) => { signal?.addEventListener("abort", () => { s.aborted++; }); s.heard.push({ bytes: pcm.length, lang }); await s.hold; return s.said; },
      stop: async () => { s.stopped++; },
    }),
  });
  const done = async () => { while (voice.settings().downloading) await new Promise((r) => setTimeout(r, 2)); };
  return { voice, s, done, dir: path.join(process.env.LLACER_DATA!, "voice") };
}

test("the real downloads are pinned: official places, exact versions, checksums", () => {
  const all = [CATALOG.engine, CATALOG.vad, ...CATALOG.models];
  for (const d of all) {
    assert.match(d.url, /^https:\/\/(github\.com\/ggml-org\/whisper\.cpp\/releases\/download\/b\d+\/|huggingface\.co\/(ggerganov\/whisper\.cpp|ggml-org\/whisper-vad)\/resolve\/[0-9a-f]{40}\/)/);
    assert.match(d.sha256, /^[0-9a-f]{64}$/);
    assert.ok(d.size > 100_000);
  }
  assert.ok(CATALOG.models.some((m) => m.id === DEFAULT_MODEL));
});

test("a download brings the program once, only the parts it needs, then the model; it's tried out and used", async () => {
  const { voice, s, done, dir } = setup();
  assert.deepEqual([voice.ready, voice.settings().model, s.fetched.length], [false, null, 0], "nothing is fetched by itself");
  voice.download("one");
  assert.equal(voice.settings().downloading?.model, "one");
  assert.throws(() => voice.download("two"), /already/);
  await done();
  assert.equal(voice.settings().error, undefined);
  assert.equal(voice.ready, true);
  assert.equal(voice.settings().model, "one");
  assert.equal(s.started, 1, "tried out");
  const engine = readdirSync(dir).find((f) => f.startsWith("engine-"))!;
  assert.deepEqual(readdirSync(path.join(dir, engine)).sort(), ["ggml-cpu-x64.dll", "whisper-server.exe", "whisper.dll"]);
  assert.equal(readFileSync(path.join(dir, engine, "whisper-server.exe"), "utf8"), "the program");
  assert.ok(!existsSync(path.join(dir, "evil.exe")) && !readdirSync(dir).some((f) => f.endsWith(".part") || f.endsWith(".zip")));

  voice.download("two");
  await done();
  assert.deepEqual(s.fetched.slice(3), ["https://models.example/two.bin"], "the rest was here already");
  assert.equal(s.model, "two.bin");
  assert.equal(readAppConfig().voice_model, "two");
  await voice.use("one");
  assert.equal(voice.settings().model, "one");
  assert.equal(await voice.transcribe(Buffer.alloc(32_000)), "Had lunch with Priya.");
  assert.equal(s.model, "two.bin", "one starts with the next speech, not two's process");

  await voice.remove("one");
  assert.equal(voice.settings().model, "two", "the other one takes over");
  await voice.remove("two");
  assert.equal(voice.ready, false);
  assert.ok(!existsSync(dir), "the program goes with the last model");
  assert.equal(readAppConfig().voice_model, undefined);
});

test("a file that isn't the pinned one is never kept, and a cancelled one leaves nothing", async () => {
  const bad = setup({ files: { ...FILES, "https://models.example/one.bin": Buffer.from("model 0ne") } });
  bad.voice.download("one");
  await bad.done();
  assert.match(bad.voice.settings().error!, /checksum/);
  assert.equal(bad.voice.ready, false);
  assert.equal(bad.s.started, 0);
  assert.ok(!(await readdir(bad.dir)).some((f) => f.startsWith("one.bin")));

  const zipped = setup({ files: { ...FILES, "https://code.example/whisper.zip": Buffer.from("not the program at all") } });
  await zipped.voice.remove("one"); // clears the folder
  zipped.voice.download("one");
  await zipped.done();
  assert.match(zipped.voice.settings().error!, /checksum/);
  assert.ok(!existsSync(zipped.dir) || !(await readdir(zipped.dir)).some((f) => f.startsWith("engine-")), "never unpacked");

  let go!: () => void;
  const stopped = setup();
  stopped.s.hold = new Promise((r) => { go = r; });
  stopped.voice.download("one");
  stopped.voice.cancel();
  go();
  await stopped.done();
  assert.deepEqual([stopped.voice.settings().error, stopped.voice.ready], [undefined, false]);
});

test("a PC that can't start it says so; one that isn't supported never downloads", async () => {
  const { voice, done } = setup({ start: async () => { throw new Error("no runtime"); } });
  voice.download("one");
  await done();
  assert.match(voice.settings().error!, /no runtime/);
  const no = setup({ supported: false });
  assert.throws(() => no.voice.download("one"), /Windows/);
  assert.equal(no.voice.settings().supported, false);
});

test("tidy: one line, no doubled segments, no sounds described", () => {
  assert.equal(tidy(" Remind me to order varnish.\n Remind me to order varnish.\n"), "Remind me to order varnish.");
  assert.equal(tidy(" I had coffee.\n She starts in January.\n"), "I had coffee. She starts in January.");
  for (const s of [" .\n .\n", " [BLANK_AUDIO]\n", " (wind blowing)\n", " ♪ ♪\n", ""]) assert.equal(tidy(s), "");
});

test("wav and unzip", () => {
  const w = wav(Buffer.from([1, 2, 3, 4]));
  assert.deepEqual([w.length, w.toString("latin1", 0, 4), w.readUInt32LE(24), w.readUInt32LE(40)], [48, "RIFF", 16_000, 4]);
  assert.deepEqual(unzip(zip({ "a/b.txt": "hello", "c.txt": "no" }), (n) => n === "b.txt").map((f) => [f.name, f.data.toString()]), [["b.txt", "hello"]]);
  assert.throws(() => unzip(Buffer.alloc(50), () => true), /not a zip/);
});

async function serve(voice: Voice) {
  const v = await tempVault();
  const logged: string[] = [];
  const server = new LlacerServer(v, { webRoot: path.join(process.env.LLACER_DATA!, "no-web"), voice, log: (m) => { logged.push(m); } });
  await server.start();
  const post = (p: string, body?: BodyInit, headers: Record<string, string> = { "x-llacer": "1", Cookie: `llacer=${server.browserToken}` }, signal?: AbortSignal) => fetch(server.origin + p, { method: "POST", headers, body, signal });
  return { v, server, post, logged, close: async () => { await server.stop(); v.close(); } };
}

test("/api/voice: speech in, words out, signed in only, and nothing of it is written down", async () => {
  const { voice, s, done } = setup();
  const { v, server, post, logged, close } = await serve(voice);
  const everything = () => readdirSync(v.root, { recursive: true }).concat(readdirSync(process.env.LLACER_DATA!, { recursive: true })).map(String).sort();
  try {
    assert.equal((await post("/api/voice/transcribe", new Uint8Array(3200), { "x-llacer": "1" })).status, 401);
    assert.equal((await post("/api/voice/transcribe", new Uint8Array(3200), { Cookie: `llacer=${server.browserToken}` })).status, 403, "the CSRF header");
    const early = await post("/api/voice/transcribe", new Uint8Array(32_000));
    assert.equal(early.status, 409);
    assert.match((await early.json() as any).error, /set up/);

    assert.equal((await post("/api/voice/download", JSON.stringify({ model: "nope" }))).status, 409);
    assert.equal((await post("/api/voice/download", JSON.stringify({ model: "two" }))).status, 200);
    await done();
    const got = await (await fetch(`${server.origin}/api/voice`, { headers: { Cookie: `llacer=${server.browserToken}` } })).json() as any;
    assert.deepEqual([got.ready, got.model, got.editable], [true, "two", true]);

    const before = everything();
    const res = await post("/api/voice/transcribe?lang=de", new Uint8Array(32_000));
    assert.deepEqual([res.status, await res.json()], [200, { text: "Had lunch with Priya." }]);
    assert.deepEqual(s.heard.at(-1), { bytes: 32_000, lang: "de" });
    assert.deepEqual(everything(), before, "no file was made");
    assert.ok(!logged.some((l) => /Priya/.test(l)));

    assert.equal((await post("/api/voice/transcribe?lang=../x", new Uint8Array(3200))).status, 400);
    assert.equal((await post("/api/voice/transcribe", new Uint8Array(3201))).status, 409, "not 16-bit");
    const big = await post("/api/voice/transcribe", new Uint8Array(MAX_AUDIO_BYTES + 2));
    assert.equal(big.status, 413);
    assert.doesNotMatch((await big.json() as any).error, /photo/);

    // The page gives up on a request: Whisper stops working on it.
    let go!: () => void;
    s.hold = new Promise((r) => { go = r; });
    const heard = s.heard.length, giveUp = new AbortController();
    const dropped = post("/api/voice/transcribe", new Uint8Array(32_000), undefined, giveUp.signal).catch(() => "dropped");
    while (s.heard.length === heard) await new Promise((r) => setTimeout(r, 5));
    giveUp.abort();
    assert.equal(await dropped, "dropped");
    for (let i = 0; i < 100 && !s.aborted; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(s.aborted, 1);
    go();
  } finally {
    await close();
  }
  assert.ok(s.stopped >= 1, "Whisper stops with the server");
});
