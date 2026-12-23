import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { calendarSettings } from "../src/core/app-config.ts";
import { Calendar, MAX_BYTES, redact } from "../src/server/calendar.ts";

const ics = (summary: string) => ["BEGIN:VCALENDAR", "BEGIN:VEVENT", "UID:c1", `SUMMARY:${summary}`, "DTSTART:20270104T150000", "DTEND:20270104T153000", "END:VEVENT", "END:VCALENDAR"].join("\r\n");
const SECRET = "https://calendar.example.com/private-3f9a2c/basic.ics?token=s3cr3t";

test("calendar settings: the variable wins, webcal reads as https, http and relative paths are refused", () => {
  const file = path.join(os.tmpdir(), "work.ics");
  const cfg = calendarSettings({}, { calendar_ics: [SECRET, "webcal://example.com/a.ics", file], calendar_refresh_minutes: 30 });
  assert.deepEqual(cfg.sources, [{ kind: "url", value: SECRET }, { kind: "url", value: "https://example.com/a.ics" }, { kind: "file", value: file }]);
  assert.equal(cfg.refreshMinutes, 30);
  assert.deepEqual(cfg.warnings, []);

  const one = calendarSettings({}, { calendar_ics: SECRET });
  assert.deepEqual(one.sources, [{ kind: "url", value: SECRET }], "a string too");
  assert.equal(one.refreshMinutes, 15, "default");

  const env = calendarSettings({ LLACER_CALENDAR_ICS: `http://example.com/x.ics  ${file} cal.ics`, LLACER_CALENDAR_REFRESH_MINUTES: "1" }, { calendar_ics: SECRET });
  assert.deepEqual(env.sources, [{ kind: "file", value: file }], "the variable wins over the key");
  assert.equal(env.refreshMinutes, 5, "at least 5");
  assert.equal(env.warnings.length, 2);
  assert.match(env.warnings[0], /source 1 is plain http:\/\//);
  assert.doesNotMatch(env.warnings.join(" "), /example\.com/, "warnings never show the address");

  assert.deepEqual(calendarSettings({}, {}).sources, [], "off unless set");
});

test("calendar: reads a feed at most once per interval, keeps the last events on failure, never logs the link", async () => {
  let now = 1_000_000;
  let calls = 0;
  let fail: false | "status" | "throw" | "big" = false;
  const logs: string[] = [];
  const fake = (async (url: string) => {
    calls++;
    assert.equal(url, SECRET);
    if (fail === "throw") throw new TypeError(`fetch failed for ${url}`);
    if (fail === "status") return new Response("nope", { status: 403 });
    if (fail === "big") return new Response(new ReadableStream({ start(c) { for (let i = 0; i < 6; i++) c.enqueue(new Uint8Array(MAX_BYTES / 5)); c.close(); } }));
    return new Response(ics(`Design review ${calls}`));
  }) as unknown as typeof fetch;
  const cal = new Calendar([{ kind: "url", value: SECRET }], { refreshMinutes: 15, fetch: fake, log: (m) => logs.push(m), now: () => now });
  assert.equal(cal.enabled, true);

  let got = await cal.events("2027-01-04", "2027-01-04");
  assert.deepEqual(got.map((e) => [e.title, e.time, e.end]), [["Design review 1", "15:00", "15:30"]]);
  await cal.events("2027-01-04", "2027-01-04");
  assert.equal(calls, 1, "not again within the interval");

  for (const mode of ["throw", "status", "big"] as const) {
    fail = mode;
    now += 15 * 60_000;
    got = await cal.events("2027-01-04", "2027-01-04");
    assert.deepEqual(got.map((e) => e.title), ["Design review 1"], `${mode}: the last good events stay`);
  }
  assert.equal(logs.length, 3);
  assert.match(logs[0], /source 1 failed \(calendar\.example\.com: unreachable\)/);
  assert.match(logs[1], /HTTP 403/);
  assert.match(logs[2], /over 5 MB/);
  for (const l of logs) assert.doesNotMatch(l, /private-3f9a2c|s3cr3t|basic\.ics/, "never the path or query");

  fail = false;
  now += 15 * 60_000;
  assert.deepEqual((await cal.events("2027-01-04", "2027-01-04")).map((e) => e.title), [`Design review ${calls}`]);
  assert.equal(redact({ kind: "url", value: SECRET }), "calendar.example.com");
  assert.equal(redact({ kind: "file", value: "/home/someone/cal.ics" }), "a local file");
});

test("calendar: a local file is read again only when it changed; none set means no reads", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "llacer-cal-"));
  const file = path.join(dir, "work.ics");
  await writeFile(file, ics("Standup"));
  let now = 0;
  const cal = new Calendar([{ kind: "file", value: file }], { now: () => now, log: () => {} });
  assert.deepEqual((await cal.events("2027-01-04", "2027-01-04")).map((e) => e.title), ["Standup"]);
  await writeFile(file, ics("Retro"));
  const t = new Date(Date.now() + 60_000);
  await utimes(file, t, t);
  assert.deepEqual((await cal.events("2027-01-04", "2027-01-04")).map((e) => e.title), ["Standup"], "within the interval: not read");
  now += 15 * 60_000;
  assert.deepEqual((await cal.events("2027-01-04", "2027-01-04")).map((e) => e.title), ["Retro"]);

  const off = new Calendar([], { fetch: (() => { throw new Error("no fetch when off"); }) as unknown as typeof fetch });
  assert.equal(off.enabled, false);
  assert.deepEqual(await off.events("2027-01-04", "2027-01-06"), []);
});
