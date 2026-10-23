// Workouts from a strength-training app's export (Caliber's CSV, emailed from Menu > My Account),
// dropped in the vault's inbox/ folder and turned into journal entries.
//
//   <vault>/inbox/<name>.csv     the export, one row per set (or per exercise), left where it is
//
// Each workout becomes one entry: its exercises and sets in the text, and one `activity` item with
// its minutes and, when the export has them, the app's calories (kcal_basis: device). An entry's
// source (caliber:<day>:<workout>) marks it imported, so importing a newer export of the same
// history only adds the workouts that are new. A workout on a day an exercise plan is due checks
// that plan off with what was actually done instead, so it isn't counted twice.
//
// Caliber doesn't publish the export's columns, so they're found by name: a date and an exercise
// are needed; workout name, set, weight, reps, duration, distance, calories and notes are used
// when there.
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { INBOX_DIR } from "./photos.ts";
import { healthUnits, type ActivityInput } from "./health.ts";
import { localIso, normalizeDate } from "./time.ts";
import { slugify } from "./util.ts";
import type { PlanDue } from "./plans.ts";
import type { LocalVault } from "./vault.ts";

export const WORKOUT_SOURCE = "caliber";

export class WorkoutError extends Error {}

export interface WorkoutSet {
  weight?: number;
  unit?: string;
  reps?: number;
  seconds?: number;
  distance?: number;
  distance_unit?: string;
}

export interface WorkoutExercise {
  name: string;
  sets: WorkoutSet[];
  notes?: string[];
}

export interface Workout {
  /** The day it was on (YYYY-MM-DD) and, when the export says, when it started. */
  day: string;
  at?: string;
  name: string;
  minutes?: number;
  kcal?: number;
  exercises: WorkoutExercise[];
  /** caliber:<day>:<workout>, on the entry it becomes. */
  ref: string;
}

// --- Reading the export ---------------------------------------------------------------------

type Field = "date" | "end" | "workout" | "exercise" | "set" | "sets" | "weight" | "reps" | "duration" | "workout_duration" | "distance" | "calories" | "notes";

/** Each field's column names (lowercase, units and punctuation dropped), most likely first. */
const COLUMNS: [Field, RegExp][] = [
  ["date", /^(date|workout date|day|date time|datetime|timestamp|start|start time|start date|started|started at|workout start|workout start time|completed|completed at|performed at)$/],
  ["end", /^(end|end time|ended|ended at|finished|finished at|workout end|workout end time)$/],
  ["workout", /^(workout|workout name|workout title|routine|routine name|session|session name|title|plan|program day)$/],
  ["exercise", /^(exercise|exercise name|exercise title|movement|lift|activity|cardio|cardio type)$/],
  ["set", /^(set|set number|set no|set index|set order)$/],
  ["sets", /^(sets|number of sets|num sets|set count)$/],
  ["weight", /^(weight|load|weight lifted|resistance)$/],
  ["reps", /^(reps|rep|repetitions|rep count|number of reps|num reps)$/],
  ["workout_duration", /^(workout duration|total duration|total time|workout time|session duration)$/],
  ["duration", /^(duration|time|elapsed|elapsed time|moving time|set duration)$/],
  ["distance", /^(distance)$/],
  ["calories", /^(calories|kcal|cal|active calories|calories burned|energy|active energy)$/],
  ["notes", /^(notes|note|comment|comments)$/],
];

const UNIT = /\b(lbs?|kgs?|mi|miles?|km|kilometers?|meters?|m|yds?|yards?|min|mins|minutes?|s|secs?|seconds?|hrs?|hours?|kcal)\b/;

interface Column { index: number; unit?: string }

