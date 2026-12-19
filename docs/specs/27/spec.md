---
issue: 27
type: Feature
risk: medium
files_touched:
  - src/server/explore.ts
  - src/server/work.ts
  - src/shared/api.ts
  - web/src/api.ts
  - web/src/River.tsx
  - web/src/Explore.tsx
  - web/src/App.tsx
  - web/src/app.css
  - test/explore.test.ts
  - test/server.test.ts
  - docs/ui-build-plan.md
---

# Spec: Timeline river: milestone pins, fuzzy-date bars, gap → to-do (#27)

## Goal

The river should show the shape of a life, not only how much was written each year. That means
three things:

- **Pins** for the big dated moments.
- **Blurred bars** for things known only roughly.
- **A way to turn an empty stretch into a to-do or an interview.**

This closes the "Not done here: gap to-dos from the hatched gaps" line in
`docs/ui-build-plan.md` Phase 4.

## Scope

Three slices. Each can ship on its own, in this order:

1. **Gap → to-do and interview.**
   - The to-do route accepts a gap range.
   - The river response lists open gap to-dos.
   - Gaps get a menu: "Add a gap to-do" and "Interview me about these years".
   - App gets an `interviewAbout` callback that opens a Converse conversation with an opening
     question.
2. **Milestone pins.**
   - The river response carries `milestones`.
   - River draws pins under the axis with lane-placed labels.
   - A Milestones table goes in `rv-data`.
3. **Fuzzy-date bars.**
   - The river response carries `spans`.
   - River draws blurred bars in a band under the axis.
   - Empty years under a decade or approx bar become *rough gaps*.

## Non-goals

- **Streamgraph counts don't change.** An item still counts once, in its start year (`river()` in
  `src/server/explore.ts`). The `items` totals and the existing river assertions stay as they are.
- **The year detail doesn't change.** `YearDetail` keeps its "Sometime in <year>" card and its
  month bucketing (`River.tsx:270`).
