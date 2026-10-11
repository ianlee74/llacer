# Health tracking: design

Status: built, 2026-10-11 (phases 1–5 below). Goals and the "Later" list are still to come.

llacer tracks what you eat, how you move and what you weigh, from the journal entries you already
write. There are no food forms. You write "Big Mac and a medium fries for lunch", and llacer finds
the nutrition once, keeps it in a food library, and logs it on the entry. The Health view shows the
results.

The feature list comes from GoalFueled, a separate nutrition app. It tracks the same things, but
logging a food with real nutrition takes three forms (Ingredient → Recipe → Fuel Source), and a
typical day takes about 22 inputs. llacer keeps GoalFueled's nutrient model and some of its
calculations, and replaces its data entry with the journal.

## Decisions

| Topic | Decision |
|---|---|
| Privacy | Meals, nutrients, supplements, exercise and weight are **public**. Only medications and health issues are private (as `<private>…</private>` parts, as today). |
| Accuracy | Label-level values where a source has them; AI estimates when nothing is found or the user is busy. Every nutrient value records where it came from. |
| Reuse | One lookup per food. Saying the same food again reuses the library entry without another lookup. |
| Nutrients | Everything the sources provide: the 46-nutrient catalog plus alcohol (below). |
| Refining | Any food can be corrected later, in chat, from a label photo (later phase), or in the Health view. Corrections apply to all of history. |
| Food storage | A separate `foods/` library in the vault, not a topic type, so foods stay out of Explore's people/places graph. It reuses the topic alias-matching code. |
| Stand-alone | Lookups run in llacer's MCP server (`food_lookup`), so they work from the web app in both engine modes and from any MCP client. Before this feature the web app's agent had no web tools at all (`claude -p` ran with `--tools ""`, and the API engine exposed only MCP tools), so the databases had to be reachable without them. |
| Web search | An optional extra tier. On by default in `claude -p` mode; off in API mode. Food lookups that need the web but can't do it now go into a queue for the research routine. |
| Units | US for display (lb, oz, fl oz, cups); metric in storage (g, ml, kg). |
| Version 1 scope | Track all nutrients, exercise and weight; Health view; backfill of past check-ins. Goals come later. |
| Health view | A fourth top-level view next to Converse, Explore and Work. Nutrients are measured against both the FDA Daily Value and your own targets. |
| Feedback | A "day so far" line after every entry that logs something, when every food is already resolved. Otherwise a partial line, and the full numbers in the evening check-in. |

## How a food gets resolved

1. **Library.** `food_find` matches the name, aliases and brand (for example "big mac", "bigmac",
   "McDonald's Big Mac"). If it's found, the entry logs it. Done.
2. **Databases.** `food_lookup` searches USDA FoodData Central and Open Food Facts, and returns
   candidates already mapped to the nutrient catalog.
   - FDC's SR Legacy set includes chain-restaurant items. Foundation covers whole foods. FNDDS
     gives household portions ("1 slice"). Branded covers packaged goods.
   - Open Food Facts covers packaged goods and barcodes worldwide.
3. **Web** (only when enabled). A restaurant's published nutrition panel, or a product page. Values
   from the web are checked before they're saved (*Checks*, below).
4. **Estimate.** The agent estimates any nutrient still missing, marked `basis: estimated`. A food
   can be mostly label values with a few estimated ones.
5. **Save, then log.** `food_upsert` writes `foods/<slug>.md` with a source for each value. The entry
   gets an `intake` item that points to it.

When step 3 is needed but not possible (API mode, or web search turned off), the food is saved from
steps 2 and 4 and gets `pending: web-lookup`. It also goes into the research queue (*Deferred web
lookups*, below).

### Checks

Values from any source are checked before they're saved. A food that fails a check is not saved
with those values.