/** The export's rows as text cells (quoted fields, "" escapes, CRLF and a leading BOM handled). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const s = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && !cell.trim()) { cell = ""; quoted = true; }
    else if (c === ",") { row.push(cell.trim()); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(cell.trim());
      if (row.some(Boolean)) rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  row.push(cell.trim());
  if (row.some(Boolean)) rows.push(row);
  return rows;
}

/** "Weight (lbs)" → {base: "weight", unit: "lb"}; "duration_sec" → {base: "duration", unit: "s"}. */
function header(raw: string): { base: string; unit?: string } {
  let h = raw.toLowerCase().replace(/[_\-./#]+/g, " ");
  let unit: string | undefined;
  const paren = /\(([^)]*)\)|\[([^\]]*)\]/.exec(h);
  if (paren) {
    unit = (paren[1] ?? paren[2]).trim();
    h = h.replace(paren[0], " ");
  }
  const words = h.split(/\s+/).filter(Boolean);
  if (!unit && words.length > 1 && UNIT.test(words.at(-1)!) && UNIT.exec(words.at(-1)!)![0] === words.at(-1)) unit = words.pop();
  return { base: words.join(" "), unit: unit ? canonicalUnit(unit) : undefined };
}

function canonicalUnit(u: string): string {
  const v = u.toLowerCase().trim();
  if (/^(lbs?|pounds?)$/.test(v)) return "lb";
  if (/^(kgs?|kilograms?)$/.test(v)) return "kg";
  if (/^(mi|miles?)$/.test(v)) return "mi";
  if (/^(km|kilometers?)$/.test(v)) return "km";
  if (/^(m|meters?)$/.test(v)) return "m";
  if (/^(yds?|yards?)$/.test(v)) return "yd";
  if (/^(min|mins|minutes?)$/.test(v)) return "min";
  if (/^(s|secs?|seconds?)$/.test(v)) return "s";
  if (/^(hrs?|hours?)$/.test(v)) return "h";
  return v;
}

function columns(head: string[]): Partial<Record<Field, Column>> {
  const out: Partial<Record<Field, Column>> = {};
  const parsed = head.map(header);
  for (const [field, re] of COLUMNS) {
    const index = parsed.findIndex((h, i) => re.test(h.base) && !Object.values(out).some((c) => c!.index === i));
    if (index >= 0) out[field] = { index, unit: parsed[index].unit };
  }
  return out;
}

/** A date cell → its day and, when it has a time, the local moment. */
export function parseWhen(raw: string): { day: string; at?: string } | undefined {
  const v = raw.trim();
  if (!v) return undefined;
  const iso = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?)?$/i.exec(v);
  if (iso) {
    if (!iso[2]) return { day: iso[1] };
    const at = normalizeDate(`${iso[1]}T${iso[2].padStart(2, "0")}:${iso[3]}:${iso[4] ?? "00"}${iso[5] ? iso[5].toUpperCase() : ""}`);
    return { day: at.slice(0, 10), at };
  }
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})(?:,?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?)?$/i.exec(v);
  if (us) {
    const y = us[3].length === 2 ? `20${us[3]}` : us[3];
    const day = `${y}-${us[1].padStart(2, "0")}-${us[2].padStart(2, "0")}`;
    if (!us[4]) return { day };
    let h = Number(us[4]);
    if (us[7]) h = (h % 12) + (us[7].toLowerCase() === "pm" ? 12 : 0);
    const at = normalizeDate(`${day}T${String(h).padStart(2, "0")}:${us[5]}:${us[6] ?? "00"}`);
    return { day, at };
  }
  const t = Date.parse(v);
  if (Number.isNaN(t)) return undefined;
  const at = localIso(new Date(t));
  return /\d:\d\d/.test(v) ? { day: at.slice(0, 10), at } : { day: at.slice(0, 10) };
}

