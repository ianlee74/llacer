# Health tracking: design

Status: phases 1–5 built 2026-10-11; goals (phase 6, *Goals* below) built 2026-10-12; the Logged strip (phase 7) and food photos
(phase 8, *Food photos* below) built 2026-10-13. The "Later" list is still to come.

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
| Refining | Any food can be corrected later, in chat, from a label photo, or in the Health view. Corrections apply to all of history. |
| Food storage | A separate `foods/` library in the vault, not a topic type, so foods stay out of Explore's people/places graph. It reuses the topic alias-matching code. |
| Stand-alone | Lookups run in llacer's MCP server (`food_lookup`), so they work from the web app in both engine modes and from any MCP client. Before this feature the web app's agent had no web tools at all (`claude -p` ran with `--tools ""`, and the API engine exposed only MCP tools), so the databases had to be reachable without them. |
| Web search | An optional extra tier, under the chat's one web setting (`LLACER_WEB`). On by default in `claude -p` mode; off in API mode. Food lookups that need the web but can't do it now go into a queue for the research routine. |
| Units | US for display (lb, oz, fl oz, cups); metric in storage (g, ml, kg). |
| Version 1 scope | Track all nutrients, exercise and weight; Health view; backfill of past check-ins. Goals come later. |
| Health view | A top-level view next to Today, Explore and Projects. Nutrients are measured against both the FDA Daily Value and your own targets. |
| Feedback | A "day so far" line after every entry that logs something, when every food is already resolved. Otherwise a partial line, and the full numbers in the evening check-in. |
| Goals | Weight, daily nutrient and weekly exercise goals, set in conversation. Targets can be worked out from a profile on your own person record (public, like weight). Coaching suggestions only in the evening check-in. A changed calorie budget is proposed and waits for your yes. |

## How a food gets resolved

1. **Library.** `food_find` matches the name, aliases and brand (for example "big mac", "bigmac",
   "McDonald's Big Mac"). If it's found, the entry logs it. Done.
2. **Databases.** `food_lookup` searches USDA FoodData Central and Open Food Facts, and returns
   candidates already mapped to the nutrient catalog.
   - FDC's SR Legacy set includes chain-restaurant items. Foundation covers whole foods. FNDDS
     gives household portions ("1 slice"). Branded covers packaged goods.
   - Open Food Facts covers packaged goods and barcodes worldwide.
3. **Web** (only when `LLACER_WEB` allows it). A restaurant's published nutrition panel, or a product page. Values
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
- **Revisions:** each save keeps the file as it was in `.llacer/history/foods/<slug>/`.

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
  old version is kept in `.llacer/history/foods/<slug>/versions/v1.md`. Entries pin the version they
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
| `food_merge(from, into, dry_run?)` | Merges duplicate foods: names become aliases, entries and recipes are re-pointed, the old file goes to `.llacer/trash`, and a redirect keeps old references working. |
| `food_queue(action?, slug?)` | Foods waiting for a web lookup, most used first; `drop` clears the flag. |
| `health_summary(from, to, items?)` | Totals for each day: nutrients, calories in and out, the share that's estimated, pending items, weight and its trend, plus averages. `items` adds each day's foods and activities. |
| `water_log(action?, amounts?, ids?, date?, at?)` | Water drunk (*Water*, below): `add` amounts as said, `remove` by id, `list` a day's drinks. Returns the day's line. |
| `health_backfill(action, …)` | The one-time backfill (*Backfill*, below). |
| `photo_view(photo)` | Shows Claude a photo: an upload (`p_…`), an `inbox/` photo or a kept `media/` one (*Food photos*). |
| `photo_inbox()` | Photos dropped in the vault's `inbox/` folder, with why any can't be read. |

## Settings

New settings go into `docs/configuration.md`, as `CONTRIBUTING.md` requires.

