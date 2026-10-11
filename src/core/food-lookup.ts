// Looks foods up in USDA FoodData Central and Open Food Facts, so llacer can find nutrition
// without web search (the web app's agent has none). Returns candidates mapped to llacer's
// nutrient catalog, per serving, after the same checks a saved food gets. Saves nothing.
//
// USDA: SR Legacy has chain-restaurant items, Foundation whole foods, FNDDS household portions
// ("1 slice"), Branded packaged goods. Its values are per 100 g (Branded: per 100 g or ml).
// Open Food Facts: packaged goods and barcodes worldwide; *_100g values in g (energy in kcal).
import { checkNutrients, type FoodKind, type Portion, type SourceType } from "./foods.ts";
import { NUTRIENTS, convertNutrientUnit, roundAll, type Nutrients } from "../shared/nutrients.ts";
import { normName, similarity } from "./util.ts";
import { localIso } from "./time.ts";

export const FDC_URL = "https://api.nal.usda.gov/fdc/v1";
export const OFF_SEARCH_URL = "https://search.openfoodfacts.org/search";
export const OFF_PRODUCT_URL = "https://world.openfoodfacts.org/api/v2/product";
/** Open Food Facts asks every client to say who it is. */
export const USER_AGENT = "llacer (personal journal; food lookup)";

export interface FoodCandidate {
  name: string;
  brand?: string;
  kind: FoodKind;
  source: { type: SourceType; ref: string; title: string; retrieved: string };
  /** What `nutrients` is per. */
  serving: Portion;
  portions: Portion[];
  nutrients: Nutrients;
  /** USDA's dataset (SR Legacy, Foundation, Survey (FNDDS), Branded) or "Open Food Facts". */
  dataset: string;
  barcode?: string;
  /** Checks it failed (impossible values, calories that don't match). Prefer a candidate without. */
  problems?: string[];
}

export interface LookupResult {
  candidates: FoodCandidate[];
  /** A source that couldn't be reached or answered with an error. */
  errors: { source: string; error: string }[];
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface LookupOptions {
  fetch?: Fetch;
  usdaKey?: string;
  /** Per request. */
  timeoutMs?: number;
}

const FDC_DATASETS = ["Foundation", "SR Legacy", "Survey (FNDDS)", "Branded"];
const FDC_IDS = new Map<number, string>(NUTRIENTS.flatMap((n) => n.fdc.map((id) => [id, n.id] as [number, string])));
/** kJ energy, used only when a food has no kcal. */
const FDC_KJ = 1062;

export class FoodLookup {
  private fetch: Fetch;
  private usdaKey: string;
  private timeoutMs: number;
  constructor(opts: LookupOptions = {}) {
    this.fetch = opts.fetch ?? ((url, init) => fetch(url, init));
    this.usdaKey = opts.usdaKey ?? (process.env.LLACER_USDA_API_KEY?.trim() || "DEMO_KEY");
    this.timeoutMs = opts.timeoutMs ?? 15_000;
  }

