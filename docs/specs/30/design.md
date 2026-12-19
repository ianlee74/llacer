# Design: #30 Editable start and end times

## Entry card (Today log, hub History, side panel)

**Read mode**: no change. The left `<time>` column shows `09:12` with the end in `<small>` when it
differs. There are no inputs.

**Edit mode** (✎ or double-click): a new row between the header (`.bhead`) and the editor:

```
 Start [ 2026-12-19 09:12 ]   End [ 2026-12-19 10:05 ]
```

- Class `.btimes`: a flex row with a small gap and `.fine` labels. The inputs use the existing form
  input tokens and no new colours.
- Labels: **Start** and **End**, as `<label>` elements wrapping the inputs. The accessible names are
  "Start of {title}" and "End of {title}".
- Inputs: `type="datetime-local"` (or `type="date"` for a date-only entry). End has
  `min` = the Start value.
- Changing Start moves End by the same amount, so the duration stays the same. Changing End only
  moves the end.
- A change saves on blur or Enter. There's no Save button. While saving, the header `SaveBadge`
  shows its usual "Saving…" / "Saved".
- Error state: the input gets `aria-invalid="true"` and a red outline (existing `.error` colour),
  and the card's existing error line shows the server's message, for example:
  - "The end (08:50, 19 Dec) is before the start (09:12, 19 Dec)."
  - "The start can't be in the future."
- Conflict: the existing banner "This entry changed somewhere else. Load theirs or keep mine".
- Footer note: "Saves as you type. The earlier text and times are kept." (was "…The earlier text is
  kept.")
- After a save, the left `<time>` updates, the card moves to its place in the day, and
  "edited HH:MM" shows in the header (already rendered from `entry.edited`).

## Moving to another day (Today)

When a new start falls on another day, the card stays where it is while it's being edited, and the
times row adds `.fine` text: "Moves to Fri 18 Dec. when you're done." On **Done**, the card leaves
the log (and the side panel, if it was there), and the page notice shows:

> Moved to Fri 18 Dec. **Go there**

"Go there" is a `linkbtn` that switches Today to that date. The notice uses the same slot as
"Deleted. It's in the vault's trash…".

A draft whose start was set to another day isn't added to the shown day when it's appended. The
notice says "Appended to Fri 18 Dec. **Go there**" instead (plus the to-dos count, as now).

## Draft card

The footer note is today "Started 09:12 · autosaves · Ctrl Enter appends".

- "Started 09:12" becomes a `linkbtn` with `title="Change when this started"` and
  `aria-label="Change the start time"`.
- Clicking it replaces that text with `Start [ 2026-12-19 09:12 ]` (`datetime-local`, autofocused).
  Enter or blur saves, and Escape puts the text back unchanged.
- After a save, the footer reads "Started 08:45 · …" and the left `<time>` shows 08:45.
- Errors go in the card's existing error paragraph ("Give the start a time.", "The start can't be
  in the future.").
- While "Reviewing with llacer", the start isn't editable, and the review card's `<time>` stays
  display-only.

## States summary

| Where | State | Shows |
|---|---|---|
| Entry | read | `<time>` only |
| Entry | edit | Start/End inputs, saves on blur or Enter |
| Entry | invalid | input `aria-invalid`, error line with the server message, value put back |
| Entry | conflict | existing conflict banner |
| Entry | moved day, still editing | "Moves to {Ddd D Mon} when you're done." |
| Entry | moved day, Done | card leaves the log, notice "Moved to {Ddd D Mon}. Go there" |
| Draft | writing | "Started HH:MM" link-button |
| Draft | editing start | Start `datetime-local` input |
| Draft | reviewing | start display-only |

## User docs

`docs/ui-build-plan.md`:
- In the drafts note, add that a draft's start can be changed (Started HH:MM) and that Append uses
  it.
- In the Today/entries note, add the Start/End fields in edit mode, the end ≥ start rule, no future
  start, the history version, and that an entry can move to another day.