/** A duration cell → minutes: "45", "45:12", "1:05:00", "1h 5m", "90 s", "PT45M". */
export function parseMinutes(raw: string, unit?: string): number | undefined {
  const v = raw.trim().toLowerCase();
  // A time of day ("6:30 PM") isn't a duration.
  if (!v || /\d\s*(am|pm)$/.test(v)) return undefined;
  const clock = /^(?:(\d+):)?(\d{1,2}):(\d{2})(?:\.\d+)?$/.exec(v);
  if (clock) return (Number(clock[1] ?? 0) * 3600 + Number(clock[2]) * 60 + Number(clock[3])) / 60;
  const iso = /^pt(?:(\d+(?:\.\d+)?)h)?(?:(\d+(?:\.\d+)?)m)?(?:(\d+(?:\.\d+)?)s)?$/.exec(v);
  if (iso && v !== "pt") return Number(iso[1] ?? 0) * 60 + Number(iso[2] ?? 0) + Number(iso[3] ?? 0) / 60;
  const parts = [...v.matchAll(/(\d+(?:\.\d+)?)\s*(h|hr|hrs|hours?|m|min|mins|minutes?|s|sec|secs|seconds?)\b/g)];
  if (parts.length) {
    return parts.reduce((sum, [, n, u]) => sum + Number(n) * (u.startsWith("h") ? 60 : u.startsWith("s") ? 1 / 60 : 1), 0);
  }
  const n = num(v);
  if (n === undefined) return undefined;
  if (unit === "s") return n / 60;
  if (unit === "h") return n * 60;
  if (unit === "min") return n;
  // No unit said: a big bare number is seconds (no workout or set runs 300+ minutes).
  return n >= 300 ? n / 60 : n;
}

function num(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const m = /-?\d+(?:[.,]\d+)?/.exec(raw.replace(/,(?=\d{3}\b)/g, ""));
  if (!m) return undefined;
  const n = Number(m[0].replace(",", "."));
  return Number.isFinite(n) ? n : undefined;
}

