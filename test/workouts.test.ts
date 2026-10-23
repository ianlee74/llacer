import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { healthSummary } from "../src/core/health.ts";
import { importWorkouts, parseCsv, parseMinutes, parseWhen, parseWorkouts, setsText } from "../src/core/workouts.ts";
import { indexPathOf, tempVault } from "./helpers.ts";

const SERVER = fileURLToPath(new URL("../src/mcp/server.ts", import.meta.url));

// Caliber doesn't publish its export's columns: a per-set layout like this is what the importer expects.
const EXPORT = [
  "Date,Workout Name,Exercise Name,Set,Weight (lbs),Reps,Duration,Calories,Notes",
  "2026-10-19 06:05:00,Upper Body,Bench Press,1,135,8,48:00,310,",
  "2026-10-19 06:05:00,Upper Body,Bench Press,2,135,8,48:00,310,",
  "2026-10-19 06:05:00,Upper Body,Bench Press,3,155,6,48:00,310,\"felt strong, add 5\"",
  "2026-10-19 06:05:00,Upper Body,Pull Up,1,,10,48:00,310,",
  "2026-10-21 18:30:00,Lower Body,Back Squat,1,185,5,40:00,,",
  "2026-10-21 18:30:00,Lower Body,Back Squat,2,185,5,40:00,,",
].join("\r\n");

const LATER = EXPORT + "\r\n2026-10-22 06:10:00,Upper Body,Overhead Press,1,95,8,35:00,220,\r\n";

async function drop(v: { p: (...s: string[]) => string }, name: string, text: string) {
  await mkdir(v.p("inbox"), { recursive: true });
  await writeFile(v.p("inbox", name), text);
}

test("workouts: CSV cells, dates and durations", () => {
  assert.deepEqual(parseCsv('\uFEFFa,"b, ""c""",d\r\n\r\n1,2,3'), [["a", 'b, "c"', "d"], ["1", "2", "3"]]);
  assert.deepEqual(parseWhen("2026-10-19"), { day: "2026-10-19" });
  assert.match(parseWhen("2026-10-19 06:05")!.at!, /^2026-10-19T06:05:00[+-]\d\d:\d\d$/);
  assert.equal(parseWhen("10/19/2026 6:05 PM")!.at!.slice(0, 16), "2026-10-19T18:05");
  assert.equal(parseWhen("nonsense"), undefined);
  assert.equal(parseMinutes("48:00"), 48);
  assert.equal(parseMinutes("1:05:00"), 65);
  assert.equal(parseMinutes("1h 5m"), 65);
  assert.equal(parseMinutes("PT45M"), 45);
  assert.equal(parseMinutes("90", "s"), 1.5);
  assert.equal(parseMinutes("2700"), 45, "a big bare number is seconds");
  assert.equal(parseMinutes("6:30 PM"), undefined, "a time of day isn't a duration");
  assert.equal(setsText([{ weight: 135, unit: "lb", reps: 8 }, { weight: 135, unit: "lb", reps: 8 }, { weight: 155, unit: "lb", reps: 6 }]), "135 lb × 8 (2 sets), 155 lb × 6");
});

test("workouts: an export's rows become workouts", () => {
  const ws = parseWorkouts(EXPORT);
  assert.equal(ws.length, 2);
  const [up, low] = ws;
  assert.equal(up.name, "Upper Body");
  assert.equal(up.ref, "caliber:2026-10-19:upper-body");
  assert.equal(up.minutes, 48, "a duration on every row is the workout's");
  assert.equal(up.kcal, 310);
  assert.deepEqual(up.exercises.map((e) => e.name), ["Bench Press", "Pull Up"]);
  assert.equal(up.exercises[0].sets.length, 3);
  assert.equal(up.exercises[0].sets[0].seconds, undefined, "not a per-set time");
  assert.deepEqual(up.exercises[0].notes, ["felt strong, add 5"]);
  assert.deepEqual(up.exercises[1].sets, [{ reps: 10 }], "bodyweight: no weight");
  assert.equal(low.kcal, undefined);

  // A cardio-only export with per-row times and other column names.
  const cardio = parseWorkouts("workout_date,exercise,duration_sec,distance (mi)\n10/20/2026,Treadmill Run,1800,3.1\n");
  assert.equal(cardio[0].name, "Treadmill Run");
  assert.equal(cardio[0].minutes, 30);
  assert.deepEqual(cardio[0].exercises[0].sets, [{ seconds: 1800, distance: 3.1, distance_unit: "mi" }]);

  assert.throws(() => parseWorkouts("Name,Value\nx,1\n"), /needs a date and an exercise column \(found: Name, Value\)/);
});

