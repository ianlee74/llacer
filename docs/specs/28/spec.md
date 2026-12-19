---
issue: 28
type: Feature
risk: medium
files_touched:
  - src/core/work.ts
  - src/core/remind.ts
  - src/core/ics.ts
  - src/core/types.ts
  - src/core/vault.ts
  - src/core/app-config.ts
  - src/server/work.ts
  - src/server/work-vaults.ts
  - src/server/calendar.ts
  - src/shared/api.ts
  - src/mcp/tools.ts
  - web/src/api.ts
  - web/src/work/Entries.tsx
  - web/src/work/Todos.tsx
  - web/src/Today.tsx
  - web/src/work/Work.tsx
  - web/src/app.css
  - skills/journal/SKILL.md
  - skills/todo/SKILL.md
  - README.md
  - docs/configuration.md
  - docs/ui-build-plan.md
  - test/app-config.test.ts
  - test/work.test.ts
  - test/work-api.test.ts
  - test/work-vaults.test.ts
  - test/remind.test.ts
  - test/ics.test.ts
---

# Spec for #28: Reminders: /remind capture, calendar events, to-do capture on edit

See `intent.md` for what is agreed and what is assumed. Line numbers in the issue are stale, so this
spec names functions instead.

## Goal

- Unchecked task lines (`- [ ] …`) added to an existing entry become To Do tasks, as they already do
  when a draft is appended. No duplicates, and nothing from private text.
- `/remind <when> <text>` in an entry or draft creates a task with a due date and time, and the line
  becomes a readable note.