/** The workouts in an export, oldest first. Throws, naming the columns it found, when there's no date or exercise column. */
export function parseWorkouts(text: string, opts: { unit?: "lb" | "kg" } = {}): Workout[] {
  const rows = parseCsv(text);
  if (!rows.length) throw new WorkoutError("The file is empty.");
  const col = columns(rows[0]);
  if (!col.date || !col.exercise) {
    throw new WorkoutError(`This doesn't look like a workout export: it needs a date and an exercise column (found: ${rows[0].join(", ") || "none"}).`);
  }
  const weightUnit = col.weight?.unit === "kg" || col.weight?.unit === "lb" ? col.weight.unit : opts.unit ?? "lb";
  const cell = (r: string[], f: Field) => (col[f] ? r[col[f]!.index]?.trim() || undefined : undefined);

  interface Group { w: Workout; durations: number[]; calories: number[]; ends: string[]; total?: number; order: number }
  const groups = new Map<string, Group>();
  for (const r of rows.slice(1)) {
    const when = parseWhen(cell(r, "date") ?? "");
    const exercise = cell(r, "exercise");
    if (!when || !exercise) continue;
    const name = cell(r, "workout") ?? "";
    const key = `${when.day}\u0000${name.toLowerCase()}`;
    let g = groups.get(key);
    if (!g) {
      g = { w: { day: when.day, name, exercises: [], ref: "" }, durations: [], calories: [], ends: [], order: groups.size };
      groups.set(key, g);
    }
    if (when.at && (!g.w.at || when.at < g.w.at)) g.w.at = when.at;
    const end = parseWhen(cell(r, "end") ?? "")?.at;
    if (end) g.ends.push(end);

    let ex = g.w.exercises.find((e) => e.name.toLowerCase() === exercise.toLowerCase());
    if (!ex) g.w.exercises.push((ex = { name: exercise, sets: [] }));
    const minutes = parseMinutes(cell(r, "duration") ?? "", col.duration?.unit);
    if (minutes !== undefined) g.durations.push(minutes);
    const total = parseMinutes(cell(r, "workout_duration") ?? "", col.workout_duration?.unit);
    if (total !== undefined) g.total = Math.max(g.total ?? 0, total);
    const kcal = num(cell(r, "calories"));
    if (kcal !== undefined) g.calories.push(kcal);
    const note = cell(r, "notes");
    if (note && !ex.notes?.includes(note)) (ex.notes ??= []).push(note);

    const weight = num(cell(r, "weight"));
    const distance = num(cell(r, "distance"));
    const set: WorkoutSet = prune({
      weight: weight ? weight : undefined,
      unit: weight ? weightUnit : undefined,
      reps: num(cell(r, "reps")),
      seconds: minutes !== undefined && col.duration ? Math.round(minutes * 60) : undefined,
      distance: distance ? distance : undefined,
      distance_unit: distance ? col.distance?.unit ?? (healthUnits() === "metric" ? "km" : "mi") : undefined,
    });
    if (!Object.keys(set).length) continue;
    const count = Math.max(1, Math.min(50, Math.round(num(cell(r, "sets")) ?? 1)));
    for (let i = 0; i < count; i++) ex.sets.push({ ...set });
  }

  const out: Workout[] = [];
  for (const g of groups.values()) {
    const w = g.w;
    // A duration or calorie count repeated on every row is the workout's; otherwise each row's adds up.
    const same = (xs: number[]) => xs.length > 0 && xs.every((x) => Math.abs(x - xs[0]) < 1e-6);
    const span = w.at && g.ends.length ? (Date.parse(g.ends.sort().at(-1)!) - Date.parse(w.at)) / 60000 : undefined;
    const fromRows = g.durations.length ? (same(g.durations) && g.durations.length > 1 ? g.durations[0] : sum(g.durations)) : undefined;
    const minutes = g.total ?? (span && span > 0 ? span : undefined) ?? fromRows;
    if (minutes) w.minutes = Math.round(minutes);
    // Per-set times on a repeated workout duration column aren't per-set: drop them.
    if (fromRows !== undefined && same(g.durations) && g.durations.length > 1) for (const e of w.exercises) for (const s of e.sets) delete s.seconds;
    const kcal = g.calories.length ? (same(g.calories) && g.calories.length > 1 ? g.calories[0] : sum(g.calories)) : undefined;
    if (kcal) w.kcal = Math.round(kcal);
    if (!w.name) w.name = w.exercises.length === 1 ? w.exercises[0].name : "Workout";
    w.ref = `${WORKOUT_SOURCE}:${w.day}:${slugify(w.name) || "workout"}`;
    out.push(w);
  }
  return out.sort((a, b) => (a.at ?? a.day).localeCompare(b.at ?? b.day));
}

function sum(xs: number[]): number {
  return xs.reduce((a, b) => a + b, 0);
}

// --- Writing it down ------------------------------------------------------------------------

/** Did it have sets of weights or reps (strength), or only time and distance (cardio)? */
function isStrength(w: Workout): boolean {
  return w.exercises.some((e) => e.sets.some((s) => s.weight !== undefined || s.reps !== undefined));
}

/** What the workout logs: one activity, named so its MET estimate fits (lifting, or the cardio done). */
export function workoutActivity(w: Workout): ActivityInput {
  const name = isStrength(w)
    ? `Strength training${w.name && w.name !== "Workout" ? `: ${w.name}` : ""}`
    : w.exercises.length === 1 ? w.exercises[0].name : w.name;
  return prune({ name, minutes: w.minutes, kcal: w.kcal, kcal_basis: w.kcal !== undefined ? "device" as const : undefined, at: w.at });
}

function fmt(n: number): string {
  return String(Math.round(n * 100) / 100);
}

