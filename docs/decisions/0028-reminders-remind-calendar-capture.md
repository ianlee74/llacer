# 0028: Reminders: /remind capture, calendar events, to-do capture on edit (#28)

**Built.** All three phases in one PR (the owner's call: ICS source, Projects panel, one PR).
- **Capture on edit:** `captureEntry(vault, id)` in `src/core/work.ts` turns new `- [ ]` lines into to-dos linked to the entry. It runs on draft append, on the editor's Done (new `POST /api/work/entries/<id>/capture`), and after MCP `edit_entry` / `append_to_entry`, which now return `todos_created`, `reminders_created` and `warnings`. New `EntryMeta.captured`, written by `Vault.setCaptured` as metadata only (no history version, `edited` unchanged).
- **`/remind <when> <text>`:** `src/core/remind.ts` reads `15:00`, `3pm`, today/tomorrow, weekdays, ISO dates and `in N min/h/d/w`, creates a due task and rewrites the line to `⏰ 2026-12-20 09:00 — call Maya` (the typed line stays in history). `Vault.editEntry` gained `{keep, mark_edited}`.
- **Calendar:** opt-in `calendar_ics` / `calendar_refresh_minutes` (and `LLACER_CALENDAR_*`). Our own parser `src/core/ics.ts` (TZID/DST, DAILY/WEEKLY/MONTHLY/YEARLY, EXDATE, overrides, cancellations). `src/server/calendar.ts` fetches lazily at most once per interval, 10 s timeout, 5 MB cap, keeps last-good events in memory only, logs only the host. `llacer serve` builds it and passes it in; events are added once after merging vaults. Web: event rows in Projects' Reminders panel, Today's next Reminder can be an event, dashed 📅 log markers, Done notices with counts.

**Decisions and why.**
- Capture runs only at an explicit finish, never on autosave, so half-typed lines don't become tasks.
- It scans the whole sealed body, not a diff: lines are caught even if Done was never pressed, and older entries get their unchecked lines once. Dedupe is against `captured` plus linked to-dos in any status, so done, dismissed or deleted tasks don't come back.
- Private entries, `<private>` parts and fenced code are never captured; this also fixed draft append leaking `<private>` `- [ ]` lines as plain to-dos.
- No two-way sync: editing or ticking a line, or the `⏰` note, never changes the task. Times use the server's local clock.
- ICS over https/webcal or a local file; `http://` and relative paths refused; the URL is a secret and never logged. Event titles show while locked (documented).
- The calendar belongs to the server, not a vault, so a remote vault never adds its server's events; a server started outside `llacer serve` has none.
- Small departures: `/remind 3pm` with no text has its own message; `parseRemind` keeps the line's indent and list marker; draft append returns `capture_warnings`.

**Turned down.**
- Calendar from a local export only (goes stale), from Claude's calendar connector (only while a conversation syncs; Today can't fetch it), or dropped. CalDAV, OAuth and writing to calendars are out of scope.
- Giving Today the full NOW list back (undoes its trim); Projects' panel already had the NOW line.
- Three issues / PRs: the owner chose one. An ICS library: CONTRIBUTING's dependency rule. Notifications: a follow-up.
