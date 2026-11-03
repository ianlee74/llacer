// The voice Speaker's hold/resume: a possible barge-in quiets llacer without losing its place.
import { test } from "node:test";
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

const { Speaker } = await import("../web/src/speech.ts");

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
