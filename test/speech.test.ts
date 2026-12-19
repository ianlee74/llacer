// The voice Speaker's hold/resume: a possible barge-in quiets llacer without losing its place.
// And hands-free voice mode's pure parts: the 1.2 s end of turn, silence confirms a save, and the
// private read-aloud guard.
import { mock, test } from "node:test";
import assert from "node:assert/strict";

// A stand-in speechSynthesis: utterances "play" until finish() or cancel().
type U = { text: string; onend?: () => void; onerror?: () => void; onboundary?: () => void; lang?: string };
const spoken: string[] = [];
let playing: U | null = null;
const g = globalThis as any;
g.window = g;
g.SpeechSynthesisUtterance = class { lang = ""; text: string; constructor(text: string) { this.text = text; } };
g.speechSynthesis = {
  speak(u: U) { playing = u; spoken.push(u.text); },
  cancel() { const u = playing; playing = null; u?.onerror?.(); },
};
const finish = () => { const u = playing; playing = null; u?.onend?.(); };

// A stand-in recognizer: the test feeds it results and ends it.
class FakeRecognition {
  static last: FakeRecognition | null = null;
  lang = ""; interimResults = false; continuous = false; maxAlternatives = 1;
  onresult: ((e: any) => void) | null = null;
  onerror: ((e: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  onspeechstart: (() => void) | null = null;
  results: { isFinal: boolean; 0: { transcript: string } }[] = [];
  stopped = 0; aborted = 0;
  constructor() { FakeRecognition.last = this; }
  start() {}
  stop() { this.stopped++; this.onend?.(); }
  abort() { this.aborted++; this.onend?.(); }
  /** A result: final ones are kept, an interim one replaces the last interim. */
  say(transcript: string, isFinal = false) {
    const at = this.results.findIndex((r) => !r.isFinal);
    const start = at < 0 ? this.results.length : at;
    this.results.splice(start, this.results.length - start, { isFinal, 0: { transcript } });
    this.onresult?.({ resultIndex: start, results: this.results });
  }
}
g.SpeechRecognition = FakeRecognition;

const {
  Speaker, Listener, EndOfTurn, ConfirmCountdown, SentenceFeed, asksToSave, speakable, speakLimit, fromUser,
  READ_PRIVATE, ANSWER_WORDS, PRIVATE_NOTICE, CONFIRM_MARKER,
} = await import("../web/src/speech.ts");

const handlers = () => {
  const got = { interim: [] as string[], final: [] as string[], empty: 0, errors: [] as string[], speech: 0 };
  return {
    got,
    h: {
      onInterim: (t: string) => got.interim.push(t), onFinal: (t: string) => got.final.push(t), onEmpty: () => got.empty++,
      onError: (m: string) => got.errors.push(m), onSpeechStart: () => got.speech++,
    },
  };
};

test("hold keeps the interrupted sentence and what's queued; resume says them", () => {
  spoken.length = 0;
  const s = new Speaker();
  let idle = 0;
  s.onIdle = () => idle++;
  s.say("One.");
  s.say("Two.");
  s.hold();
  assert.equal(playing, null);
  assert.ok(s.busy, "still has things to say");
  s.say("Three."); // arrives while held: waits
  assert.deepEqual(spoken, ["One."]);
  s.resume();
  finish();
  finish();
  finish();
  assert.deepEqual(spoken, ["One.", "One.", "Two.", "Three."]);
  assert.equal(idle, 1);
  assert.ok(!s.busy);
});

test("hold before anything is said holds what comes in", () => {
  spoken.length = 0;
  const s = new Speaker();
  s.hold();
  s.say("Later.");
  assert.deepEqual(spoken, []);
  s.resume();
  assert.deepEqual(spoken, ["Later."]);
  finish();
  assert.ok(!s.busy);
});

test("cancel while held drops everything", () => {
  spoken.length = 0;
  const s = new Speaker();
  s.say("One.");
  s.hold();
  s.cancel();
  assert.ok(!s.busy);
  s.say("Fresh.");
  assert.deepEqual(spoken, ["One.", "Fresh."]);
});

test("Listener endAfterMs: continuous, and the turn ends 1.2 s after the last result with all that was heard", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const l = new Listener();
    const { got, h } = handlers();
    l.start(h, { endAfterMs: 1200 });
    const rec = FakeRecognition.last!;
    assert.equal(rec.continuous, true);
    assert.equal(l.timed, true);
    rec.onspeechstart?.();
    assert.equal(got.speech, 1, "speech start is passed on");
    rec.say("had lunch with Priya");
    rec.say("had lunch with Priya um", true);
    mock.timers.tick(1100);
    assert.equal(rec.stopped, 0, "a pause shorter than 1.2 s doesn't end the turn");
    rec.say(" at the lake");
    mock.timers.tick(1100);
    assert.equal(rec.stopped, 0, "each result restarts the timer");
    mock.timers.tick(100);
    assert.equal(rec.stopped, 1);
    assert.deepEqual(got.final, ["had lunch with Priya um at the lake"]);
    assert.ok(!l.active);
  } finally {
    mock.timers.reset();
  }
});