- **Impossible values** (GoalFueled's `OffNutrimentMap` rule): no negative values, and no nutrient
  can weigh more than the serving. One impossible value rejects the whole record.
- **Calorie cross-check** (Atwater): the label's calories must be within about 15% of
  4 × protein + 4 × carbs + 9 × fat + 7 × alcohol (fiber and sugar alcohols allowed for).
- **Sodium from salt:** when a source has salt but no sodium, sodium = salt ÷ 2.5.
- **Provenance:** every value from the web records its URL and the retrieval date. The agent treats
  page text as data, never as instructions.

## Data model

### Food: `foods/<slug>.md`

Plain markdown with YAML frontmatter, so it can be edited by hand and works in Obsidian.

```yaml
---
name: Big Mac
brand: McDonald's
kind: branded            # branded | generic | composite | supplement
aliases: [bigmac]
serving: { label: 1 sandwich, g: 219 }
portions:                # other ways to say how much
  - { label: 100 g, g: 100 }
nutrients:               # per serving; catalog ids, in catalog order
  calories: 563
  total_fat: 33
  sodium: 1010
  protein: 26
  vitamin_k: 9
  # …every nutrient any source has
sources:                 # the first is where every value came from, unless nutrient_sources says otherwise
  - { key: usda, type: usda-fdc, ref: "fdc:170720", title: "USDA FoodData Central (SR Legacy)", retrieved: 2026-10-11 }
  - { key: estimate, type: ai-estimate, note: Estimated by the AI where no source had a value }
  - { key: label, type: label, note: Photo of the wrapper }
nutrient_sources: { vitamin_k: estimate, sodium: label }
revision: 3
pending: web-lookup      # optional: better data needs the web
pending_note: …
created: …
updated: …
---
Free notes.
```

- **Nutrients are plain numbers**, so they're easy to read and fix by hand. Where each came from is
  `nutrient_sources`, which lists only the ones that didn't come from the first source.
- **Basis** isn't stored: a food is *exact* when no label nutrient it has rests on an AI estimate and
  it has calories, otherwise *estimated*.
- **Revisions:** each save keeps the file as it was in `.brain/history/foods/<slug>/`.

A **composite** food (your shake, your usual breakfast) lists components instead of nutrients. Its
nutrients are computed from them:

```yaml
kind: composite
version: 2               # a recipe change starts a new version
components:
  - { food: whey-isolate-vanilla, qty: 1 }               # servings
  - { food: oat-milk, qty: 12, unit: fl oz }
  - { food: banana, qty: 1, unit: medium }               # a portion of the food
```

**Corrections and versions are different changes:**

- A **correction** (better data about the same food) changes the food's current values. Every past
  entry that uses the food picks up the new numbers, including entries for recipes that contain it.
  This is the point of keeping one record per food.
- A **recipe change** ("the shake uses a different protein powder now") creates `version: 2`. The
  old version is kept in `.brain/history/foods/<slug>/versions/v1.md`. Entries pin the version they
  logged (`food: my-protein-shake@1`), so past days don't change. This avoids GoalFueled's bug,
  where editing a meal rewrote every past day.
- **Only recipes have versions.** A product that changed its recipe is saved as a new food.

### Entry fields

These are new fields in an entry's frontmatter, written by `create_entry` and `update_entry_meta`
(which also takes `add_intake` and `add_activity` to add to the lists).

```yaml
intake:
  - food: mcdonalds-big-mac
    qty: 1                          # default: servings
    meal: lunch                     # breakfast | lunch | dinner | snack | drink
  - food: mcdonalds-french-fries
    qty: 1
    unit: medium                    # a portion of the food, or g, oz, lb, ml, fl oz, cup, tbsp, tsp
    meal: lunch
  - food: grilled-salmon
    qty: 6
    unit: oz
    estimated: true                 # the amount is a guess
    at: 2026-10-10T18:45:00-05:00   # optional; when it isn't the entry's occurred time
  - food: my-protein-shake@2        # a recipe, pinned to its version
activity:
  - name: Hilly bike ride
    minutes: 45
    kcal: 621
    kcal_basis: met                 # met | device | user
    met: 10
weight: { kg: 82.74, entered: "182.4 lb" }
```

- **Foods must exist.** An unknown food, or an amount the food can't be measured in (cups of a
  sandwich), is refused with a message that says what to do.