- **No new pin sources.** No user-set milestone flag, no pins for event tags (such as "Offsite
  2025"), and no pins for generic `milestone`-kind events.
- **No pins for anyone outside immediate family.** That excludes cousins, in-laws and friends'
  birthdays from imported contacts.
- **No change to the SVG's accessibility model.** It stays `role="img"`, and keyboard and
  screen-reader users get the table equivalents.
- **No web test harness** (#32).
- **No voice-mode work** (#33).

## Behaviour

### Server: `GET /api/explore/river` (additive fields)

`RiverResponse` in `src/shared/api.ts` gains three fields:

```ts
/** A key dated moment for the owner or their immediate family, drawn as a pin. */
export interface RiverMilestone extends ExploreItem {
  /** birth | death | marriage | divorce | adoption | graduation | move | job */
  what: string;
  /** Day keys (YYYY-MM-DD) of the interval the date can mean; equal for a day-precise date. */
  start: string;
  end: string;
  /** Whose it is, when it isn't the owner's ("Maya Ortiz"). */
  who?: string;
}
/** An item dated coarser than a month (year, decade, approx), drawn as a blurred bar. */
export interface RiverSpan extends ExploreItem { start: string; end: string; precision: string }
/** An open gap to-do, so a gap it covers shows that it has one. */
export interface RiverGapTodo { id: string; title: string; from: number; to: number }

export interface RiverResponse {
  years: RiverYear[];
  milestones: RiverMilestone[];
  spans: RiverSpan[];
  gap_todos: RiverGapTodo[];
  hidden_private: number;
}
```

**Milestones** (`riverMilestones(vault)` in `src/server/explore.ts`):

- **Kinds.** `MILESTONE_KINDS = birth, death, marriage, divorce, adoption, graduation, move, job`.
  This is the `derivedFacts` list at `src/core/vault.ts:1596`, plus `job`. An entry event of kind
  `job` (or `new-job`, normalised to `job`) counts. Nothing writes those kinds today: the
  `add_event` kind hint at `src/mcp/tools.ts:328` doesn't list them, so in practice new-job pins
  come from **work** role starts. Adding `job` to that hint is out of scope.
- **Event people.** The internal `Item` type in `explore.ts` gains `people?: string[]`, copied from
  `TimelineItem.people`: the event's own people, or the contact record's topic. `about` can't be
  used here, because it mixes in the place and the entry's topics. Remove the new field wherever
  `about` and `tags` are removed now (`strip`, and the `({ about, tags, ...i })` in
  `timelineLens`), so it doesn't leak into `ExploreItem` or `TimelineLensItem`.
- **Sources:**
  1. **`items(vault)` events** whose `what` is in `MILESTONE_KINDS`. These are entry events and
     contact-record dates (`dateKind` in `src/core/contact-record.ts` already maps labels to
     birth, marriage and the rest). Because they come through `items()`, private entries are
     already left out while locked.
  2. **Role starts.** For each topic role named `home` (or an alias resolving to it), take each
     span's `from` and make a `move` pin titled `Moved to <topic title>`. For `work`, make a `job`
     pin titled `Started at <topic title>`. Fields:
     - `id`: `role:<slug>:<from>`
     - `topic`: the slug
     - `kind`: `"event"`
     - `streams`: from the topic's type
     - `fuzzy`: set when `from_precision` is coarser than a day

     A span without `from` gives no pin. Roles are the owner's, so these have no `who`.
- **Whose.** `FamilyGraph(vault.allTopics())`.
  - `self` is the record with `relationship: self`.
  - *Immediate family* is the `Kin` entries of `fam.kin(self, 1)` whose `steps` is `P`
    (parent), `C` (child), `S` (spouse or partner) or `PC` (sibling). Step and half relatives
    count too. Exes (`X`) and in-laws don't count.
  - An event qualifies when **any** of these holds:
    - it names `self` or an immediate family member in its own `people`;
    - it's a contact date on one of those records;
    - it's an entry event naming nobody (the journal is first person).
  - `who` is the title of the first family member named, when the event doesn't name `self`.
  - With no `self` record, only unnamed entry events and role starts qualify.
- **Dedupe.** An event pin and a role-start pin of the same `what`, in the same month (by start
  key), are one pin, and the event wins. If two vaults hold the same contact date, the `id`
  dedupes it.
- **Cap.** At most 200 pins, ranked:
  - birth, death and marriage first;
  - then move and job;
  - then adoption, divorce and graduation;
  - then by date.

  The response is sorted by `start`.
- **Range.** Pins outside the river's `years` range are still returned. The client draws only
  pins inside the range and lists all of them in the table. Pins never change `years`.

**Spans:**

- **Which items.** Every `items(vault)` item whose precision is `year`, `decade` or `approx`, or
  whose interval runs across more than one calendar year.
- **Fields.** `start` and `end` are day keys of its interval.
- **Cap.** At most 500, keeping the narrowest first (`end − start`), then sorted by `start`.
- **Private entries.** Locked private entries are absent because `items()` already leaves them
  out. Unlocked, they carry `private: true`.

**Gap to-dos.** These are open to-dos with `todo_type: "gap"` and a `gap_from`. `from` and `to`
are the years of `gap_from` and `gap_to ?? gap_from`.

- **Where they're read.** From `vault.todos.all()`, keeping `status === "open"`. `VaultReader`
  declares `todos.all()` (`src/core/union.ts:94`), so this works for a single vault and for the
  union reader alike. Use the same filter as `interviewAgenda` at `src/core/interview.ts:60`.
- **Private tier.** To-dos aren't private-tier data, so they're returned locked or unlocked.

### Server: `POST /api/work/todos` (`addTodo` in `src/server/work.ts:298`)

- **New fields.** Accept `gap_from` and `gap_to` (date text such as `2019` or `2019-05`) and pass
  them to `vault.todos.add`, which already normalises them (`todos.ts:192`).
- **Validation.**
  - The fields are only read when `todo_type === "gap"`. Otherwise they're ignored.
  - A value `normalizeDate` rejects → 400 `Bad gap date.`
  - `gap_to` before `gap_from` → 400 `The gap ends before it starts.`
- **No `work` tag.** Gap to-dos don't get the `["work"]` default tag (line 304). With no `tags`,
  a gap to-do gets none.
- **Response.** `WorkTodo` (in `src/shared/api.ts`) gains optional `gap_from` and `gap_to`, which
  `workTodo()` fills in.
- **Duplicates.** A second identical POST returns the existing to-do without `added`, because
  `todos.add` dedupes on type, title and links. The background look-over (`server.ts:834`) still
  runs only for new ones.
- **Client type.** `web/src/api.ts` `addTodo` gains `gap_from?` and `gap_to?` on its argument.

### Web: the river

**Layout.** The SVG grows downwards. Below the axis tick labels come:

1. **The bar band.**
   - Wide: 3 lanes; narrow: 2.
   - Each lane is 7 px high, with 3 px between lanes.
   - The band is only drawn when there are spans.
2. **The pin band.**
   - A 6 px stem from the axis, then label lanes 15 px high.
   - Wide: 2 lanes; narrow: 1.
   - The band is only drawn when there are milestones in range.

`H` grows by each band's height. The river's own height (`M.t … axisY`) doesn't change.

**Milestone pins.**

- **Position.** Each pin sits at `x(fractional year of its date)`:
  - For a day-precise date, that's the day itself.
  - For a fuzzy date, it's the middle of the interval, and the pin is drawn **hollow**.
- **Labels.**
  - The title is cut to 24 characters with "…". The SVG `<title>` and the table carry the full
    text, plus `who` and the date.
  - Labels are placed like `place()` in `Timeline.tsx:455`: by rank, then date, each label takes
    the first lane where its pixel span doesn't overlap another.
  - A pin that can't get a lane is drawn as a stem and dot without a label.
- **Colour.** By `what`: life events (birth, death, marriage, divorce, adoption) use one accent,
  and moves, jobs and graduation another. Private pins use the existing `priv` styling.
- **Clicks.** Clicking a pin calls `onItem(pin)` and stops propagation, so the SVG's `onYear`
  doesn't also fire. That opens the entry, or the topic for contact dates and role starts.
- **Out of view.** Pins outside the zoom window aren't drawn (clipped like the layers).
- **Hidden streams.** Hiding a stream hides pins whose streams are all hidden. This includes
  `other`, which can be hidden like any other chip. The table lists every pin either way.

**Fuzzy bars.**

- **Drawing.** Each span is a rect from `x(start)` to `x(end + 1 day)`, at least 3 px wide. It's
  filled with its first stream's colour at 55% opacity, under a Gaussian blur filter `rv-blur`
  (stdDeviation 2, as `tl-blur`).
- **Lanes.** Placed narrowest first, in the first free lane.
- **Overflow.** A bar with no free lane isn't drawn. A fine-print line under the plot says
  `+N more rough dates in the table` when N > 0.
- **Clipped ends.** A bar running past the zoom window is clipped at the plot edge (`rv-clip`).
  The clipped side gets a small `‹` or `›` glyph at the plot edge in the bar's lane.
- **Clicks.** Clicking a bar calls `onItem(span)` and stops propagation.
- **Hidden streams.** As for pins.

**Gaps.**

- **Plain gaps.** Computed as now: runs of years with `items === 0`.
- **Rough gaps.** A gap's years that a `decade` or `approx` span covers become a *rough gap*:
  - drawn with the class `rv-gap rough` (lighter hatch, no dashed stroke);
  - labelled `ROUGH · a–b`;
  - the run is split, so `GAP · 1988–1989` and `ROUGH · 1990–1999` can sit side by side.
- **Gaps with a to-do.** A gap that overlaps any `gap_todos` range gets ` · TO-DO` on its label
  when there's room. The label shows when the gap is wider than 54 px now, and needs more than
  90 px with ` · TO-DO`.
- **Clicks.** A click on a gap rect does what the chart click does now (selects the year under
  the pointer) **and** opens the gap menu for that gap. The handler stops propagation and calls
  `onYear` itself.
- **Keyboard.** With the SVG focused and the selected year inside a gap, **Enter** opens that
  gap's menu.

**Gap menu.** This is an HTML popover over `.rv-plot` (like `.rv-tip`), anchored at the gap's
centre and kept inside the plot's width. It has `role="dialog"` and `aria-label` set to the
heading. Focus moves to its first button. Escape, the ✕ button or a click outside closes it, and
focus returns to the SVG. Labels and states are in `design.md`.

- **"Add a gap to-do":**
  - Calls `api.work.addTodo({ title, todo_type: "gap", gap_from: String(a), gap_to: String(b),
    tags: [] })`. The title is `Write about a–b`, or `Write about a` for one year.
  - The result shows in the menu: added, already there (no `added` in the response), or an
    error.
  - On success the river reloads its data, so the label gains ` · TO-DO`.
- **"Interview me about these years"** (or "about this year"):
  - Calls the new `onInterview(a, b)` prop and closes the menu.
- **Locked private entries.** When `hidden_private > 0`, the menu adds a fine line:
  `Private entries are hidden while locked; they may fill some of these years.`

**Table equivalents (`rv-data`).** After the year table:

- **Milestones** table, newest first. Columns: Date (the `when` text: `2024-03`, `the 1990s`,
  `c. 1994`), What (capitalised `what`), Who (blank for the owner), and Title (a link button →
  `onItem`). It's left out when there are no milestones.
- **Gaps** list, newest first. Each row has the range and its kind (Gap or Rough), plus
  `· to-do open` when it has one, and two buttons: "Add a gap to-do" (disabled with "On your
  to-do list" when one is open) and "Interview me". It's left out when there are no gaps.
- **Rough dates** table: Title (link button), Range (`when` text), Stream. Left out when there
  are none.

### Web: Explore and App wiring

- **River** gains the prop `onInterview(from: number, to: number): void`.
- **Explore** gains the same prop and passes it through.
- **App** passes `interviewAbout` to Explore. `interviewAbout` follows `startIdea`
  (`App.tsx:260`):

```ts
const interviewAbout = useCallback((from: number, to: number) => {
  const span = from === to ? `in ${from}` : `from ${from} to ${to}`;
  const range = from === to ? String(from) : `${from}–${to}`;
  setAside(null);
  chat.openWith({
    ask: `Nothing's recorded ${span}. What was going on for you ${from === to ? "that year" : "then"}? Where were you living, and what filled your days?`,
    context: `The user tapped the empty stretch ${range} on the Explore river and asked to be interviewed about it. Follow the interview-me skill for this period only: ask for the outline first (home, work, who was around), then the big moments. Journal each answer with an honest occurred_precision. If they only fill part of it, add a gap to-do for the rest.`,
  });
  setPlaceholder("Your answer…");
  go({ view: "converse" });
  input.current?.focus();
}, [chat.openWith, go]);
```

- **Layouts.** It switches to Converse on every layout, as Health's `onAsk` does
  (`App.tsx:723`).
- **Nothing is sent** until the user answers, as with Ideas.

## Edge cases

- **Data shape:**
  - **Empty vault.** `years: []`, and `milestones`, `spans` and `gap_todos` are all `[]`. River
    shows its existing "Nothing dated yet" text, with no bands.
  - **One-year river.** Bars and pins still place correctly (`lo`/`hi` span one year).
- **Pins:**
  - **Birthday with no year** (`--MM-DD`). There's no interval year, so no pin. `contactDates`
    already gives these no timeline item. If one ever arrives, skip it.
  - **Owner with no `relationship: self` record.** Only unnamed entry events and role starts
    become pins. The table still shows them.
  - **Many pins in a short stretch** (zoomed out over 60 years). Only the lane-fitting labels
    show and the rest are dots. Zooming in frees room. The cap of 200 keeps the SVG light.
  - **Role span `from` before the river's first year** (`cedar-street` home from 2019 in the
    seed). Not drawn, listed in the table.
  - **A move event and a home role start in the same month.** One pin (the event).
  - **Multi-vault reader.** Milestones, spans and gap to-dos come through the union reader as
    now. Each item keeps its `vault` for the dot.
- **Bars:**
  - **A bar for a year-precision item** sits over a year that has items, so it never makes a
    rough gap.
  - **A decade bar over years that also have items.** Only the empty years become rough.
  - **All of a bar's streams hidden.** The bar isn't drawn, and the table still lists it.
- **Gaps and to-dos:**
  - **A gap to-do for 2019–2021 when the gap is 2018–2022.** It overlaps, so the gap shows
    ` · TO-DO`. "Add a gap to-do" stays enabled, and its title is for the full range, which is a
    different to-do. No exact-match dedupe is attempted.
  - **Adding a gap to-do while the private tier is locked.** That's allowed. To-dos aren't
    private.
  - **A wheel or pinch over a gap or pin** still zooms. The new handlers are click-only, and the
    wheel listener stays on `.rv-plot`.
  - **The data reloads while the gap menu is open** (lock or unlock changes `reloadKey`). Close
    the menu.

## Tests

All server-side, because there's no web harness (#32).

**`test/explore.test.ts`**: new test, "Explore: the river's milestones, rough-date spans and gap
to-dos". It seeds with `seedExplore`, then adds data **inside the test**. The shared fixture
`test/fixtures/explore-seed.ts` doesn't change. The seed has no `relationship: self` record yet.

- **Owner and family.** Mark one seed person `relationship: self`, and give that record a `child`
  relation to a new person. Add an unrelated person with a contact birthday.
- **Expected pins:**
  - The child's `birth` event → a pin with `what: "birth"` and `who` set.
  - An unrelated contact's birthday → no pin.
  - An entry event `kind: "move"` naming nobody → a pin with no `who`.
  - The seed's `pine-lake-lodge` home role from `2024-03` → a pin `Moved to Pine Lake lodge`
    (`what: "move"`, fuzzy). With a `move` event added in `2024-03` too, there's exactly one move
    pin in that month, the event.
  - The seed's `kind: "milestone"` event ("Last coat of varnish") → no pin.
  - An entry event `kind: "new-job"` → `what: "job"`.
  - `cedar-street` (home from 2019) is in `milestones` and `years` doesn't start in 2019. Pins
    never change the range.
- **Spans.** The seed's "Quiet year notes" (2025, year precision) is in `spans` with `start:
  "2025-01-01"` and `end: "2025-12-31"`. A `decade`-precision entry dated `2020` gives a span
  from `2020-01-01` to `2029-12-31`.
- **Counts unchanged.** `years` counts are as before: the decade entry counts once, in 2020.
- **Gap to-dos.** A gap to-do added through `vault.todos.add({ todo_type: "gap", gap_from:
  "2021", gap_to: "2022", … })` → `gap_todos` holds `{ from: 2021, to: 2022 }`. A resolved one is
  absent.

**`test/explore.test.ts`**: extend the locked/unlocked test (around lines 383 and 458). Inside
the test, before locking, add a private entry with a `birth` event naming nobody, and a private
`decade`-precision entry. Don't edit the seed's private 2023 entry.

- **Locked.** Neither is in `milestones` or `spans`.
- **Unlocked.** Both are present, with `private: true`.
- **Existing assertions.** The years assertions at lines 56–82 pass unchanged.

**`test/server.test.ts`** (near the to-do tests at line 585):

- **Fields stored.** A POST `{ title: "Write about 2019–2021", todo_type: "gap", gap_from:
  "2019", gap_to: "2021" }` → 200 with `added: true`, `gap_from` and `gap_to` normalised. GET
  `/api/work/todos/<id>` returns them too, and `tags` is absent (no `work` default).
- **Duplicate.** The same POST again → the same `id`, no `added`.
- **Bad dates.** `gap_from: "soon"` → 400. `gap_to` before `gap_from` → 400.
- **Wrong type.** A `todo_type: "task"` POST with `gap_from` → 200, and the field is ignored.
- **Projects default kept.** A task POST with no project and no tags still gets `tags: ["work"]`.

**Manual check** (in `plan.md`): drive the river in the demo vault for wheel zoom, arrow keys,
Enter on a gap, the menu actions, pin and bar clicks, the narrow layout and the table.

## Risks

- **The interaction layering in `Stream`** is the main risk. Pins, bars and gap rects are new
  click targets inside an SVG whose own click selects a year and whose wheel zooms. Every new
  handler must `stopPropagation` on click only, and must leave pointer-move (the hover
  crosshair) and wheel alone. This can only be checked by hand until #32.
- **Taller SVG on phones.** Two bands add up to about 60 px. On a narrow layout, cap the bands at
  2 bar lanes and 1 label lane, and drop a band when it has nothing to show.
- **Milestone noise from contacts.** Imported contacts carry many birthdays. Restricting pins to
  the owner and immediate family is what keeps this sane, and it depends on the `relationship:
  self` record existing. Without one, pins are sparse but never wrong.
- **Different gap to-do vault.** In a multi-vault setup, the gap to-do lands wherever
  `handleWorkAcross` writes new to-dos. If that's not the vault being read, `gap_todos` may not
  show it.
- **The background look-over** (`tagging.start`) also runs on new gap to-dos and may add tags.
  That's acceptable and matches every other added to-do.
- **No owner answers.** The decisions in `intent.md` weren't confirmed on the issue. Any of them
  can be changed at review without restructuring, because each is a filter or a constant.
