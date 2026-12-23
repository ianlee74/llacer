---
name: journal
description: Create a journal entry in the user's llacer second brain. Use when the user wants to journal, log, record or "remember" something that happened, describes their day, or when a scheduled journal nudge fires. If they give no text, interview them about their day. Saves a public entry whose sensitive parts can be kept private inline (encrypted); a whole entry that starts with "private" or is all sensitive goes to journal-private.
---

# journal

Turn what the user says into a well-structured llacer journal entry. Uses the `llacer` MCP tools.

**Starts with "private"?** If the entry text begins with the word "private" ("private: …",
"private - …", "Private …"), switch to the **journal-private** skill now, without asking,
and drop that leading word from the content.

## 1. Establish when and where
When the text is already there, look everything up in one go: `prepare_entry` takes every food,
person, organization, place and candidate tag it mentions and returns what `get_context`,
`food_find`, `find_topic`, `resolve_place`, `resolve_tags` and `list_entries` would. Use those
only for what's left. Make calls that don't depend on each other in one message.
1. Call `get_context` (or `prepare_entry`) for the current local time.
2. **occurred** = now, unless the user names a time ("yesterday evening", "Saturday", "last spring").
   Resolve relative phrases against *now* and pass an explicit ISO timestamp or date, plus
   `occurred_precision` when vague (day / week / month / year / approx).
3. **written_at**: call `current_location`.
   - `how: "device"` with a matched place → use it.
   - `how: "ask"` → the user is probably on their phone (Remote Control). Do NOT use the PC's
     location. Ask "Where are you right now?" Accept a role ("home", "mom's"), a place,
     a city, or a map link.
   - `how: "default"` → use the default place, but confirm if the entry mentions travel.

## 2. Get the content
- **Text provided** → keep the user's voice. Fix typos and light structure only. Don't embellish.
- **No text** → interview them, **one question at a time**, conversationally:
  1. "What stood out today?" (highlights first)
  2. Who they spent time with or talked to.
  3. Where they went (for the itinerary): times are welcome but optional.
  4. Work: what they worked on and with whom — high level.
  5. Projects, hobbies, pets (health and training), fitness, anything they learned or watched or read.
  6. How they felt: mood and energy (1–5) only if they're willing.
  7. Anything unresolved or still to do (→ to-dos, see section 3), decisions made and why.
  - Follow up on vague answers ("it was fine" → "anything that made it fine or not?").
  - Stop when they say they're done. Never more than ~8 questions without checking in.
- **Nudge mode** (a scheduled nudge; times are up to the user, e.g. early evening and the next morning):
  - Window: from the previous nudge (or the start of today) until now.
  - Pre-fill questions from their calendar for that window (Google Calendar connector).
  - Pre-fill from `list_entries` with `author: agent` for that window (what research
    already found), so you ask about gaps instead of re-asking known facts.
  - If they don't respond, do nothing (don't create an empty entry).
  - **To-dos**: after the journal questions (not before), look at `get_context.todos`:
    - Anything **due** (`list_todos({due_before: today})`): mention it in one line each
      ("Due today: renew passport"). Mark it done if they say so.
      - Recurring reminders (`repeat` set) are mentioned the same way, with how often they
        repeat ("Due: download a Google Photos export — every 6 months").
      - When they've done it, `resolve_todo`; the next one is created automatically, so
        just tell them when it's due next (`next.due`). If they want to skip this time,
        resolve it as `dismissed` (it still repeats). If they want it gone for good,
        pass `stop_repeating: true`.
      - Not done yet → leave it open; it keeps showing as due until they do it or snooze it
        (`update_todo({due})`).
    - If there are open **questions**, offer one or two short ones
      (`list_todos({todo_type: "question"})`). Prefer ones about the window or about
      people who came up. Apply the answers and `resolve_todo`, as in **todo**.
    - If more are waiting, say how many and that "interview me" goes through them
      (**interview-me**). Keep mornings to about two questions in total.

