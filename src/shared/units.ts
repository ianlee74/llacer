// Amounts of food and body weight. Storage is metric (g, ml, kg); US units are for display and
// for what people say ("12 fl oz", "a cup", "6 oz").

const MASS: Record<string, number> = { g: 1, mg: 0.001, kg: 1000, oz: 28.349523125, lb: 453.59237 };
const VOLUME: Record<string, number> = {
  ml: 1, l: 1000, "fl oz": 29.5735295625, cup: 236.5882365, tbsp: 14.78676478125, tsp: 4.92892159375,
  pint: 473.176473, quart: 946.352946, gallon: 3785.411784,
};

const ALIASES: Record<string, string> = {
  gram: "g", grams: "g", gr: "g", milligram: "mg", milligrams: "mg", kilogram: "kg", kilograms: "kg", kilo: "kg", kilos: "kg",
  ounce: "oz", ounces: "oz", pound: "lb", pounds: "lb", lbs: "lb",
  milliliter: "ml", milliliters: "ml", millilitre: "ml", millilitres: "ml", liter: "l", liters: "l", litre: "l", litres: "l",
  floz: "fl oz", "fl. oz": "fl oz", "fl. oz.": "fl oz", "fluid ounce": "fl oz", "fluid ounces": "fl oz",
  cups: "cup", c: "cup", tablespoon: "tbsp", tablespoons: "tbsp", tbs: "tbsp", tbl: "tbsp", teaspoon: "tsp", teaspoons: "tsp",
  pints: "pint", pt: "pint", quarts: "quart", qt: "quart", gallons: "gallon", gal: "gallon",
};

export type UnitKind = "mass" | "volume";

/** "Ounces" → "oz", "fl. oz" → "fl oz"; anything else comes back trimmed and lower-cased. */
export function normalizeUnit(unit: string): string {
  const u = unit.trim().toLowerCase().replace(/\s+/g, " ");
  return ALIASES[u] ?? u;
}

export function unitKind(unit: string): UnitKind | undefined {
  const u = normalizeUnit(unit);
  if (u in MASS) return "mass";
  if (u in VOLUME) return "volume";
  return undefined;
}

/** Grams in `qty` of a mass unit (undefined for other units). */
export function toGrams(qty: number, unit: string): number | undefined {
  const f = MASS[normalizeUnit(unit)];
  return f === undefined ? undefined : qty * f;
}

/** Millilitres in `qty` of a volume unit (undefined for other units). */
export function toMl(qty: number, unit: string): number | undefined {
  const f = VOLUME[normalizeUnit(unit)];
  return f === undefined ? undefined : qty * f;
}

export const LB_PER_KG = 2.2046226218;

export function kgToLb(kg: number): number {
  return kg * LB_PER_KG;
}

export function lbToKg(lb: number): number {
  return lb / LB_PER_KG;
}

/** A body weight as typed ("182.4 lb", "82.7 kg", or a bare number in `defaultUnit`) in kg. */
export function parseWeight(text: string | number, defaultUnit: "lb" | "kg" = "lb"): number | undefined {
  if (typeof text === "number") return defaultUnit === "kg" ? text : lbToKg(text);
  const m = /^\s*(\d+(?:\.\d+)?)\s*([a-z]*)\s*$/i.exec(text);
  if (!m) return undefined;
  const v = Number(m[1]);
  const u = normalizeUnit(m[2] || defaultUnit);
  if (u === "kg") return v;
  if (u === "lb") return lbToKg(v);
  if (u === "st" || u === "stone") return v * 6.35029318;
  return undefined;
}

/** What people call a drink's size: a glass is a cup, a bottle is 500 ml (16.9 fl oz). */
const DRINK_SIZES: Record<string, number> = { glass: 236.5882365, glasses: 236.5882365, bottle: 500, bottles: 500 };

/**
 * An amount drunk as typed ("16 oz", "500 ml", "2 cups", "a glass", "1.5 l", or a bare number in
 * `defaultUnit`) in ml. Ounces of a drink are fluid ounces.
 */
export function parseVolume(text: string | number, defaultUnit: "fl oz" | "ml" = "fl oz"): number | undefined {
  if (typeof text === "number") return Number.isFinite(text) ? toMl(text, defaultUnit) : undefined;
  const m = /^\s*(an?|\d+(?:\.\d+)?|\d*\.\d+)?\s*([a-z][a-z. ]*?)?\s*$/i.exec(text);
  if (!m || !m[2] && (!m[1] || /^an?$/i.test(m[1]))) return undefined;
  const qty = !m[1] || /^an?$/i.test(m[1]) ? 1 : Number(m[1]);
  const word = (m[2] ?? "").trim().toLowerCase();
  if (DRINK_SIZES[word]) return qty * DRINK_SIZES[word];
  const u = word ? normalizeUnit(word) : defaultUnit;
  return toMl(qty, u === "oz" ? "fl oz" : u);
}

/** Millilitres → US fluid ounces. */
export function mlToFlOz(ml: number): number {
  return ml / VOLUME["fl oz"];
}