  /** Candidates for a food name (and brand), or for a barcode, best first. */
  async lookup(q: { query?: string; brand?: string; barcode?: string; limit?: number }): Promise<LookupResult> {
    const limit = Math.min(Math.max(q.limit ?? 6, 1), 20);
    const errors: LookupResult["errors"] = [];
    const tries: Promise<FoodCandidate[]>[] = [];
    const guard = (source: string, p: Promise<FoodCandidate[]>) => p.catch((err) => {
      errors.push({ source, error: err?.name === "TimeoutError" ? "timed out" : String(err?.message ?? err) });
      return [] as FoodCandidate[];
    });
    if (q.barcode) {
      const code = q.barcode.replace(/\D/g, "");
      if (!code) throw new Error("barcode must contain digits");
      tries.push(guard("Open Food Facts", this.offProduct(code)));
      tries.push(guard("USDA FoodData Central", this.usdaSearch(code, ["Branded"])));
    } else {
      const query = [q.brand, q.query].filter(Boolean).join(" ").trim();
      if (!query) throw new Error("Give a query (the food's name) or a barcode.");
      tries.push(guard("USDA FoodData Central", this.usdaSearch(query, FDC_DATASETS)));
      tries.push(guard("Open Food Facts", this.offSearch(query)));
    }
    const all = (await Promise.all(tries)).flat();
    const wanted = [q.brand, q.query].filter(Boolean).join(" ");
    const scored = all.map((c) => ({ c, score: rank(c, wanted, q.brand, !!q.barcode) }));
    scored.sort((a, b) => b.score - a.score);
    const seen = new Set<string>();
    const candidates: FoodCandidate[] = [];
    for (const { c } of scored) {
      const key = `${normName(c.brand ?? "")}|${normName(c.name)}|${Math.round(c.nutrients.calories ?? -1)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      candidates.push(c);
      if (candidates.length >= limit) break;
    }
    return { candidates, errors };
  }

  // --- USDA FoodData Central -----------------------------------------------------------------

  private async usdaSearch(query: string, dataTypes: string[]): Promise<FoodCandidate[]> {
    const res = await this.request(`${FDC_URL}/foods/search?api_key=${encodeURIComponent(this.usdaKey)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query, dataType: dataTypes, pageSize: 12 }),
    });
    const foods: any[] = res.foods ?? [];
    // SR Legacy and Foundation list portions only in a food's details: fetch them for the best few.
    const needPortions = foods.filter((f) => f.dataType === "SR Legacy" || f.dataType === "Foundation").slice(0, 3);
    const portions = new Map<number, Portion[]>();
    await Promise.all(needPortions.map(async (f) => {
      try {
        const d = await this.request(`${FDC_URL}/food/${f.fdcId}?api_key=${encodeURIComponent(this.usdaKey)}`);
        portions.set(f.fdcId, (d.foodPortions ?? []).map(fdcPortion).filter(Boolean) as Portion[]);
      } catch {
        // portions are a nicety: the 100 g serving still works
      }
    }));
    return foods.map((f) => this.fromUsda(f, portions.get(f.fdcId))).filter((c): c is FoodCandidate => !!c);
  }

  private fromUsda(f: any, detailPortions?: Portion[]): FoodCandidate | undefined {
    const per100: Nutrients = {};
    let kj: number | undefined;
    // Nutrients by catalog id, the best FDC id winning (kcal over the Atwater variants).
    const rankOf = new Map<string, number>();
    for (const n of f.foodNutrients ?? []) {
      const fid = Number(n.nutrientId ?? n.nutrient?.id);
      const value = Number(n.value ?? n.amount);
      if (!Number.isFinite(value)) continue;
      if (fid === FDC_KJ) kj = value;
      const id = FDC_IDS.get(fid);
      if (!id) continue;
      const def = NUTRIENTS.find((x) => x.id === id)!;
      const r = def.fdc.indexOf(fid);
      if (rankOf.has(id) && rankOf.get(id)! <= r) continue;
      const v = convertNutrientUnit(value, String(n.unitName ?? n.nutrient?.unitName ?? def.unit), def.unit);
      if (v === undefined) continue;
      per100[id] = v;
      rankOf.set(id, r);
    }
    if (per100.calories === undefined && kj !== undefined) per100.calories = kj / 4.184;
    if (per100.calories === undefined) return undefined;

    const branded = f.dataType === "Branded";
    const name = cleanName(f.description, branded ? f.brandName ?? f.brandOwner : undefined);
    const portions: Portion[] = [];
    let serving: Portion = { label: "100 g", g: 100 };
    if (branded && Number(f.servingSize) > 0) {
      const unit = String(f.servingSizeUnit ?? "").toUpperCase();
      const size = Number(f.servingSize);
      const label = (f.householdServingFullText ? String(f.householdServingFullText).trim() : "") || `${size} ${unit === "MLT" || unit === "ML" ? "ml" : "g"}`;
      serving = unit === "MLT" || unit === "ML" ? { label, ml: size } : { label, g: size };
    } else {
      for (const m of f.foodMeasures ?? []) {
        if (!(Number(m.gramWeight) > 0) || /quantity not specified/i.test(m.disseminationText ?? "")) continue;
        portions.push({ label: String(m.disseminationText).trim(), g: Number(m.gramWeight) });
      }
      portions.push(...(detailPortions ?? []));
      if (portions.length) serving = portions[0];
    }
    // Branded liquids are per 100 ml; everything else per 100 g.
    const per = serving.g ?? serving.ml ?? 100;
    const nutrients = roundAll(Object.fromEntries(Object.entries(per100).map(([k, v]) => [k, (v * per) / 100])));
    const others = portions.filter((p) => p !== serving);
    if (serving.g !== 100) others.push({ label: "100 g", g: 100 });
    const c: FoodCandidate = {
      name, brand: branded ? titleCase(f.brandName ?? f.brandOwner) || undefined : brandOf(f.description),
      kind: branded || brandOf(f.description) ? "branded" : "generic",
      source: { type: "usda-fdc", ref: `fdc:${f.fdcId}`, title: `USDA FoodData Central (${f.dataType}): ${f.description}`, retrieved: localIso().slice(0, 10) },
      serving, portions: others, nutrients, dataset: f.dataType, barcode: f.gtinUpc || undefined,
    };
    const problems = checkNutrients(nutrients, serving);
    if (problems.length) c.problems = problems;
    return c;
  }

  // --- Open Food Facts -------------------------------------------------------------------------

  private async offSearch(query: string): Promise<FoodCandidate[]> {
    const fields = "code,product_name,brands,serving_size,serving_quantity,nutriments";
    const res = await this.request(`${OFF_SEARCH_URL}?q=${encodeURIComponent(query)}&page_size=8&fields=${fields}`, { headers: { "User-Agent": USER_AGENT } });
    return (res.hits ?? []).map((p: any) => this.fromOff(p)).filter((c: FoodCandidate | undefined): c is FoodCandidate => !!c);
  }

  private async offProduct(code: string): Promise<FoodCandidate[]> {
    const fields = "code,product_name,brands,serving_size,serving_quantity,nutriments";
    const res = await this.request(`${OFF_PRODUCT_URL}/${code}.json?fields=${fields}`, { headers: { "User-Agent": USER_AGENT } }, [404]);
    if (!res?.product || res.status === 0) return [];
    const c = this.fromOff({ ...res.product, code: res.product.code ?? code });
    return c ? [c] : [];
  }

  private fromOff(p: any): FoodCandidate | undefined {
    const n = p.nutriments ?? {};
    const per100: Nutrients = {};
    for (const def of NUTRIENTS) {
      if (!def.off) continue;
      const raw = n[`${def.off}_100g`];
      if (raw === undefined || raw === null || raw === "") continue;
      const v = Number(raw);
      if (!Number.isFinite(v)) continue;
      per100[def.id] = def.unit === "kcal" ? v : convertNutrientUnit(v, "g", def.unit)!;
    }
    if (per100.calories === undefined && Number.isFinite(Number(n["energy_100g"]))) per100.calories = Number(n["energy_100g"]) / 4.184; // kJ
    if (per100.sodium === undefined && Number.isFinite(Number(n["salt_100g"]))) per100.sodium = (Number(n["salt_100g"]) / 2.5) * 1000;
    if (per100.calories === undefined || !p.product_name) return undefined;
    const qty = Number(p.serving_quantity);
    const serving: Portion = qty > 0 ? { label: String(p.serving_size ?? `${qty} g`).trim(), g: qty } : { label: "100 g", g: 100 };
    const nutrients = roundAll(Object.fromEntries(Object.entries(per100).map(([k, v]) => [k, (v * serving.g!) / 100])));
    const brands = Array.isArray(p.brands) ? p.brands : String(p.brands ?? "").split(",");
    const brand = brands.map((b: string) => b.trim()).filter(Boolean)[0];
    const c: FoodCandidate = {
      name: String(p.product_name).trim(), brand, kind: brand ? "branded" : "generic",
      source: { type: "off", ref: `off:${p.code}`, title: `Open Food Facts: ${p.product_name}`, retrieved: localIso().slice(0, 10) },
      serving, portions: serving.g !== 100 ? [{ label: "100 g", g: 100 }] : [], nutrients, dataset: "Open Food Facts", barcode: p.code || undefined,
    };
    const problems = checkNutrients(nutrients, serving);
    if (problems.length) c.problems = problems;
    return c;
  }

  // --- HTTP ------------------------------------------------------------------------------------

  private async request(url: string, init: RequestInit = {}, okStatuses: number[] = []): Promise<any> {
    const res = await this.fetch(url, { ...init, signal: AbortSignal.timeout(this.timeoutMs) });
    if (okStatuses.includes(res.status)) return null;
    if (!res.ok) {
      const hint = res.status === 429 || res.status === 403 ? " (rate limited: set LLACER_USDA_API_KEY to your own free api.data.gov key)" : "";
      throw new Error(`HTTP ${res.status}${url.includes("api.nal.usda.gov") ? hint : ""}`);
    }
    const text = await res.text();
    try {
      return JSON.parse(text);
    } catch {
      throw new Error("the answer wasn't JSON (the service may be down)");
    }
  }
}

