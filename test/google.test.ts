// Reading a Google account (src/server/google.ts), from made-up answers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { FakeGoogle } from "./fixtures/fake-google.ts";
import { parseVcards } from "../src/core/contacts.ts";
import { localIso } from "../src/core/time.ts";
import { AccountApi, AccountApiError } from "../src/server/account-api.ts";
import { GoogleReader, htmlText, names, personVcard } from "../src/server/google.ts";

const FROM = "2026-03-01T00:00:00Z", TO = "2026-03-08T00:00:00Z";
const day = (d: number, h = 12) => Date.UTC(2026, 2, d, h);
const reader = (google: FakeGoogle) => { const api = new AccountApi({ fetch: google.fetch, sleep: async () => {} }); return new GoogleReader((address) => api.get(address, "access-1")); };
/** A reader whose one thread is this. */
const thread = (messages: any[]) => new GoogleReader(async () => ({ messages }));
const message = (o: { at?: number; labels?: string[]; payload?: any }) => ({ id: "m", internalDate: String(o.at ?? day(2)), labelIds: o.labels ?? ["INBOX"], payload: { headers: [{ name: "Subject", value: "The trip" }, { name: "From", value: "Theo Marsh <theo@example.com>" }], ...o.payload } });
const part = (mimeType: string, text: string | Buffer, more: object = {}) => ({ mimeType, body: { data: Buffer.from(text as string).toString("base64url") }, ...more });

test("google: mail: every page, newest first, without what isn't mail, and previews with no links", async () => {
  const google = new FakeGoogle();
  google.mail = Array.from({ length: 60 }, (_, i) => ({ id: `thread${i}`, at: day(7) - i * 3_600_000, subject: `No ${i}` }));
  google.mail.push({ id: "older", at: day(1) - 90 * 86_400_000, subject: "x" });
  Object.assign(google.mail[0], { subject: "Reset it at https://example.com/reset?t=1", from: '"Raman, Priya" <priya@example.com>', snippet: "It&#39;s here: example.com/x?token=2 now", labels: ["DRAFT"] });
  const g = reader(google);
  const all = await g.list("gmail", FROM, TO);
  assert.equal(all.length, 60);
  assert.deepEqual(all[0], { id: "thread0", ref: "gmail:thread0", forms: ["gmail:thread0"] });
  assert.equal((await g.list("gmail", FROM, TO, "ab12cd34."))[1].ref, "gmail:ab12cd34.thread1");
  assert.equal(google.reads("/threads")[0].searchParams.get("q"), `after:${Date.parse(FROM) / 1000} before:${Date.parse(TO) / 1000} -category:promotions -category:social -in:spam -in:trash`);

  google.mail.splice(1, 1); // deleted since
  const { items, gone } = await g.preview("gmail", all.slice(0, 3), { from: FROM, to: TO });
  assert.deepEqual(items[0], { ref: "gmail:thread0", date: localIso(new Date(day(7))), title: "Reset it at (link left out)", from: "Raman, Priya", to: ["maya@example.com"], messages: 1, draft: true, preview: "It's here: (link left out) now" });
  assert.deepEqual([items.map((x) => x.ref), gone], [["gmail:thread0", "gmail:thread2"], ["gmail:thread1"]]);
  assert.equal(await g.older("gmail", FROM), true);
  assert.equal(await g.older("gmail", "2025-01-01T00:00:00Z"), false, "nothing older");
  google.fail = () => 503;
  await assert.rejects(g.preview("gmail", all.slice(0, 1), { from: FROM, to: TO }), /too busy/, "trouble isn't a deletion");
});

