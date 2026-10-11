// The nutrients llacer tracks, shared by the server and the web app. Ids follow the FDA label;
// Daily Values are the FDA's (2,000 kcal reference). `limit`: a nutrient to stay under, so the
// Health view warns when a day goes over. `fdc`: the USDA FoodData Central nutrient ids that
// carry it, best first. `off`: the Open Food Facts nutriment key (its *_100g values are in grams
// for mass nutrients, kcal for energy).

export type NutrientUnit = "kcal" | "g" | "mg" | "µg";
export type NutrientCategory = "energy" | "fat" | "carbohydrate" | "protein" | "vitamin" | "mineral" | "other";

export interface NutrientDef {
  id: string;
  name: string;
  unit: NutrientUnit;
  category: NutrientCategory;
  /** FDA Daily Value, in `unit`. */
  dv?: number;
  /** On the standard US label (the core set a food's accuracy is judged by). */
  label?: boolean;
  /** Stay under it. */
  limit?: boolean;
  fdc: number[];
  off?: string;
}

const n = (id: string, name: string, unit: NutrientUnit, category: NutrientCategory, o: Partial<NutrientDef> & { fdc: number[] }): NutrientDef =>
  ({ id, name, unit, category, ...o });

export const NUTRIENTS: readonly NutrientDef[] = [
  n("calories", "Calories", "kcal", "energy", { dv: 2000, label: true, fdc: [1008, 2047, 2048], off: "energy-kcal" }),

  n("total_fat", "Total fat", "g", "fat", { dv: 78, label: true, fdc: [1004], off: "fat" }),
  n("saturated_fat", "Saturated fat", "g", "fat", { dv: 20, label: true, limit: true, fdc: [1258], off: "saturated-fat" }),
  n("trans_fat", "Trans fat", "g", "fat", { label: true, limit: true, fdc: [1257], off: "trans-fat" }),
  n("polyunsaturated_fat", "Polyunsaturated fat", "g", "fat", { fdc: [1293], off: "polyunsaturated-fat" }),
  n("monounsaturated_fat", "Monounsaturated fat", "g", "fat", { fdc: [1292], off: "monounsaturated-fat" }),
  n("cholesterol", "Cholesterol", "mg", "fat", { dv: 300, label: true, limit: true, fdc: [1253], off: "cholesterol" }),

  n("total_carbohydrate", "Total carbohydrate", "g", "carbohydrate", { dv: 275, label: true, fdc: [1005, 1050], off: "carbohydrates" }),
  n("dietary_fiber", "Dietary fiber", "g", "carbohydrate", { dv: 28, label: true, fdc: [1079], off: "fiber" }),
  n("total_sugars", "Total sugars", "g", "carbohydrate", { label: true, fdc: [2000, 1063], off: "sugars" }),
  n("added_sugars", "Added sugars", "g", "carbohydrate", { dv: 50, label: true, limit: true, fdc: [1235], off: "added-sugars" }),
  n("sugar_alcohol", "Sugar alcohol", "g", "carbohydrate", { fdc: [1086], off: "polyols" }),

  n("protein", "Protein", "g", "protein", { dv: 50, label: true, fdc: [1003], off: "proteins" }),

  n("vitamin_a", "Vitamin A", "µg", "vitamin", { dv: 900, fdc: [1106], off: "vitamin-a" }),
  n("vitamin_c", "Vitamin C", "mg", "vitamin", { dv: 90, fdc: [1162], off: "vitamin-c" }),
  n("vitamin_d", "Vitamin D", "µg", "vitamin", { dv: 20, label: true, fdc: [1114], off: "vitamin-d" }),
  n("vitamin_e", "Vitamin E", "mg", "vitamin", { dv: 15, fdc: [1109], off: "vitamin-e" }),
  n("vitamin_k", "Vitamin K", "µg", "vitamin", { dv: 120, fdc: [1185], off: "vitamin-k" }),
  n("thiamin", "Thiamin (B1)", "mg", "vitamin", { dv: 1.2, fdc: [1165], off: "vitamin-b1" }),
  n("riboflavin", "Riboflavin (B2)", "mg", "vitamin", { dv: 1.3, fdc: [1166], off: "vitamin-b2" }),
  n("niacin", "Niacin (B3)", "mg", "vitamin", { dv: 16, fdc: [1167], off: "vitamin-pp" }),
  n("vitamin_b6", "Vitamin B6", "mg", "vitamin", { dv: 1.7, fdc: [1175], off: "vitamin-b6" }),
  n("folate", "Folate", "µg", "vitamin", { dv: 400, fdc: [1190, 1177], off: "vitamin-b9" }),
  n("vitamin_b12", "Vitamin B12", "µg", "vitamin", { dv: 2.4, fdc: [1178], off: "vitamin-b12" }),
  n("biotin", "Biotin (B7)", "µg", "vitamin", { dv: 30, fdc: [1176], off: "biotin" }),
  n("pantothenic_acid", "Pantothenic acid (B5)", "mg", "vitamin", { dv: 5, fdc: [1170], off: "pantothenic-acid" }),
  n("choline", "Choline", "mg", "vitamin", { dv: 550, fdc: [1180], off: "choline" }),

  n("sodium", "Sodium", "mg", "mineral", { dv: 2300, label: true, limit: true, fdc: [1093], off: "sodium" }),
  n("calcium", "Calcium", "mg", "mineral", { dv: 1300, label: true, fdc: [1087], off: "calcium" }),
  n("iron", "Iron", "mg", "mineral", { dv: 18, label: true, fdc: [1089], off: "iron" }),
  n("potassium", "Potassium", "mg", "mineral", { dv: 4700, label: true, fdc: [1092], off: "potassium" }),
  n("phosphorus", "Phosphorus", "mg", "mineral", { dv: 1250, fdc: [1091], off: "phosphorus" }),
  n("magnesium", "Magnesium", "mg", "mineral", { dv: 420, fdc: [1090], off: "magnesium" }),
  n("zinc", "Zinc", "mg", "mineral", { dv: 11, fdc: [1095], off: "zinc" }),
  n("selenium", "Selenium", "µg", "mineral", { dv: 55, fdc: [1103], off: "selenium" }),
  n("copper", "Copper", "mg", "mineral", { dv: 0.9, fdc: [1098], off: "copper" }),
  n("manganese", "Manganese", "mg", "mineral", { dv: 2.3, fdc: [1101], off: "manganese" }),
  n("iodine", "Iodine", "µg", "mineral", { dv: 150, fdc: [1100], off: "iodine" }),
  n("chromium", "Chromium", "µg", "mineral", { dv: 35, fdc: [1096], off: "chromium" }),
  n("molybdenum", "Molybdenum", "µg", "mineral", { dv: 45, fdc: [1102], off: "molybdenum" }),
  n("chloride", "Chloride", "mg", "mineral", { dv: 2300, fdc: [1088], off: "chloride" }),

  n("caffeine", "Caffeine", "mg", "other", { fdc: [1057], off: "caffeine" }),
  n("alcohol", "Alcohol", "g", "other", { fdc: [1018] }),
  n("water", "Water", "g", "other", { fdc: [1051] }),
];