- Calendar events from an opt-in source appear on the reminders list with the NOW line (phase 3;
  waits for the owner's decision).

## Scope

The work comes in three phases. Each ships on its own and in this order:

1. **Capture on edit**: one capture routine (`captureEntry`) that every write path calls at an
   explicit finish.
2. **`/remind`**: a parser and a line rewrite, run inside the same capture routine.
3. **Calendar events**: an opt-in ICS source, a parser of our own, `Reminder` rows of kind `event`.

## Non-goals

- Two-way sync. Editing, removing or checking a `- [ ]` line does not change or resolve its to-do,
  and resolving a to-do does not tick the line.
- Repeating reminders (`/remind every …`). `add_todo`'s `repeat` covers that.
- Real notifications (toast, push, PWA). Reminders stay visual: the lists, plus the dashed log
  markers on Today. Reusing `src/server/nudges.ts`, `src/core/ps/toast.ps1`, or the Web Push that
  journal reminders already use on Android, is a follow-up.
- Writing to a calendar, CalDAV, OAuth or Claude's calendar connector.
- Natural-language times beyond the formats listed below ("next Friday afternoon", "in a bit").
- Capture from private entries or from `<private>` parts.

## Behaviour

### Phase 1: capture on edit

**One routine.** A new `captureEntry(vault, entryId)` in `src/core/work.ts` returns
`{ todos_created: string[]; reminders_created: string[]; warnings: string[]; body_changed: boolean }`.
It:

1. Loads the entry. If `meta.private` is set it does nothing (`warnings` gets
   "To-dos and reminders aren't made from private entries.", but only when the body has a
   `- [ ]` or `/remind` line, which it can check while unlocked. Locked, it stays silent).
2. Reads the **stored** body. For a public entry that is the sealed text, where every `<private>`
   part is already a `<private id="pN"/>` placeholder, so private text is never read. It skips:
   - lines inside fenced code blocks (```` ``` ```` or `~~~`);
   - lines that contain a `<private id=…/>` placeholder.
3. Finds the unchecked items with the existing `openTasks` regex (`- `, `* ` or `+ ` then `[ ] `).
4. For each item, works out its key, `normName(text)` (from `src/core/util.ts`, the same
   normalisation `todos.add` uses). It skips the item if:
   - the key is already in the entry's new `meta.captured` list; or
   - any to-do in `vault.todos.all()` with `about_entries` containing this entry has that key, in
     **any** status (open, done or dismissed). This also covers to-dos captured before
     `captured` existed.
5. Creates each remaining item with `vault.todos.add({ todo_type: "task", title, origin: "journal",
   about_entries: [id], about_topics: project ? [project] : undefined })`, exactly as
   `Drafts.append` does today.
6. Adds every key it saw (created or matched) to `meta.captured` through a new
   `Vault.setCaptured(id, keys)` in `src/core/vault.ts`. This is a metadata write: no history
   version, no change to `edited`. Because of this, a to-do the user later **deletes** (moved to
   trash, so `todos.all()` no longer finds it) is not created again on the next edit.

`meta.captured?: string[]` is added to `EntryMeta` in `src/core/types.ts`. It is only ever set on
public entries, and it holds normalised copies of text that is already in the public body.

**When it runs.** Never inside `Vault.editEntry` or `Drafts.save`, because the web editor autosaves
through those 900 ms after each pause in typing, and half-typed lines such as `- [ ] Sen` would
become to-dos. It runs at these points:

| Path | Trigger |
|---|---|
| Web entry editor (`Entry` in `web/src/work/Entries.tsx`) | `close()` ("Done"): after `auto.flush()` succeeds and before the background review starts, it calls the new `POST /api/work/entries/<id>/capture`. |
| Draft append (`Drafts.append`) | After `createEntry`. It replaces the current inline `openTasks` loop, so the draft path also stops reading `<private>` text from the raw draft body (see Risks). |
| MCP `edit_entry` | After `editEntry` returns. The tool's result gains `todos_created`, `reminders_created`, and `warnings` merged in. |
| MCP `append_to_entry` | After `appendToEntry`. The result gains the same fields. Dedupe keeps the earlier lines from coming back. |
| `PATCH /api/work/entries/<id>` | Unchanged: no capture (it is the autosave path). |
| MCP `log_entry` (`createEntry`) | Unchanged: no capture. New entries from Converse keep using `follow_ups`, which already become tasks. |

**Rev.** `revOf` hashes the meta as well as the body, so `setCaptured` changes the entry's rev. The
capture response returns the entry with its new rev, and the editor is closing anyway. Another tab
still editing the same entry gets the usual "changed somewhere else" conflict on its next save.
That is accepted.

`POST /api/work/entries/<id>/capture` (new, in `src/server/work.ts`, routed by
`src/server/work-vaults.ts` to the entry's vault the same way as `PATCH /api/work/entries/<id>`)
returns `CaptureResponse { entry: WorkEntry; todos_created: string[]; reminders_created: string[];
warnings: string[] }` (new in `src/shared/api.ts`). If a remote vault's server is older and returns
404, the client ignores it.

**Web after capture.** `EntryCard` has only `onChanged` today, with no way to reload the to-do
lists. It gains an optional `onCaptured(todos: number, reminders: number)` prop, wired in
`web/src/Today.tsx` and `web/src/work/Work.tsx` the same way as the drafts' `appended(...)`
handler: set the notice (see `design.md`) and reload the day. `onChanged(entry)` gets the returned
entry, so the shown text includes any `/remind` rewrite.

### Phase 2: `/remind`

**Where.** The same `captureEntry` routine, before step 3, so it covers draft append, editor Done,
MCP `edit_entry` and MCP `append_to_entry`. It never runs on autosave. Fenced code, private entries
and lines with private placeholders are skipped, the same as in phase 1.

**Line form.** After optional leading whitespace and an optional list marker (`- `, `* `, `+ `), the
line must start with `/remind` followed by whitespace, then `<when> <text>`. `/remind` anywhere else
in a line is ignored. The parser lives in a new `src/core/remind.ts`:
`parseRemind(line: string, now: Date): { due: string; text: string } | { error: string } | null`.
It returns `null` when the line isn't a `/remind` line. It has no dependency.

**`<when>` formats** (case-insensitive, read from the start of the remainder, longest match first):

| Form | Example | Due |
|---|---|---|
| Clock time | `15:00`, `3pm`, `3:30pm`, `9am` | Today at that time. If that time has already passed today, tomorrow at that time. |
| Day word, optional time | `today`, `tomorrow 9am`, `tomorrow 14:30` | That day, at the time, or all day (date only) without one. |
| Weekday, optional time | `fri`, `friday 10:00`, `mon 9am` | The next such day after today (never today), at the time or all day. |
| ISO date, optional time | `2027-01-04`, `2027-01-04 15:00`, `2027-01-04T15:00` | That date, at the time or all day. A past date is still accepted (it shows as Overdue) and adds a warning. |
| Relative | `in 20 min`, `in 2h`, `in 3 days`, `in 1 week` | Now plus that much. Minutes and hours give a time. Days and weeks give a date only. Units: `m`, `min`, `mins`, `minute(s)`, `h`, `hr`, `hour(s)`, `d`, `day(s)`, `w`, `wk`, `week(s)`. |

Times are local to the server (the clock `localIso` uses) and are resolved against the time capture
runs, not the entry's `occurred`. `due` is built with `normalizeDate` (`YYYY-MM-DD` or
`YYYY-MM-DDTHH:mm:00±HH:MM`). The text after `<when>` is the reminder's title, trimmed, and must not
be empty.

**On success:**
1. `vault.todos.add({ todo_type: "task", title: text, due, origin: "journal", about_entries: [id],
   about_topics: project ? [project] : undefined })`. `todos.add`'s open-item dedupe (same title,
   type and links) stops a retried capture from making a second one.
2. The line is rewritten in the entry, keeping its indentation and list marker:
   `⏰ 2026-12-20 15:00 — call Maya` (timed) or `⏰ 2026-12-20 — call Maya` (all day). The note
   has no `/remind`, so it never matches again.
3. All the rewrites in one pass go in one `vault.editEntry(id, { body }, { keep: "always",
   mark_edited })` call. `editEntry` gains this optional third argument:
   - `keep: "always"` passes `always: true` to `History.keep`. Without it, a rewrite on Done right
     after autosaves falls inside the 5-minute burst and keeps no version, so the typed `/remind`
     line could not be got back.
   - `mark_edited: false` (used by the draft path) leaves `meta.edited` unset, so an entry just
     appended from a draft doesn't show as edited. The editor and MCP paths keep the default (`true`).
4. The to-do is created **before** the rewrite. If the rewrite then fails (for example a conflict),
   the next capture finds the open to-do through `todos.add`'s dedupe, so it is never doubled.

**On failure** (unreadable `<when>`, or empty text): the line is left as typed, and `warnings` gets
`Couldn't read the time in "/remind tomorow 3pm …". Try 15:00, 3pm, tomorrow 9am, fri, 2027-01-04 or in 2h.`
The draft path shows the same warning after appending.

**No round-trip.** Editing the `⏰` note doesn't change the to-do. The user changes the due date on
the to-do itself. `design.md` notes this for the user docs.

### Phase 3: calendar events (waits for the owner's decision on source and placement)

This describes the **recommended** option. If the owner picks another, this section is rewritten
before phase 3 starts.

**Config.** It is off unless set. A new key in the app folder's `config.json`, `calendar_ics`,
which is a string or an array of strings, with the matching variable `LLACER_CALENDAR_ICS`
(several values separated by whitespace). An environment variable wins over its key, as in the
existing table. Each value is an `https://` URL (`webcal://` is read as `https://`) or an absolute
path to a local `.ics` file. Plain `http://` is refused with a startup warning. Also
`calendar_refresh_minutes` / `LLACER_CALENDAR_REFRESH_MINUTES` (default 15, minimum 5). The values
live in the app folder, never in a vault, so they aren't synced or exported.

**Fetch.** A new `src/server/calendar.ts`, owned by `llacer serve`:
- It fetches each source with Node's `fetch` (no new dependency), with a 10 s timeout and a 5 MB
  cap. It refreshes lazily when `today()` is asked and the cache is older than the refresh interval,
  and never more often. A failed fetch keeps the last good events and logs
  `calendar: source 1 failed (…)`, with the URL **redacted** to its host.
- Local files are read on the same schedule (mtime check), with no watcher.
- Events are held **in memory only**, never written to disk.
- Read-only: nothing is ever sent to the calendar.

**Parse** (new `src/core/ics.ts`, our own code, per CONTRIBUTING's dependency rule):
- It unfolds lines and unescapes text, then reads `VEVENT`s for `UID`, `SUMMARY`, `DTSTART`,
  `DTEND`/`DURATION`, `LOCATION`, `STATUS`, `RRULE`, `EXDATE`, `RECURRENCE-ID`.
- `DTSTART` as `DATE` (all day), as UTC (`…Z`), as floating local time, or with `TZID=` (converted
  with `Intl.DateTimeFormat`. An unknown TZID is read as local time, with a warning).
- RRULE subset: `FREQ=DAILY|WEEKLY|MONTHLY|YEARLY`, `INTERVAL`, `COUNT`, `UNTIL`, `BYDAY` (weekly
  only). Any other part (`BYMONTHDAY`, `BYSETPOS`, …) shows only the first occurrence, and the
  parser reports the event in a once-per-source log line. `EXDATE` removes occurrences, and
  `RECURRENCE-ID` overrides replace them.
- `STATUS:CANCELLED` events are dropped.
- It expands only the window that `today()` needs (the day through day+2).

**Model.** `Reminder` in `src/shared/api.ts` gains:
- `kind: "todo" | "event"` (absent means `"todo"` for older servers);
- `id: string`, a stable key (`todo:<id>` / `event:<uid>:<start>`) for React keys. `todo` becomes
  optional (present only for kind `todo`);
- `end?: "HH:mm"` for timed events, and `location?: string`.
Every consumer that keys on or uses `r.todo` (`Reminders`, `NextReminder` and `onJournal` in
`web/src/work/Todos.tsx`, the log markers in `web/src/Today.tsx`) moves to `r.id`, and checks
`r.kind` before treating a reminder as a to-do.

**Where events show.** `today()` in `src/server/work.ts` adds events with the same date rules as to-do
reminders (Projects/Work: that date. Today, `scope=all`: today through two days ahead). Calendar
events belong to the **server**, not a vault, so in `src/server/work-vaults.ts` the merged
`TodayResponse` adds them **once**, after merging the vaults, and before the `byWhen` sort. A remote
vault's server does not contribute events. `byWhen` gets one tiebreak: at the same day and time, to-dos
come before events (`kind` absent or `"todo"` sorts first).
- Projects' "Reminders" panel shows events among the to-do reminders around the existing NOW line.
- Today's single "Reminder" (`NextReminder`) can be an event. Its ✎ (start a journal draft about it)
  works for events too, using the event's title.
- Today's log shows past timed events as dashed markers, like fired reminders.

**Locked vault.** Events aren't vault data, so they show while the private tier is locked, to any
signed-in session (remote included). Event titles aren't treated as private. That is stated in
`docs/configuration.md`.

## Owner decisions (block phase 3 only)

Phases 1 and 2 go ahead on the assumed defaults in `intent.md` unless the owner overrides them.

**Q1: Calendar source.**
- **(a) ICS sources, opt-in (recommended).** A secret `https`/`webcal` URL or a local `.ics` path in
  `config.json`, fetched by the server. It works with Google, Outlook and iCloud "secret address"
  links and with exported files. Costs: outbound network, a secret in config, and our own ICS parser.
- **(b) Local export file only.** No network and no secret. But the user has to keep re-exporting,
  so it goes stale.
- **(c) Claude's calendar connector at sync time.** No parser and no secret in llacer. But it only
  works while an engine is running and a conversation syncs. The server-rendered Today can't fetch
  it, so events would be stale or missing, and they would have to be stored in the vault.
- **(d) Drop calendar events from this issue.**

**Q2: Where the full list with the NOW line lives.**
- **(a) Projects' "Reminders" panel (recommended).** It already draws the NOW line. Today keeps its
  single "Reminder", which can now be an event. Nothing that was cut back gets undone.
- **(b) Today gets the full list back** (Overdue / today with NOW / Coming up). This undoes the trim
  and repeats what the to-do list shows.
- **(c) Both.**

**Q9: One issue or three.**
- **(a) Three issues (recommended):** capture on edit, `/remind`, calendar. Each is reviewed and
  shipped on its own, and calendar can wait for Q1 and Q2.
- **(b) One issue, three PRs** in the phase order of `plan.md`.

## Edge cases

- **Half-typed lines while autosaving**: never captured, because capture runs only at an explicit
  finish. Closing the editor on a half-typed `- [ ] Sen` does capture it. That is the user's choice.
- **Old entries with `- [ ]` lines that were never captured** (written before this change, or by
  hand in Obsidian): capture scans the whole body, not a diff. So the **first** Done or
  `append_to_entry` on such an entry, even for a typo fix, turns all its unchecked lines into
  to-dos, unless a linked to-do with that title already exists. This also brings back a to-do that
  was captured by a draft append and then **deleted** before `captured` existed. That is accepted:
  it happens once per entry, it matches "an unchecked line is a task", and the notice says what was
  added. The other option is a diff against the text from before the edit, which misses lines when
  the user never presses Done. Covered by a test.
- **Same item twice in one body**: `openTasks` dedupes it (`uniq`), so one to-do is made.
- **Item text changed slightly** (`- [ ] Send deck` → `- [ ] Send the deck`): a new key, so a new
  to-do. The old one stays (no sync).
- **To-do done, dismissed or deleted, line still unchecked**: not created again (`captured` and the
  any-status link check).
- **Line ticked** (`- [x]`): not captured. The existing to-do is left alone.
- **Editor closed with no changes**: capture still runs and finds nothing new. That is cheap and
  idempotent.
- **Conflict on flush** (`auto.flush()` returns false): capture is not called. The conflict notice
  shows as it does today.
- **Entry made private later**: `captured` stays on it but is never read again. Its to-dos are
  unchanged.
- **Draft containing `<private>…</private>` with a `- [ ]` inside**: today this leaks into a plain
  to-do. After this change the capture reads the sealed entry, so it doesn't.
- **`/remind` inside fenced code, or as inline text mid-line**: ignored.
- **`/remind 3pm` with no text**: warning, line untouched.
- **`/remind` in a private entry**: no to-do, the line is untouched, and there is one warning
  (unlocked only).
- **`/remind` in a draft**: handled at append, so the appended entry holds the `⏰` note.
- **DST**: due times carry the offset for that moment (`normalizeDate`). A relative `in 2h` across a
  DST change is wall time plus 2 h of real time.
- **Remote vault server without the capture endpoint**: a 404 is ignored, and nothing is captured
  (same as today).
- **Calendar unreachable or invalid ICS**: last good events (or none). Today and Projects still load.
  An unknown RRULE part shows the first occurrence.
- **Event spanning midnight or several days**: it shows on each day it covers, timed on its first day
  and all day after that.

## Tests

All run with `npm test` (`node --test "test/**/*.test.ts"`).

Phase 1 (`test/work.test.ts`, `test/work-api.test.ts`):
- Editing an entry to add `- [ ] Call Ana`, then capturing, creates one task linked to the entry and
  its project. Capturing again creates nothing.
- Autosave alone (`PATCH /api/work/entries/<id>` with a new `- [ ]` line) creates no to-do.
- A to-do resolved as done, one dismissed, and one deleted (trash): none comes back after another
  edit and capture.
- A to-do captured by `Drafts.append` before this change (no `captured` on the entry, linked to-do
  exists) is not doubled by a later capture.
- A private entry with `- [ ]` lines: capture creates nothing and returns the warning.
- A public entry whose `<private>` part holds `- [ ] secret thing`: no to-do. No to-do file on disk
  contains "secret thing".
- `- [ ]` inside a fenced code block: ignored.
- An entry written before this change with two unchecked lines, one of which already has a linked
  to-do: the first capture adds only the other one and records both in `captured`.
- `editEntry(..., { keep: "always" })` keeps a version within a burst. `mark_edited: false` leaves
  `edited` unset.
- `Drafts.append` still returns `todos_created` for the draft's items (regression), and no longer
  captures text from a `<private>` part of the draft.
- MCP `edit_entry` and `append_to_entry` return `todos_created` and create the to-dos (through the
  tool handlers in `src/mcp/tools.ts`).
- `test/work-vaults.test.ts`: `POST /api/work/entries/<id>/capture` reaches the entry's own vault.

Phase 2 (`test/remind.test.ts`, plus capture cases in `test/work.test.ts`):
- `parseRemind` with a fixed `now`, for each format in the table: clock time before and after now,
  `tomorrow 9am`, a weekday that is today (gives next week), ISO date with and without time,
  `in 20 min`, `in 3 days`. Also: no text → error, `tomorow 3pm` → error, not a `/remind` line →
  `null`, list marker and indentation kept.
- Capture rewrites `- /remind tomorrow 9am call Maya` to `- ⏰ <date> 09:00 — call Maya`, creates
  one task with that `due` linked to the entry, and a second capture does nothing.
- An unreadable `/remind` leaves the line and returns the warning.
- `/remind` in a draft becomes a note and a to-do when the draft is appended.
- `today()` lists the new reminder (with its time) on that day.

Phase 3 (`test/ics.test.ts`, `test/work-api.test.ts`, `test/work-vaults.test.ts`):
- The parser handles folding, escapes, DATE / UTC / TZID / floating starts, DAILY/WEEKLY+BYDAY/
  MONTHLY/YEARLY with INTERVAL/COUNT/UNTIL, EXDATE, a RECURRENCE-ID override, CANCELLED, and an
  unsupported part (first occurrence only).
- `today()` with a calendar fixture (a local `.ics` file in config) returns kind `event` rows on the
  right days, sorted with to-dos.
- With no `calendar_ics` set, no fetch happens and no event rows appear.
- Merged vaults: events appear once, not once per vault.
- Errors and logs never contain the full URL (path and query redacted).
- `http://` sources are refused.

Web: `npm run build` in `web/` type-checks the `Reminder` change. Check by hand in the browser:
editor Done shows the capture notice, the Projects Reminders panel shows an event around the NOW
line, and Today's single Reminder can be an event.

## Risks

- **Private text in plain to-dos** (high impact). Mitigated by skipping private entries, reading
  only the sealed body, skipping placeholder lines, and fixing the existing draft-path leak. Tests
  assert that no to-do file contains text from a private part.
- **Duplicates and resurrection.** `todos.add` only dedupes open items. Mitigated by the per-entry
  `captured` list plus the any-status link check. The remaining case is a reworded line, which gives
  a new to-do. That is accepted and documented.
- **Capture on Done only.** A user who never presses Done (closes the tab) gets no capture for that
  edit. The next Done on that entry picks the lines up, because capture scans the whole body, not a
  diff.
- **`/remind` rewrites the user's text.** It is kept in history, and the line form is narrow (start
  of line, outside code) to avoid surprises. The editor must take the server's text back, or the
  next autosave would put the `/remind` line back: Done closes the editor and `onChanged` gets the
  new entry.
- **`Reminder.todo` becomes optional**: a breaking change for every consumer in `web/`. Android and
  desktop wrap the web app and don't read the type. The build catches any use that was missed.
- **Calendar (phase 3).** Outbound network from the server, a secret URL in config (never logged or
  returned by any API), a parsing surface (size cap, timeout, own parser), and recurrence/timezone
  bugs (a narrow, tested subset). Titles show while locked. This is opt-in and documented.
- **Merge conflicts** with #30 and #31 (same `Drafts` area in `src/core/work.ts`, MCP drafts tools).
