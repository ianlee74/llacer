import { test } from "node:test";
import assert from "node:assert/strict";
import { expandEvents, parseIcs } from "../src/core/ics.ts";

const pad = (n: number) => String(n).padStart(2, "0");
/** The server's local day and time of a UTC instant (what the reminders show). */
const local = (ms: number) => { const d = new Date(ms); return { day: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: `${pad(d.getHours())}:${pad(d.getMinutes())}` }; };
const cal = (...events: string[]) => ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Example//Test//EN", ...events, "END:VCALENDAR"].join("\r\n");
const ev = (...lines: string[]) => ["BEGIN:VEVENT", ...lines, "END:VEVENT"].join("\r\n");
const rows = (text: string, from: string, to = from) => expandEvents(parseIcs(text).events, from, to);

test("ics: folded lines, escapes, all-day, UTC, floating and TZID starts", () => {
  const text = cal(
    // A VTIMEZONE's own DTSTART and RRULE are not an event's. "  Ortiz": folding drops exactly one space.
    "BEGIN:VTIMEZONE", "TZID:America/New_York", "BEGIN:STANDARD", "DTSTART:19701101T020000", "RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU", "END:STANDARD", "END:VTIMEZONE",
    ev("UID:a1", "SUMMARY:Design review\\, with Maya", "  Ortiz", "LOCATION:Room 4\\nEast wing", "DTSTART:20270104T150000Z", "DTEND:20270104T153000Z",
      "BEGIN:VALARM", "TRIGGER:-PT15M", "DESCRIPTION:Not the summary", "DTSTART:20990101T000000Z", "END:VALARM"),
    ev("UID:a2", "SUMMARY:Theo's birthday", "DTSTART;VALUE=DATE:20270104", "DTEND;VALUE=DATE:20270106"),
    ev("UID:a3", "SUMMARY:Floating", "DTSTART:20270104T100000", "DURATION:PT45M"),
    ev("UID:a4", "SUMMARY:New York call", "DTSTART;TZID=America/New_York:20270104T090000", "DTEND;TZID=America/New_York:20270104T100000"),
  );
  const { events, warnings } = parseIcs(text);
  assert.equal(events.length, 4);
  assert.deepEqual(warnings, []);
  assert.equal(events[0].summary, "Design review, with Maya Ortiz", "unfolded and unescaped");
  assert.equal(events[0].location, "Room 4\nEast wing");

  const all = rows(text, "2027-01-03", "2027-01-06");
  const utc = local(Date.UTC(2027, 0, 4, 15, 0)), utcEnd = local(Date.UTC(2027, 0, 4, 15, 30));
  const a1 = all.find((r) => r.uid === "a1")!;
  assert.deepEqual([a1.day, a1.time, a1.end], [utc.day, utc.time, utc.day === utcEnd.day ? utcEnd.time : undefined]);
  assert.deepEqual(all.filter((r) => r.uid === "a2").map((r) => [r.day, r.time]), [["2027-01-04", undefined], ["2027-01-05", undefined]], "DTEND of an all-day event is exclusive");
  const a3 = all.find((r) => r.uid === "a3")!;
  assert.deepEqual([a3.day, a3.time, a3.end], ["2027-01-04", "10:00", "10:45"], "floating: this computer's time");
  const ny = local(Date.UTC(2027, 0, 4, 14, 0)); // 09:00 EST is 14:00 UTC
  const a4 = all.find((r) => r.uid === "a4")!;
  assert.deepEqual([a4.day, a4.time], [ny.day, ny.time]);
  assert.equal(rows(text, "2027-01-07").length, 0, "nothing on other days");
});