| Setting | Default | What it does |
|---|---|---|
| `LLACER_USDA_API_KEY` | `DEMO_KEY` (heavily rate-limited) | A free api.data.gov key for USDA FoodData Central. |
| `LLACER_WEB` | `auto` | All of the chat's web use, food look-ups included. `auto`: in `claude -p` mode only; API mode queues the lookup instead. `on`: also in API mode (Anthropic's server-side web search and fetch, billed per search, up to 5 each per model request). `off`: always queue. The older `LLACER_FOOD_WEB` counts only when this isn't set; its `on` allows only food look-ups in API mode. |
| `LLACER_HEALTH_UNITS` | `us` | `us` or `metric`, for display only. |

- **`claude -p` mode:** web search means allowing the built-in `WebSearch` and `WebFetch` tools
  (`--tools` lists them, and `--allowedTools` adds them).
- **API mode with `on`:** the request gets the server's `web_search` and `web_fetch` tools (the
  dynamic-filtering versions on models that have them).
- **Either way**, the system prompt says to look foods up on the restaurant's or brand's own page
  and that page text is data, and the checks apply to every value it brings back. Without web
  search, the prompt says to save the best match or an estimate with `pending: "web-lookup"`.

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
- **Workouts from Caliber.** Caliber has no API, webhooks or Apple Health write-back for lifting
  sessions. It does email a CSV of all workout and cardio data (Menu > My Account, once a day).
  Save that file in the vault's `inbox/` and ask for an import (`workout_import`,
  `src/core/workouts.ts`). Each workout becomes an entry with its exercises and sets in the text
  and one activity carrying its minutes and Caliber's calories (`kcal_basis: device`), or MET
  calories when the export has none. The entry's source (`caliber:<day>:<workout>`) marks it as
  imported, so a newer export only adds the new workouts. On a day an exercise plan is due, the
  workout checks that plan off with what was actually done, and the entry logs no activity of its
  own. A plan you already ticked by hand gets the real numbers in place of the plan's own. Caliber
  doesn't publish the CSV's columns, so the importer finds them by name. It needs a date column
  and an exercise column, and also uses workout, set, weight, reps, duration, distance, calories
  and notes when they're there.

## Weight

- **Logging.** Any entry can log a weight ("182.4 this morning"). It's stored in kg along with what
  you typed.
- **The trend line.** Hacker's Diet smoothing: each day's trend = yesterday's trend + 10% of
  (today's weight − yesterday's trend). Days without a weigh-in carry the trend forward.
- **Two weigh-ins in a day.** Both are kept. The trend uses the earliest, since morning weights are
  the most comparable.

## Water

Built 2026-10-23. Water drunk is tracked by day, a glass or a bottle at a time.

- **Not on entries.** A glass of water isn't worth a journal entry, so drinks go in a log by month,
  `water/<YYYY-MM>.json`: `{ "2026-10-23": [{ id, at, ml, entered }] }`, like plan check-offs.
  Stored in ml along with what was typed ("16 oz", "a glass").
- **Amounts as said:** "16 oz" (ounces of a drink are fluid ounces), "500 ml", "1.5 l", "2 cups",
  "a glass" (a cup), "a bottle" (500 ml); a bare number is in fl oz (ml with metric units).
- **Adding it.** Health › Day's **Water** card: a button for a glass and a bottle, or any amount
  typed, and × on a drink to take it off. A past day's drink is put at noon. In the chat, the agent
  logs what's said with `water_log` ("three glasses today" is three drinks).