test("google: a thread's text: plain before HTML, no attachments, cut to size", async () => {
  const both = await thread([message({ payload: { mimeType: "multipart/alternative", parts: [part("text/plain", "See <https://example.com/a\n?b=secret> and www.example.com/z.\r\n\r\n\r\n\r\nTheo"), part("text/html", "<b>other</b>"), part("text/plain", "attached", { filename: "a.txt" })] } })]).open("x");
  assert.match(both, /^The trip: 1 message, newest first\.\n\n--- 2026-03-0\d \d\d:\d\d, from Theo Marsh to unknown\nSee \(link left out\) and \(link left out\)\n\nTheo$/);
  const html = await thread([message({ payload: part("text/html", '<style>p{}</style><p>Hi&nbsp;Maya &amp; Theo</p><a href="https://example.com/reset">Reset</a><script>x()</script>') })]).open("x");
  assert.match(html, /\nHi Maya & Theo\nReset$/);
  assert.doesNotMatch(html, /example\.com|x\(\)/);
  assert.match(await thread([message({ payload: part("text/plain", Buffer.from("Caf\xe9", "latin1")) })]).open("x"), /Café$/, "not UTF-8");

  const long = await thread(Array.from({ length: 12 }, (_, i) => message({ at: day(1) + i, labels: i === 11 ? ["TRASH"] : [], payload: part("text/plain", `number ${i} ${"word ".repeat(3000)}`) }))).open("x");
  assert.match(long, /the newest 10 of 11 messages/);
  assert.ok(long.includes("number 10 ") && !long.includes("number 11 "), "newest first, and not what's in the trash");
  assert.ok(long.length < 12_100);
  assert.ok(long.indexOf("(cut here)") < 6_300, "one message is cut at 6,000");
  await assert.rejects(new GoogleReader(async () => { throw new AccountApiError(404, "x"); }).open("x"), /isn't there any more/);
});

test("google: hostile HTML and headers are gone through once", () => {
  const start = Date.now();
  htmlText("<".repeat(300_000));
  htmlText("<!--".repeat(100_000));
  htmlText("<script>".repeat(60_000));
  names('"'.repeat(100_000));
  assert.ok(Date.now() - start < 2_000);
  assert.equal(htmlText("1 < 2 <br>x<div>y</div>"), "1 < 2 \nx\ny\n");
  assert.deepEqual(names('"Raman, Priya" <priya@example.com>, theo@example.com, Theo Marsh <theo@example.com>'), ["Raman, Priya", "theo@example.com", "Theo Marsh"]);
  assert.equal(names(Array.from({ length: 30 }, (_, i) => `p${i}@example.com`).join(",")).at(-1), "and 10 more");
});

test("google: events: only what happened, in the user's own calendars, repeats one by one", async () => {
  const google = new FakeGoogle();
  const event = (id: string, d: number, more: object = {}) => ({ id, summary: id, start: { dateTime: `2026-03-0${d}T23:30:00-05:00` }, end: { dateTime: `2026-03-0${d}T23:45:00-05:00` }, ...more });
  google.events = [
    event("dinner", 3, { summary: "Dinner https://example.com/j", location: "Pine Lake", description: `<p>Bring wine</p>${"long ".repeat(500)}`, attendees: [{ self: true, responseStatus: "needsAction" }, { displayName: "Theo Marsh" }, { email: "priya@example.com" }, { email: "room@example.com", resource: true }] }),
    event("series_20260304", 4, { recurringEventId: "series" }), { id: "holiday", summary: "Off", start: { date: "2026-03-06" }, end: { date: "2026-03-07" } }, // later than the series in every time zone
    event("off", 3, { status: "cancelled" }), event("no", 3, { attendees: [{ self: true, responseStatus: "declined" }] }), event("born", 3, { eventType: "birthday" }), event("desk", 3, { eventType: "workingLocation" }),
    event("chess", 2, { calendar: "club" }), event("fair", 2, { calendar: "holidays" }), event("dinner", 3, { calendar: "club" }),
  ];
  const g = reader(google);
  const all = await g.list("calendar", FROM, TO);
  assert.deepEqual(all.map((f) => f.id), ["holiday", "series_20260304", "dinner", "chess"]);
  assert.deepEqual([all[1].ref, all[1].forms.includes("calendar:series:2026-03-04"), all[1].forms.includes("calendar:series:2026-03-05")], ["calendar:series_20260304:2026-03-04", true, true], "the series or the one, in either time zone");
  const { items } = await g.preview("calendar", all, { from: FROM, to: TO });
  assert.deepEqual([items[0].date, items[0].all_day, items[1].repeats], ["2026-03-06", true, true]);
  const dinner = items[2] as any;
  assert.deepEqual([dinner.title, dinner.place, dinner.with, dinner.answer], ["Dinner (link left out)", "Pine Lake", ["Theo Marsh", "priya@example.com"], "not answered"]);
  assert.ok(dinner.description.startsWith("Bring wine") && dinner.description.length < 1_020);
  assert.equal(await g.older("calendar", FROM), false, "what's left out doesn't count as older");
  assert.equal(await g.older("calendar", TO), true);
});

test("google: whether earlier refs are this account's", async () => {
  const google = new FakeGoogle();
  google.mail = [{ id: "mine", at: day(1), subject: "x" }];
  google.events = [{ id: "a", start: { date: "2026-03-01" } }, { id: "b", start: { date: "2026-03-01" }, calendar: "club" }];
  const g = reader(google);
  assert.equal(await g.knows("gmail", ["gmail:gone", "gmail:mine"]), true, "one is enough");
  assert.equal(await g.knows("gmail", ["gmail:gone"]), false);
  const refs = (...ids: string[]) => ids.map((id) => `calendar:${id}:2026-03-01`);
  assert.equal(await g.knows("calendar", refs("a", "b", "x")), true);
  assert.equal(await g.knows("calendar", refs("a", "x")), false, "a shared invitation isn't enough");
  google.fail = () => 500;
  await assert.rejects(g.knows("gmail", ["gmail:mine"]), /too busy/, "not being able to look isn't a no");
});

test("google: a person becomes the vCard an export would have", async () => {
  const google = new FakeGoogle();
  google.people = [
    { names: [{ displayName: "Priya Raman", givenName: "Priya", familyName: "Raman" }], emailAddresses: [{ value: "priya@example.com", type: "home" }], phoneNumbers: [{ value: "+1 555 555 0100", type: "mobile" }, { value: "+1 555 555 0101", type: "Boat" }],
      birthdays: [{ date: { month: 4, day: 2 } }], biographies: [{ value: "Tea; not coffee,\nnever milk" }], memberships: [{ contactGroupMembership: { contactGroupResourceName: "contactGroups/x" } }], urls: [{ value: "https://example.com/priya" }] },
    { names: [{ displayName: "Theo Marsh" }, { displayName: "From a profile", metadata: { source: { type: "PROFILE" } } }] }, { names: [{ displayName: "Lee Park" }] },
  ];
  const cards = await reader(google).vcards();
  assert.equal(cards.length, 3, "every page");
  const [priya] = parseVcards(cards[0]);
  assert.deepEqual([priya.name, priya.birthday, priya.note, priya.groups], ["Priya Raman", "--04-02", "Tea; not coffee,\nnever milk", ["Chess Club"]], "labels past the first page too");
  assert.ok(!cards[0].includes("UID"));
  assert.equal(personVcard({ names: [{ displayName: "A\r\nEND:VCARD" }] }, new Map()).split("\r\n").filter((l) => l === "END:VCARD").length, 1, "no value ends the card");
});