function setText(s: WorkoutSet): string {
  const parts: string[] = [];
  if (s.reps !== undefined && s.weight !== undefined) parts.push(`${fmt(s.weight)} ${s.unit} × ${fmt(s.reps)}`);
  else if (s.reps !== undefined) parts.push(`${fmt(s.reps)} reps`);
  else if (s.weight !== undefined) parts.push(`${fmt(s.weight)} ${s.unit}`);
  if (s.distance !== undefined) parts.push(`${fmt(s.distance)} ${s.distance_unit}`);
  if (s.seconds !== undefined) parts.push(s.seconds >= 120 ? `${fmt(s.seconds / 60)} min` : `${s.seconds} s`);
  return parts.join(" · ");
}

/** "135 lb × 8 (3 sets), 155 lb × 6": the same set in a row is said once with its count. */
export function setsText(sets: WorkoutSet[]): string {
  const runs: { text: string; n: number }[] = [];
  for (const s of sets) {
    const text = setText(s);
    if (!text) continue;
    if (runs.at(-1)?.text === text) runs.at(-1)!.n++;
    else runs.push({ text, n: 1 });
  }
  return runs.map((r) => (r.n > 1 ? `${r.text} (${r.n} sets)` : r.text)).join(", ");
}

export function workoutBody(w: Workout, plan?: string): string {
  const head = [`Caliber workout: ${w.name}`, w.minutes ? `${w.minutes} min` : "", w.kcal ? `${w.kcal} kcal` : ""].filter(Boolean).join(" · ");
  const lines = w.exercises.map((e) => {
    const sets = setsText(e.sets);
    return `- ${e.name}${sets ? `: ${sets}` : ""}${e.notes?.length ? ` (${e.notes.join("; ")})` : ""}`;
  });
  return [head, "", ...lines, ...(plan ? ["", `Checked off the plan "${plan}".`] : [])].join("\n");
}

// --- Importing ------------------------------------------------------------------------------

export interface WorkoutImportResult {
  file: string;
  dry_run: boolean;
  found: number;
  imported: number;
  duplicates: number;
  plans_checked: number;
  /** The newest workouts first (at most 50). */
  workouts: { day: string; name: string; exercises: number; minutes?: number; kcal?: number; status: "new" | "imported" | "duplicate"; entry?: string; plan?: string }[];
  warnings: string[];
}

/** The workout exports in the vault's inbox/ (CSV files, newest first). */
export async function workoutFiles(vault: LocalVault): Promise<{ path: string; bytes: number; modified: string }[]> {
  const dir = vault.p(INBOX_DIR);
  const out: { path: string; bytes: number; modified: string }[] = [];
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    if (name.startsWith(".") || path.extname(name).toLowerCase() !== ".csv") continue;
    const s = await stat(path.join(dir, name)).catch(() => null);
    if (s?.isFile()) out.push({ path: `${INBOX_DIR}/${name}`, bytes: s.size, modified: new Date(s.mtimeMs).toISOString() });
  }
  return out.sort((a, b) => b.modified.localeCompare(a.modified));
}

/** inbox/<name>.csv, and nothing outside the inbox. */
function inboxFile(vault: LocalVault, rel: string): string {
  const posix = rel.replace(/\\/g, "/").replace(/^\.\//, "");
  const name = posix.startsWith(`${INBOX_DIR}/`) ? posix.slice(INBOX_DIR.length + 1) : posix;
  if (!name || name.includes("/") || name.startsWith(".") || path.extname(name).toLowerCase() !== ".csv") {
    throw new WorkoutError(`"${rel}" isn't a CSV file in the vault's inbox/ folder.`);
  }
  return `${INBOX_DIR}/${name}`;
}

const words = (s: string) => new Set(s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2));

/** The exercise plan a workout on its day stands for: one not skipped, the closest by name, else the first. */
function matchPlan(w: Workout, due: PlanDue[], taken: Set<string>): PlanDue | undefined {
  const open = due.filter((d) => d.kind === "exercise" && d.status !== "skipped" && !taken.has(`${w.day} ${d.plan} ${d.slot}`));
  if (!open.length) return undefined;
  const mine = words(`${w.name} ${w.exercises.map((e) => e.name).join(" ")}`);
  const score = (d: PlanDue) => [...words(`${d.name ?? ""} ${d.detail ?? ""} ${d.plan}`)].filter((x) => mine.has(x)).length;
  // Not done yet beats done (a check-off by hand, which the import then corrects), then the name, then the time.
  return [...open].sort((a, b) => Number(!!a.status) - Number(!!b.status) || score(b) - score(a))[0];
}