/** A USDA food portion ("1 item", "1 cup, chopped") as a Portion. */
function fdcPortion(p: any): Portion | undefined {
  const g = Number(p.gramWeight);
  if (!(g > 0)) return undefined;
  const amount = Number(p.amount) || 1;
  const unit = p.measureUnit?.name && p.measureUnit.name !== "undetermined" ? p.measureUnit.name : "";
  const words = [unit, p.modifier && !/^\d+$/.test(String(p.modifier)) ? p.modifier : "", p.portionDescription && p.portionDescription !== "Quantity not specified" ? p.portionDescription : ""]
    .filter(Boolean).join(" ").trim();
  if (!words) return undefined;
  return { label: `${amount} ${words}`.replace(/\s+/g, " "), g };
}

/** "McDONALD'S, BIG MAC (without Big Mac Sauce)" → brand "McDonald's" (SR Legacy names restaurants first, in capitals). */
function brandOf(description: string): string | undefined {
  const m = /^([A-Z][A-Za-z'’&. ]+?),\s/.exec(description ?? "");
  if (!m || m[1].replace(/^Mc/, "MC") !== m[1].toUpperCase()) return undefined;
  return titleCase(m[1]);
}

/** USDA's names without the restaurant prefix, in sentence case: "Big Mac (without Big Mac Sauce)". */
function cleanName(description: string, brand?: string): string {
  let d = String(description ?? "").trim();
  const b = brandOf(d);
  if (b) d = d.slice(d.indexOf(",") + 1).trim();
  if (brand && normName(d).startsWith(normName(brand) + " ")) d = d.slice(brand.length).trim();
  return d === d.toUpperCase() ? titleCase(d) : d;
}

function titleCase(s?: string): string {
  if (!s) return "";
  return String(s).toLowerCase().replace(/(^|[\s(/-])([a-z])/g, (_, a, b) => a + b.toUpperCase()).replace(/\bMc([a-z])/g, (_, c) => `Mc${c.toUpperCase()}`).replace(/'S\b/g, "'s");
}

/** Name match first; then data the user can trust: no failed checks, then the dataset that suits the query. */
function rank(c: FoodCandidate, wanted: string, brand: string | undefined, barcode: boolean): number {
  let s = barcode ? 1 : Math.max(similarity(c.name, wanted), similarity(`${c.brand ?? ""} ${c.name}`, wanted));
  if (!barcode) {
    const words = normName(wanted).split(" ").filter((w) => w.length > 2);
    const hay = normName(`${c.brand ?? ""} ${c.name}`);
    if (words.length) s += 0.3 * (words.filter((w) => hay.includes(w)).length / words.length);
  }
  if (c.problems?.length) s -= 0.5;
  if (brand && c.brand && normName(c.brand).includes(normName(brand))) s += 0.3;
  // No brand asked for: a generic food ("banana") beats a product that happens to share the word.
  if (!brand && !barcode && c.kind === "branded") s -= 0.25;
  if (c.dataset === "SR Legacy" || c.dataset === "Foundation") s += 0.1;
  if (c.dataset === "Survey (FNDDS)") s += 0.05;
  if (c.portions.length || c.serving.g !== 100) s += 0.05;
  return s;
}