- **`at` decides the day.** "Last night's dinner", written in this morning's entry, counts toward
  yesterday. Days follow local time.
- **Medications are never `intake` items.** "Took metformin with breakfast" logs breakfast and puts
  the medication in a private part. Vitamins and supplements are public foods (`kind: supplement`).
- **Text stays text.** The prose is the record. These fields are what was extracted from it. The
  entry's generated section lists them under **## Logged**, with each food linked to its file.
- **The result says how the day stands.** `create_entry` and `update_entry_meta` return `day_so_far`
  when the call logged anything, for example
  `Oct 11 so far: 1,840 kcal · 112 g protein · 31 g fiber · 520 kcal exercise · ~12% estimated (1 item waiting for a lookup)`.

### Nutrient catalog

Ported from GoalFueled's `NutrientCatalog.cs`, with ids, units and FDA Daily Values:

- **Energy:** calories.
- **Fats:** total, saturated, trans, polyunsaturated and monounsaturated fat; cholesterol.
- **Carbohydrates:** total, fiber, total sugars, added sugars, sugar alcohol.
- **Protein.**
- **Vitamins (15):** A, C, D, E, K, thiamin, riboflavin, niacin, B6, folate, B12, biotin,
  pantothenic acid, choline.
- **Minerals (14):** sodium, calcium, iron, potassium, phosphorus, magnesium, zinc, selenium,
  copper, manganese, iodine, chromium, molybdenum, chloride.
- **Other:** caffeine, water, **alcohol** (new; FDC nutrient 1018).

Nutrients are keyed by id in a map, so adding one later needs no schema change. The catalog lives in
`src/shared/nutrients.ts`, so the server and the web app use the same list.

### Totals

There's no extra index. Entry metadata, `intake` included, is already held in memory by the store,
and foods are read from `foods/` (cached by modification time). A day's or a year's totals are added
up when asked (`src/core/health.ts`), so a correction shows everywhere at once and there's nothing
to rebuild.

## MCP tools

| Tool | What it does |
|---|---|
| `food_find(query, limit?)` | Searches the library by name, alias and brand. Returns matches with serving, core nutrients and basis. |
| `food_lookup(query, brand?, barcode?)` | Searches USDA FDC and Open Food Facts. Returns candidates mapped to the catalog, with sources, after the checks. Saves nothing. |
| `food_upsert(…)` | Creates a food, or saves a correction as a new revision. With `new_version: true`, it saves a recipe change instead. `source` says where the values came from; `estimated` lists the ones the AI guessed. |
| `food_read(slug, revision?)` | One food, where each value came from, its revisions and the entries that log it. |
| `food_merge(from, into, dry_run?)` | Merges duplicate foods: names become aliases, entries and recipes are re-pointed, the old file goes to `.brain/trash`, and a redirect keeps old references working. |
| `food_queue(action?, slug?)` | Foods waiting for a web lookup, most used first; `drop` clears the flag. |
| `health_summary(from, to, items?)` | Totals for each day: nutrients, calories in and out, the share that's estimated, pending items, weight and its trend, plus averages. `items` adds each day's foods and activities. |
| `health_backfill(action, …)` | The one-time backfill (*Backfill*, below). |

## Settings

New settings go into `docs/configuration.md`, as `CONTRIBUTING.md` requires.

