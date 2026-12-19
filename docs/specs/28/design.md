# Design for #28

This file covers only the UI changes. Labels are shown exactly as the UI will show them. It uses
"vault" wording throughout.

## 1. Entry editor: Done (phase 1 and 2)

Screen: an entry card in Today or Projects (`Entry` in `web/src/work/Entries.tsx`), in edit mode.

| State | What shows |
|---|---|
| Typing (autosave) | As today: the save state ("Saving…", "Saved 14:02"). No capture and no notice. |
| Done, nothing new | The editor closes, as today. No notice. |
| Done, new tasks | The editor closes. The view's notice (the same line drafts use after appending) reads **"Saved. 2 to-dos added from its checklist."** (1: **"Saved. 1 to-do added from its checklist."**), in the wording of the existing append notice. The to-do list on the right reloads and shows them. |
| Done, new reminders | **"Saved. 1 reminder added."** (several: **"Saved. 3 reminders added."**). Combined with tasks: **"Saved. 2 to-dos added from its checklist, 1 reminder."** The entry text now shows the `⏰` note in place of the `/remind` line. |
| Done, unreadable `/remind` | Notice: **Couldn't read the time in "/remind tomorow 3pm …". Try 15:00, 3pm, tomorrow 9am, fri, 2027-01-04 or in 2h.** The line stays as typed. |
| Done, private entry with `- [ ]` or `/remind` | Notice: **"To-dos and reminders aren't made from private entries."** |
| Done, save conflict | As today: the conflict notice. The editor stays open and nothing is captured. |

The counts use the view's notice (`setNotice` in `Today.tsx` / `Work.tsx`, through the new
`onCaptured`). Warnings (unreadable `/remind`, private entry) use the entry card's own `notice`
line, like its other errors.

### The `⏰` note in the entry text

`/remind tomorrow 9am call Maya` becomes:

```
⏰ 2026-12-20 09:00 — call Maya
```

It is plain markdown, so it reads the same in Obsidian. No special rendering is added. Editing the
note text doesn't change the reminder (see the user docs below).

## 2. Draft append (phase 1 and 2)

Screen: a draft in Today or the Projects side panel. "Append" works as today. The existing notice
after appending, **"Appended. 2 to-dos added from its checklist."** (in `Today.tsx` and `Work.tsx`),
now also counts reminders: **"Appended. 2 to-dos added from its checklist, 1 reminder."** or, with
reminders only, **"Appended. 1 reminder added."** Any `/remind` warning follows on the same line.
`onAppended` gains a third argument, the reminder count.

## 3. Projects: "Reminders" panel (phase 3, recommended placement)

Screen: Projects view, right column, the "Reminders · today" section (`Reminders` in
`web/src/work/Todos.tsx`). The layout is unchanged: Overdue, all-day, past timed rows,
**NOW 14:05**, upcoming timed rows, "Coming up".

Event rows sit among the to-do reminder rows:

| Row | Time column | Text |
|---|---|---|
| Timed event | `15:00–15:30` | `📅 Design review` with the location in small muted text after it: `· Room 4` |
| All-day event | `today` | `📅 Maya's birthday` |
| Past event (before NOW) | dimmed, like past reminders (`past` class) | as above |
| Coming up event | `Mon 10:00` | as above |

Event rows have no checkbox and no click action in Projects, because they aren't to-dos. They carry
no vault dot (events belong to the server, not a vault). The class is `rem event`.

Empty state is unchanged: **"No reminders today."** It now counts events too.

## 4. Today: the single "Reminder" (phase 3)

Screen: Today, the right panel's "Reminder · next" (`NextReminder`). It still shows one row: the
next timed thing later today, then today's all-day ones, then the days ahead. That row may now be
an event, shown as `15:00 📅 Design review`. ✎ / clicking it starts a journal draft titled after the
event, as it does for a to-do.

The day header's count ("3 reminders left") counts to-do reminders and timed events still ahead.

Today's log ("By when it was written" / "By when it happened") shows past timed events as dashed
markers: `15:00 📅 Design review`, next to the existing `⏰` reminder markers.

Empty state is unchanged: **"Nothing coming up."**

## 5. User docs

- **README.md**, under "To Do list", add:
  - "Write `- [ ] Send the deck` in a draft or an entry and it becomes a task linked to the entry:
    when you append the draft, or when you press Done after editing the entry. Only new lines count.
    A task you've already done, dismissed or deleted isn't added again. Nothing is taken from private
    entries or `<private>` parts. Ticking the line doesn't close the task; tick the task itself."
  - "`/remind tomorrow 9am call Maya` (or `15:00`, `3pm`, `fri 10:00`, `2027-01-04`, `in 2h`) makes
    a timed reminder and leaves `⏰ 2026-12-20 09:00 — call Maya` in the text. To change it later,
    change the task's due date. Editing the note doesn't move it."
  - Phase 3: "Calendar events can show among the reminders: see Calendar in
    docs/configuration.md."
- **docs/configuration.md** (phase 3): the `calendar_ics` and `calendar_refresh_minutes` rows in the
  `config.json` table, and a "Calendar" section saying that it is off by default; which sources it
  takes (https/webcal URL or local `.ics` path) and that `http://` is refused; that it is read-only
  and refreshed at most every N minutes; that events are kept in memory only; that the URL is a
  secret (never logged or shown); that event titles show while the vault is locked, to any signed-in
  session; and which recurrence rules are supported.
- **docs/ui-build-plan.md**: Phase 5 note updated to say what is now wired up.
