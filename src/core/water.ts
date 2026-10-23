// Water drunk, by day: a glass or a bottle at a time, added from the Health view's buttons or by
// the agent (water_log). Not on entries, so a glass of water doesn't need a journal entry:
//
//   water/<YYYY-MM>.json   drinks by day: { "2026-10-23": [{ id, at, ml, entered }] }
//
// Health's totals count it per day (water_ml); a nutrient goal on "water" is measured against it.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { FoodError } from "./foods.ts";
import { localIso, normalizeDate } from "./time.ts";
import { atomicWrite, ulid } from "./util.ts";
import { mlToFlOz, parseVolume } from "../shared/units.ts";
import type { LocalVault } from "./vault.ts";

export const WATER_DIR = "water";
/** More than this in one go is a typo (5 l). */
const MAX_ML = 5000;

export interface WaterDrink {
  id: string;
  /** When it was drunk (local wall clock). */
  at: string;
  ml: number;
  /** As typed ("16 oz", "a glass"). */
  entered?: string;
}

type Log = Record<string, WaterDrink[]>;

/** An amount in the user's units: "1,500 ml" or "51 fl oz". */
export function waterLabel(ml: number, units: "us" | "metric"): string {
  return units === "metric" ? `${Math.round(ml).toLocaleString("en-US")} ml` : `${Math.round(mlToFlOz(ml)).toLocaleString("en-US")} fl oz`;
}

export class Water {
  private logs = new Map<string, { log: Log; mtime: number }>();
  private vault: LocalVault;
  constructor(vault: LocalVault) {
    this.vault = vault;
  }

  /**
   * Adds a drink: `amount` as said ("16 oz", "500 ml", "a glass"; a bare number is in
   * `defaultUnit`), on `day` (default today; a past day's drink is put at noon) or at `at`.
   */
  async add(q: { amount: string | number; day?: string; at?: string; defaultUnit?: "fl oz" | "ml" }): Promise<WaterDrink> {
    const ml = parseVolume(q.amount, q.defaultUnit);
    if (ml === undefined || !(ml > 0) || ml > MAX_ML) throw new FoodError(`"${q.amount}" isn't an amount of water (give e.g. "16 oz", "500 ml" or "a glass").`);
    const now = localIso();
    const at = q.at ? normalizeDate(q.at) : q.day && q.day.slice(0, 10) !== now.slice(0, 10) ? normalizeDate(`${q.day.slice(0, 10)}T12:00:00`) : now;
    const day = at.slice(0, 10);
    const drink: WaterDrink = { id: ulid(), at, ml: Math.round(ml) };
    if (typeof q.amount === "string") drink.entered = q.amount.trim();
    const log = structuredClone(this.readLogSync(day));
    (log[day] ??= []).push(drink);
    log[day].sort((a, b) => a.at.localeCompare(b.at));
    await this.writeLog(day, log);
    return drink;
  }

  /** Takes a drink back off (its id, from add or the day's list). */
  async remove(id: string, day?: string): Promise<{ removed: boolean; day?: string }> {
    const months = day ? [day.slice(0, 7)] : this.months().reverse();
    for (const month of months) {
      const log = structuredClone(this.readLogSync(`${month}-01`));
      for (const [d, list] of Object.entries(log)) {
        const i = list.findIndex((x) => x.id === id);
        if (i < 0) continue;
        list.splice(i, 1);
        if (!list.length) delete log[d];
        await this.writeLog(d, log);
        return { removed: true, day: d };
      }
    }
    return { removed: false };
  }

  /** A day's drinks, earliest first. */
  on(day: string): WaterDrink[] {
    return this.readLogSync(day)[day] ?? [];
  }

  /** Drinks between two days, inclusive, by day. */
  between(from: string, to: string): { day: string; drink: WaterDrink }[] {
    const out: { day: string; drink: WaterDrink }[] = [];
    for (const month of this.months()) {
      if (month < from.slice(0, 7) || month > to.slice(0, 7)) continue;
      for (const [day, drinks] of Object.entries(this.readLogSync(`${month}-01`))) {
        if (day < from || day > to) continue;
        for (const drink of drinks) out.push({ day, drink });
      }
    }
    return out.sort((a, b) => a.drink.at.localeCompare(b.drink.at));
  }

  private months(): string[] {
    try {
      return readdirSync(this.vault.p(WATER_DIR)).filter((n) => /^\d{4}-\d{2}\.json$/.test(n)).map((n) => n.slice(0, 7)).sort();
    } catch {
      return [];
    }
  }

  private logRel(day: string) { return `${WATER_DIR}/${day.slice(0, 7)}.json`; }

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

  private async writeLog(day: string, log: Log): Promise<void> {
    const rel = this.logRel(day);
    await mkdir(this.vault.p(WATER_DIR), { recursive: true });
    const sorted = Object.fromEntries(Object.entries(log).sort(([a], [b]) => a.localeCompare(b)));
    await atomicWrite(this.vault.p(rel), JSON.stringify(sorted, null, 2) + "\n");
    const s = await stat(this.vault.p(rel));
    this.logs.set(rel, { log: sorted, mtime: s.mtimeMs });
  }
}