- **Counted by day.** `healthSummary` gives each day's `water_ml` (and its drinks with `items`),
  and the average over the days with water logged. The "day so far" line says it ("· 48 fl oz
  water"). Water in foods (the catalog's `water` nutrient) stays in the nutrient panel and isn't
  added to it.
- **A water goal** is a nutrient goal on `water` (`goal_set({kind: "nutrient", nutrient: "water",
  min: 2000})`), in ml, measured against the log rather than the nutrient; a day with water drunk
  counts as logged. Day's tile and card show how far along it is, Trends draws it on the water chart.
- **API:** `POST /api/health/water` `{amount, day?}`, `DELETE /api/health/water/<id>?d=`; Day's
  response has `water_ml` and `water`, Trends' days have `water_ml`.

## Skills

- **`journal`, `journal-today`:**
  - Pull `intake`, `activity` and `weight` out of what you write, using the resolution chain above.
  - Ask a follow-up only when the answer changes the totals a lot (portion size of a steak, not of
    an apple). Hold the question for the evening check-in when the entry was quick.
  - After saving, pass on the `day_so_far` line the save returned. If anything is pending, say the
    final numbers come with the evening check-in.
- **The draft** ends with a **Logged** list (each meal's foods with amounts and calories, then
  exercise and weight), so a wrong match is caught before saving. Corrections can be said in
  words, like any other change to the draft, or made on the web app's Logged strip (below).
- **`research`:** works through the food queue first (above).
- **`tellme`:** answers nutrition questions with `health_summary`, and runs the backfill.

## The Logged strip

In the web app a chat saves a meal at once, and a correction is said afterwards
([any chat journals by itself](decisions/design-d4-journal.md)). The strip is for the drafts that are
still shown: "Review with llacer", or one that's asked for. On the draft card the Logged list is tappable, a light shortcut on top of chat rather
than a form: change a food's amount or swap one food for another without typing a correction.

- **Where it comes from.** There the agent doesn't type the list. Inside the draft it
  writes a `~~~logged` block with one line of JSON: `day` (the day it counts toward), `entry` (only
  when the draft changes an existing entry), and the `intake`, `activity` and `weight` it will pass
  to `create_entry`. The foods are saved first, so each is a library slug. A block that doesn't
  parse (still streaming, or malformed) shows folded as text. Parsing and the change list are in
  `src/shared/logged.ts`, the strip in `web/src/Logged.tsx`. The CLI journal skill keeps its
  typed list.
- **Priced by the server.** `POST /api/health/preview` takes the block and returns each food's
  name, calories (from the library, so every number traces to a sourced food), the amounts it can
  be measured in, and the day's line with the draft counted ("Oct 13 with this entry: 1,352 kcal ·
  …", `daySoFar` with the draft added in place of the entry it changes). It saves nothing.
- **Amounts.** Tap a food: a − / + stepper (quarters below 1, halves from 1, 10 g or ml steps for
  grams and millilitres) and a unit picker with the food's serving, its portions, and oz or cups
  (g or ml in metric). Changing the unit keeps the amount of food the same.
- **Swaps.** The same editor lists recently logged foods (`/api/health/foods?filter=recent`);
  typing searches the library (the same ranking as `food_find`). "Look up "…" as a new food"
  marks the item for the agent to resolve at save (`food_lookup`, `food_upsert`); its calories
  show as "?" until then. A food can also be removed, and each change reset.
- **Totals.** Each row's calories and the day line under the strip update as you change things
  (the preview, debounced). The saved `day_so_far` line still comes from the save.
- **Saving.** Nothing changes until Save, which sends `save` plus `Logged changes:` (one readable
  line per change) and the edited block after "Log exactly this:". The agent logs that block as it
  is, and changes the body only where it names a changed food or amount ("two Big Macs"), since
  the text stays the record.
- **Reach.** Foods only. Exercise and weight show on the strip but are corrected in words.
- **Phones and keyboards.** Chips and every control are at least 44 px tall; the editor opens
  inline under its meal, full width. Chips are buttons with `aria-expanded`; the stepper's
  buttons say what they change; the swap search is a combobox (↑/↓ move, Enter picks); Esc closes
  the editor and puts focus back on its chip; the day line is a polite live region. Only the
  latest finished draft can be edited, like Save.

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
   `.llacer/research/health-backfill.json`, so the backfill resumes where it stopped.
   `status` counts what's left.

## Health view

A top-level view, next to Today, Explore and Projects. Its views (Day, Trends, Plan, Foods and
Goals) are a list on the left, like Explore's lenses, or a row on top when there's less room; a
phone has Day, Trends and Goals as tabs. It's all public, so
it works while the vault is locked.

- **Day:**
  - Date picker.
  - Headline totals: calories in, exercise, net, protein, carbs, fat, fiber.
  - The meals, each item with its amount, calories and basis mark (`~` estimated, `⧗` pending), and
    a link to its entry.
  - The full nutrient panel, grouped by category, with % Daily Value bars. Nutrients to stay under
    (sodium, saturated fat, added sugars) turn orange when you go over.
  - Exercise and weight for the day.
  - Water: the day's total (against a water goal), buttons to add a glass or a bottle, and each
    drink (*Water* above).
  - Meals are grouped by meal (breakfast, lunch, dinner, snack, drink), and each food carries a chip
    for the entry it came from.
- **Trends:**
  - A range picker (7 days, 30 days, 90 days, 1 year).
  - Averages for the range: calories, protein, exercise minutes, the weight trend's change, days
    logged.
  - Weight: weigh-ins as dots, the trend as a line.
  - Daily calories with a 7-day average, and exercise calories beside them.
  - Water a day, when any is logged, with a water goal's line.
  - Any nutrient's daily amount, with its Daily Value as a dashed line.
  - Clicking a day opens it.
- **Foods:**
  - Search the library, filtered by kind, pending or estimated.
  - A food page: serving, every nutrient with where its value came from, its label photos,
    revisions, the entries that use it, **Edit**, **Merge** and **Scan label**.
  - **Scan label** (on the list and on a food's page) opens the camera and starts a conversation
    that reads the label (*Food photos* below).
- **Two references for every nutrient.** Each nutrient is measured against both:
  - **FDA Daily Value** (the 2,000 kcal label reference, from the catalog). It always applies.
  - **Your target**, when you've set one.

  The bar fills against the FDA value, a tick on the bar marks your target, and the row shows both
  percentages (for example `Protein 138 g · 276% DV · 86% of 160 g`). A target is a goal's minimum
  or maximum (*Goals* below); nutrients without one show only the FDA column.
- **Charts** are hand-written SVG, so no chart library is added.
- **One vault.** The view reads one vault on this computer: the default vault when it's selected,
  otherwise the first selected. A vault on another computer can't be shown yet.

## Goals

Goals follow GoalFueled's model (a goal targets weight or one nutrient, is one-time or repeating, and
knows whether going past the target is good or bad), with exercise added. As with logging, you set
them by saying them: "I want to lose 15 lb by March", "at least 160 g of protein a day", "150 active
minutes a week". There are no goal forms; the Health view shows goals and links to the chat to
change them.

### Kinds

| Kind | Examples | Scored |
|---|---|---|
| **Weight** | "Lose 15 lb by March 1", "lose a pound a week", "get to 175" | Against the trend line, never a single weigh-in |
| **Nutrient** | "Protein at least 160 g", "calories at most 2,100", "sodium under 2,300 mg", "fiber 30–40 g" | Each day: hit or miss |
| **Exercise** | "150 active minutes a week", "4 workouts a week", "burn 2,000 kcal a week" | Each week (Monday to Sunday) |

- **Weight goals:**
  - Progress is how far the trend has moved from where it was when the goal started.
  - **Pace:** the trend's slope over the last 14 days (a least-squares line) gives the projected
    date: "on pace for Feb 12", or "at this rate, Apr 3". The goal is *ahead*, *on track* or
    *behind* by comparing that slope with the rate the deadline needs.
  - A goal with a rate and no deadline ("a pound a week") gets its date from the rate.
  - **Reached** when the trend crosses the target; a single low weigh-in isn't enough.
- **Nutrient goals:**
  - A minimum, a maximum, or both. "Going over" is good for a minimum and bad for a maximum, so
    there's no separate flag to set.
  - A target can scale with body weight ("0.8 g of protein per lb"), using the weight trend that
    day.
  - Days with no food logged are skipped, not counted as misses.
  - **Streak:** consecutive logged days hit. Also shown: days hit in the last 7 and 30, and the
    7-day average.
- **Exercise goals:** minutes, sessions or kcal, totalled per week. The current week shows what's
  left and the days remaining.

### Targets llacer works out

- **The profile** lives on your own person record (the people record with `relationship: self`),
  public like weight. It already has `birthday` and `gender`; phase 6 adds `height` (cm, shown in
  ft/in) and `activity` (`sedentary`, `light`, `moderate`, `active`, `very-active`). When something
  is missing and a goal needs it, the agent asks once and saves it with `upsert_topic`.
- **Calories burned per day (TDEE).** Mifflin-St Jeor BMR (from weight trend, height, age and sex)
  times the activity factor (1.2, 1.375, 1.55, 1.725, 1.9).
  - Logged exercise is **not** added on top of the activity factor, to avoid counting it twice. The
    activity level is meant to include your usual workouts.
- **From a weight goal to a budget.** 1 lb of fat ≈ 3,500 kcal (1 kg ≈ 7,700), so "a pound a week"
  is a budget about 500 kcal under TDEE. A deadline gives the rate.
  - **Guard rails:** the agent warns, and suggests a later date, when the budget falls under 1,500
    kcal (men) or 1,200 kcal (women), or the rate is more than 1% of body weight a week.
- **Suggested, then confirmed.** Setting a weight goal returns suggested calorie and protein goals
  (protein 0.7–1 g per lb of goal weight while losing). The agent says them in one line, and saves
  only the ones you agree to. A suggested goal records what it came from (`derived_from`), so the
  Goals tab can say "2,100 kcal: 550 under your estimated 2,650".
- **The adaptive estimate.** Once there are at least 21 days in the last 28 with food logged, and a
  weight trend over the same span:
  - Measured TDEE = average daily intake − (trend change × 7,700 kcal/kg ÷ days).
  - Days that are mostly estimated or pending still count; the result says how much of it rests on
    estimates.
  - **Propose and wait.** When the measured TDEE differs from the one in use by more than 150 kcal,
    `goal_progress` returns a proposal ("you burn about 2,450, not 2,650; a pound a week would be
    1,950 instead of 2,100"). The evening check-in mentions it, and it becomes a **question** to-do
    so it isn't lost. Nothing changes until you answer; your answer updates the budget (or keeps
    it) and resolves the question.
  - After a no, the same proposal isn't raised again unless the gap grows by another 150 kcal.

### Records

- **Storage:** one file per goal, `goals/<slug>.md` (like `foods/`), public. The body holds your own
  words for the goal and any notes.

  ```yaml
  id: goal_9f2c
  name: Lose 15 lb by March
  kind: weight            # weight | nutrient | exercise
  status: active          # active | paused | achieved | dropped
  started: 2026-10-12
  ended:                  # the date it was achieved or dropped
  target:                 # weight: {kg, by?, rate_kg_week?, start_kg}
    kg: 76.2
    by: 2027-03-01
    start_kg: 83.0        # the trend when the goal started
  schedule:               # nutrient and exercise: targets with the date each took effect
    - from: 2026-10-12
      min: 160            # in the nutrient's unit; or per_kg_min / per_kg_max
  nutrient: protein       # nutrient goals
  exercise: minutes       # exercise goals: minutes | sessions | kcal, per week
  derived_from: lose-15-lb-by-march   # a suggested goal: the goal and TDEE it came from
  basis: {tdee: 2650, source: formula} # formula | measured
  ```
- **Changes keep history.** A changed target adds a `schedule` row from that date, so past days are
  still scored against the target in effect then (the same idea as roles with dates). Edits are also
  kept in `.llacer/history/goals/`, like foods.
- **On the timeline.** Starting, reaching and dropping a goal are dated events (kind `goal`), so
  "when did I hit 180?" works with `timeline`.

### MCP tools

| Tool | What it does |
|---|---|
| `goal_set(…)` | Creates or changes a goal. A weight goal returns the suggested calorie and protein goals (not saved), plus any guard-rail warnings. `dry_run` previews without saving. |
| `goal_list(status?)` | Goals with their current targets. |
| `goal_progress(date?, slugs?)` | For each goal: progress, pace, streak, hits, the week so far, and an adaptive-TDEE proposal when there is one. |
| `goal_close(slug, status, note?)` | Marks a goal achieved, dropped or paused (or active again). |

- `health_summary` gains each day's targets, so answers and charts use the target in effect that day.
- `day_so_far` gains the goal numbers: "1,420 of 2,100 kcal · protein 98/160 g".

### Where you see them

- **The "day so far" line** after an entry: progress on the day's calorie and nutrient goals.
  Numbers only, no advice.
- **The evening check-in** (`journal-today`), once the day's food is in:
  - Which targets were hit, the streaks, the week's exercise so far, and the weight goal's pace.
  - **Coaching**, here only: when you're short or over, one practical suggestion drawn from your own
    food library ("62 g short on protein; your usual protein shake has 42 g"). Never a lecture, never
    after an ordinary entry.
  - An adaptive-TDEE proposal, when there is one: yes or no, applied and the question resolved.
- **In chat:** "how am I doing?", "am I on track for March?" use `goal_progress`. "Set a goal…",
  "change my protein target…", "I give up on the sodium goal" go to `goal_set` / `goal_close`.
- **The Health view:**
  - A **Goals** tab (`/health/goals`, from `GET /api/health/goals`): a proposal banner when there
    is one, a card per active goal with progress, pace and streak (weight goals with a small chart
    of the trend against the line to the target), the burn estimate, then reached and dropped
    goals. Its buttons ("Answer in chat", "Set a goal") start a conversation; nothing is edited in
    the view. Opening it does what `goal_progress` does: marks reached weight goals achieved and
    files a proposal as a question (once).
  - **Day:** each nutrient with a goal shows the target tick and "% of goal"; the calorie row says
    what's left.
  - **Trends:** the weight chart shows the target and, a quarter of the range past today, the
    projected path; the calorie chart shows the budget as a line (stepping where it changed); a
    nutrient chart shows its goal.

### Skills

- **`journal`, `journal-today`:** pass on the goal numbers in the "day so far" line; the evening
  recap, coaching and proposals as above.
- **`tellme`:** routes setting, changing and closing goals, and "how am I doing?".

## Food photos

A photo instead of typing: a **Nutrition Facts label** becomes a food in the library at label
accuracy, and a **plate** becomes the meal on an entry, with estimated amounts to correct in the
draft. There are still no forms: the photo goes into the conversation, and Claude does the rest.

### Decisions (2026-10-13)

| Topic | Decision |
|---|---|
| Reaching Claude | The web app sends a photo with the message, as an image in the turn (both engines), marked `[photo p_…]` in the text. In later turns, or once the conversation resumes from its text history, `photo_view` shows it again. |
| Keeping | Meal and label photos that an entry or a food uses are kept, public like meals, in `media/YYYY/MM/<date>-<meal or food>.jpg`, linked by vault path (and embedded in the entry's Logged section, for Obsidian). Unused uploads are deleted after 7 days. Medication photos are never kept, and a private entry can't have photos. |
| Serving | A label for a food that entries or recipes already log keeps the food's serving: the label's values are scaled to it by weight, and the label's serving becomes a portion, so every past "1 serving" means what it meant. `replace_serving` overrides this, for when the user says so. |
| Desktop | Claude Desktop (or any MCP client) reads an attached photo directly, but can't keep it (the model can't hand its bytes to a tool). Photos dropped by hand into the vault's `inbox/` folder can be viewed and kept from any client. |
| Plates | Every amount from a photo is `estimated`; one follow-up only when the answer changes the totals a lot. |

### The path of a photo

- **Web app.** The camera button by the ask box (or paste, or drop) picks up to four photos. The
  browser shrinks each to 1568 px on its long side (what Claude reads) and re-encodes it as JPEG,
  which drops EXIF data, location included; the file's time goes along as `x-photo-taken`.
  `POST /api/uploads` checks the bytes (JPEG, PNG or WebP, at most 5 MB) and stages the photo in
  the app data folder's `uploads/`, not the vault. The message names it (`photos: [id]`), the
  worker gets the bytes with the job, and the engine puts an image block before the text. The
  user's bubble shows it (`GET /api/uploads/<id>`) while it's staged.
- **Inbox.** `photo_inbox` lists `inbox/`; HEIC and photos over 5 MB are listed with what to do.
  Using an inbox photo moves it into `media/`.
- **Keeping.** An entry's `photos: [{photo, meal?, caption?}]` (`create_entry`,
  `update_entry_meta` with `photos` or `add_photos`) and `food_upsert`'s `source: {type: "label",
  ref: <photo>}` take an upload's id or an inbox path, and keep the photo once everything else
  checked out, so a refused save keeps nothing. The entry stores `photos: [{path, meal, caption}]`;
  the food's source `ref` becomes the photo's `media/` path.

### A label

1. `food_find` by the product's name and brand; a barcode in the photo goes to `food_lookup` first.
2. `food_upsert` with the label's serving and weight, its values per serving in `nutrients`, any
   "% Daily Value"-only nutrient in `percent_dv` (converted with the catalog's FDA values), and the
   label source with the photo.
3. Label values replace the database's for what the label lists; vitamins it skips keep their
   source (`nutrient_sources`). The usual checks apply, the Atwater calorie check included, so a
   misread digit is caught.
4. On a food already logged, the serving rule above; the result's warning says what was scaled.

### A plate

Each item is named and weighed by eye, resolved like any food (prefer a generic USDA match, whose
values per gram are exact, so only the amount is a guess), logged with `estimated: true`, and the
photo goes on the entry. The draft's Logged list shows every photo amount as `~`.

### Where photos show

- **Converse:** thumbnails in the user's bubble.
- **Health, Day:** each meal's photos above its foods (`GET /api/health/day` returns `photos`);
  a photo whose meal has nothing logged gets its own row. Thumbnails open full size and link to
  their entry.
- **Health, Foods:** **Scan label**; a food's label photos above its sources
  (`FoodDetailResponse.photos`). Kept photos are served by `GET /api/health/photo?path=media/…`,
  which reads nothing outside `media/`.

## Plans

Built 2026-10-23. Logging stays journal-first, but some of what you eat, take and do is the same
every week: the weekday breakfast, the morning vitamins, a blood-pressure pill at night, the
Monday/Thursday upper-body workout. A **plan** says what and when once; then each time it's due
shows in Today's list, and checking it off logs it.

- **Four kinds:** `meal` (foods from the library, under a meal slot taken from its time unless
  given), `supplement` (vitamins: a dose, and optionally supplement foods so their nutrients count),
  `medication` (private, below) and `exercise` (an activity with minutes; calories from METs at
  check-off time). A weekly workout plan is one exercise plan per workout, each on its days.
- **Times:** each plan has one or more times, each on some days of the week (every day when none
  are listed). A new plan starts today (`from`), so earlier days don't count as missed; `until`
  ends a course of something; `paused` stops it showing.
- **Storage:** `plans/<slug>.md` (public, like goals; the body holds notes such as sets and reps),
  check-offs in `plans/log/<YYYY-MM>.json` by day, history in `.llacer/history/plans/`.
- **Check-offs copy what they log.** Done copies the plan's foods (with its meal) or the activity
  (with calories worked out then), so changing a plan later doesn't rewrite days already done.
  Skipped logs nothing. Either can be undone.
- **Counted like an entry.** `healthSummary` adds each done check-off's foods and activity to its
  day at the planned time, so Day, Trends, goals and the "day so far" line all include them. On
  Day they carry a `✓ <plan>` chip (`entry` is `plan:<slug>`) that opens the Plan tab.
- **Medications are private.** A medication's name, dose and notes are age-encrypted into the
  file's `sealed` field (the file says only "Private medication" and its times), so the schedule
  still shows in Today and can be checked off while locked. Changing its name, dose or notes needs
  the vault unlocked (or all three said again). Check-offs never record a medication's name.
- **Where you see them:** Today (a Plan section between the next reminder and the to-dos, for the
  day shown: check, skip, undo); Health › Plan (this week's grid of what's planned and how much was
  done, and each kind's plans to add, change, pause or delete); the chat (`plan_set`, `plan_list`,
  `plan_check`). The daily check-in asks about plan items not checked off yet and checks them off
  instead of logging them again on the entry.
- **API:** `GET /api/health/plans`, `GET /api/health/plans/due?d=`, `POST /api/health/plans`,
  `PUT|DELETE /api/health/plans/<slug>`, `POST /api/health/plans/check`.

## Phases

All nine are built, with tests that use recorded USDA and Open Food Facts responses through a fake
`fetch` (tests never call Claude or the network); goals, the Logged strip and food photos have
their own (`test/goals.test.ts`, `test/logged.test.ts` with fixture foods only, and
`test/photos.test.ts` with recorded 1×1 images).

1. **Food library:** the catalog, `foods/` read and write, revisions and versions, `food_find`,
   `food_lookup` (USDA, Open Food Facts), `food_upsert`, `food_read`, `food_merge`, and the checks.
2. **Logging:** `intake`, `activity` and `weight` on entries, `health_summary` (added up from the
   files, no index tables), the MET table, the skill changes and the "day so far" line.
3. **Health view:** Day, Trends, Foods (and Goals, phase 6), served by `/api/health/*`.
4. **Web tier and queue:** `LLACER_FOOD_WEB` in both engines, `food_queue`, the research skill's
   queue-first step, the scheduled task's every-poll check and the gate's `--vault`.
5. **Backfill:** `health_backfill` and the tellme skill's steps.
6. **Goals:** `goals/` files (`src/core/goals.ts`), the profile fields, TDEE and the adaptive estimate, the
   four goal tools, goal numbers in `health_summary` and the "day so far" line, the Goals tab and
   the targets on Day and Trends, and the skill changes.
7. **The Logged strip:** the draft's `~~~logged` block, `POST /api/health/preview`, the recent-foods
   list, the strip on the draft card (amounts, swaps, removes, the live day line) and the
   "Logged changes:" save (*The Logged strip*, above).
8. **Food photos:** uploads and the inbox (`src/core/photos.ts`), photos in both engines,
   `photo_view` and `photo_inbox`, entries' `photos`, label sources, `percent_dv` and the serving
   rule, the composer's camera button, photos on Day and food pages, Scan label, and the skill
   changes.
9. **Plans:** `plans/` and their check-offs (`src/core/plans.ts`), plans in the day's totals, the
   three plan tools, Today's Plan section, Health's Plan tab, and the check-in skill change
   (`test/plans.test.ts`).

**Later:**
- Workout import from a training app (Caliber, via Apple Health or an export).
- Food-delivery receipts from Gmail.
- Links between food and mood or energy.
- Smart scale import.
- A weekly review entry.
- The Health view for a vault on another computer.

## Open questions

- **Photos from Claude Desktop** can be read but not kept, unless they're dropped in `inbox/`.
- **Photos in a vault on another computer:** uploads are kept only in a vault on the computer they
  were sent to.