test("workouts: importing from the inbox, then a newer export adds only what's new", async () => {
  const v = await tempVault();
  await assert.rejects(importWorkouts(v), /No workout export/);
  await drop(v, "caliber.csv", EXPORT);

  const dry = await importWorkouts(v, { dry_run: true });
  assert.equal(dry.found, 2);
  assert.equal(dry.imported, 0);
  assert.equal(v.findBySource("caliber:2026-10-19:upper-body").length, 0, "a dry run writes nothing");

  const r = await importWorkouts(v);
  assert.equal(r.file, "inbox/caliber.csv");
  assert.equal(r.imported, 2);
  const [hit] = v.findBySource("caliber:2026-10-19:upper-body");
  const e = await v.loadEntry(hit.id);
  assert.equal(e.meta.title, "Workout: Upper Body");
  assert.match(e.meta.occurred, /^2026-10-19T06:05/);
  assert.deepEqual(e.meta.activity, [{ name: "Strength training: Upper Body", minutes: 48, kcal: 310, kcal_basis: "device", at: e.meta.occurred }]);
  assert.match(e.body, /- Bench Press: 135 lb × 8 \(2 sets\), 155 lb × 6 \(felt strong, add 5\)/);
  assert.match(e.body, /- Pull Up: 10 reps/);
  const squat = await v.loadEntry(v.findBySource("caliber:2026-10-21:lower-body")[0].id);
  assert.equal(squat.meta.activity![0].kcal_basis, "met", "no calories in the export: worked out from METs");

  await drop(v, "caliber-2.csv", LATER);
  const again = await importWorkouts(v, { file: "inbox/caliber-2.csv" });
  assert.equal(again.duplicates, 2);
  assert.equal(again.imported, 1);
  assert.equal(again.workouts[0].name, "Upper Body");
  assert.equal(again.workouts[0].day, "2026-10-22", "newest first");
  await assert.rejects(importWorkouts(v, { file: "../secrets.csv" }), /isn't a CSV file in the vault's inbox/);
  await assert.rejects(importWorkouts(v, { file: "inbox/notes.txt" }), /isn't a CSV file/);

  const only = await importWorkouts(v, { from: "2026-10-21", to: "2026-10-21", dry_run: true });
  assert.equal(only.found, 1);
});

test("workouts: a workout on a planned day checks the plan off instead of logging it twice", async () => {
  const v = await tempVault();
  await v.plans.set({ kind: "exercise", name: "Upper body", times: [{ at: "06:00", days: ["mon", "thu"] }], from: "2026-10-01", activity: { name: "weight lifting", minutes: 45 } });
  await v.plans.set({ kind: "exercise", name: "Leg day", times: [{ at: "18:00", days: ["mon", "wed"] }], from: "2026-10-01", activity: { name: "weight lifting", minutes: 40 } });
  // Checked off by hand on Thursday before the export arrived: the import corrects it, not adds to it.
  await v.plans.check({ plan: "upper-body", day: "2026-10-22" });
  await drop(v, "caliber.csv", LATER);

  const dry = await importWorkouts(v, { dry_run: true });
  assert.deepEqual(dry.workouts.map((w) => `${w.day} ${w.plan ?? "-"}`), ["2026-10-22 upper-body", "2026-10-21 leg-day", "2026-10-19 upper-body"], "Monday's upper body workout matches its plan by name, not Leg day");

  const r = await importWorkouts(v);
  assert.equal(r.imported, 3);
  assert.equal(r.plans_checked, 3);
  const mon = await v.loadEntry(v.findBySource("caliber:2026-10-19:upper-body")[0].id);
  assert.equal(mon.meta.activity, undefined, "the plan's check-off counts it");
  assert.match(mon.body, /Checked off the plan "Upper body"/);

  const due = await v.plans.due("2026-10-19");
  assert.deepEqual(due.map((d) => `${d.plan} ${d.status ?? "open"}`), ["upper-body done", "leg-day open"]);
  const s = await healthSummary(v, { from: "2026-10-19", to: "2026-10-22" });
  const day = (d: string) => s.days.find((x) => x.day === d)!;
  assert.equal(day("2026-10-19").exercise_kcal, 310, "Caliber's calories, once");
  assert.equal(day("2026-10-19").exercise_minutes, 48);
  assert.equal(day("2026-10-21").exercise_minutes, 40, "Wednesday's Lower Body checks off Leg day");
  assert.equal(day("2026-10-22").exercise_kcal, 220, "the hand check-off was replaced, not added to");
  assert.equal(day("2026-10-22").exercise_minutes, 35);
});

test("MCP: workout_import lists and imports the inbox's exports", async () => {
  const v = await tempVault();
  await drop(v, "caliber.csv", EXPORT);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [SERVER], env: { ...process.env, LLACER_VAULT: v.root, LLACER_INDEX: indexPathOf(v) } as any }));
  const call = async (name: string, args: any = {}) => {
    const res: any = await client.callTool({ name, arguments: args });
    if (res.isError) throw new Error(res.content[0].text);
    return JSON.parse(res.content[0].text);
  };
  try {
    assert.deepEqual((await call("workout_import", { action: "list" })).files.map((f: any) => f.path), ["inbox/caliber.csv"]);
    assert.match((await call("photo_inbox")).photos[0].problem, /workout_import/);
    const r = await call("workout_import", {});
    assert.equal(r.imported, 2);
    assert.equal((await call("workout_import", {})).duplicates, 2);
  } finally {
    await client.close();
  }
});
