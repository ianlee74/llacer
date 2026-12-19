# Design: #27 Timeline river: milestone pins, fuzzy-date bars, gap → to-do

Screens are in Explore → **River**. Labels below are exactly as the UI shows them.

## The chart, top to bottom

```
 NOW ─┐
      │        ~~~~ streamgraph ~~~~         [GAP · 2019–2021 · TO-DO]   [ROUGH · 1990–1999]
 ─────┴──────────────────────────────────────────────────────────────── axis
  1990      1995      2000      2005      2010      2015      2020
  ░░░░░░░░░░░░░░░░░░░░░ (blurred bar: "Grew up in Duluth" · the 1990s)
           ░░░░░ (c. 1994)      ░░░ (2003)                              ← bar band, up to 3 lanes
  │         ◇            │                │        │
  Born      Moved to Ce… Married Theo     Started at Northwind          ← pin band, up to 2 lanes
                         •  •  (unlabeled pins where there's no room)
```

- **Bar band:**
  - Thin blurred bars, coloured by stream.
  - Up to 3 lanes on wide layouts and 2 on narrow ones. The band is only drawn when there are
    rough dates.
  - A bar cut off by the zoom window shows `‹` or `›` at the edge.
  - Hovering shows the SVG tooltip, `<title> · the 1990s`. Clicking opens the record.
- **Pin band:**
  - A short stem from the axis, a dot, and a label.
  - A **hollow** dot means the date is rough: the pin sits in the middle of its range.
  - Life events (birth, death, marriage, divorce, adoption) use one accent colour. Moves, new
    jobs and graduations use another.
  - Hovering shows `Born · Maya Ortiz · 2021-04-02` (title · who · when).
  - Clicking opens the record (the entry, or the person or place).
- **Gaps:**
  - **Plain gap:** `GAP · 2019` / `GAP · 2019–2021`, with a dashed hatched block, as now.
  - **Rough gap:** `ROUGH · 1990–1999`, with lighter hatching and no dashed outline. Nothing is
    dated exactly there, but something with a rough date may fall in it.
  - **Either kind with an open gap to-do:** ` · TO-DO` is added to the label when there's room.
- **Below the plot,** when some bars didn't fit: `+3 more rough dates in the table` (fine print).

## Gap menu (popover)

Clicking a gap selects the year under the pointer (as before) and opens this. So does pressing
**Enter** on the focused chart when the selected year is in a gap.

```
┌───────────────────────────────────────┐
│ Nothing recorded · 2019–2021        ✕ │
│ [ Add a gap to-do ]                   │
│ [ Interview me about these years ]    │
│ Private entries are hidden while      │  ← only when some are hidden (locked)
│ locked; they may fill some of these   │
│ years.                                │
└───────────────────────────────────────┘
```

- **Heading:**
  - Plain gap: `Nothing recorded · 2019–2021`, or `Nothing recorded · 2019` for one year.
  - Rough gap: `Only rough dates · 1990–1999`, with the fine line `Something dated "the 1990s"
    or "about …" may fall here.`
- **Buttons:**
  - `Add a gap to-do`
  - `Interview me about these years`, or `Interview me about this year` for one year
- **States of "Add a gap to-do":**

  | State | Shows |
  |---|---|
  | Idle | `Add a gap to-do` |
  | Sending | `Adding…` (disabled) |
  | Created | `✓ Added to your to-dos: Write about 2019–2021` |
  | Already there (open gap to-do covers this gap) | `On your to-do list` (disabled), and the line `A gap to-do is open for these years.` |
  | Duplicate on tap (server returned no `added`) | `✓ Already on your to-do list` |
  | Error | `Couldn't add it: <message>`, and the button reads `Try again` |

- **"Interview me…"** closes the menu and switches to **Converse**, on every layout. A new
  conversation opens with llacer's bubble:
  - `Nothing's recorded from 2019 to 2021. What was going on for you then? Where were you living,
    and what filled your days?`
  - One year: `Nothing's recorded in 2019. What was going on for you that year? Where were you
    living, and what filled your days?`

  The ask box placeholder reads `Your answer…`. Nothing is sent until the user answers, as with
  Ideas.
- **Closing and focus:** Escape, ✕ or a click outside closes the menu and returns focus to the
  chart. The menu has `role="dialog"`, and its accessible name is the heading.

## Table view ("Show the river as a table")

After the existing year table:

- **Milestones** (a heading, then a table): `Date` · `What` · `Who` · `Title`.
  - Example row: `2021-04-02 · Birth · Maya Ortiz · [Born]`.
  - Rough dates read like `the 1990s` or `c. 1994`.
  - `Who` is blank for the owner's own milestones.
- **Gaps** (a heading, then a list):
  - Row: `2019–2021 · Gap · to-do open`, then `[On your to-do list]` (disabled) and
    `[Interview me]`.
  - Row: `1990–1999 · Rough`, then `[Add a gap to-do]` and `[Interview me]`.
  - The buttons do the same as the menu's. Their result shows in place of the button.
- **Rough dates** (a heading, then a table): `Title` · `Range` · `Stream`.

Each section is left out when it would be empty.

## Narrow layout (chart under 560 px)

- 2 bar lanes and 1 pin label lane. Labels that don't fit become dots.
- The gap menu is kept within the chart's width, and its buttons stack full width.
- "Interview me" switches to the Converse tab.

## Docs to change

- **`docs/ui-build-plan.md`, Phase 4.** Replace "Not done here: gap to-dos from the hatched
  gaps…" with a short note:
  - the gap menu (gap to-dos with `gap_from`/`gap_to`, and "Interview me" opening Converse with
    an outline-first question);
  - milestone pins (owner and immediate family; kinds; role starts as moves and new jobs);
  - rough-date bars and rough gaps;
  - the new `RiverResponse` fields (`milestones`, `spans`, `gap_todos`).

  Keep the voice-mode leftover (#33).
- No other user doc describes the river.
