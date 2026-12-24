import assert from "node:assert/strict";
import test from "node:test";
import { bandOf, CEILING, confidencePct, counted, FLOOR, reviewFor, reviewLine, type ReviewDecision } from "../src/core/review-line.ts";
import { ACTIVE_WITHIN_MS, projectFolder, researchGate } from "../src/core/claude-usage.ts";

let n = 0;
const said = (did: ReviewDecision["did"], asked = true, over: Partial<ReviewDecision> = {}): ReviewDecision =>
  ({ at: new Date(Date.UTC(2026, 0, 1) + n * 60_000).toISOString(), entry: `e${n++}`, did, asked, pct: 70, ...over });
const many = (k: number, did: ReviewDecision["did"], asked = true) => Array.from({ length: k }, () => said(did, asked));
const auto = { line: 80, tune: true };

test("confidence: a number wins, the old words still read, and each number has its word", () => {
  assert.equal(confidencePct({ confidence_pct: 62, confidence: "high" }), 62);
  assert.deepEqual(["high", "medium", "low"].map((confidence) => confidencePct({ confidence })), [90, 65, 35]);
  assert.equal(confidencePct({}), undefined);
  assert.equal(confidencePct({ confidence_pct: 400 }), undefined);
  assert.equal(confidencePct({ confidence: "constructor" }), undefined);
  assert.deepEqual([100, 80, 79, 50, 49, 0].map(bandOf), ["high", "high", "medium", "medium", "low", "low"]);
});

test("the rule: at or above the line it's added, below it asks, and private or sensitive always waits", () => {
  assert.equal(reviewFor({ pct: 80, line: 80 }).review, "approved");
  assert.equal(reviewFor({ pct: 79, line: 80 }).review, "pending");
  assert.deepEqual(reviewFor({ pct: 100, line: 80, private: true }), { review: "pending", held: true });
  assert.deepEqual(reviewFor({ pct: 100, line: 50, sensitive: true }), { review: "pending", held: true });
});

test("tuning: keeping nearly everything lowers the line, and says why", () => {
  assert.equal(reviewLine(auto, many(4, "keep")).line, 80);
  const r = reviewLine(auto, [...many(9, "keep"), said("reject")]);
  assert.equal(r.line, 76);
  assert.equal(r.reason, "you kept 9 of the last 10 it asked about, so it now asks less");
});

test("tuning: rejecting most of what it asks raises it, a mix leaves it", () => {
  assert.equal(reviewLine(auto, many(5, "reject")).line, 82);
  const mixed = reviewLine(auto, [...many(3, "keep"), ...many(2, "reject")]);
  assert.equal(mixed.line, 80);
  assert.match(mixed.reason, /3 of the last 5.*stays/);
});

test("tuning: taking out something it added by itself counts at once, and most", () => {
  const r = reviewLine(auto, [said("reject", false)]);
  assert.equal(r.line, 84);
  assert.match(r.reason, /took out something it added by itself/);
  assert.equal(reviewLine(auto, many(30, "keep", false)).line, 80, "leaving its own additions alone isn't an answer");
});

test("tuning: it stays between the floor and the ceiling", () => {
  assert.equal(reviewLine(auto, many(200, "keep")).line, FLOOR);
  assert.equal(reviewLine(auto, many(20, "reject", false)).line, CEILING);
});

test("tuning: an undone answer, a changed mind and an always-held item don't count twice or at all", () => {
  const gone = said("reject", false);
  assert.equal(reviewLine(auto, [gone, { ...gone, did: "undo", at: said("undo").at }]).line, 80);
  assert.equal(counted([gone, { ...gone, did: "keep" }]).length, 1);
  assert.equal(reviewLine(auto, Array.from({ length: 10 }, () => said("reject", true, { held: true }))).line, 80);
});

test("pinned, or set again: earlier answers don't move it", () => {
  assert.deepEqual(reviewLine({ line: 55, tune: false }, many(20, "keep")).line, 55);
  const old = many(10, "keep");
  assert.equal(reviewLine({ ...auto, since: said("keep").at }, old).line, 80);
});

const now = Date.parse("2026-12-01T12:00:00Z");
const usage = (five: number, week: number, resets = now + 3_600_000) => ({ fiveHour: { usedPercent: five, resetsAt: resets }, sevenDay: { usedPercent: week, resetsAt: now + 86_400_000 } });

test("the gate: a scheduled run leaves room for the chat, and keeps out of the way", () => {
  const go = (o: Partial<Parameters<typeof researchGate>[0]>) => researchGate({ usage: usage(10, 10), now, lastActivity: null, asked: false, ...o }).go;
  assert.equal(go({}), true);
  assert.equal(go({ usage: usage(81, 10) }), false);
  assert.equal(go({ usage: usage(10, 81) }), false);
  assert.equal(go({ usage: usage(99, 10, now - 1000) }), true, "that window has reset");
  assert.equal(go({ usage: null }), false);
  assert.equal(go({ lastActivity: now - 60_000 }), false);
  assert.equal(go({ lastActivity: now - ACTIVE_WITHIN_MS }), true);
});

test("the gate: Run now goes further, but not to the end of the limits", () => {
  const go = (o: Partial<Parameters<typeof researchGate>[0]>) => researchGate({ usage: usage(85, 85), now, lastActivity: now, asked: true, ...o }).go;
  assert.equal(go({}), true);
  assert.equal(go({ usage: null }), true);
  assert.equal(go({ usage: usage(91, 10) }), false);
});

test("Claude Code's folder names", () => assert.match(projectFolder("/home/maya/.llacer/worker"), /-home-maya--llacer-worker$/));
