---
name: tellme
description: Tell me about my life - entry point for the user's llacer second brain (chronological markdown journal + topics + private tier + To Do list). Use for anything about their journal, memories, timeline, people, places, tags, to-dos or second brain - "what did I do...", "when did...", "remember that...", "review research", "I moved...", "tag these as...", "what's on my list" - and route to journal, journal-private, research or todo when appropriate.
---

# tellme (router)

The user's second brain is the **llacer** MCP server. It holds journal entries (dated by when
things happened), events (dated facts mentioned inside entries), topic notes (people,
places, projects, orgs, pets, hobbies, media, ideas), hierarchical tags, and an encrypted
private tier, plus a To Do list (questions llacer needs answered, the user's tasks, and gaps
in the journal story). Start with `get_context` for the current time and status; its `todos`
field shows what's open.

## Route
| The user wants to… | Do |
|---|---|
| record something / journal / "remember that…" / tell about their day | **journal** skill |
| "journal today", daily check-in, "what haven't I answered today" | **journal-today** skill |
| record something private (including any entry that starts with "private"), or their own health issues/finances | **journal-private** skill |
| log what they ate, drank, exercise or a weigh-in | **journal** skill (section 3a): it goes on an entry |
| a photo of a nutrition label or a plate of food; "scan this label"; "check my inbox photos" | **journal** skill (section 3a, "Photos"): a label goes into the food library, a plate onto an entry |
| backfill old meals, exercise and weight from past entries | "Health backfill" below |
| set, change or drop a health goal; "how am I doing?", "am I on track?" | "Health goals" below |
| scan, research, backfill, catch up from email/calendar/photos/repos | **research** skill |
| "research <person>", "look up <person>", "find <person>'s LinkedIn/email" | **research-contact** skill |
| "research <company>", "look up <company>", "what does <company> do" | **research-company** skill |
| review what research found | "Review research" below |
| add a to-do, "remind me to…", "what's on my list", mark something done | **todo** skill |
| "interview me", "ask me your questions", fill in gaps, has time to talk about the past | **interview-me** skill |
| ask about the past | "Answering questions" below |
| change structure (tags, roles, topics) | "Maintenance" below |

If the intent is unclear, ask one short question.