/**
 * Imports a workout export from the inbox (default: the newest CSV there). Workouts already imported
 * are skipped. `from`/`to` (YYYY-MM-DD) limit the days; dry_run says what would happen.
 */
export async function importWorkouts(
  vault: LocalVault,
  q: { file?: string; from?: string; to?: string; dry_run?: boolean; tags?: string[] } = {},
): Promise<WorkoutImportResult> {
  let rel: string;
  if (q.file) rel = inboxFile(vault, q.file);
  else {
    const newest = (await workoutFiles(vault))[0];
    if (!newest) throw new WorkoutError("No workout export in the vault's inbox/ folder. In Caliber, Menu > My Account > export your workout data, then save the emailed CSV into inbox/.");
    rel = newest.path;
  }
  const text = await readFile(vault.p(rel), "utf8").catch(() => {
    throw new WorkoutError(`No file ${rel}.`);
  });
  const all = parseWorkouts(text, { unit: healthUnits() === "metric" ? "kg" : "lb" });
  const picked = all.filter((w) => (!q.from || w.day >= q.from) && (!q.to || w.day <= q.to));
  const result: WorkoutImportResult = { file: rel, dry_run: !!q.dry_run, found: picked.length, imported: 0, duplicates: 0, plans_checked: 0, workouts: [], warnings: [] };
  const taken = new Set<string>();
  const dueByDay = new Map<string, PlanDue[]>();

  for (const w of picked) {
    const row: WorkoutImportResult["workouts"][number] = prune({ day: w.day, name: w.name, exercises: w.exercises.length, minutes: w.minutes, kcal: w.kcal, status: "new" as const });
    const existing = vault.findBySource(w.ref)[0];
    if (existing) {
      result.duplicates++;
      result.workouts.push({ ...row, status: "duplicate", entry: existing.id });
      continue;
    }
    if (!dueByDay.has(w.day)) dueByDay.set(w.day, await vault.plans.due(w.day));
    const plan = matchPlan(w, dueByDay.get(w.day)!, taken);
    if (plan) {
      taken.add(`${w.day} ${plan.plan} ${plan.slot}`);
      row.plan = plan.plan;
    }
    if (q.dry_run) {
      result.workouts.push(row);
      continue;
    }

    const activity = workoutActivity(w);
    if (plan) {
      // The plan's own minutes stand in when the export has none, so its calories can be worked out.
      const planned = vault.plans.get(plan.plan)?.meta.activity;
      await vault.plans.check({ plan: plan.plan, day: w.day, slot: plan.slot, status: "done", activity: { ...activity, minutes: activity.minutes ?? planned?.minutes } });
      result.plans_checked++;
    }
    const written = await vault.createEntry({
      title: `Workout: ${w.name}`,
      body: workoutBody(w, plan?.name ?? plan?.plan),
      occurred: w.at ?? w.day,
      occurred_precision: w.at ? undefined : "day",
      tags: q.tags ?? ["fitness"],
      sources: [{ type: WORKOUT_SOURCE, ref: w.ref, title: `Caliber export (${path.basename(rel)})` }],
      activity: plan ? undefined : [activity],
      author: "agent",
      confidence: "high",
    });
    result.warnings.push(...written.warnings);
    result.imported++;
    result.workouts.push({ ...row, status: "imported", entry: written.id });
  }
  result.workouts = result.workouts.reverse().slice(0, 50);
  result.warnings = [...new Set(result.warnings)];
  return result;
}

function prune<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null)) as T;
}