## 3. Structure it
Build the `create_entry` arguments:
- **title**: short and specific ("Lunch with Priya; picked up the new bike on the way home").
- **type**: event | meeting | decision | milestone | reflection | idea | learning | health | fitness | travel | media | purchase | finance | hobby | pet | conversation.
- **people** (slugs). For every person mentioned:
  - Call `find_topic` (type `people`).
  - If there's no match, offer to create the person with `upsert_topic` (fields:
    `relationship`, `met`).
  - Disambiguate people who aren't clear ("Which grandma? What was her name?").
- **itinerary**: ordered stops for everywhere they went during the period, each
  `{ as | place, from, to, arrived, activity }`.
  - Use `as: "home"` / `as: "mom's"` for roles. llacer resolves them **at the entry's
    date** (home may have been a different house back then).
  - For a new venue:
    1. `resolve_place` first.
    2. If it's unknown, `geocode_place` (OpenStreetMap) and show the user the address.
    3. `upsert_place` once they confirm.
  - Ambiguous places ("the doctor's office") get one follow-up question, which they can skip.
- **events**: every *dated fact* mentioned that happened at a different time than the
  entry. This is critical.
  - "Grandma was born 3/8/1941" → `{date: "1941-03-08", precision: "day", kind: "birth", people: [grandma], summary, source: {said_by: jane}}`.
  - "Last week her bike was stolen" → resolve against occurred:
    `{date: <occurred - 7d>, precision: "week", date_range: [..], estimated: true, kind: "incident"}`.
  - Use `source.said_by` whenever the fact is hearsay.
- **moments**: the entry picked apart into what happened when, so Today's "by when it
  happened" view shows each day only what happened on it, whenever it was written. One
  short past-tense line per thing the entry says happened, everyday things included
  (meals, work, a show watched, games, going to bed), each `{at, approx?, summary, people?}`.
  - Resolve times against `occurred` and each other: in a 10/15 entry, "last night at
    6:30 we had brats… then I worked for about an hour and came down about 8" gives
    `2026-10-14T18:30` dinner, `~19:00` worked, `~20:00` ice cream, `~20:00` the show.
    Mark worked-out or "about" times `approx`. No time at all: the date, with
    `time_of_day` (morning, afternoon, evening, night) when the text says.
  - What happened earlier on the entry's own day ("lunch today") is a moment too. Don't
    put it at the time the entry was written: a meal with no time goes at a usual time
    for it (breakfast ~08:00, lunch ~12:00, dinner ~18:00), `approx`.
  - Name what's specific ("Watched S1.E4 of [[y-marshals]] with Cameron"), but keep it to a
    line; the entry has the rest. Never put a private part's content in a moment.
  - Moments cover everyday things; `events` stay for dated facts worth putting on the
    timeline (a birth, a move, a trip). A notable one can be both.
- **tags**:
  1. Call `resolve_tags` with candidate names, `occurred`, and the text.
  2. Use the resolved slugs. Implied parents are automatic (acme ⇒ work), so don't
     add them separately.
  3. Use event tags whose dates cover the entry (e.g. a trip).
  4. New tags are fine (they auto-register). If the response has `tag_warnings`, ask
     whether to use the existing tag, add an alias, or keep both.
  5. Tags are categories and events, never people. People go in `people`.
- **topics**: projects, pets, hobbies, orgs, media mentioned. Use `[[slug]]` wikilinks in
  the body where natural.
- **project** (work entries): the one project the entry is about (a `projects` topic slug,
  found with `find_topic`). Meetings, 1:1s, standups and decisions about work usually have
  one. `list_templates` shows the shapes the user keeps for them (Meeting, 1:1, Standup,
  Decision record and their own); follow one when it fits, and set `type` to match. If the
  user asks to change how a template looks, call `save_template` (with a built-in's slug,
  that saves their own copy).
- **Drafts** (`list_drafts`, `create_draft`, `update_draft`, `append_draft`,
  `discard_draft`) are entries still being written in the web app's Today and Projects
  views. Keep creating entries directly with `create_entry`. Use `create_draft` only when the
  user asks for a draft, or to "keep notes" on something still going on (a meeting in
  progress) that they'll add to and send later:
  1. Start it from a template when one fits (`template: "meeting"`, with its `project`).
  2. Add to it with `update_draft`, passing the `rev` you last read as `expected_rev` (the
     user may be typing in the web app too; on a conflict, read it again with `list_drafts`).
  3. When they say it's done, remove empty `- [ ]` lines, then call `append_draft`. Don't
     also call `create_entry`, and don't add its `- [ ]` items or `/remind` lines with
     `add_todo`: they become to-dos (reminders with a due time) on append.
  - Never put private material in a draft (drafts are plain text): it goes through
    `create_entry` with `private: true` or `<private>` parts.
  - Don't append or discard a draft that has a `conversation` (it's being reviewed in
    Today) unless the user asks. `discard_draft` deletes it outright: confirm first.
  - The "draft" you show in chat for confirmation below is not a saved draft.