test("ics: DAILY, WEEKLY with BYDAY, MONTHLY and YEARLY with INTERVAL, COUNT and UNTIL", () => {
  const text = cal(
    ev("UID:d", "SUMMARY:Daily", "DTSTART:20270104T080000", "RRULE:FREQ=DAILY;COUNT=3"),
    ev("UID:w", "SUMMARY:MWF", "DTSTART:20270104T090000", "RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR;UNTIL=20270115T235959Z"),
    ev("UID:w2", "SUMMARY:Fortnightly", "DTSTART;VALUE=DATE:20270105", "RRULE:FREQ=WEEKLY;INTERVAL=2"),
    ev("UID:m", "SUMMARY:Month end", "DTSTART;VALUE=DATE:20270131", "RRULE:FREQ=MONTHLY"),
    ev("UID:y", "SUMMARY:Anniversary", "DTSTART;VALUE=DATE:20200229", "RRULE:FREQ=YEARLY"),
  );
  const days = (uid: string, from: string, to: string) => rows(text, from, to).filter((r) => r.uid === uid).map((r) => r.day);
  assert.deepEqual(days("d", "2027-01-01", "2027-01-31"), ["2027-01-04", "2027-01-05", "2027-01-06"]);
  assert.deepEqual(days("w", "2027-01-01", "2027-01-31"), ["2027-01-04", "2027-01-06", "2027-01-08", "2027-01-11", "2027-01-13", "2027-01-15"]);
  assert.deepEqual(days("w2", "2027-01-01", "2027-02-10"), ["2027-01-05", "2027-01-19", "2027-02-02"]);
  assert.deepEqual(days("m", "2027-01-01", "2027-05-31"), ["2027-01-31", "2027-03-31", "2027-05-31"], "months without a 31st are skipped");
  assert.deepEqual(days("y", "2027-01-01", "2028-12-31"), ["2028-02-29"], "Feb 29 only in leap years");
  assert.equal(rows(text, "2027-01-05").find((r) => r.uid === "d")!.time, "08:00");
});

test("ics: a weekly time stays put across a DST change in its zone", () => {
  const text = cal(ev("UID:dst", "SUMMARY:Standup", "DTSTART;TZID=America/New_York:20270301T090000", "RRULE:FREQ=WEEKLY;COUNT=4"));
  const before = local(Date.UTC(2027, 2, 8, 14, 0)); // 09:00 EST
  const after = local(Date.UTC(2027, 2, 15, 13, 0)); // 09:00 EDT (DST began Mar 14)
  const got = rows(text, "2027-03-01", "2027-03-31");
  assert.equal(got.length, 4);
  assert.deepEqual([got[1].day, got[1].time], [before.day, before.time]);
  assert.deepEqual([got[2].day, got[2].time], [after.day, after.time]);
});

test("ics: EXDATE, RECURRENCE-ID overrides, cancelled events and times", () => {
  const text = cal(
    ev("UID:r", "SUMMARY:Sync", "DTSTART:20270104T090000", "DTEND:20270104T093000", "RRULE:FREQ=DAILY;COUNT=5", "EXDATE:20270105T090000,20270106T090000"),
    ev("UID:r", "SUMMARY:Sync (moved)", "RECURRENCE-ID:20270107T090000", "DTSTART:20270107T110000", "DTEND:20270107T113000"),
    ev("UID:r", "SUMMARY:Sync", "RECURRENCE-ID:20270108T090000", "DTSTART:20270108T090000", "STATUS:CANCELLED"),
    ev("UID:gone", "SUMMARY:Called off", "DTSTART:20270104T120000", "STATUS:CANCELLED"),
  );
  const got = rows(text, "2027-01-01", "2027-01-31").map((r) => [r.day, r.time, r.title]);
  assert.deepEqual(got, [["2027-01-04", "09:00", "Sync"], ["2027-01-07", "11:00", "Sync (moved)"]]);
});

test("ics: unsupported repeats show the first time; unknown zones read as local, with warnings", () => {
  const text = cal(
    ev("UID:u", "SUMMARY:Second Tuesday", "DTSTART:20270112T100000", "RRULE:FREQ=MONTHLY;BYDAY=2TU"),
    ev("UID:z", "SUMMARY:Outlook", "DTSTART;TZID=Eastern Standard Time:20270104T090000"),
  );
  const { warnings } = parseIcs(text);
  assert.equal(warnings.length, 2);
  assert.match(warnings.join(" "), /Eastern Standard Time/);
  assert.match(warnings.join(" "), /only the first time shows/);
  assert.deepEqual(rows(text, "2027-01-01", "2027-03-31").filter((r) => r.uid === "u").map((r) => r.day), ["2027-01-12"]);
  assert.equal(rows(text, "2027-01-04").find((r) => r.uid === "z")!.time, "09:00");
});

test("ics: an event past midnight is timed on its first day and all day after", () => {
  const text = cal(ev("UID:n", "SUMMARY:Night shift", "DTSTART:20270104T220000", "DTEND:20270105T020000"));
  assert.deepEqual(rows(text, "2027-01-04", "2027-01-05").map((r) => [r.day, r.time, r.end]), [["2027-01-04", "22:00", undefined], ["2027-01-05", undefined, undefined]]);
  assert.deepEqual(rows(text, "2027-01-05").map((r) => [r.day, r.time]), [["2027-01-05", undefined]], "it started the day before");
});
