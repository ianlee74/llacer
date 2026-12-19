# Design: #29 project hub additions

All of these changes are in the project hub (`/projects/<slug>…`). Use "vault" wording throughout.

## 1. The sparkline (Overview header)
The sparkline looks the same as today: 26 bars, the oldest on the left, `.on` in the projects
colour, and the axis reading `<first Monday>` … `this week`.

- Each bar is now a `<button>` filling its full column height (40px), so it is easy to hit.
  - Accessible name and tooltip: `Week of 2026-12-07: 3 entries. Show them in History` (or
    `1 entry`).
  - A bar with no entries is a disabled button, named `Week of 2026-12-07: no entries`. It is not a
    tab stop.
- States:
  - **Hover and focus:** the bar shows the focus ring or a lighter fill.
  - **Pressed:** goes to History for that week.
- The container keeps the group label
  `Entries per week, the last 26 weeks. Pick a week to see its entries.`, but as `role="group"`
  rather than `img`.

## 2. History with a week chosen
The URL is `/projects/acme/history?week=2026-12-07`.

```
[ Search this project's entries ]   (All) (note) (decision) …
[ Week of 2026-12-07 · Show all ✕ ]
3 entries
12-08  decision  Picked the vendor   …
```

- The chip (`.chip` with `aria-pressed="true"`, accessible name `Show all weeks`) reads
  `Week of 2026-12-07 · Show all`.
  - Clicking it goes to `/projects/acme/history` and keeps the search text and type.
- Count line: `3 entries`, as today.
- Empty: `0 entries`, with the chip still there.
- Old remote vault (the reply has no `week`): a fine-print line under the chip reads
  `This vault's llacer is too old to filter by week.`
- With no week, History looks as it does today.

## 3. Overview: Goal (new, first, full width)
```
GOAL
Ship v1 to the pilot team by March.
- Two customer interviews a week
Open Goals
```
- Section label: `Goal`. The text is rendered as Markdown.
- Link button:
  - `Open Goals` when the goal comes from the page and isn't cut.
  - `Read the rest` when it is cut.
  - None when it comes from the `goal` field.
  - The link opens that page's tab.
- With no goal, the section isn't shown. `About` follows, unchanged, including
  `No summary yet. Ask llacer to write one, or add a Goals page.`

## 4. Overview: To-dos (replaces the one-line count)
```
TO-DOS
!!!  Send the contract          today
P1   Book the room              12-22
–    Draft the agenda
?    Which venue did Sam mean?
P2   Order badges
All 9 open to-dos
```
- Each row is a button that opens the To-dos tab.
  - It shows a read-only priority badge (`!!!` for P0, `P1`–`P3`, `–` for none), or `?` for
    llacer's questions.
  - Then the title, then the due label in the same form as the To-dos list (`today`,
    `overdue · 2026-12-01`, `12-22 09:00`).
- Below the list: `All 9 open to-dos` when there are more than 5, otherwise `Open the list`.
- Empty: `No open to-dos.` and `Open the list`.

## 5. Page tabs
- Page tabs (not Overview, History or To-dos) can be dragged.
  - Tooltip: `Drag, or Alt ← / → to move`.
  - While dragging, the tab dims (`.dragging`). A 2px projects-coloured bar shows on the left or
    right edge of the tab it would land beside (`.drop-before` or `.drop-after`).
  - After a drop, the tabs re-order at once. If saving fails, they return to where they were, and a
    brief error line shows under the tabs: `Couldn't save the page order: <error>`.
- Keyboard: Alt+← and Alt+→ on a focused page tab move it, and focus stays on it.
- The ← → buttons in the page editor are unchanged. On phones (touch), they are the way to reorder.

## User docs
- `docs/ui-build-plan.md` covers these points:
  - the project hub's week filter (from the sparkline, `?week=`)
  - Overview's Goal (from the `goal` field or the Goals page) and its top 5 to-dos
  - dragging page tabs (with Alt+←/→)
  - merge and delete carrying a project's pages
- The MCP tool descriptions for `merge_topics` and `delete_topic` are the user-facing docs for
  merge and delete. They change as set out in spec §5.
