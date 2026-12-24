// Listening with Whisper on the PC (web/src/pcListener.ts), fed made-up sound and answers: the words
// as they come, when a turn ends, what happens to noise, and that a dropped turn stays silent.
import { test } from "node:test";
import assert from "node:assert/strict";

const { PcListener, FRAME, FRAME_MS, NOTHING_MS, PAUSE_MS, WATCH_MS } = await import("../web/src/pcListener.ts");
type Frames = (frame: Float32Array) => void;

const TALK = 0.1, QUIET = 0.001;
const settle = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

function setup(answer: (seconds: number, n: number) => string | Promise<string> = () => "some words") {
  let on: Frames | null = null, lost: ((code: string) => void) | null = null;
  const s = { sent: [] as number[], aborted: 0, released: 0, warm: 0, back: [] as number[], on: () => on !== null, lose: (code: string) => lost?.(code) };
  const listener = new PcListener({
    mic: {
      listen(f: Frames, l: (code: string) => void) { on = f; lost = l; return (back = 0) => { if (on === f) on = null; s.back.push(back); }; },
      release() { on = null; s.released++; },
    },
    warm: () => { s.warm++; },
    async transcribe(pcm: Int16Array, signal: AbortSignal) {
      signal.addEventListener("abort", () => { s.aborted++; });
      s.sent.push(pcm.length / 16_000);
      return answer(pcm.length / 16_000, s.sent.length);
    },
    errorText: (code: string) => `mic: ${code}`,
  });
  /** Sound at one level, for this long. */
  const hear = async (level: number, ms: number) => {
    for (let t = 0; t < ms; t += FRAME_MS) { on?.(new Float32Array(FRAME).fill(level)); await settle(); }
  };
  const got = { interim: [] as string[], final: [] as string[], empty: 0, errors: [] as string[], speech: 0 };
  const h = {
    onInterim: (t: string) => { got.interim.push(t); }, onFinal: (t: string) => { got.final.push(t); }, onEmpty: () => { got.empty++; },
    onError: (m: string) => { got.errors.push(m); }, onSpeechStart: () => { got.speech++; },
  };
  return { listener, hear, got, h, s };
}

test("words come while talking, and the turn ends after the pause with what's already in", async () => {
  const { listener, hear, got, h, s } = setup((_, n) => `words ${n}`);
  listener.start(h, { endAfterMs: 1200 });
  assert.equal(s.warm, 1);
  await hear(QUIET, 500);
  assert.equal(got.speech, 0);
  await hear(TALK, 2000);
  assert.equal(got.speech, 1);
  assert.ok(got.interim.length >= 2, "words before the end");
  await hear(QUIET, PAUSE_MS + 100);
  const asked = s.sent.length;
  assert.deepEqual(got.final, [], "a short pause isn't the end");
  await hear(QUIET, 1000);
  assert.deepEqual(got.final, [`words ${asked}`]);
  assert.equal(s.sent.length, asked, "the pause's own answer was used: nothing to wait for");
  assert.ok(!listener.active);
  assert.ok(!s.on(), "it stopped hearing");
});

test("a pause shorter than the end keeps the turn, and all of it is transcribed together", async () => {
  const { listener, hear, got, h, s } = setup((sec) => `heard ${Math.round(sec)} s`);
  listener.start(h, { endAfterMs: 1200 });
  await hear(TALK, 1500);
  await hear(QUIET, 800);
  await hear(TALK, 1500);
  await hear(QUIET, 1400);
  assert.equal(got.final.length, 1);
  assert.ok(Math.max(...s.sent) > 3.5);
});

test("nothing said, and noise with no words in it, end the turn empty", async () => {
  const a = setup();
  a.listener.start(a.h, { endAfterMs: 1200 });
  await a.hear(QUIET, NOTHING_MS + 100);
  assert.deepEqual([a.got.empty, a.s.sent.length], [1, 0]);

  const b = setup(() => "");
  b.listener.start(b.h);
  await b.hear(TALK, 400); // a door
  await b.hear(QUIET, 1000);
  assert.deepEqual([b.got.empty, b.got.final.length, b.got.interim.length], [1, 0, 0]);

  // A fan that starts up: heard as noise once, then it's just how the room sounds.
  const c = setup(() => " . ");
  c.listener.start(c.h, { endAfterMs: 1200 });
  await c.hear(0.02, NOTHING_MS * 2);
  assert.equal(c.got.empty, 1);
  assert.ok(c.s.sent.length <= 3, `asked ${c.s.sent.length} times`);
});

test("stop() ends at once with what was heard; abort() says nothing more, whatever comes in", async () => {
  const a = setup();
  a.listener.start(a.h, { endAfterMs: 2000 });
  await a.hear(TALK, 700);
  a.listener.stop();
  await settle();
  assert.deepEqual(a.got.final, ["some words"]);

  let answer!: (s: string) => void;
  const b = setup(() => new Promise<string>((r) => { answer = r; }));
  b.listener.start(b.h, { endAfterMs: 1200 });
  await b.hear(TALK, 1000);
  b.listener.abort();
  assert.ok(!b.listener.active);
  assert.equal(b.s.aborted, 1);
  assert.ok(b.s.back[0] > 0, "cut off mid-word: the next turn hears the last of it");
  answer("late");
  await settle();
  assert.deepEqual([b.got.interim, b.got.final, b.got.empty, b.got.errors], [[], [], 0, []]);
  b.listener.release();
  assert.equal(b.s.released, 1);
});

test("on llacer's turn a stretch is kept short, so its own voice doesn't pile up", async () => {
  const { listener, hear, got, h, s } = setup();
  listener.start(h);
  await hear(TALK, WATCH_MS + 200);
  assert.equal(got.final.length, 1);
  assert.ok(Math.max(...s.sent) <= (WATCH_MS + 100) / 1000);
});

test("a long story is settled in pieces, each short enough for Whisper, in order", async () => {
  let n = 0;
  const { listener, hear, got, h, s } = setup((sec) => (sec > 11 ? `part ${++n}` : "end"));
  listener.start(h, { endAfterMs: 1200 });
  for (let t = 0; t < 60_000; t += 576) { await hear(TALK, 512); await hear(QUIET, 64); } // as speech is, but not one pause
  await hear(QUIET, 1300);
  assert.ok(Math.max(...s.sent) <= 26, `${Math.max(...s.sent)} s at once`);
  assert.equal(got.final.length, 1);
  assert.match(got.final[0], /^part \d+ part \d+ /);
});

test("problems: the microphone's and the PC's, once, and the turn is over", async () => {
  const a = setup();
  a.listener.start(a.h);
  a.s.lose("not-allowed");
  assert.deepEqual(a.got.errors, ["mic: not-allowed"]);
  assert.ok(!a.listener.active);

  const b = setup(() => Promise.reject(new Error("Voice isn't set up on the PC yet.")));
  b.listener.start(b.h);
  await b.hear(TALK, 1500);
  assert.deepEqual(b.got.errors, ["Voice isn't set up on the PC yet."]);
  assert.deepEqual([b.got.final.length, b.got.empty], [0, 0]);
});
