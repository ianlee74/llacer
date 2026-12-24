# llacer vault profile

Version 0.3 (draft). Inherits [Brain Vault specification](brain-vault-spec.md) 0.3.

This document is everything an app or AI tool needs, beyond the base specification, to read and
write a vault that llacer also uses. Everything in the base specification applies; this
document only adds to it or tightens it. Section numbers like "base §3.2" point into the base
specification.

Encrypted content is out of scope here except for one rule: **leave it exactly as it is** (§9).

## 0. How a llacer vault maps onto the base

A llacer vault is one person's second brain, organized **by time and by subject** rather than by
department.

| Base concept | In a llacer vault |
|---|---|
| areas | `journal/` (what happened, by date), `topics/` (lasting subjects), `todos/`, and the health folders `foods/`, `goals/`, `plans/`, `water/`, plus `templates/`, `media/`, `inbox/` |
| collections | `journal/` (filed by date), each `topics/<type>/` folder, `todos/` (filed by creation date), `foods/`, `goals/`, `plans/`, `templates/`, `topics/projects/<project>/` (a project's pages) |
| record kinds (`kind`) | `journal` (an entry), `topic` (refined by `type`: `people`, `places`…), `todo`. Foods, goals, plans and templates have no `kind` field; their folder says what they are. |
| name uniqueness (base §5.3) | **topic slugs are unique across the whole vault**, across all types. Every other name is unique in its folder. |
| links (base §7) | in front matter and wikilinks, a topic is named by its **bare slug** (`people: [sam-lee]`, `[[sam-lee]]`); find it with the glob `topics/*/<slug>.md`. Entries are linked by `id`. |
| indexes (base §9.2) | the root, `topics/` and each `topics/<type>/` (split into letter pages past 300 records); `journal/` (the years) and `journal/YYYY/` (that year's entries, or its months with a month index each past 300); `todos/` (open items only); `foods/`; `goals/`. Not `plans/`, `templates/` or `water/`. llacer is the indexing app (§1). |
| app folder (base §3.2) | `.llacer/` (§10); tag registry `.llacer/tags.yaml` |
| reserved body markup (base §10.4) | the generated block and private-passage placeholders (§5.5) |

## 1. Guides and indexes in llacer

- **Every scan skips** `AGENTS.md`, `CLAUDE.md`, `_index.md` and `_index-<part>.md` in any letter
  case, and no new record takes one of those names (a topic titled "Claude" is stored as
  `claude-1.md`). **Versions of llacer from before this change read some of these files as
  records** (in `topics/<type>/`, `templates/`, `goals/` and `plans/`), so update every computer
  that uses a vault before turning the files on.
- **`llacer guides`** writes the guides and indexes once. Guides are written only where missing;
  `--refresh` also rewrites the ones that still carry llacer's marker (`<!-- llacer:guide v1 -->`).
  **Remove the marker from a guide you edit** and llacer will never touch it. An `_index.md`
  llacer didn't generate is never overwritten.
- **`llacer guides on`** sets `agent_guides: true` in `.llacer/config.json`. While the llacer app
  runs, it then checks the vault once a minute and rewrites only the indexes whose content
  changed. Off by default. `llacer guides off` stops it; `llacer guides remove` deletes the indexes
  and the guides llacer wrote.
- **Index lines.** A topic's line is its `summary`; without one, llacer works one out from its
  fields (relationship, job and employer, species, industry, headquarters, place kind and city,
  project status) or the first line of its public notes. Entries show date, title and tags.
  Private entries, private passages and plans are never indexed.
- **`summary`** is a one-line field on topics (`upsert_topic` `fields.summary`). Nothing fills it in
  for existing records yet, so many contacts show no description.
- **Unknown fields** survive llacer's saves of every record kind, plans, project pages and
  templates included.

## 2. Layout

```
<vault>/
  AGENTS.md, CLAUDE.md, _index.md            guides and the map of areas (§1)
  <folder>/AGENTS.md, <folder>/_index.md     a folder's guide and its generated index
  journal/YYYY/MM/<stamp>_<slug>.md          entries (§5)
  private/YYYY/MM/<stamp>_<id>.md.age        encrypted entries — leave alone
  topics/<type>/<slug>.md                    topics (§6)
  topics/<type>/<slug>.private.md.age        a topic's encrypted notes — leave alone
  topics/projects/<project>/<page>.md        a project's pages
  todos/YYYY/MM/<stamp>_<slug>.md            to-dos
  templates/<slug>.md                        entry templates
  foods/<slug>.md                            the food library
  goals/<slug>.md                            health goals
  plans/<slug>.md                            scheduled meals, supplements, medications, workouts
  plans/log/<YYYY-MM>.json                   plan check-offs
  water/<YYYY-MM>.json                       water drunk
  media/YYYY/MM/<YYYY-MM-DD>-<name>.<ext>    kept photos (meals, nutrition labels)
  inbox/                                     drop photos and workout exports here
  .llacer/                                   llacer's app folder (§10)
```

- A folder is a llacer vault if `.llacer/config.json` exists.
- `llacer init` creates only `journal/`, `private/`, `topics/`, `todos/` and `.llacer/`. The other
  folders appear the first time they're used.
- `media` is both a top-level folder (photo files) and a topic type (`topics/media/`, for books,
  films and shows). They are unrelated.

## 3. How llacer notices outside changes

- llacer keeps a search index **outside** the vault, keyed by path, modification time and size.
  It is a cache; deleting it loses nothing.
- While llacer is running it watches the vault. A changed file under `journal/` or `topics/` is
  re-read on the next request; other changes trigger a full rescan. A full rescan also runs every
  10 minutes, and once at start-up.
- Other folders (to-dos, foods, goals, plans, water) are re-read when their modification time or
  size changes.
- File names starting with `.` are ignored, which is why temporary files must start with a dot
  (base §10.5).
- **There is no locking.** llacer reloads changed files before it writes, but the gap between its
  read and its write is not protected. Whole-file JSON logs (water, plan check-offs) are the most
  exposed: write them quickly and re-read just before writing.

## 4. Shared rules (tightening the base)

### 4.1 IDs

| Record | ID format |
|---|---|
| entries, topics, to-dos, water drinks | ULID (base §5.1) |
| goals | `goal_` + the last 10 characters of a ULID, lowercase |
| plans | `plan_` + the last 10 characters of a ULID, lowercase |
| events inside an entry | `e1`, `e2`, … unique within the entry |
| a reference to an event | `<entry-id>#e<N>` |

- A file with the same `id` or topic slug as another hides one of them from llacer's index,
  without warning. Check before you create.
- A topic with no `id` is still read; llacer calls it `topic:<slug>`.

### 4.2 Slug length limits

| Where | Limit |
|---|---|
| entry and to-do file names | 50 |
| topic slugs | 80 |
| tags, templates, project pages | 60 |

### 4.3 Which wins, the file name or the front matter

| Record | Slug comes from |
|---|---|
| topics, plans | `slug` in front matter; the file name if absent |
| foods, goals | the file name (foods don't write `slug`) |

A topic's `type` likewise comes from front matter, then the folder name.

### 4.4 File names don't follow edits

An entry's name is set from `occurred` and `title` when created and never renamed. Its stamp follows base §5.4, from `occurred`.
A to-do is filed by `created`. Never infer an entry's date from its file name; read `occurred`.

## 5. Entries

Path: `journal/YYYY/MM/<stamp>_<slug>.md`, from `occurred`. An entry is filed by **when it
happened**, not when it was written. A file without `id` is skipped.

### 5.1 Fields

| Field | Required | Meaning |
|---|---|---|
| `id` | yes | ULID |
| `kind` | yes | `journal` |
| `title` | yes | short title |
| `occurred` | yes | when it happened: a date (possibly partial) or a timestamp |
| `occurred_precision` | no | how exact `occurred` is (base §6) |
| `end` | no | when it ended, for something that lasted |
| `created`, `updated` | yes | timestamps |
| `tags` | no | tag slugs |
| `people` | no | slugs of people topics involved |
| `topics` | no | slugs of every topic the entry is about (§5.4) |

Optional fields:

| Field | Meaning |
|---|---|
| `type` | free text. In use: `event`, `milestone`, `hobby`, `meeting`, `travel`, `conversation`, `decision`, `purchase`, `media`, `pet`, `learning`, `idea`, `reflection`, `health`, `fitness` |
| `project` | the projects topic a work entry belongs to (one slug) |
| `edited` | when the text was last rewritten |
| `appended` | when text was last added to the end |
| `written_at` | where it was written: a place reference (§5.2) |
| `itinerary` | places visited: place references with `from`, `to`, `arrived`, `activity`, `estimated` |
| `events` | dated facts mentioned in the text (§5.3) |
| `moments` | the entry picked apart into what happened when: `[{at, approx?, end?, time_of_day?, summary, people?, place?}]` |
| `importance`, `mood`, `energy` | numbers |
| `author` | `me` or `agent` (written by an AI) |
| `confidence` | `high`, `medium`, `low`: how sure an agent was |
| `confidence_pct` | The same as a number, 0 to 100, on what research wrote |
| `review_question` | What the user is asked while a `pending` entry waits |
| `review` | `pending` or `approved`: an agent's entry waiting for the person to check it |
| `research_run` | the research run that wrote it |
| `follow_ups`, `flags` | strings: things to ask or check |
| `intake` | food eaten: `[{food, qty, unit?, meal?, at?, estimated?}]`. `food` is a food slug, or `slug@N` for version N of a recipe. `unit` defaults to servings. `meal`: `breakfast`, `lunch`, `dinner`, `snack`, `drink`. |
| `activity` | exercise: `[{name, minutes?, kcal?, kcal_basis?, met?, at?}]`. `kcal_basis`: `met`, `device` or `user`. |
| `weight` | a weigh-in: `{kg, entered?, at?}`. `entered` is the amount as typed (`182.4 lb`). |
| `photos` | `[{path, meal?, caption?}]`: `path` is under `media/` |
| `sources` | the base `{type, ref, title}`. `type` is open: `file`, `email`, `calendar`, `drive`, `url`, `photo`, `git`, `contacts`, `caliber`, … |

### 5.2 Places in an entry

A place reference is `{place?, as?, address?, city?, coords?, how?}`. `place` is a place topic's
slug. `as` is a **role** such as `home` or `mom's` (§6.3). When llacer writes an entry it resolves
`as` to the place that held that role on the entry's date. An outside writer SHOULD set `place`
itself. `how` says how the place was known: `device`, `stated`, `default`, `assumed` or `photo`.

### 5.3 Events

`events: [{id, date, precision?, date_range?, estimated?, time_of_day?, kind?, people?, place?,
summary, source?, confidence?}]`

A dated fact mentioned inside an entry ("grandma was born 1941-03-08"). It appears on the timeline
at its own date, not the entry's. `kind` is free text: `birth`, `death`, `move`, `milestone`, ….
`source` is `{said_by?, ref?}`.

### 5.4 The `topics` list

`topics` lists every topic the entry is about. llacer rebuilds it on each write from: the list as
given, every body wikilink, `people`, `project`, and every place and person in `written_at`,
`itinerary` and `events`. An outside writer SHOULD do the same, so searches by topic find the
entry before llacer rewrites it.

### 5.5 Body

- Plain markdown in the writer's voice. Links are `[[slug]]`, `[[slug|label]]` or
  `[[slug#heading]]`; the target is an exact slug.
- **Adding text:** append `\n\n## Addendum <timestamp>\n\n<text>` and set `appended` and `updated`.
  This is how llacer appends.
- **Rewriting text:** llacer keeps the earlier version in `.llacer/history/entries/<id>/`. An
  outside app SHOULD rewrite only when the person asks for it, and set `edited` and `updated`.
- **Generated block.** llacer adds a block at the end:
  ```
  <!-- llacer:generated -->
  ## Places …
  ## Events mentioned …
  ## Logged …
  <!-- /llacer:generated -->
  ```
  It appears only in entries. llacer removes it on read and rebuilds it on every write. **Never
  write inside it**; anything there is lost. Text after it is kept but moved above it on llacer's
  next write, so append **before** it.
- **Private passages** appear as `<private id="p1"/>`, with their encrypted text in the front
  matter field `private_parts`. Keep both exactly as they are. Don't write
  `<private>…</private>` yourself: llacer encrypts that markup only when it writes through its own
  tools, so plaintext written by another app would sit unencrypted on disk.

### 5.6 Workouts

Workouts are entries, not files of their own: `title: "Workout: <name>"`, `tags: [fitness]`,
`activity: [...]`, and a source `{type: caliber, ref: "caliber:<day>:<workout>"}` that
prevents importing the same workout twice.

## 6. Topics

### 6.1 Types

Types are open. llacer uses `people`, `orgs`, `pets`, `places`, `projects`, `ideas`, `hobbies`,
`media` (books, films, shows) and `events`; a vault may have others (for example `objects`).
`people`, `orgs` and `pets` are **contact records**: one per person, organization or pet.

Path: `topics/<type>/<slug>.md`. One file per lasting subject.

| Field | Required | Meaning |
|---|---|---|
| `id` | yes | ULID (a topic without one is read as `topic:<slug>`) |
| `kind` | yes | `topic` |
| `type` | yes | the folder it is in |
| `slug` | yes | equals the file name; unique across all types |
| `title` | yes | display name |
| `aliases` | no | other names it goes by |
| `tags` | no | tag slugs |
| `roles` | no | §6.3 |
| `relations` | no | §6.5 |
| `sources` | no | `[{type, ref, title?}]` |
| `created`, `updated` | yes | timestamps |

llacer reserves `id`, `kind`, `type`, `slug`, `created` and `updated`; every other field survives
a rewrite. The body holds anything worth knowing that has no field.

**Keep `sources` on contacts.** Re-importing an address book matches records by their
`{type: contacts, ref: "contacts:…"}` source.

### 6.2 Contact records (people, orgs, pets)

| Field | Format |
|---|---|
| `name` | `{prefix, given, middle, family, suffix, phonetic_given, phonetic_family, file_as}` |
| `gender` | `female` or `male`; people and pets only |
| `pronouns` | text |
| `birthday` | `YYYY-MM-DD`, or `--MM-DD` when the year isn't known |
| `dates` | `[{label, date}]`. The label decides the timeline kind: anniversary/married/wedding → marriage; divorce; death/died/passed → death; birth; graduation; adoption; anything else → milestone. |
| `emails`, `phones`, `websites`, `custom` | `[{value, label?}]` |
| `handles` | online profiles: `[{value: <full URL>, label: linkedin|github|x|mastodon|bluesky|instagram|facebook|site}]` |
| `addresses` | `[{label?, po_box?, extended?, street?, city?, region?, postal?, country?}]` (note: `region`, not `state`) |
| `job_title`, `department` | current only; past jobs are `works-at` relations |
| `photo` | URL |
| `starred` | boolean |
| `relationship` | how this person relates to the vault's owner, in words. `self` marks the owner's own record. |
| `met` | how and when they met, in words |
| `researched` | `YYYY-MM-DD`: when the record was last looked up on the web |

- The owner's record (`relationship: self`) may also have `height` (cm) and `activity`
  (`sedentary`, `light`, `moderate`, `active`, `very-active`).
- **Pets:** `species`, `breed`, `vet` and `trainer` (slugs).
- **Organizations:** `company_type` (`public`, `private`, `nonprofit`, `government`,
  `subsidiary`, `cooperative`, `partnership`, `school`, `club`, `other`), `ticker`,
  `parent_ticker`, `parent` (org slug), `size`, `industry`, `headquarters`, `founded`, `start`,
  `end`. `websites` labels: `website`, `jobs`.
- There is no `organization` field: employment is a `works-at` relation.
- The body is public notes.
- Other fields seen on real records: `role`, `location` (orgs), `rating`, `media_kind`,
  `ownership`. Treat unknown fields as data and keep them.

### 6.3 Places and roles

| Field | Format |
|---|---|
| `place_kind` | free text: `home`, `restaurant`, `clinic`, `store`, … |
| `address` | `{street?, city?, state?, postal?, country?}` (note: `state`, not `region`) |
| `coords` | `{lat, lon}` |
| `precision` | how exact the location is: `coords`, `address`, `city`, `region`, `country` |
| `people` | slugs of people tied to the place |
| `roles` | `[{name, aliases?, from?, to?, from_precision?, to_precision?, multi?}]` |

A **role** is a name such as `home` or `work` that different places hold at different times.
"Home" in an entry from 2023 means the place whose `home` role covers 2023. Without `multi: true`,
only one place holds a role at a time. **When you give a place a role, close the previous
holder's open role** by setting its `to` to the day before the new `from`, as llacer does.

### 6.4 Projects

A projects topic may have `status` (`idea`, `active`, `paused`, `done`, `dropped`), `start` and
`end`. Its **pages** live at `topics/projects/<project>/<page>.md`:

- `<page>` matches `^[a-z0-9][a-z0-9-]*$`.
- Front matter: `title`, `order`, `created`, `updated`. Other fields are kept.
- Pages are shown by `order`, then title. llacer gives a new page the last `order` + 10.
- The body is markdown (Mermaid diagrams allowed).

### 6.5 Relations

`relations: [{kind, with, label?, title?, from?, to?, source?}]`, read as in base §7.2, with `with` a bare slug.

- Known kinds: `works-at`, `member-of`, `parent`, `child`, `spouse`, `partner`, `ex-spouse`,
  `sibling`, `friend`, `relative`, `grandparent`, `grandchild`, `manager`, `reports-to`,
  `pet-of`, `owner`, `lives-at`, `lived-at`, `worked-at`, `located-at`. Unknown kinds are allowed.
- Each job is its own `works-at`, with dates in `from` and `to`. The job title is in `title`
  (written by the address-book import) or `label`; accept both.

## 7. Tags

- Entries store tag **slugs**. llacer registers new ones on read, but filtering compares the stored
  text, so `Road Trip` written by hand registers as `road-trip` and still won't match a filter.
- The registry is `.llacer/tags.yaml`: a map from slug to
  `{name, parents?, aliases?, kind?, start?, end?, topic?}`.
  - `parents` form a hierarchy without loops.
  - `kind: event` marks a tag for a span of time (a trip) with `start` and `end`.
  - `topic` ties a tag to a topic slug.
- **Leave registration to llacer.** It rewrites the whole file from memory, so a tag another app
  adds there can be lost. A new tag slug on an entry is enough: llacer registers it when it reads
  the entry.
- A tag that names a person is moved to the entry's `people` list when llacer writes.

## 8. Other record kinds

### 8.1 To-dos

Path: `todos/YYYY/MM/<stamp>_<slug>.md`, from `created`. Any `.md` under `todos/` is read; one
without `id` is skipped.

| Field | Format |
|---|---|
| `id`, `kind: todo`, `title`, `created`, `updated` | required |
| `todo_type` | `question` (llacer needs an answer), `task`, or `gap` (a stretch of the story to fill in) |
| `status` | `open`, `done`, `dismissed` |
| `due` | date or timestamp |
| `priority` | `P0` (highest) to `P3` |
| `order` | number: the person's own ordering, in steps of 10 |
| `author` | `me` or `agent` |
| `origin` | free text: `manual`, `research`, `journal`, … |
| `about_entries`, `about_events`, `about_topics` | entry IDs, `<entry-id>#e<N>`, topic slugs |
| `gap_from`, `gap_to` | dates, for gaps |
| `options` | suggested answers, for questions |
| `tags` | tag slugs |
| `answer`, `resolution`, `resolved`, `changed` | set when closed |
| `repeat` | `<n> day|week|month|year[s]`; needs `due` |
| `repeat_of`, `next` | IDs linking occurrences of a repeating to-do |

- **Closing:** set `status`, `resolved` and `updated`, and append to the body:
  `## Resolved <timestamp>` (or `## Dismissed`), then `**Answer:** …` and the resolution.
- **Repeating to-dos:** when one with `repeat` is closed, create the next occurrence. It is a new
  file with `status: open`, `repeat_of: <old id>`, and `due` moved forward by the interval until
  it is after today. Set `next: <new id>` on the old one. Just setting `status: done` doesn't create
  it.
- **Duplicates:** before adding, look for an open to-do with the same type, title and links.

### 8.2 Foods

Path: `foods/<slug>.md`; the file name is the slug. A file without `name` is skipped.

| Field | Format |
|---|---|
| `name`, `brand` | text |
| `kind` | `branded`, `generic`, `composite` (a recipe), `supplement` |
| `aliases` | other names |
| `serving` | `{label, g?, ml?, servings?}`: what one serving is |
| `portions` | other measures: `[{label, g?, ml?, …}]` |
| `nutrients` | per serving: nutrient id → number. Not on composites. |
| `components` | composites only: `[{food, qty, unit?}]` |
| `sources` | `[{key, type, ref?, title?, retrieved?, note?}]`; `type`: `usda-fdc`, `off` (Open Food Facts), `label`, `web`, `user`, `ai-estimate` |
| `nutrient_sources` | nutrient id → source `key`, only where it isn't the first source |
| `version` | recipe version, from 1 |
| `revision` | increases by 1 on every save |
| `created`, `updated` | timestamps |

- Nutrient ids and their fixed units:
  - **kcal:** `calories`
  - **g:** `total_fat`, `saturated_fat`, `trans_fat`, `polyunsaturated_fat`,
    `monounsaturated_fat`, `total_carbohydrate`, `dietary_fiber`, `total_sugars`, `added_sugars`,
    `sugar_alcohol`, `protein`, `alcohol`, `water`
  - **mg:** `cholesterol`, `vitamin_c`, `vitamin_e`, `thiamin`, `riboflavin`, `niacin`,
    `vitamin_b6`, `pantothenic_acid`, `choline`, `sodium`, `calcium`, `iron`, `potassium`,
    `phosphorus`, `magnesium`, `zinc`, `copper`, `manganese`, `chloride`, `caffeine`
  - **µg:** `vitamin_a`, `vitamin_d`, `vitamin_k`, `folate`, `vitamin_b12`, `biotin`, `selenium`,
    `iodine`, `chromium`, `molybdenum`
- Every component must be an existing food, and a food can't contain itself.
- Past entries count servings, so **changing what a serving is changes every past log**. Make a new
  food, or a new recipe version, instead.
- A new recipe version copies the current file to `.llacer/history/foods/<slug>/versions/v<N>.md`
  and increases `version`. Leave versioning to llacer.
- Merged foods are redirected in `.llacer/food-redirects.json`.

### 8.3 Goals

Path: `goals/<slug>.md`.

| Field | Format |
|---|---|
| `id` | `goal_…` |
| `slug`, `name` | text |
| `kind` | `weight`, `nutrient`, `exercise` |
| `status` | `active`, `paused`, `achieved`, `dropped` |
| `started`, `ended` | dates; `ended` only for achieved or dropped |
| `target` | weight goals: `{kg, by?, rate_kg_week?, start_kg}` |
| `schedule` | nutrient and exercise goals: `[{from, min?, max?, per_kg_min?, per_kg_max?}]`; each row applies from its date |
| `nutrient` | a nutrient id; `water` is in ml |
| `exercise` | `minutes`, `sessions` or `kcal`, per week |
| `derived_from` | the goal slug this one was worked out from |
| `basis` | `{tdee, source: formula|measured, deficit?, declined?}` |
| `created`, `updated` | timestamps |

The body is the person's own words.

### 8.4 Plans

Path: `plans/<slug>.md`. Fields llacer doesn't know are kept, after its own.

| Field | Format |
|---|---|
| `id` | `plan_…` |
| `slug`, `name` | text |
| `kind` | `meal`, `supplement`, `medication`, `exercise`; never changes |
| `status` | `active`, `paused` |
| `times` | at least one: `[{at: "HH:MM", days?: [mon, tue, …]}]`; no `days` means every day |
| `meal` | meal and supplement plans |
| `dose` | supplements, as text |
| `intake` | meal and supplement plans: `[{food, qty, unit?, estimated?}]` |
| `activity` | exercise plans: `{name, minutes?, kcal?, met?}` |
| `from`, `until` | dates |
| `sealed` | medications only: encrypted. A medication's `name` is always `Private medication`. **Leave medication plans alone.** |
| `created`, `updated` | timestamps |

**Check-offs:** `plans/log/<YYYY-MM>.json`. This is a JSON object keyed by date; each day holds a
list of `{plan, slot, at, status, kind, name?, meal?, intake?, activity?}`.

- `plan` is the plan's **id**, not its slug.
- `slot` is the scheduled `HH:MM`.
- `status` is `done` or `skipped`.
- Each check-off copies the plan's intake or activity, so later changes to the plan don't rewrite
  past days.
- One check-off per plan, slot and day.
- Days are sorted; written with 2-space indent and a trailing newline.

### 8.5 Water

Path: `water/<YYYY-MM>.json`. A JSON object keyed by date; each day holds a list of drinks
`{id, at, ml, entered?}`:

- `id` is a ULID.
- `at` is a local timestamp.
- `ml` is a whole number, at most 5000.
- `entered` is the amount as typed.
- Days are sorted, drinks within a day are sorted by `at`, and empty days are removed.
- Written with 2-space indent and a trailing newline.

### 8.6 Templates

Path: `templates/<slug>.md`. Front matter (all optional; other fields are kept):
`name`, `type` (the entry `type` it sets), `project` (a projects slug), `panel` (true to show it
in the side panel). The body is the template; `{{date}}`, `{{time}}` and `{{project}}` are filled
in. Built-in templates (`meeting`, `one-on-one`, `standup`, `decision-record`) have no file until
edited; a file with the same slug replaces the built-in.

### 8.7 Media and inbox

- `media/YYYY/MM/<YYYY-MM-DD>-<slug>.<jpg|png|webp>`: photos kept from meals and nutrition labels.
  Entries point to them in `photos`; foods in a `sources` entry of type `label`.
- `inbox/`: drop JPEG, PNG or WebP photos (up to 5 MB) or a Caliber workout CSV for llacer to
  pick up. Keeping a photo **moves** it into `media/`.

## 9. Leave these exactly as they are

- `private/` and every file ending in `.age`
- the `private_parts` field and `<private id="…"/>` placeholders in entries
- the `sealed` field and medication plans
- the generated block in entries (§5.5)
- everything in `.llacer/`

## 10. The `.llacer/` folder

llacer's app folder (base §3.2). Other tools should not write here and should not search it: it holds old versions and trashed copies that duplicate real records.

| Path | What it holds |
|---|---|
| `config.json` | settings: `version`, `default_location_role`, `recipient` (public key), `unlock_ttl_minutes`, `idle_threshold_seconds`, `created` |
| `identity.age` | the private key, encrypted |
| `tags.yaml` | the tag registry |
| `topic-redirects.json`, `food-redirects.json` | old slug → new slug, after merges |
| `history/` | earlier versions of edited entries, pages, foods, goals and plans |
| `trash/` | deleted and rejected files, recoverable |
| `drafts/` | work drafts not yet saved as entries |
| `research/` | the research agent's settings, progress and log |
| `pending-private/`, `pending-merge/` | encrypted changes waiting for an unlock |
| `geocache.json`, `contacts-base.json`, `contacts-orgs.json` | caches and import state |

**Merged topics:** if a slug you hold no longer exists, look it up in
`.llacer/topic-redirects.json`.

## 11. Checklist for a writing app

1. Parse YAML 1.2 core; treat dates and `HH:MM` times as strings.
2. Write atomically, through a dot-named temp file in the same folder.
3. Re-read a file just before changing it; keep fields you don't know.
4. New entries and to-dos: a fresh ULID, a unique file name (`-2`, `-3`… if taken), `created` and
   `updated` in local time with offset.
5. New topics: check that the slug isn't used by **any** type first.
6. Tags as slugs; links as bare slugs; rebuild an entry's `topics` list.
7. Append before the generated block; never write inside it.
8. Closing a repeating to-do creates the next one. Giving a place a role closes the previous holder.
9. Leave the things in §9 alone.
