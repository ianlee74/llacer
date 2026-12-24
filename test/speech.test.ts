// The voice Speaker's hold/resume: a possible barge-in quiets llacer without losing its place.
// And hands-free voice mode's pure parts: the 1.2 s end of turn, telling the user from
// llacer's echo, and the private read-aloud guard.
import { mock, test } from "node:test";
import assert from "node:assert/strict";

// A stand-in speechSynthesis: utterances "play" until finish() or cancel().
type U = { text: string; onend?: () => void; onerror?: () => void; onboundary?: () => void; lang?: string };
const spoken: string[] = [];
let playing: U | null = null;
const g = globalThis as any;
g.window = g;
g.isSecureContext = true;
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
  Speaker, Listener, EndOfTurn, SentenceFeed, speakable, speakLimit, fromUser, dropEcho, saysCutIn, setPc, listensWith, listenProblem, needsVoiceSetup,
  READ_PRIVATE, PRIVATE_NOTICE,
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

test("comments are never spoken, half streamed in or whole (older conversations have a hidden marker)", () => {
  assert.equal(speakable("Lunch with Priya. <!-- llacer:confirm-save -->"), "Lunch with Priya.");
  assert.equal(speakable("Lunch with Priya.\n<!-- llacer:conf"), "Lunch with Priya.");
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

test("fromUser: llacer's own voice, misheard here and there, isn't the user", () => {
  const said = "You had coffee with Maya Ortiz this morning. She starts at Northwind Labs in January.";
  assert.equal(fromUser("You had coffee with Maya Ortis this morning", said), false);
  assert.equal(fromUser("she starts at North Wind Labs in January", said), false, "a word split in two");
  assert.equal(fromUser("coffee with mayaortiz this", said), false, "two run together");
  assert.equal(fromUser("no", said), true);
  assert.equal(fromUser("Marianne", said), false, "a word or two over llacer's voice is likely its own, misheard");
  assert.equal(fromUser("Marianne", said, true), true, "but it's an answer once llacer is quiet");
  assert.equal(fromUser("in January", said, true), false);
  const long = "You had coffee with Maya Ortiz this morning. Actually it was Thursday";
  assert.equal(fromUser(long, said), true, "a few words after a lot of echo");
  assert.equal(fromUser(`${long}. She starts at Northwind Labs in`, said), true, "and with more echo after them");
  assert.equal(saysCutIn("she starts at Northwind Labs. Stop.", said), "Stop");
  assert.equal(saysCutIn("stop", "I'll stop there."), "", "llacer's own word");
  assert.equal(fromUser("wait, that was yesterday", said), true);
  assert.equal(fromUser("she starts at Northwind Labs in no wait stop that", said), true, "a cut-in after its echo");
  assert.equal(dropEcho("she starts at Northwind Labs no wait stop that", said), "no wait stop that");
});

const settings = (over: object = {}) => ({ supported: true, ready: true, model: "base.en", models: [], engine: { version: "1", bytes: 1, source: "", installed: true }, editable: true, ...over });
const speech = { warm() {}, transcribe: async () => "" };
const as = (userAgent: string, run: () => void) => {
  const was = Object.getOwnPropertyDescriptor(g, "navigator")!;
  Object.defineProperty(g, "navigator", { configurable: true, value: { language: "en-US", userAgent } });
  try { run(); } finally { Object.defineProperty(g, "navigator", was); setPc(null); }
};

test("What listens: the browser where it can, the PC in the desktop app, and why not", () => {
  as("Mozilla/5.0 Chrome/150.0", () => {
    assert.equal(listensWith(), "browser");
    assert.equal(listenProblem(), null);
  });
  // Electron has SpeechRecognition too, with nothing behind it.
  as("Mozilla/5.0 Chrome/150.0 Electron/45.0", () => {
    assert.equal(listensWith(), null, "not known yet");
    assert.ok(listenProblem());
    setPc({ settings: settings({ ready: false }), speech });
    assert.equal(listensWith(), null);
    assert.equal(needsVoiceSetup(), true, "a download away");
    setPc({ settings: settings({ ready: false, editable: false }), speech });
    assert.equal(needsVoiceSetup(), false, "only the PC itself downloads");
    assert.match(listenProblem()!, /on the PC llacer runs on/);
    setPc({ settings: settings({ ready: false, supported: false }), speech });
    assert.match(listenProblem()!, /Windows/);
    setPc({ settings: settings(), speech });
    assert.equal(listensWith(), "pc");
    assert.equal(listenProblem(), null);
  });
});
