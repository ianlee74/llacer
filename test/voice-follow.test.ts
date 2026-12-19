// Voice mode's long-press threshold, and which chip Explore follows as a reply streams in.
import { test } from "node:test";
import assert from "node:assert/strict";
import { followKey, LONG_PRESS_MS, nextFollow } from "../web/src/voiceFollow.ts";

const a = { kind: "topic", id: "maya-ortiz" };
const b = { kind: "topic", id: "lisbon" };

test("the long-press opens voice mode after 500 ms", () => {
  assert.equal(LONG_PRESS_MS, 500);
});

test("no links: nothing to follow", () => {
  assert.equal(nextFollow([], new Set()), null);
});

test("one link is followed once", () => {
  assert.equal(nextFollow([a], new Set()), a);
  assert.equal(nextFollow([a], new Set([followKey(a)])), null);
});

test("several links at once: only the last is followed", () => {
  assert.equal(nextFollow([a, b], new Set()), b);
});

test("a streaming reply follows each new last link, and never one already followed", () => {
  const followed = new Set<string>();
  const step = (links: typeof a[]) => {
    const hit = nextFollow(links, followed);
    if (hit) followed.add(followKey(hit));
    return hit;
  };
  assert.equal(step([a]), a);
  assert.equal(step([a, b]), b);
  assert.equal(step([a, b]), null);
  assert.equal(step([a, b, a]), null);
});

test("keys are kind/id: a topic and an entry with the same id are different targets", () => {
  assert.equal(followKey({ kind: "topic", id: "x" }), "topic/x");
  const entry = { kind: "entry", id: "x" };
  assert.equal(nextFollow([entry], new Set(["topic/x"])), entry);
  assert.notEqual(followKey({ kind: "topic", id: "x" }), followKey(entry));
});
