import { test } from "node:test";
import assert from "node:assert/strict";
import { interviewAgenda, monthGaps } from "../src/core/interview.ts";
import { isGapFollowUp } from "../src/core/vault.ts";
import { tempVault } from "./helpers.ts";

test("follow-ups that ask to fill in the story are gaps", () => {
  for (const t of ["Add details after the trip", "Fill in the rest later", "Write up the wedding", "add more detail about the move"]) assert.equal(isGapFollowUp(t), true, t);
  for (const t of ["Export the MTRAS Meetup member list", "Set a date with Scott", "Call the vet"]) assert.equal(isGapFollowUp(t), false, t);
});

test("month gaps: empty runs between the first entry and now", () => {
  const iv = (s: string, e = s) => ({ start: `${s}T00:00:00`, end: `${e}T23:59:59` });
  const gaps = monthGaps([iv("2026-01-15"), iv("2026-02-01"), iv("2026-06-10", "2026-07-02")], "2026-10-04T09:00:00-05:00");
  assert.deepEqual(gaps, [
    { from: "2026-03", to: "2026-05", months: 3 },
    { from: "2026-08", to: "2026-10", months: 3 },
  ]);
  assert.deepEqual(monthGaps([iv("2026-09-01")], "2026-10-04T09:00:00-05:00"), [], "the current month alone isn't a gap");
});

test("interview agenda: to-dos, timeline gaps, unknown people, low-confidence entries", async () => {
  const v = await tempVault();
  await v.upsertTopic({ type: "people", slug: "scott", title: "Scott" });
  await v.upsertTopic({ type: "people", slug: "mom", title: "Mom", fields: { relationship: "mother" } });
  await v.createEntry({ title: "Hike", occurred: "2025-01-10", people: ["scott", "mom"] });
  await v.createEntry({ title: "Lunch", occurred: "2025-02-10", people: ["scott"] });
  const unsure = await v.createEntry({ title: "Maybe a concert", occurred: "2025-09-01", confidence: "low", author: "agent", review: "pending" });
  await v.createEntry({ title: "Unsure but asked", occurred: "2025-09-02", confidence: "low", follow_ups: ["Fill in who was there"] });
  await v.todos.add({ todo_type: "question", title: "Who is Scott?", author: "agent" });
  await v.todos.add({ todo_type: "task", title: "Renew passport", due: "2020-01-01" });
  await v.todos.add({ todo_type: "gap", title: "Spring 2025", gap_from: "2025-03", gap_to: "2025-05" });

  const a = await interviewAgenda(v);
  assert.deepEqual(a.due_tasks.items.map((t) => t.title), ["Renew passport"]);
  assert.equal(a.questions.total, 1);
  assert.equal(a.gaps.total, 2);
  assert.deepEqual(a.people_missing_relationship.items, [{ slug: "scott", title: "Scott", mentions: 2 }]);
  assert.deepEqual(a.low_confidence_entries.items.map((e) => e.id), [unsure.id], "the entry with an open to-do is already covered");
  assert.equal(a.pending_review, 1);
  // Mar–May 2025 is covered by the gap to-do; Jun–Aug 2025 is not.
  assert.equal(a.timeline_gaps.items.some((g) => g.from === "2025-03"), false);
  assert.ok(a.timeline_gaps.items.some((g) => g.from === "2025-06" && g.to === "2025-08"));
});