test("Listener endAfterMs: no results end with nothing; abort clears the timer; without it, not continuous", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const l = new Listener();
    const a = handlers();
    l.start(a.h, { endAfterMs: 1200 });
    mock.timers.tick(5000);
    assert.equal(FakeRecognition.last!.stopped, 0, "the timer never arms without a result");
    FakeRecognition.last!.onend?.(); // the recognizer's own end (no-speech)
    assert.equal(a.got.empty, 1);

    const b = handlers();
    l.start(b.h, { endAfterMs: 1200 });
    const rec = FakeRecognition.last!;
    rec.say("wait");
    l.abort();
    mock.timers.tick(2000);
    assert.equal(rec.stopped, 0, "abort cleared the timer");
    assert.deepEqual(b.got.final, []);

    l.start(handlers().h);
    assert.equal(FakeRecognition.last!.continuous, false);
    assert.equal(l.timed, false);
    l.abort();
  } finally {
    mock.timers.reset();
  }
});

test("EndOfTurn: words within 1.2 s join the cut-in; later words are a new send", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const sent: string[] = [];
    const eot = new EndOfTurn((t) => sent.push(t), 1200);
    eot.ended();
    assert.deepEqual(sent, [], "nothing held, nothing sent");
    eot.heard("wait,");
    mock.timers.tick(800);
    eot.hearing(); // more words coming in
    mock.timers.tick(2000);
    assert.deepEqual(sent, [], "held while the user carries on");
    eot.heard("just the first one");
    eot.ended();
    assert.deepEqual(sent, ["wait, just the first one"]);

    eot.heard("stop");
    mock.timers.tick(1200);
    assert.deepEqual(sent, ["wait, just the first one", "stop"], "sent as is after 1.2 s without words");
    eot.heard("and another thing");
    eot.ended();
    assert.deepEqual(sent.at(-1), "and another thing");
    assert.ok(!eot.pending);
  } finally {
    mock.timers.reset();
  }
});

test("asksToSave: only a finished reply whose last line is the marker", () => {
  const readBack = `Lunch with Priya at the lake. Saving it in a few seconds.\n${CONFIRM_MARKER}\n`;
  assert.equal(asksToSave(readBack), true);
  assert.equal(asksToSave(readBack, false), false, "not done yet");
  assert.equal(asksToSave(`${CONFIRM_MARKER}\nShall I merge them?`), false, "marker mid-text");
  assert.equal(asksToSave("Lunch with Priya. Shall I save it?"), false, "no marker");
});

test("the marker is never spoken or shown in captions", () => {
  const out = speakable(`Save it? ${CONFIRM_MARKER}`);
  assert.ok(!/llacer|confirm/.test(out), out);
  // Captions show speakable(reply.text) as it streams: a half-arrived marker doesn't flash.
  assert.equal(speakable("Saving it in a few seconds.\n<!-- llacer:conf"), "Saving it in a few seconds.");
  const feed = new SentenceFeed();
  const said = feed.take("Lunch with Priya. Saving it in a few seconds.\n<!-- llacer:conf", false) + feed.take(`Lunch with Priya. Saving it in a few seconds.\n${CONFIRM_MARKER}`, true);
  assert.ok(!/llacer|confirm/.test(said), said);
});

test("SentenceFeed with a limit never hands out text past it", () => {
  const feed = new SentenceFeed();
  const full = "Let me check. Aldo Ferretti's news was about the move. More private things.";
  const limit = "Let me check. ".length;
  // As useReadAloud feeds it: streaming freely until the private read, then only the slice before it.
  let out = feed.take("Let me", false);
  for (let n = limit; n <= full.length; n += 7) out += feed.take(full.slice(0, n).slice(0, limit), true);
  out += feed.take(full.slice(0, limit), true);
  assert.equal(out, "Let me check.");
});

