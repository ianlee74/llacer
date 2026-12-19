// Health plans: what you mean to eat, take and do, on which days and at what times, and what was
// checked off. One markdown file per plan under plans/; the check-offs by month under plans/log/.
//
//   plans/<slug>.md            a plan: kind (meal | supplement | medication | exercise), its times, and
//                              what it logs when checked off (foods for a meal or supplement, an
//                              activity for exercise); the body holds notes ("bench 3×8, rows 3×10")
//   plans/log/<YYYY-MM>.json   check-offs by day: { "2026-10-23": [{ plan, slot, at, status, … }] }
//   .llacer/history/plans/<slug>/<stamp>.md   the plan before each change
//
// Meals and supplements are public, like everything else eaten. A medication's name, dose and notes
// are private: they're sealed (age-encrypted) in the file's `sealed` field, so the schedule still
// shows (and can be checked off) while locked, as "a private medication".
//
// A check-off copies what the plan logs at that moment (its foods and amounts, the activity with its
// calories), so later changes to a plan don't rewrite days already done. Health's totals count those
// copies like an entry's intake and activity (see healthSummary).
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { mkdir, readFile, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { decryptText, encryptText } from "./crypto.ts";
import { parseDoc, stringifyDoc } from "./frontmatter.ts";
import { FoodError } from "./foods.ts";
import { normalizeActivity, normalizeIntake, type ActivityInput, type IntakeInput } from "./health.ts";
import { localIso, normalizeDate, today } from "./time.ts";
import { atomicWrite, isGuideFile, safeSlug, slugify, ulid } from "./util.ts";
import { MEALS, type ActivityItem, type IntakeItem, type Meal } from "./types.ts";
import type { History } from "./work.ts";
import type { LocalVault } from "./vault.ts";

export const PLANS_DIR = "plans";
export const PLAN_LOG_DIR = "plans/log";
export const PLAN_KINDS = ["meal", "supplement", "medication", "exercise"] as const;
export type PlanKind = (typeof PLAN_KINDS)[number];
export const PLAN_STATUSES = ["active", "paused"] as const;
export type PlanStatus = (typeof PLAN_STATUSES)[number];
/** Days of the week, Monday first (the week Health's exercise goals use). */
export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type Weekday = (typeof WEEKDAYS)[number];

export class PlanError extends FoodError {}

/** A time of day the plan is due, on some days of the week (every day when `days` is left out). */
export interface PlanTime {
  at: string;
  days?: Weekday[];
}

/** A medication's private part, sealed in the file. */
export interface PlanSecret {
  name: string;
  dose?: string;
  notes?: string;
}

export interface PlanMeta {
  id: string;
  slug: string;
  kind: PlanKind;
  /** A medication's is sealed: "Private medication" stands in for it in the file. */
  name: string;
  status: PlanStatus;
  times: PlanTime[];
  /** A meal's slot (breakfast, lunch…), which its foods count under. */
  meal?: Meal;
  /** A meal's or supplement's foods, from the food library. */
  intake?: IntakeItem[];
  /** "1 tablet", "2 capsules": a supplement's amount as said (a medication's is sealed). */
  dose?: string;
  /** Exercise: what's logged when it's done (calories worked out from METs if not given). */
  activity?: { name: string; minutes?: number; kcal?: number; met?: number };
  /** The first and last day it's due (YYYY-MM-DD). */
  from?: string;
  until?: string;
  /** A medication's name, dose and notes, age-encrypted (base64). */
  sealed?: string;
  created: string;
  updated: string;
}

export interface Plan {
  meta: PlanMeta;
  body: string;
  path: string;
}

/** A plan as shown: a medication's sealed part opened while unlocked, or `locked` while not. */
export interface PlanView extends PlanMeta {
  notes?: string;
  locked?: boolean;
  sealed?: undefined;
}

export interface PlanInput {
  /** An existing plan to change. */
  slug?: string;
  kind?: PlanKind;
  name?: string;
  status?: PlanStatus;
  /** "08:00", or {at, days}; days as mon…sun, "weekdays", "weekends" or "daily". */
  times?: (string | { at: string; days?: string[] | string })[];
  meal?: Meal | null;
  intake?: IntakeInput[] | null;
  dose?: string | null;
  activity?: ActivityInput | null;
  from?: string | null;
  until?: string | null;
  notes?: string;
}

/** A check-off: the plan, which of its times that day, and what it logged. */
export interface PlanCheck {
  plan: string;
  slot: string;
  /** When it was checked off. */
  at: string;
  status: "done" | "skipped";
  kind: PlanKind;
  /** The plan's name then (left out for a medication). */
  name?: string;
  meal?: Meal;
  intake?: IntakeItem[];
  activity?: ActivityItem[];
}

/** One time a plan is due on a day, and whether it's been checked off. */
export interface PlanDue {
  plan: string;
  kind: PlanKind;
  /** Left out for a medication while locked. */
  name?: string;
  /** "1 tablet", the foods, the workout. */
  detail?: string;
  meal?: Meal;
  slot: string;
  locked?: boolean;
  status?: "done" | "skipped";
  checked_at?: string;
}

type Log = Record<string, PlanCheck[]>;

const TIME = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const PRIVATE_NAME = "Private medication";

/** The plans and their check-offs (a vault's plans/ folder). */
export class Plans {
  private cache = new Map<string, { plan: Plan; mtime: number; size: number }>();
  private logs = new Map<string, { log: Log; mtime: number }>();
  private opened = new Map<string, PlanSecret>();
  private loadedAt = 0;
  private vault: LocalVault;
  constructor(vault: LocalVault) {
    this.vault = vault;
  }

  get dir() { return this.vault.p(PLANS_DIR); }
  private get history() { return this.vault.history as History; }

  /** Every plan (a handful of small files, read synchronously so Health's totals can use them). */
  all(): Plan[] {
    if (Date.now() - this.loadedAt < 1000) return this.sorted();
    const live = new Set<string>();
    let names: string[] = [];
    try {
      names = readdirSync(this.dir).filter((n) => n.endsWith(".md") && !isGuideFile(n));
    } catch {
      names = [];
    }
    for (const name of names) {
      const rel = `${PLANS_DIR}/${name}`;
      live.add(rel);
      try {
        const s = statSync(this.vault.p(rel));
        const hit = this.cache.get(rel);
        if (hit && hit.mtime === s.mtimeMs && hit.size === s.size) continue;
        this.cache.set(rel, { plan: parsePlan(rel, readFileSync(this.vault.p(rel), "utf8")), mtime: s.mtimeMs, size: s.size });
      } catch (err: any) {
        console.error(`llacer: cannot read ${rel}: ${err.message}`);
      }
    }
    for (const rel of this.cache.keys()) if (!live.has(rel)) this.cache.delete(rel);
    this.loadedAt = Date.now();
    return this.sorted();
  }

  private sorted(): Plan[] {
    const order = (p: Plan) => PLAN_KINDS.indexOf(p.meta.kind);
    return [...this.cache.values()].map((c) => c.plan).sort((a, b) => order(a) - order(b) || firstTime(a.meta).localeCompare(firstTime(b.meta)) || a.meta.slug.localeCompare(b.meta.slug));
  }

  get(slug: string): Plan | undefined {
    return this.all().find((p) => p.meta.slug === slug || p.meta.id === slug);
  }

  require(slug: string): Plan {
    const p = this.get(slug);
    if (!p) throw new PlanError(`No plan "${slug}". plan_list shows them.`);
    return p;
  }

  /** Every plan as shown (a medication opened while unlocked). */
  async list(q: { kind?: PlanKind; status?: PlanStatus | "all" } = {}): Promise<PlanView[]> {
    const out: PlanView[] = [];
    for (const p of this.all()) {
      if (q.kind && p.meta.kind !== q.kind) continue;
      if (q.status !== "all" && p.meta.status !== (q.status ?? "active")) continue;
      out.push(await this.view(p));
    }
    return out;
  }

  async view(p: Plan): Promise<PlanView> {
    const { sealed, ...meta } = p.meta;
    if (!sealed) return prune({ ...meta, notes: p.body || undefined });
    const secret = await this.open(sealed);
    if (!secret) return { ...meta, locked: true };
    return prune({ ...meta, name: secret.name, dose: secret.dose, notes: secret.notes });
  }

  /** A medication's sealed part, while unlocked. */
  private async open(sealed: string): Promise<PlanSecret | undefined> {
    if (!this.vault.session.unlocked) return undefined;
    let s = this.opened.get(sealed);
    if (!s) {
      try {
        s = JSON.parse(await decryptText(new Uint8Array(Buffer.from(sealed, "base64")), this.vault.session.key())) as PlanSecret;
      } catch (err: any) {
        console.error(`llacer: cannot open a private medication: ${err.message}`);
        return undefined;
      }
      this.opened.set(sealed, s);
    }
    return s;
  }

  /**
   * Creates or changes a plan. Foods must be in the library (food_find, or food_lookup +
   * food_upsert first). A medication's name, dose and notes are sealed; changing one while locked
   * needs all three said again (what's sealed can't be read to keep the rest).
   */
  async set(input: PlanInput): Promise<{ plan: PlanView; created: boolean }> {
    const existing = input.slug ? this.get(input.slug) : undefined;
    if (input.slug && !existing && !input.kind) throw new PlanError(`No plan "${input.slug}". To create one, give its kind.`);
    const kind = existing?.meta.kind ?? input.kind;
    if (!kind || !(PLAN_KINDS as readonly string[]).includes(kind)) throw new PlanError(`kind must be one of ${PLAN_KINDS.join(", ")}`);
    if (input.kind && existing && input.kind !== existing.meta.kind) throw new PlanError(`"${existing.meta.slug}" is a ${existing.meta.kind} plan; a plan's kind can't change.`);
    const now = localIso();
    const meta: PlanMeta = existing
      ? structuredClone(existing.meta)
      : { id: `plan_${ulid().slice(-10).toLowerCase()}`, slug: "", kind, name: "", status: "active", times: [], created: now, updated: now };
    let body = existing?.body ?? "";

    if (input.status !== undefined) {
      if (!(PLAN_STATUSES as readonly string[]).includes(input.status)) throw new PlanError(`status must be one of ${PLAN_STATUSES.join(", ")}`);
      meta.status = input.status;
    }
    if (input.times !== undefined) meta.times = normalizeTimes(input.times);
    if (!meta.times.length) throw new PlanError("A plan needs at least one time (\"08:00\", or {at, days}).");
    if (input.from !== undefined) meta.from = input.from ? normalizeDate(input.from).slice(0, 10) : undefined;
    // A new plan starts today, so the days before it aren't counted as missed.
    else if (!existing) meta.from = today();
    if (input.until !== undefined) meta.until = input.until ? normalizeDate(input.until).slice(0, 10) : undefined;
    if (meta.from && meta.until && meta.until < meta.from) throw new PlanError("until must not be before from.");

    if (kind === "meal" || kind === "supplement") {
      if (input.meal !== undefined) {
        if (input.meal && !(MEALS as readonly string[]).includes(input.meal)) throw new PlanError(`meal must be one of ${MEALS.join(", ")}`);
        meta.meal = input.meal || undefined;
      }
      if (kind === "meal" && !meta.meal) meta.meal = mealAt(meta.times[0].at);
      if (input.intake !== undefined) meta.intake = input.intake?.length ? (await normalizeIntake(this.vault.foods, input.intake)).map(({ meal: _m, at: _a, ...i }) => i) : undefined;
      if (input.dose !== undefined) meta.dose = input.dose?.trim() || undefined;
    }
    if (kind === "exercise" && input.activity !== undefined) {
      const a = input.activity;
      if (a && !a.name?.trim()) throw new PlanError("An exercise plan's activity needs a name.");
      meta.activity = a ? prune({ name: a.name.trim(), minutes: a.minutes, kcal: a.kcal, met: a.met }) : undefined;
    }

    if (kind === "medication") {
      if (!this.vault.config.recipient) throw new Error("Private tier is not set up. Run \"llacer init\" to create the keypair.");
      const old = meta.sealed ? await this.open(meta.sealed) : undefined;
      if (existing && meta.sealed && !old && (input.name !== undefined || input.dose !== undefined || input.notes !== undefined) && (input.name === undefined || input.dose === undefined || input.notes === undefined)) {
        throw new PlanError("A medication's name, dose and notes are private: unlock to change one of them (or give all three).");
      }
      if (input.name !== undefined || input.dose !== undefined || input.notes !== undefined || !meta.sealed) {
        const secret: PlanSecret = prune({
          name: (input.name ?? old?.name ?? "").trim(),
          dose: (input.dose === null ? undefined : input.dose ?? old?.dose)?.trim() || undefined,
          notes: (input.notes ?? old?.notes)?.trim() || undefined,
        });
        if (!secret.name) throw new PlanError("A medication needs a name.");
        meta.sealed = Buffer.from(await encryptText(JSON.stringify(secret), this.vault.config.recipient)).toString("base64");
        if (this.vault.session.unlocked) this.opened.set(meta.sealed, secret);
      }
      meta.name = PRIVATE_NAME;
      meta.dose = undefined;
      body = "";
    } else {
      if (input.name !== undefined) meta.name = input.name.trim();
      if (!meta.name) meta.name = kind === "exercise" && meta.activity ? meta.activity.name : "";
      if (!meta.name) throw new PlanError("A plan needs a name.");
      if (input.notes !== undefined) body = input.notes.trim();
    }

    meta.updated = now;
    if (!existing) meta.slug = this.freshSlug(kind === "medication" ? `medication-${meta.id.slice(-4)}` : safeSlug(slugify(input.slug || meta.name)));
    const rel = existing?.path ?? `${PLANS_DIR}/${meta.slug}.md`;
    if (existing) await this.history.keep(`plans/${meta.slug}`, await readFile(this.vault.p(rel), "utf8"), { always: true, encrypt: kind === "medication" });
    await this.write(rel, meta, body);
    return { plan: await this.view({ meta, body, path: rel }), created: !existing };
  }

  /** Deletes a plan; its check-offs stay (with what they logged). */
  async remove(slug: string): Promise<{ removed: string }> {
    const p = this.require(slug);
    await this.history.keep(`plans/${p.meta.slug}`, await readFile(this.vault.p(p.path), "utf8"), { always: true, encrypt: p.meta.kind === "medication" });
    await unlink(this.vault.p(p.path));
    this.cache.delete(p.path);
    return { removed: p.meta.slug };
  }

  /** The times plans are due on a day, in time order, each with its check-off. */
  async due(day: string): Promise<PlanDue[]> {
    const d = isoDay(day);
    const checks = this.checksOn(d);
    const out: PlanDue[] = [];
    for (const p of this.all()) {
      if (!dueOn(p.meta, d)) continue;
      const v = await this.view(p);
      for (const t of p.meta.times) {
        if (t.days?.length && !t.days.includes(weekday(d))) continue;
        const c = checks.find((x) => x.plan === p.meta.id && x.slot === t.at);
        out.push(prune({
          plan: p.meta.slug, kind: p.meta.kind, name: v.locked ? undefined : v.name, detail: v.locked ? undefined : await this.detail(v),
          meal: p.meta.meal, slot: t.at, locked: v.locked || undefined, status: c?.status, checked_at: c?.at,
        }));
      }
    }
    // Done or skipped times of plans no longer due that day (paused or changed since) still show.
    for (const c of checks) {
      const p = this.all().find((x) => x.meta.id === c.plan);
      if (out.some((x) => x.plan === (p?.meta.slug ?? c.plan) && x.slot === c.slot)) continue;
      const v = p ? await this.view(p) : undefined;
      out.push(prune({ plan: p?.meta.slug ?? c.plan, kind: c.kind, name: v?.locked ? undefined : v?.name ?? c.name, meal: c.meal, slot: c.slot, locked: v?.locked || (!v && c.kind === "medication") || undefined, status: c.status, checked_at: c.at }));
    }
    return out.sort((a, b) => a.slot.localeCompare(b.slot) || PLAN_KINDS.indexOf(a.kind) - PLAN_KINDS.indexOf(b.kind));
  }

  /** "1 tablet", "Oats, Blueberries", "45 min". */
  private async detail(v: PlanView): Promise<string | undefined> {
    if (v.kind === "exercise") {
      const a = v.activity;
      return [a && a.name !== v.name ? a.name : "", a?.minutes ? `${a.minutes} min` : ""].filter(Boolean).join(" · ") || undefined;
    }
    const foods = await Promise.all((v.intake ?? []).map(async (i) => (await this.vault.foods.get(i.food.split("@")[0]))?.meta.name ?? i.food));
    return [v.dose, foods.length && !(foods.length === 1 && foods[0] === v.name) ? foods.join(", ") : ""].filter(Boolean).join(" · ") || undefined;
  }

  /**
   * Checks a plan's time off for a day (done or skipped), or undoes it (`status: null`). Done copies
   * what the plan logs now: its foods under its meal, or its activity with calories worked out.
   * `activity`: what was actually done (a workout imported from a tracker), logged in place of the
   * plan's own.
   */
  async check(q: { plan: string; day?: string; slot?: string; status?: "done" | "skipped" | null; activity?: ActivityInput }): Promise<{ check?: PlanCheck; undone?: boolean }> {
    const p = this.require(q.plan);
    const d = isoDay(q.day ?? today());
    const slots = p.meta.times.filter((t) => !t.days?.length || t.days.includes(weekday(d))).map((t) => t.at);
    const log = await this.readLog(d);
    const list = (log[d] ??= []);
    const taken = list.filter((c) => c.plan === p.meta.id).map((c) => c.slot);
    let slot = q.slot ? normalizeTime(q.slot) : undefined;
    if (!slot) {
      // The first time that day not checked off yet (or, to undo, the last one that was).
      slot = q.status === null ? taken.at(-1) : slots.find((s) => !taken.includes(s)) ?? slots[0] ?? p.meta.times[0].at;
      if (!slot) throw new PlanError(`"${p.meta.slug}" has nothing checked off on ${d}.`);
    }
    const i = list.findIndex((c) => c.plan === p.meta.id && c.slot === slot);
    if (q.status === null) {
      if (i < 0) return { undone: false };
      list.splice(i, 1);
      if (!list.length) delete log[d];
      await this.writeLog(d, log);
      return { undone: true };
    }
    const status = q.status ?? "done";
    const check: PlanCheck = prune({ plan: p.meta.id, slot, at: localIso(), status, kind: p.meta.kind, name: p.meta.kind === "medication" ? undefined : p.meta.name, meal: p.meta.meal });
    if (status === "done") {
      const occurred = normalizeDate(`${d}T${slot}`);
      if (p.meta.intake?.length) check.intake = p.meta.intake.map((x) => ({ ...x, meal: p.meta.meal }));
      const done = q.activity ?? p.meta.activity;
      if (done) check.activity = normalizeActivity(this.vault, [done], occurred);
    }
    if (i >= 0) list[i] = check;
    else list.push(check);
    await this.writeLog(d, log);
    return { check };
  }

  /** Check-offs on a day (synchronously, for Health's totals). */
  checksOn(day: string): PlanCheck[] {
    return this.readLogSync(day)[day] ?? [];
  }

  /** Check-offs between two days, inclusive, by day. */
  checksBetween(from: string, to: string): { day: string; check: PlanCheck }[] {
    const out: { day: string; check: PlanCheck }[] = [];
    let names: string[] = [];
    try {
      names = readdirSync(this.vault.p(PLAN_LOG_DIR)).filter((n) => /^\d{4}-\d{2}\.json$/.test(n));
    } catch {
      return out;
    }
    for (const name of names) {
      const month = name.slice(0, 7);
      if (month < from.slice(0, 7) || month > to.slice(0, 7)) continue;
      for (const [day, checks] of Object.entries(this.readLogSync(`${month}-01`))) {
        if (day < from || day > to) continue;
        for (const check of checks) out.push({ day, check });
      }
    }
    return out.sort((a, b) => a.day.localeCompare(b.day) || a.check.slot.localeCompare(b.check.slot));
  }

  /** Points a merged food's plans at the food it went into (check-offs follow the food library's redirect). */
  async renameFood(from: string, into: string): Promise<number> {
    let n = 0;
    for (const p of this.all()) {
      if (!p.meta.intake?.some((i) => i.food.split("@")[0] === from)) continue;
      const meta = structuredClone(p.meta);
      meta.intake = meta.intake!.map((i) => (i.food.split("@")[0] === from ? { ...i, food: into } : i));
      await this.write(p.path, meta, p.body);
      n++;
    }
    return n;
  }

  private logRel(day: string) { return `${PLAN_LOG_DIR}/${day.slice(0, 7)}.json`; }

  private readLogSync(day: string): Log {
    const rel = this.logRel(day);
    try {
      const s = statSync(this.vault.p(rel));
      const hit = this.logs.get(rel);
      if (hit && hit.mtime === s.mtimeMs) return hit.log;
      const log = JSON.parse(readFileSync(this.vault.p(rel), "utf8")) as Log;
      this.logs.set(rel, { log, mtime: s.mtimeMs });
      return log;
    } catch {
      return {};
    }
  }

  private async readLog(day: string): Promise<Log> {
    return structuredClone(this.readLogSync(day));
  }

  private async writeLog(day: string, log: Log): Promise<void> {
    const rel = this.logRel(day);
    await mkdir(this.vault.p(PLAN_LOG_DIR), { recursive: true });
    const sorted = Object.fromEntries(Object.entries(log).sort(([a], [b]) => a.localeCompare(b)));
    await atomicWrite(this.vault.p(rel), JSON.stringify(sorted, null, 2) + "\n");
    const s = await stat(this.vault.p(rel));
    this.logs.set(rel, { log: sorted, mtime: s.mtimeMs });
  }

  private freshSlug(slug: string): string {
    let s = slug || "plan";
    for (let i = 2; existsSync(this.vault.p(PLANS_DIR, `${s}.md`)); i++) s = `${slug}-${i}`;
    return s;
  }

  private async write(rel: string, meta: PlanMeta, body: string): Promise<void> {
    await mkdir(path.dirname(this.vault.p(rel)), { recursive: true });
    await atomicWrite(this.vault.p(rel), stringifyDoc(orderMeta(meta), body ? body + "\n" : ""));
    const s = await stat(this.vault.p(rel));
    this.cache.set(rel, { plan: { meta, body, path: rel }, mtime: s.mtimeMs, size: s.size });
  }
}

// --- Helpers --------------------------------------------------------------------------------

/** Is a plan due on a day at all (active, within from/until, and on one of its days)? */
export function dueOn(m: PlanMeta, day: string): boolean {
  if (m.status !== "active") return false;
  if ((m.from && day < m.from) || (m.until && day > m.until)) return false;
  const wd = weekday(day);
  return m.times.some((t) => !t.days?.length || t.days.includes(wd));
}

export function weekday(day: string): Weekday {
  return WEEKDAYS[(new Date(`${day.slice(0, 10)}T12:00:00`).getDay() + 6) % 7];
}

/** "8:00", "08:00", "8am", "7:30 pm" → "08:00". */
export function normalizeTime(raw: string): string {
  const v = String(raw).trim().toLowerCase().replace(/\s+/g, "");
  const ampm = /^(\d{1,2})(?::(\d{2}))?(am|pm)$/.exec(v);
  if (ampm) {
    let h = Number(ampm[1]) % 12;
    if (ampm[3] === "pm") h += 12;
    return `${String(h).padStart(2, "0")}:${ampm[2] ?? "00"}`;
  }
  const m = TIME.exec(v);
  if (!m) throw new PlanError(`"${raw}" isn't a time of day (give e.g. "08:00" or "7:30pm").`);
  return `${m[1].padStart(2, "0")}:${m[2]}`;
}

const DAY_WORDS: Record<string, Weekday[]> = {
  daily: [], everyday: [], "every day": [], weekdays: ["mon", "tue", "wed", "thu", "fri"], weekends: ["sat", "sun"],
};

/** Days as said: ["mon", "Wednesday"], "weekdays", "mon,wed,fri", or "daily" (every day: none listed). */
export function normalizeDays(raw: string[] | string | undefined): Weekday[] | undefined {
  if (raw === undefined) return undefined;
  const words = (Array.isArray(raw) ? raw : String(raw).split(/[,\s/]+/)).map((w) => String(w).trim().toLowerCase()).filter(Boolean);
  const out = new Set<Weekday>();
  for (const w of words) {
    if (w in DAY_WORDS) {
      if (!DAY_WORDS[w].length) return undefined;
      DAY_WORDS[w].forEach((d) => out.add(d));
      continue;
    }
    const d = WEEKDAYS.find((x) => w.startsWith(x) || (x === "thu" && w.startsWith("thur")) || (x === "tue" && w.startsWith("tues")));
    if (!d) throw new PlanError(`"${w}" isn't a day of the week (mon…sun, weekdays, weekends or daily).`);
    out.add(d);
  }
  const days = WEEKDAYS.filter((d) => out.has(d));
  return days.length && days.length < 7 ? days : undefined;
}

function normalizeTimes(raw: NonNullable<PlanInput["times"]>): PlanTime[] {
  const out: PlanTime[] = [];
  for (const t of raw) {
    const at = normalizeTime(typeof t === "string" ? t : t.at);
    const days = typeof t === "string" ? undefined : normalizeDays(t.days);
    const same = out.find((x) => x.at === at);
    if (same) {
      // One time on two lists of days is one time on both.
      if (!same.days || !days) same.days = undefined;
      else same.days = WEEKDAYS.filter((d) => same.days!.includes(d) || days.includes(d));
      continue;
    }
    out.push(prune({ at, days }));
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

/** The meal a time of day suggests. */
function mealAt(at: string): Meal {
  if (at < "10:30") return "breakfast";
  if (at < "15:00") return "lunch";
  if (at < "17:00") return "snack";
  return "dinner";
}

function firstTime(m: PlanMeta): string {
  return m.times[0]?.at ?? "99:99";
}

function isoDay(raw: string): string {
  const d = normalizeDate(raw).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new PlanError("Dates are YYYY-MM-DD.");
  return d;
}

function parsePlan(rel: string, text: string): Plan {
  const { meta, body } = parseDoc<PlanMeta>(text);
  if (!meta.slug) meta.slug = path.basename(rel, ".md");
  meta.times = (meta.times ?? []).map((t) => prune({ at: String(t.at), days: t.days?.length ? t.days : undefined }));
  meta.status ??= "active";
  return { meta, body: body.trim(), path: rel };
}

const ORDER: (keyof PlanMeta)[] = ["id", "slug", "kind", "name", "status", "meal", "times", "dose", "intake", "activity", "from", "until", "sealed", "created", "updated"];
function orderMeta(m: PlanMeta): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of ORDER) if (m[k] !== undefined) out[k] = m[k];
  // Fields another app wrote are kept, after llacer's own (docs/brain-vault-spec.md §10.1).
  for (const [k, v] of Object.entries(m)) if (!(ORDER as string[]).includes(k) && v !== undefined) out[k] = v;
  return out;
}

function prune<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null)) as T;
}