- **importance** 1–5 (milestones 4–5, routine 1–2). Also fill `mood` and `energy` when
  known.
- **Decisions** get a body section with Context, Options, Choice, Why, and Revisit date.
- **To-dos**: listen for things the user means to do or come back to:
  - "I need to remember to…", "I have to…", "don't let me forget…" → a `task`.
    Resolve any due date ("by Friday") against now.
  - "I should write about…", "I'll fill in the rest later", "I don't remember what happened
    between…" → a `gap`, with `gap_from`/`gap_to` when a period is named.
  - Something you couldn't settle and they skipped ("which grandma?") → a `question`.
  - List them in the draft under **To-dos**. Keep their wording, link them to the people
    and topics involved, and let the user drop any.
  - Plans that aren't things to do ("we're going to the lake next month") go in the body,
    or in `events` when dated. They aren't to-dos.
  - A medication, vitamin, meal or workout on a schedule ("eye drops every 4 hours", "my
    vitamin D each morning") is a Health plan, not a to-do: Today already lists it under Plan
    and it's checked off there. Check `plan_list` and offer to `plan_set` one if it's missing;
    don't add a to-do for the doses. Starting or stopping one on a later date ("start the
    allergy drops on Nov 1") can still be a to-do.
  - Don't use the `follow_ups` field. It's only a shortcut that creates linked tasks, and
    `add_todo` can also set the type, due date and links.

## 3a. Food, drink, exercise and weight
When the entry mentions what the user ate or drank, exercise, or a weigh-in, log it on the entry
as well as in the text. All of it is public: meals, calories, nutrients, vitamins and supplements,
exercise and weight. Only medications and health issues are private (section 4).
1. **Each food or drink** becomes an `intake` item: `{food, qty, unit, meal, at?, estimated?}`.
   - Split a meal into its foods ("Big Mac and medium fries" is two items). Something they make
     the same way every time ("my shake", "my usual breakfast") is one composite food: save it
     once with `components`, then log it as one item.
   - **Find it**: `food_find` with what they called it (and the brand). Use a match when it's
     clearly the same food. A food found here needs no lookup.
   - **New food**: `food_lookup` with the name and brand (or a barcode). Pick the candidate that
     is what they ate (brand and preparation matter; avoid ones with `problems`), then
     `food_upsert` with its name, brand, kind, serving, portions, nutrients and `source`, plus
     `aliases` for what the user called it. If a key label nutrient is missing (calories,
     protein, fat, carbohydrate, fiber, sugars, sodium), add your estimate and list it in
     `estimated`.
   - **Restaurant dishes and branded products**: the brand's own nutrition facts are best. If you
     can search the web, find the official values and save them with `source: {type: "web", ref:
     <url>}`. If you can't, save the best database match or your estimate with
     `pending: "web-lookup"` and a `pending_note` saying what's missing. Research looks it up
     later, and every entry that logged it updates.
   - **Homemade or vague** ("pasta", "leftovers"): a generic food from the lookup, or your own
     estimate (`source: {type: "ai-estimate"}`, every nutrient in `estimated`).
   - **Vitamins and supplements** are foods too (`kind: "supplement"`). **Medications are never
     intake**: they go in a private part.
2. **Amounts** as they said them: `qty` and `unit` ("12 fl oz", "1 medium", "2 slices"); no unit
   means servings. A guess ("a bowl", "about 6 oz") gets `estimated: true`. If an amount is
   refused because the food can't be measured that way, add the portion to the food first
   (`food_upsert` `portions`, with your estimate of its weight), then log it.
3. **Ask only when it matters**: a follow-up about the size of a big item (a steak, a pasta dish,
   a restaurant main) is worth one short, skippable question; condiments, fruit and coffee are
   not. Skipped → estimate and mark it `estimated`.
4. **meal**: breakfast, lunch, dinner, snack or drink. **at**: when it was eaten, if that isn't
   the entry's time ("last night's dinner" in a morning entry).
5. **Exercise** becomes an `activity` item: `{name, minutes}` in their words ("hilly bike ride").
   Give `kcal` only when they or a device said it (`kcal_basis: "device"` or `"user"`); otherwise
   llacer works it out from how hard the activity is and their weight.
6. **A weigh-in** becomes `weight` ("182.4 lb").
   **Plain water** isn't intake: log it with `water_log` (`amounts` as they said them, one per
   drink: "three glasses" is `["a glass", "a glass", "a glass"]`; `date` or `at` when it wasn't
   today). Other drinks (coffee, juice, a shake) stay foods.
