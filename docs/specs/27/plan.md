# Plan: #27 Timeline river: milestone pins, fuzzy-date bars, gap → to-do

There are three slices, and each one ends green and could merge on its own. After every step,
run `npm test` (`node --test "test/**/*.test.ts"`), `npm run typecheck` and `npm run web:build`.

## Slice 1: Gap → to-do and interview

1. **To-do route takes a gap range.**
   - Changes: `src/server/work.ts` (`addTodo`, `workTodo`), `src/shared/api.ts` (`WorkTodo`
     gains `gap_from?` and `gap_to?`).
   - What to build:
     - Read `gap_from` and `gap_to` only when `todo_type === "gap"`, and validate them with
       `normalizeDate`. Return 400 `Bad gap date.` for a date it rejects, and 400 `The gap ends
       before it starts.` when the end comes first.
     - Skip the `["work"]` default tag for gap to-dos.
   - Check: the new to-do tests in `test/server.test.ts` (stored fields, duplicate, 400s, task
     ignores the fields, the task default tag is kept), plus the existing to-do tests.
2. **Client type.**
   - Changes: `web/src/api.ts` (the `addTodo` argument gains `gap_from?` and `gap_to?`).
   - Check: the web build type-checks.
3. **River lists open gap to-dos.**
   - Changes: `src/server/explore.ts` (`river()` adds `gap_todos`), `src/shared/api.ts`
     (`RiverGapTodo`; `RiverResponse.gap_todos`).
   - What to build: read `vault.todos.all()` (declared on `VaultReader`) and keep open gap
     to-dos that have a `gap_from`.
   - Check: the `gap_todos` assertions in the new `test/explore.test.ts` test.
4. **Interview callback.**
   - Changes: `web/src/App.tsx` (`interviewAbout`, passed to `<Explore onInterview>`),
     `web/src/Explore.tsx` (an `onInterview` prop, passed to `<River>`).
   - Check: build. Manually: call it from the gap menu (step 5). It opens a new conversation with
     the opening bubble, puts "Your answer…" in the ask box, switches to Converse on wide and
     narrow layouts, and sends nothing.
5. **Gap menu** (plain gaps only; rough gaps come in step 10).
   - Changes: `web/src/River.tsx` and `web/src/app.css` (`.rv-gapmenu`, `.rv-gap.todo`).
   - What to build:
     - Each gap gets a click handler that stops propagation, calls `onYear`, and opens the menu.
     - Enter on the focused SVG opens the menu when the selected year is in a gap.
     - The popover's states are as in `design.md`.
     - Labels add ` · TO-DO`.
     - Add the Gaps list to `rv-data`.
   - Check, in the demo vault (see the demo-vault notes: clear `LLACER_VAULT`):
     - Clicking a gap selects its year and opens the menu.
     - Clicking elsewhere still selects years.
     - Wheel zoom and Shift-scroll still work over gaps.
     - The arrow keys and Home still work, Enter opens the menu, and Escape returns focus to the
       chart.
     - "Add a gap to-do" shows "Added to your to-dos". The label gains `· TO-DO`, and a second
       tap shows "Already on your to-do list".
     - The to-do appears on Today with no `work` tag.

## Slice 2: Milestone pins

6. **Server milestones.**
   - Changes: `src/server/explore.ts` (`MILESTONE_KINDS`, `riverMilestones()`, `river()` adds
     `milestones`), `src/shared/api.ts` (`RiverMilestone`).
   - What to build:
     - Give the internal `Item` a `people` field, copied from `TimelineItem.people`. Remove it in
       `strip` and in `timelineLens`.
     - Event pins come from `items(vault)`, and role starts come from topics' `home` and `work`
       roles.
     - Filter with the `FamilyGraph` self and immediate-family rule: `kin(self, 1)` with
       `steps` of `P`, `C`, `S` or `PC`.
     - Dedupe event against role start (same kind, same month).
     - Cap by rank at 200, then sort by start.
   - Check: the milestone assertions in the new `test/explore.test.ts` test, and the
     locked/unlocked assertions.
7. **Draw pins.**
   - Changes: `web/src/River.tsx`, `web/src/app.css` (`.rv-pins`, `.rv-pin`, `.rv-pin.hollow`,
     `.rv-pin.life`, `.rv-pin.move`).
   - What to build:
     - Add the pin band under the axis: H grows, but only when there's a pin in range.
     - Place labels in lanes, ported from `place()` in `Timeline.tsx`. Wide gets 2 lanes and
       narrow gets 1.
     - Clicking a pin calls `onItem` and stops propagation. Each pin gets an SVG `<title>`.
   - Check, manually:
     - Pins line up with their years when zoomed in and out.
     - Labels never overlap, and dense stretches show dots.
     - Clicking a pin opens its record and doesn't change the selected year.
     - Hiding streams hides the matching pins.
8. **Milestones table.**
   - Changes: `web/src/River.tsx` (the `rv-data` Milestones table).
   - Check: the table lists every milestone, including the ones outside the river's years, and
     each title opens its record.

## Slice 3: Fuzzy-date bars

9. **Server spans.**
   - Changes: `src/server/explore.ts` (`river()` adds `spans`), `src/shared/api.ts`
     (`RiverSpan`).
   - What to build: include items with precision year, decade or approx, and items running
     across more than one year. Keep the narrowest 500, sorted by start.
   - Check: the span assertions in the new test. The existing river counts assertions
     (`test/explore.test.ts:56-82`) pass unchanged.
10. **Draw bars, and rough gaps.**
    - Changes: `web/src/River.tsx`, `web/src/app.css` (`.rv-bars`, `.rv-bar`, `.rv-gap.rough`,
      and the `rv-blur` filter in `<defs>`).
    - What to build:
      - Add the bar band: 3 lanes wide, 2 narrow, placed narrowest first.
      - Add the `+N more rough dates in the table` line.
      - Draw `‹ ›` on clipped ends.
      - Split gap runs into plain and rough gaps where a decade or approx span covers the
        years.
    - Check, manually:
      - A decade entry draws one blurred bar across its ten years.
      - Its empty years show `ROUGH · …` with a lighter hatch and the same menu.
      - Zooming into the middle of the bar clips both ends and shows both chevrons.
      - Clicking a bar opens the entry without changing the year.
11. **Rough dates table.**
    - Changes: `web/src/River.tsx` (`rv-data`).
    - Check: every span is listed with its `when` text and opens its record.

## Wrap-up

12. **Docs.**
    - Changes: `docs/ui-build-plan.md` (Phase 4).
    - What to change: replace "Not done here: gap to-dos from the hatched gaps" with a note on
      the gap menu, milestone pins, rough-date bars and rough gaps, and the new
      `RiverResponse` fields. Keep the voice-mode leftover (#33).
    - Check: read it through. No other doc mentions the river.
13. **Full pass.**
    - Check:
      - The whole test suite and the web build pass.
      - Do the manual run once more on a narrow window (under 560 px chart width) and in
        dark mode, with the private tier locked and unlocked.