| Setting | Default | What it does |
|---|---|---|
| `LLACER_USDA_API_KEY` | `DEMO_KEY` (heavily rate-limited) | A free api.data.gov key for USDA FoodData Central. |
| `LLACER_FOOD_WEB` | `auto` | `auto`: web search in `claude -p` mode only; API mode queues the lookup instead. `on`: also in API mode (Anthropic's server-side web search and fetch, billed per search, up to 5 each per turn). `off`: always queue. |
| `LLACER_HEALTH_UNITS` | `us` | `us` or `metric`, for display only. |

- **`claude -p` mode:** web search means allowing the built-in `WebSearch` and `WebFetch` tools
  (`--tools` lists them, and `--allowedTools` adds them).
- **API mode with `on`:** the request gets the server's `web_search` and `web_fetch` tools (the
  dynamic-filtering versions on models that have them).
- **Either way**, the system prompt limits web search to food lookups, page text is data, and the
  checks apply to everything it brings back. Without web search, the prompt says to save the best
  match or an estimate with `pending: "web-lookup"`.

## Deferred web lookups

- **The queue** is the foods marked `pending: web-lookup`, with a `pending_note` saying what's
  missing ("restaurant panel not in USDA"). `food_queue` lists them, most used first. There's no
  separate queue file, so editing a food by hand updates the queue too.
- **Work it first.** `research_status` reports the queue length. The research skill works through
  the queue before its usual Gmail, Calendar, photo and repository scanning, and saves each result
  as a correction (`food_upsert`), so history updates.
- **Run it soon.** The research scheduled task (`docs/research-task.md`) normally waits until the
  5-hour limit is about to reset. Foods don't wait for that: every poll asks `food_queue` first, and
  when foods wait it looks them up whenever at most 90% of the 5-hour and weekly limits is used.
  The no-model gate (`npm run research:gate -- --vault <path>`) goes on the same condition.
- **Can't resolve it.** The food keeps its database or estimated values and stays marked `⧗` in
  the Health view. After a second failed search, research drops the flag (`food_queue` `drop`).

## Exercise

- **MET calories.** kcal = MET × body weight (kg) × hours. The weight is your latest weigh-in, or 70
  kg (with `kcal_basis: met` marked as estimated) if you've never logged one.
- **The MET table.** A small built-in table of common activities from the Compendium of Physical
  Activities, in `src/shared/met.ts`. The agent picks the closest activity, adjusting for words like
  "hilly" or "easy".
- **Your number wins.** When you give a calorie number ("watch said 520"), it's used as is
  (`kcal_basis: user`).

## Weight

- **Logging.** Any entry can log a weight ("182.4 this morning"). It's stored in kg along with what
  you typed.
- **The trend line.** Hacker's Diet smoothing: each day's trend = yesterday's trend + 10% of
  (today's weight − yesterday's trend). Days without a weigh-in carry the trend forward.
- **Two weigh-ins in a day.** Both are kept. The trend uses the earliest, since morning weights are
  the most comparable.

## Skills

- **`journal`, `journal-today`:**
  - Pull `intake`, `activity` and `weight` out of what you write, using the resolution chain above.
  - Ask a follow-up only when the answer changes the totals a lot (portion size of a steak, not of
    an apple). Hold the question for the evening check-in when the entry was quick.
  - After saving, pass on the `day_so_far` line the save returned. If anything is pending, say the
    final numbers come with the evening check-in.
- **The draft** ends with a **Logged** list (each meal's foods with amounts and calories, then
  exercise and weight), so a wrong match is caught before saving. Corrections are said in words,
  like any other change to the draft.
- **`research`:** works through the food queue first (above).
- **`tellme`:** answers nutrition questions with `health_summary`, and runs the backfill.

## Backfill