7. **In the draft**, end with a **Logged** list: one line per meal with each food, its amount and
   its calories (from `food_find` / `food_upsert`), then exercise and weight, so the user can
   catch a wrong match before saving. (The web app's draft card builds this list itself from a
   `~~~logged` block, and lets the user change an amount or swap a food by tapping; its
   instructions say how.)
8. **Later corrections**: the wrong food or amount on an entry → `update_entry_meta` with the
   corrected `intake` (the whole list), or `add_intake` for something they forgot. Wrong nutrition
   for a food → `food_upsert` on that food (a correction: every entry that logged it updates).
   A recipe that changed → `food_upsert` with `new_version` (earlier days keep the old one).
   Duplicate foods → `food_merge` (dry run first, and ask).
9. **A goal said in passing** ("I really need to get back under 180"): log the entry as usual, then
   offer once to make it a goal (the **tellme** skill's "Health goals"). Don't set one unasked.

### Photos: a nutrition label or a plate
The user can send a photo instead of typing. In llacer's web app it arrives with the message,
marked `[photo p_…]` (look again later with `photo_view`). In another chat app you see the
attachment itself. Photos dropped in the vault's `inbox/` folder are listed by `photo_inbox`
(`photo_view` shows one). A photo given as `p_…` or `inbox/…` can be kept; one you only see as an
attachment can't, so say the values came from a photo that isn't kept (`source.note`). Never keep a
photo of a medication or anything else private: photos are public, and a private entry can't have one.
1. **A Nutrition Facts label** ("Scan label", or a photo of a wrapper or box) → a food in the library,
   not an entry (unless they also say they ate it).
   - Read the product's name and brand from the photo or the message; `food_find` first. Found → a
     correction of that food (`slug`); new → create it (`kind: "branded"`).
   - `serving` is the label's serving with its weight: "Serving size 2/3 cup (55g)" →
     `{label: "2/3 cup", g: 55}`. Values per serving go in `nutrients` as printed (calories, the fats,
     cholesterol, sodium, carbohydrate, fiber, sugars, added sugars, protein, and vitamin D, calcium,
     iron, potassium). A nutrient given only as a % Daily Value goes in `percent_dv` (`{calcium: 10}`),
     never worked out by hand.
   - `source: {type: "label", ref: <the photo: p_… or inbox/…>}`: the photo is kept in `media/` and
     shown on the food's page. Label values replace the database's for the nutrients the label lists;
     the rest (vitamins the label skips) keep their source.
   - A food already logged keeps its serving: llacer scales the label's values to it by weight and adds
     the label's serving as a portion (the result's warning says so; pass it on in one line). Pass
     `replace_serving` only if the user says every past serving meant the new one.
   - The checks apply: labels round, but calories must match the macros. A refusal usually means a
     misread digit; look again before passing `accept_check_failures`.
   - A barcode in the photo: `food_lookup` with it first, then save the label's values over the match.
   - Then say in one line what was saved (the food, its serving, calories and protein per serving)
     and that every entry that logged it updated.
