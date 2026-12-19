# Intent for #28: Reminders: /remind capture, calendar events, to-do capture on edit

> **Status: not yet agreed.** The issue has no `<!-- sdlc:intent -->` comment, and none of the nine
> open questions in the owner's Triage Report (2026-12-13) has an answer. This file restates the
> intent from the issue and the triage. Every answer below marked **assumed** is a default this spec
> chose. The owner can confirm or override it. Three questions need the owner's call before their
> part is built (see "Needs the owner" at the end).

## What the owner wants

The reminders panel exists. Three gaps around it remain:

1. **`- [ ]` capture on edit.** Today, unchecked task lines become To Do tasks only when a draft is
   appended (`Drafts.append` → `openTasks` in `src/core/work.ts`). An edit to an existing entry that
   adds `- [ ]` lines should create to-dos for the new lines too, and must not duplicate existing
   ones.
2. **`/remind <time> <text>`.** Writing this line in an entry should create a timed reminder and
   replace the line with a readable note.
3. **Calendar events.** Events should appear on the reminders list, around the NOW line. A source has
   to be chosen and documented.

## Answers to the triage's open questions

| # | Question | Answer | Status |
|---|---|---|---|
| 1 | Calendar source | Recommended: one or more opt-in ICS sources (a secret URL or a local `.ics` file), read-only, set in the app folder's `config.json` / `LLACER_CALENDAR_ICS`, fetched by `llacer serve` at most every 15 minutes, held in memory only, parsed by our own code (no new dependency). | **Needs the owner** |
| 2 | Where the list with the NOW line goes | Recommended: the Projects view's "Reminders" panel, which already draws a NOW line (`Reminders` in `web/src/work/Todos.tsx`). Today keeps its single "Reminder", which may now be an event. | **Needs the owner** |
| 3 | When capture on edit runs, and what counts as new | It runs on an explicit finish, never on autosave: when the web editor closes ("Done"), after MCP `edit_entry` and `append_to_entry`, and after draft append. A line is new if its normalised text is not already recorded on the entry (`captured`) and no to-do linked to the entry, in any status, has that title. It scans the whole body rather than a diff, so the first capture on an older entry also picks up its earlier unchecked lines (once). | assumed |
| 4 | Two-way sync (editing, removing or checking a line updates the to-do) | Out of scope. Capture only adds to-dos. | assumed |
| 5 | Private entries and private parts | Skip. A private entry is never scanned. In a public entry only the sealed text is scanned, so text inside `<private>` parts is never read, and a line holding a private placeholder is skipped. | assumed |
| 6 | `/remind` syntax, timezone, note format, round-trip | A small set of formats (clock times, today/tomorrow, weekdays, ISO dates, `in N min/h/d/w`), resolved against the server's local clock at capture time. The line becomes `⏰ 2026-12-20 15:00 — call Maya`. No round-trip: editing the note doesn't change the to-do. | assumed |
| 7 | Real notifications | Not in this issue. Reminders show in the lists and as dashed log markers, as they do today. A toast through `src/server/nudges.ts` is a follow-up. | assumed |
| 8 | Converse and MCP | Yes. MCP `edit_entry` and `append_to_entry` run the same capture, and the journal and todo skills say so. | assumed |
| 9 | Split into three issues | Recommended: yes. Capture on edit first, then `/remind`, then calendar. This spec covers all three as separately shippable phases either way. | **Needs the owner** |

## Needs the owner

- **Calendar source** (Q1). It adds outbound network access and a secret URL to config.
- **Where the full list with the NOW line lives** (Q2), given that Today was cut back to one "Reminder".
- **One issue or three** (Q9).

Phases 1 (capture on edit) and 2 (`/remind`) don't depend on these answers and can be built now.
Phase 3 (calendar) waits for Q1 and Q2.
