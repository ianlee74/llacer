// The app zoom's pure parts (#142): the levels, parsing a stored value, stepping, gathering
// Ctrl + wheel deltas into steps, the keyboard shortcuts and the per-device storage.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT, KEY, keyAction, LEVELS, parse, readLevel, step, WheelGatherer, writeLevel } from "../web/src/zoom.ts";

test("the levels are 80–150 %, and the default is 100 %", () => {
  assert.deepEqual([...LEVELS], [80, 90, 100, 110, 125, 150]);
  assert.equal(DEFAULT, 100);
});

test("parse: junk is 100, levels are kept, other numbers snap to the nearest (a tie goes lower)", () => {
  for (const v of [null, "", "abc", "0", "9999", "NaN"]) assert.equal(parse(v), 100, String(v));
  assert.equal(parse("125"), 125);
  assert.equal(parse("115"), 110);
  assert.equal(parse("137.5"), 125);
  assert.equal(parse("79"), 80);
  assert.equal(parse("200"), 150);
});

test("step goes one level at a time, stops at the ends, and 0 resets", () => {
  assert.equal(step(100, 1), 110);
  assert.equal(step(110, 1), 125);
  assert.equal(step(150, 1), 150);
  assert.equal(step(80, -1), 80);
  assert.equal(step(125, -1), 110);
  assert.equal(step(150, 0), 100);
});

test("the wheel gatherer: one notch is one step, small deltas add up, a pause or a turn starts over", () => {
  const px = (deltaY: number, time: number) => ({ deltaY, deltaMode: 0, time });
  assert.equal(new WheelGatherer().push(px(100, 0)), -1, "one notch down zooms out");
  assert.equal(new WheelGatherer().push(px(-100, 0)), 1, "one notch up zooms in");

  let g = new WheelGatherer();
  assert.equal(g.push(px(30, 0)), 0);
  assert.equal(g.push(px(30, 100)), -1, "+30 then +30 within 250 ms");

  g = new WheelGatherer();
  assert.equal(g.push(px(30, 0)), 0);
  assert.equal(g.push(px(30, 300)), 0, "+30, then +30 after 300 ms");

  assert.equal(new WheelGatherer().push({ deltaY: 3, deltaMode: 1, time: 0 }), -1, "3 lines (Firefox)");

  g = new WheelGatherer();
  assert.equal(g.push(px(40, 0)), 0);
  assert.equal(g.push(px(-40, 50)), 0, "the direction changed");
});

test("keyAction: Ctrl or ⌘ with = + - 0, never with Alt", () => {
  assert.equal(keyAction({ ctrlKey: true, key: "=" }), "in");
  assert.equal(keyAction({ metaKey: true, key: "+" }), "in");
  assert.equal(keyAction({ ctrlKey: true, key: "-" }), "out");
  assert.equal(keyAction({ ctrlKey: true, key: "0" }), "reset");
  assert.equal(keyAction({ ctrlKey: true, altKey: true, key: "=" }), null);
  assert.equal(keyAction({ key: "=" }), null);
  assert.equal(keyAction({ ctrlKey: true, key: "k" }), null);
});

test("storage: 100 removes the key, others are stored, and a failing storage never throws", () => {
  const g = globalThis as { localStorage?: unknown };
  const saved = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const set = (v: unknown) => Object.defineProperty(globalThis, "localStorage", { value: v, configurable: true, writable: true });
  try {
    const store = new Map<string, string>();
    set({
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    });
    writeLevel(125);
    assert.equal(store.get(KEY), "125");
    assert.equal(readLevel(), 125);
    writeLevel(100);
    assert.equal(store.has(KEY), false);
    assert.equal(readLevel(), 100);

    const fail = () => { throw new Error("storage is off"); };
    set({ getItem: fail, setItem: fail, removeItem: fail });
    assert.doesNotThrow(() => writeLevel(125));
    assert.doesNotThrow(() => writeLevel(100));
    assert.equal(readLevel(), 100);
  } finally {
    if (saved) Object.defineProperty(globalThis, "localStorage", saved);
    else delete g.localStorage;
  }
});