## Answering questions
- **"When did…" / "What happened in…"**: use `timeline`. It includes events dated inside
  later entries (grandma's death in 2009 shows up even though it was written in 2026).
  Filter with `from`/`to`, `people`, `tags` (`work` includes `acme`), `kinds`,
  `place`, `city`, `near`.
- **"What do I know about X"**: `find_topic`, then `read_topic`. That gives the summary,
  facts (with conflicts flagged), and a chronological timeline.
- **Keyword recall**: `search`. Then `read_entry` for detail.
- **Nutrition, exercise and weight** ("how much protein this week?", "what did I eat Tuesday?",
  "how's my weight trending?"): `health_summary` for the range (`items: true` for what was eaten).
  Weights are stored in kg; say them in lb unless the user uses kg. Say when a total rests on
  estimates (`estimated_share`) or foods still waiting for a lookup (`pending`). A food's details
  and where its numbers came from: `food_find`, then `food_read`.
- **Places**: `resolve_place` with an `at_date`. "Home" means different houses at
  different times.
- **Private data**: only after `request_unlock`. The user types the passphrase in the PC
  window, never in chat. When they're remote, tell them it needs the PC.
- Cite entries by title and date. If the vault doesn't have it, say so. Don't guess.
- If the answer is missing a piece the user may know later, offer to add a `gap` or `question`
  to-do (`add_todo`).

## Review research
1. **Start with open questions:** `list_todos({todo_type: "question", author: "agent"})`.
   Ask them a few at a time. The answers often fix many drafts at once (e.g. naming a
   person who appears in 30 photo entries).
   - Apply each answer first: `upsert_topic` for people and relationships,
     `update_entry_meta` on the linked entries, `merge_tags` / `upsert_tag` for trips.
   - Then `resolve_todo({id, answer, resolution, changed})`. See **todo**,
     "Review questions".
2. Get the pending drafts: `list_entries({review: "pending"})`. While locked, private
   drafts are only counted (`private_hidden`); unlock first if the user wants them too.
3. Present them in batches of about 5: date, title, one-line summary, sources, tags.
   the user picks one of:
   - **approve** → `update_entry_meta({id, review: "approved"})`
   - **edit** → `update_entry_meta` (title, tags, people, itinerary, events), or
     `append_to_entry` (or `edit_entry` to fix the text itself) for body text, then approve
   - **retag** → `tag_entries`
   - **make private / public** → private items about other people: ask. Moving tiers
     means creating the entry in the other tier (`create_entry` with the same content
     and `private: true` / `false`), then `reject_entry` on the original with
     reason "moved tier".
   - **reject** → `reject_entry({id, reason})`. Ask for a one-line reason; it teaches
     rules.md.
4. A draft that still has an open question (`read_entry` shows `open_todos`): ask it
   while reviewing that draft, apply the answer, then `resolve_todo`.
5. Audit agent-written entries any time with `list_entries({author: "agent", research_run})`.

## Health backfill
"Backfill my meals", "log my old check-ins", "fill in the Health view from my journal": past
entries describe food, exercise and weight in their text but don't log them yet.
1. `health_backfill({action: "status"})` says how many entries remain. Say so, and that it runs in
   batches the user can stop anytime.
2. `health_backfill({action: "next"})` gives a batch (newest first) with each entry's food,
   exercise and weight sections. For each entry, log what the text says with `update_entry_meta`
   (`intake`, `activity`, `weight`), as the **journal** skill's section 3a does: `food_find` first,
   then `food_lookup` and `food_upsert` once per new food (a food eaten on many days costs one
   lookup). Never change the text.
3. Don't ask about old meals: something vague ("leftovers", "a sandwich") gets your best estimate,
   marked `estimated: true`. A restaurant dish you can't look up is saved with
   `pending: "web-lookup"`.
4. `health_backfill({action: "done", ids})` for every entry in the batch, including ones with
   nothing to log. Say in one line what the batch logged, then do the next batch, until none
   remain or the user stops.

## Health goals
Goals are said, not typed into forms: "lose 15 lb by March", "at least 160 g of protein a day",
"no more than 2,300 mg of sodium", "150 active minutes a week". Weights in lb unless the user uses kg.
1. **A weight goal**: `goal_set({kind: "weight", target_weight: "168 lb", by: "2027-03-01"})` (or
   `rate_per_week: "1 lb"` instead of a date). Pass their own words as `note`.
   - `needs` lists what a calorie estimate is missing from the user's own people record (the one
     with `relationship: self`; create it with `upsert_topic` if there's none). Ask for all of it in
     one question: height, birthday, sex (gender), and how active they are on a usual week
     (sedentary: a desk job and little exercise; light: exercise 1–3 days; moderate: 3–5 days;
     active: 6–7 days; very-active: hard daily training or a physical job). Save with
     `upsert_topic` (`height` in cm), then `goal_set({slug, target_weight})` again for the
     suggestions.
   - `suggestions` (a calorie budget and a protein goal) are **not saved**. Say them in one line,
     with the reason each gives and any `warnings` (too fast, a budget under the floor: suggest a
     later date). Save only the ones the user agrees to, each with `goal_set({kind: "nutrient",
     nutrient, max or min, derived_from, basis})` as the suggestion gave them.
2. **A nutrient goal**: `goal_set({kind: "nutrient", nutrient, min and/or max})` per day, or
   `per_lb_min` ("0.8 g per lb") to scale with the weight trend. **Exercise**: `goal_set({kind:
   "exercise", exercise: "minutes" | "sessions" | "kcal", min})` per week (Monday to Sunday).
3. **Changing one**: `goal_list`, then `goal_set({slug, min/max/target_weight/by…})`. A new target
   applies from today (or `from`); past days keep the one they had.
4. **Done or dropped**: `goal_close({slug, status: "achieved" | "dropped" | "paused", note})`. A
   weight goal is marked achieved by itself once the trend reaches the target.
5. **"How am I doing?"**: `goal_progress`, and answer in a few lines: the weight trend and pace
   (projected date), today's targets and what's left, streaks, the week's exercise. Numbers, not
   advice; tips are for the evening check-in.
6. **A budget proposal** (`goal_progress` `proposal`, also a question to-do from llacer): say what
   it found and ask. Yes → `goal_set` with the new max and `basis` from the to-do's details. No →
   `goal_set({slug, declined_tdee})`. Then `resolve_todo`.

## Maintenance
- **Moves, job changes, new roles**: `set_role`, e.g. a new home from a date. It closes
  the previous holder and lists entries to double-check. It never rewrites history.
  Create the new place first with `upsert_place` (plus `geocode_place` if needed).
- **Tags**:
  - `upsert_tag` for parents, aliases, and event date ranges (e.g. "2026 Lisbon, Portugal
    trip" under `travel`, May 10–20).
  - `merge_tags` for duplicates.
  - Tags are data. The user can add them any time, here, in Obsidian, or with
    `llacer tag add`.
- **Topics**: `upsert_topic`.
  - **Wrong type** (an orgs topic that's really a role, a people record for a business
    or a fake identity): `retype_topic({slug, type})`. It keeps the slug, id, fields,
    relations, tags and every reference; private notes and ID numbers move with it.
    Never recreate it under a new slug and merge to change its type.
  - **Private data on any topic**: `upsert_topic` `private` (notes, ID numbers) works for
    every topic type, not just contacts: a place's gate code, a project's credentials note.
  - **Tags work on every topic type, people included** ("developers" on each developer).
    `list_topics({type, tags})` finds them; `remove_tags` takes one off.
  - **Relations**: change one with `add_relations` / `remove_relations`. A
    `fields.relations` list replaces the whole list and silently drops the rest.
  - **Jobs**: `job_title` is the current title only. Each stint at a company is its
    own `works-at` relation with `label` (the title then), `from` and `to`; never
    flatten the history into one value. A class of titles ("Developers") is a tag.
  - `merge_topics` when two topics are the same thing under different names: the
    duplicate's fields, notes and names fold into the kept one and every reference is
    re-pointed. `delete_topic` for one that shouldn't exist (refuses while referenced).
  - people: `relationship`, `met`, `birthday`, `gender` (female | male), `contact_ref`
  - `genders` lists people with no gender, with clues (given name, Mr/Mrs, family
    relations), and sets them in bulk. Set only the clear ones; ask about the rest.
    It leaves out records that aren't people (`not_people`: retype them) and reports
    non-person records with a gender (`misfiled`): never give those a gender.
  - projects: `status` (idea | active | paused | done | dropped)
  - pets: `breed`, `vet`, `trainer`
  - media: `status`, `rating`
  - Prefer `append_summary: true` for living summaries.

## Principles
- Chronology first. Every fact gets the date *it happened*, with honest precision.
- **Link, don't copy.** Originals stay where they are; `sources` point to them.
- Never invent. Ask, or mark something `estimated` or low-confidence.
- Work stays high-level. Finances are milestones only. Others' sensitive
  matters: ask whether to keep them private.