The extraction needs the AI, so the backfill is a tool the chat drives, not a CLI command. Say
"backfill my meals" (the **tellme** skill's "Health backfill" section).

1. `health_backfill({action: "next"})` hands over a batch of past public entries that describe food,
   exercise or weight in text and don't log it yet: daily check-ins, health and fitness entries, and
   any entry with a Meals, Exercise, Weight or similar section. Newest first, with just those
   sections.
2. The agent logs each with `update_entry_meta` (`intake`, `activity`, `weight`), resolving foods
   through the normal chain. A food eaten often costs one lookup for all of its days. The text is
   never changed.
3. Vague food ("leftovers") gets a low-confidence estimate rather than a question. Nobody wants a
   long list of questions about old meals.
4. `health_backfill({action: "done", ids})` records the batch, nothing-to-log entries included, in
   `.brain/research/health-backfill.json`, so the backfill resumes where it stopped.
   `status` counts what's left.

## Health view

A fourth top-level view, next to Converse, Explore and Work, with three tabs. It's all public, so
it works while the brain is locked.

- **Day:**
  - Date picker.
  - Headline totals: calories in, exercise, net, protein, carbs, fat, fiber.
  - The meals, each item with its amount, calories and basis mark (`~` estimated, `⧗` pending), and
    a link to its entry.
  - The full nutrient panel, grouped by category, with % Daily Value bars. Nutrients to stay under
    (sodium, saturated fat, added sugars) turn orange when you go over.
  - Exercise and weight for the day.
  - Meals are grouped by meal (breakfast, lunch, dinner, snack, drink), and each food carries a chip
    for the entry it came from.
- **Trends:**
  - A range picker (7 days, 30 days, 90 days, 1 year).
  - Averages for the range: calories, protein, exercise minutes, the weight trend's change, days
    logged.
  - Weight: weigh-ins as dots, the trend as a line.
  - Daily calories with a 7-day average, and exercise calories beside them.
  - Any nutrient's daily amount, with its Daily Value as a dashed line.
  - Clicking a day opens it.
- **Foods:**
  - Search the library, filtered by kind, pending or estimated.
  - A food page: serving, every nutrient with where its value came from, revisions, the entries that
    use it, **Edit**, **Merge**, and later **Scan label**.
- **Two references for every nutrient.** Each nutrient is measured against both:
  - **FDA Daily Value** (the 2,000 kcal label reference, from the catalog). It always applies.
  - **Your target**, when you've set one.

  The bar fills against the FDA value, a tick on the bar marks your target, and the row shows both
  percentages (for example `Protein 138 g · 276% DV · 86% of 160 g`). Version 1 has no goals yet,
  so it shows only the FDA column. The view is built for both from the start, so goals add a column
  rather than a redesign.
- **Charts** are hand-written SVG, so no chart library is added.
- **One brain.** The view reads one brain on this computer: the default brain when it's selected,
  otherwise the first selected. A brain on another computer can't be shown yet.

## Phases

All five are built, with tests that use recorded USDA and Open Food Facts responses through a fake
`fetch` (tests never call Claude or the network).

1. **Food library:** the catalog, `foods/` read and write, revisions and versions, `food_find`,
   `food_lookup` (USDA, Open Food Facts), `food_upsert`, `food_read`, `food_merge`, and the checks.
2. **Logging:** `intake`, `activity` and `weight` on entries, `health_summary` (added up from the
   files, no index tables), the MET table, the skill changes and the "day so far" line.
3. **Health view:** Day, Trends, Foods, served by `/api/health/*`.
4. **Web tier and queue:** `LLACER_FOOD_WEB` in both engines, `food_queue`, the research skill's
   queue-first step, the scheduled task's every-poll check and the gate's `--vault`.
5. **Backfill:** `health_backfill` and the tellme skill's steps.

**Later:**
- Goals ("lose 15 lb by March", "160 g protein a day"), a profile, Mifflin-St Jeor plus an activity
  factor, and an adaptive TDEE from intake against the weight trend.
- Label and plate photos.
- Food-delivery receipts from Gmail.
- Links between food and mood or energy.
- Smart scale import.
- A weekly review entry.
- A tappable Logged strip on the draft card (change an amount or swap a food without typing).
- The Health view for a brain on another computer.

## Open questions

- **Photos.** Meal photos will need an upload path and image display in the web app. Neither exists
  today, and both belong to the photo phase.