test("speakLimit: an earlier private read guards later replies from the start", () => {
  const me = (key: string) => ({ role: "me", key });
  const r = (key: string, privateAt?: number) => ({ role: "llacer", key, privateAt });
  const items = [me("m1"), r("a"), me("m2"), r("b", 12), me("m3"), r("c")];
  assert.equal(speakLimit(items[1], items, false), undefined, "no private read: speak it all");
  assert.equal(speakLimit(items[3], items, false), 12, "speak up to where the private data came in");
  assert.equal(speakLimit(items[5], items, false), 0, "a later reply is guarded from 0");
  assert.equal(speakLimit(items[5], items, true), undefined, "allowed: speak it all");
  assert.equal(speakLimit(r("z", 0), [r("z", 0)], false), 0, "a private read before any text withholds everything");
});

test("READ_PRIVATE matches the request, not the notice", () => {
  assert.match("read it aloud", READ_PRIVATE);
  assert.match("Read that out loud.", READ_PRIVATE);
  assert.doesNotMatch(PRIVATE_NOTICE, READ_PRIVATE);
  assert.equal(PRIVATE_NOTICE, "Part of this is private, so it's on screen.");
});

test("ANSWER_WORDS: answers to the read-back, not the read-back's own last sentence", () => {
  for (const s of ["no", "No, it was dinner", "yeah", "don't", "wait"]) assert.match(s, ANSWER_WORDS, s);
  for (const s of ["Saving it in a few seconds.", "Lunch with Priya at Pine Lake", "nobody knows"]) assert.doesNotMatch(s, ANSWER_WORDS, s);
});

test("ConfirmCountdown: silence saves; the user's words, an answer word or speech pausing it don't let it", () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  try {
    const readBack = "Lunch with Priya at Pine Lake. Saving it in a few seconds.";
    let fired = 0;
    const c = new ConfirmCountdown(() => fired++);

    c.start(readBack);
    mock.timers.tick(2999);
    assert.equal(fired, 0);
    mock.timers.tick(1);
    assert.equal(fired, 1, "fires save after 3000 ms");
    assert.ok(!c.active);

    c.start(readBack);
    assert.equal(c.heard("…"), false, "a wordless result doesn't cancel it");
    assert.equal(c.heard("Saving it in a few seconds."), false, "pure echo of the read-back doesn't cancel it");
    assert.equal(c.heard("actually make it dinner"), true, "the user's words cancel it");
    mock.timers.tick(5000);
    assert.equal(fired, 1);

    const withNo = "Lunch with Priya, no dessert, at Pine Lake. Saving it in a few seconds.";
    c.start(withNo);
    assert.equal(fromUser("no", withNo), false, "a bare no could be echo by attribution alone");
    assert.equal(c.heard("no"), true, "but it's an answer word");
    mock.timers.tick(5000);
    assert.equal(fired, 1);

    c.start(readBack);
    assert.equal(c.heard("Pine Lake", false), true, "once it can't be echo, any words cancel it");

    c.start(readBack);
    mock.timers.tick(2600);
    c.pause(); // speech started
    mock.timers.tick(1000);
    assert.equal(fired, 1, "paused while someone may be talking");
    assert.equal(c.remaining(), 400);
    c.resume(); // it came to no words
    assert.equal(c.remaining(), 1000, "resumes with at least a second");
    mock.timers.tick(999);
    assert.equal(fired, 1);
    mock.timers.tick(1);
    assert.equal(fired, 2);

    // A pause that no words follow (and no end of the stretch is heard) resumes by itself.
    c.start(readBack);
    mock.timers.tick(2800);
    c.pause();
    mock.timers.tick(1499);
    assert.equal(c.state, "paused");
    mock.timers.tick(1);
    assert.equal(c.state, "running");
    mock.timers.tick(1000);
    assert.equal(fired, 3, "it still saves");
    c.start(readBack);
    c.pause();
    assert.equal(c.heard("no"), true);
    mock.timers.tick(5000);
    assert.equal(fired, 3, "words during the pause cancel it");

    c.start(readBack);
    mock.timers.tick(500);
    c.pause();
    c.resume();
    assert.equal(c.remaining(), 2500, "resumes with what was left");
    c.cancel();
    mock.timers.tick(5000);
    assert.equal(fired, 3, "cancelled (a tap, mute, the end)");
  } finally {
    mock.timers.reset();
  }
});
