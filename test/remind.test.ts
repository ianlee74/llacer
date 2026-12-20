import { test } from "node:test";
import assert from "node:assert/strict";
import { isPast, parseRemind, remindNote } from "../src/core/remind.ts";

// Wednesday 2026-12-16, 14:05 local time. Expected values are compared without their offset.
const now = new Date(2026, 11, 16, 14, 5, 30);
const ok = (line: string) => {
  const r = parseRemind(line, now);
  assert.ok(r && !("error" in r), `${line} → ${JSON.stringify(r)}`);
  return { ...r, at: r.due.slice(0, 16) };
};

test("parseRemind: clock times, today before and after now", () => {
  assert.equal(ok("/remind 15:00 call Maya").at, "2026-12-16T15:00");
  assert.equal(ok("/remind 15:00 call Maya").text, "call Maya");
  assert.equal(ok("/remind 3pm call Maya").at, "2026-12-16T15:00");
  assert.equal(ok("/remind 3:30pm call Maya").at, "2026-12-16T15:30");
  assert.equal(ok("/remind 9am stretch").at, "2026-12-17T09:00", "passed today: tomorrow");
  assert.equal(ok("/remind 14:05 now-ish").at, "2026-12-17T14:05", "this minute counts as passed");
  assert.equal(ok("/remind 12am midnight").at, "2026-12-17T00:00");
  assert.match(ok("/remind 15:00 x").due, /^2026-12-16T15:00:00[+-]\d{2}:\d{2}$/, "a full local timestamp");
});

test("parseRemind: day words, weekdays, ISO dates and relative times", () => {
  assert.equal(ok("/remind tomorrow 9am call Maya").at, "2026-12-17T09:00");
  assert.equal(ok("/remind Tomorrow 14:30 call Maya").at, "2026-12-17T14:30");
  assert.equal(ok("/remind today water the beds").due, "2026-12-16", "all day");
  assert.equal(ok("/remind tomorrow send it").due, "2026-12-17");
  assert.equal(ok("/remind wed review").due, "2026-12-23", "today's weekday: next week, never today");
  assert.equal(ok("/remind fri review").due, "2026-12-18");
  assert.equal(ok("/remind friday 10:00 review").at, "2026-12-18T10:00");
  assert.equal(ok("/remind mon 9am standup").at, "2026-12-21T09:00");
  assert.equal(ok("/remind 2027-01-04 renew").due, "2027-01-04");
  assert.equal(ok("/remind 2027-01-04 15:00 renew").at, "2027-01-04T15:00");
  assert.equal(ok("/remind 2027-01-04T15:00 renew").at, "2027-01-04T15:00");
  assert.equal(ok("/remind 2026-12-01 late one").due, "2026-12-01", "a past date is accepted");
  assert.equal(ok("/remind in 20 min tea").at, "2026-12-16T14:25");
  assert.equal(ok("/remind in 2h call back").at, "2026-12-16T16:05");
  assert.equal(ok("/remind in 3 days follow up").due, "2026-12-19");
  assert.equal(ok("/remind in 1 week check").due, "2026-12-23");
  assert.equal(ok("/remind in 11 hours late").at, "2026-12-17T01:05", "across midnight");
});

test("parseRemind: errors, non-lines, and the kept prefix", () => {
  const bad = parseRemind("/remind tomorow 3pm call Maya", now);
  assert.deepEqual(bad, { error: `Couldn't read the time in "/remind tomorow 3pm …". Try 15:00, 3pm, tomorrow 9am, fri, 2027-01-04 or in 2h.` });
  assert.ok(bad && "error" in parseRemind("/remind 3pm", now)!, "no text");
  assert.ok("error" in parseRemind("/remind", now)!);
  assert.ok("error" in parseRemind("/remind 25:00 x", now)!);
  assert.ok("error" in parseRemind("/remind 13pm x", now)!);
  assert.ok("error" in parseRemind("/remind 2027-02-30 x", now)!);
  assert.equal(parseRemind("Call Maya /remind 3pm", now), null, "only at the start of a line");
  assert.equal(parseRemind("/reminder 3pm x", now), null);
  assert.equal(parseRemind("plain text", now), null);
  assert.equal(ok("  - /remind tomorrow 9am call Maya").prefix, "  - ");
  assert.equal(ok("* /remind 3pm x").prefix, "* ");
  assert.equal(ok("/remind 3pm x").prefix, "");
});

test("remindNote and isPast", () => {
  assert.equal(remindNote("2026-12-20T15:00:00-06:00", "call Maya"), "⏰ 2026-12-20 15:00 — call Maya");
  assert.equal(remindNote("2026-12-20", "call Maya"), "⏰ 2026-12-20 — call Maya");
  assert.equal(isPast("2026-12-15", now), true);
  assert.equal(isPast("2026-12-16", now), false);
});