2. **A plate of food** → the meal on an entry, like a meal they described.
   - Name each item you can see and estimate its amount in grams or a portion ("about 170 g of
     salmon", "1 cup of rice"). Every amount from a photo is `estimated: true`.
   - Each item resolves like any food: `food_find`, then `food_lookup` (prefer a generic USDA match:
     its values per gram are exact, only the amount is a guess), else your estimate
     (`source: {type: "ai-estimate"}`). Use the user's words over what you see ("that's turkey, not
     chicken").
   - Keep the photo with the entry: `photos: [{photo: <p_… or inbox/…>, meal}]`. The meal comes from the
     message, the photo's time, or the time now.
   - Show the draft with its **Logged** list, every photo amount marked `~`. Ask one short, skippable
     question only when the answer changes the totals a lot (a big main whose size you can't judge);
     otherwise the user corrects the draft in words.

## 4. Sensitivity check (before saving)
Privacy can cover **part of an entry**. Wrap a private part of the body in
`<private>…</private>`: words inside a sentence, or whole paragraphs (tags on their own
lines). Those parts are encrypted and the rest of the entry stays public. Use a private
part rather than a private entry when only part of it is sensitive.
- **The user asks while journaling** ("keep this part private", "this is just for me",
  "don't make that public") → wrap that part in `<private>`. If they mean the whole entry,
  save it with `private: true` (as in **journal-private**).
- **The user's own health issues, medications or finances** → private by default. Mark those
  parts private (or the whole entry if that's all it's about), and say so. What they ate,
  their exercise, their weight and their vitamins stay public.
- **Someone else's** health, legal, safety or relationship matters (mom's doctor visit,
  Jane's window incident) → suggest keeping that part private, and **ask each time**.
- In the draft, mark the parts you suggest as `<private suggested="reason">…</private>` so
  the user can keep or drop each one. Drop `suggested` when saving.
- Keep a private part's details out of everything public: the title, tags, people,
  topics, places, itinerary, events and to-do titles. People and dated facts mentioned only
  inside a private part stay in its text.
- **Finances**: record milestones and decisions only. Never account numbers, balances
  or card details.

## 5. Confirm and save
1. Show a compact draft:
   - title, when, where
   - itinerary
   - events, with their resolved dates
   - people, tags, body (with its private parts marked)
   - to-dos, if any
2. Ask "Save it?" and apply any corrections, including which parts stay private.
3. Save with `create_entry`. Then create each to-do with `add_todo` (`author: "me"`,
   `origin: "journal"`, `about_entries: [<new entry id>]`).
4. Report the result:
   - the file path, and any to-dos added
   - the `day_so_far` line, when the save returned one (food, exercise or weight was logged).
     With goals it reads "1,420 of 2,100 kcal · 98/160 g protein": pass it on as it is, with no
     advice (tips belong to the evening check-in). If it mentions items waiting for a lookup, say
     the final numbers come with the evening check-in
   - any `warnings`, offering to create the missing topics or places they mention
   - offer to update the summaries of topics that meaningfully changed (`upsert_topic`
     with `append_summary`)

## 6. Changing an entry later
- New information about the same moment → `append_to_entry`.
- After `edit_entry` or `append_to_entry`, new unchecked `- [ ] …` items in a public entry
  become linked tasks (ones it already made, done or not, aren't made again), and a line that
  starts `/remind <when> <text>` (15:00, 3pm, tomorrow 9am, fri 10:00, 2027-01-04, in 2h)
  becomes a task due then, the line rewritten to `⏰ <date> <time> — <text>`. Don't also
  `add_todo` them; mention `todos_created`, `reminders_created` and any `warnings` (an
  unreadable `/remind` is left as typed). Nothing is made from private entries or `<private>`
  parts.
- A correction the user asks for ("that was Tuesday, not Monday", "rewrite the second
  paragraph") → metadata with `update_entry_meta`, text with `edit_entry` (send the whole new
  text). The previous text is kept automatically (`entry_history`), so say what changed.
- Private parts: `read_entry` shows them in place while unlocked
  (`<private id="p1">…</private>`), or as `<private id="p1"/>` placeholders while locked.
  Keep both as they are when editing, unless the user asks to make a part public (unwrap
  it) or to redact more (wrap it in `<private>`). `append_to_entry` text can have private
  parts too.
- Never rewrite an entry's text unasked.

Never invent facts, times or places the user didn't give. Mark inferred times `estimated: true`.