export const NUTRIENT_IDS = NUTRIENTS.map((x) => x.id);
const BY_ID = new Map(NUTRIENTS.map((x) => [x.id, x]));

export function nutrient(id: string): NutrientDef | undefined {
  return BY_ID.get(id);
}

/** The core label nutrients: a food is "exact" when none of these is an estimate. */
export const LABEL_NUTRIENTS = NUTRIENTS.filter((x) => x.label).map((x) => x.id);

/** Converts an amount between mass units (kcal only to kcal). Undefined when they don't convert. */
export function convertNutrientUnit(value: number, from: string, to: NutrientUnit): number | undefined {
  const f = normUnit(from);
  if (f === to) return value;
  const grams: Record<string, number> = { g: 1, mg: 1e-3, "µg": 1e-6 };
  if (f === "kj" && to === "kcal") return value / 4.184;
  if (grams[f] === undefined || grams[to] === undefined) return undefined;
  return (value * grams[f]) / grams[to];
}

function normUnit(u: string): string {
  const x = u.trim().toLowerCase();
  if (x === "ug" || x === "mcg" || x === "μg") return "µg";
  if (x === "kcal" || x === "cal") return "kcal";
  if (x === "kj") return "kj";
  return x;
}

/** Rounds for display and storage: whole numbers from 100 up, one decimal from 1 (labels say 10.5 g), two below. */
export function roundNutrient(v: number): number {
  if (!Number.isFinite(v)) return 0;
  const a = Math.abs(v);
  if (a >= 100) return Math.round(v);
  if (a >= 1) return Math.round(v * 10) / 10;
  return Math.round(v * 100) / 100;
}

export type Nutrients = Record<string, number>;

/** Adds `b` × factor into `a`. */
export function addNutrients(a: Nutrients, b: Nutrients, factor = 1): Nutrients {
  for (const [k, v] of Object.entries(b)) if (typeof v === "number" && Number.isFinite(v)) a[k] = (a[k] ?? 0) + v * factor;
  return a;
}

export function scaleNutrients(b: Nutrients, factor: number): Nutrients {
  return addNutrients({}, b, factor);
}

export function roundAll(b: Nutrients): Nutrients {
  return Object.fromEntries(Object.entries(b).map(([k, v]) => [k, k === "calories" ? Math.round(v) : roundNutrient(v)]));
}
