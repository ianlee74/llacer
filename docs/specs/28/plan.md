# Plan for #28

Build the phases in order. Each phase is a PR of its own, or an issue of its own if the owner splits
the issue. Phase 3 starts only after the owner has chosen the calendar source and where the list
goes (see `intent.md`). Run `npm test` after every step.

## Phase 1: capture on edit

1. **Entry field.** Add `captured?: string[]` to `EntryMeta` (`src/core/types.ts`). Add
   `Vault.setCaptured(id, keys)` (`src/core/vault.ts`): it merges keys into `meta.captured` on a
   public entry and saves without a history version or a change to `edited`.
   *Check:* a unit test in `test/work.test.ts` sets keys twice and reads back the union. The entry's
   `edited` and its history are unchanged.
2. **Capture routine.** Add `captureEntry(vault, id)` to `src/core/work.ts`. It: skips private
   entries (with the warning); reads the stored, sealed body; skips fenced code and lines with a
   private placeholder; runs `openTasks`; dedupes against `captured` and against to-dos linked to the
   entry in any status (`normName`); creates tasks; then calls `setCaptured`. Export it.
   *Check:* the phase 1 cases in `test/work.test.ts` (created once, done/dismissed/deleted not
   created again, private entry, private part, code fence, pre-existing linked to-do).
3. **Draft append.** In `Drafts.append`, replace the inline `openTasks` loop with
   `captureEntry(vault, res.id)`, keeping the `todos_created` result.
   *Check:* the existing draft-append tests still pass. A new test: a draft with a `- [ ]` inside
   `<private>` makes no to-do.
4. **HTTP endpoint.** Add `POST /api/work/entries/<id>/capture` to `src/server/work.ts`, returning
   `CaptureResponse` (new in `src/shared/api.ts`). Route it in `src/server/work-vaults.ts` like
   `PATCH /api/work/entries/<id>`. Leave `PATCH` without capture.
   *Check:* `test/work-api.test.ts`: PATCH alone creates nothing, then the capture call creates the
   task. `test/work-vaults.test.ts`: it reaches the right vault.
5. **MCP.** In `src/mcp/tools.ts`, call `captureEntry` after `edit_entry` and `append_to_entry`.
   Merge `todos_created`, `reminders_created` and `warnings` into their results, and say so in both
   tool descriptions.
   *Check:* tool-handler tests in `test/work.test.ts` (or the existing MCP test file, if there is
   one) see the to-dos created.
6. **Web.** `web/src/api.ts`: add `work.captureEntry(id)`. `web/src/work/Entries.tsx` `close()`:
   after a successful `auto.flush()`, call capture (ignoring a 404) and pass the returned entry to
   `onChanged`. Add an optional `onCaptured(todos, reminders)` prop to `EntryCard`. Wire it in
   `web/src/Today.tsx` and `web/src/work/Work.tsx` like the drafts' `appended(...)`: set the notice
   from `design.md` and reload the day.
   *Check:* `npm run build` in `web/`. By hand: edit an entry, add `- [ ] Test capture`, wait for
   autosave (no to-do appears), press Done (the to-do appears and the notice shows).
7. **Docs and skills.** Update `skills/journal/SKILL.md` and `skills/todo/SKILL.md` (edits and
   addenda turn new `- [ ]` lines into tasks, never from private text). Add the capture paragraph
   from `design.md` §5 to `README.md` ("To Do list"), and update the Phase 5 notes in
   `docs/ui-build-plan.md`. (Phase 2 adds the `/remind` paragraph to `README.md` in step 10.)
   *Check:* read them through. Use "vault" wording.

## Phase 2: `/remind`

8. **Parser.** Create `src/core/remind.ts` with `parseRemind(line, now)` covering the formats table
   in `spec.md`, and `remindNote(due, text)` for the `⏰ … — …` note.
   *Check:* `test/remind.test.ts` with a fixed `now`, including the error and `null` cases.
9. **Capture.** Give `Vault.editEntry` (`src/core/vault.ts`) an optional third argument,
   `{ keep?: "always"; mark_edited?: boolean }`, passed through to `History.keep({ always })` and
   used to decide whether to set `meta.edited`. Then, in `captureEntry`, before the task scan: find `/remind` lines (same skips as
   phase 1); for each, call `todos.add` with `due`, then rewrite all the lines in one
   `vault.editEntry(id, { body }, { keep: "always", mark_edited: !fromDraft })`; collect `reminders_created` and the warnings. Set `body_changed`.
   *Check:* the phase 2 cases in `test/work.test.ts`: rewrite, single to-do, a second capture is a
   no-op, the unreadable warning, a draft append with `/remind`, `today()` shows the reminder.
10. **Web and MCP text.** Make the notice in `Entries.tsx` count reminders (labels in `design.md`).
    The draft append notice in `Entries.tsx` shows `/remind` warnings. Mention `/remind` in the
    `edit_entry` / `append_to_entry` descriptions, in `skills/journal/SKILL.md`, and in
    `README.md` (the `/remind` paragraph in `design.md` §5). Add a `docs/ui-build-plan.md` note.
    *Check:* `npm run build` in `web/`. By hand: `/remind in 2 min test` → note shown, a reminder in
    the Projects panel, and after 2 min it moves past the NOW line.

## Phase 3: calendar events (after the owner's decision)

11. **Config.** `src/core/app-config.ts`: `calendar_ics` (string or string[]) and
    `calendar_refresh_minutes`, with `LLACER_CALENDAR_ICS` / `LLACER_CALENDAR_REFRESH_MINUTES` taking
    precedence. Refuse `http://`. Update the table in `docs/configuration.md`, plus a "Calendar"
    section (sources, refresh, memory-only, titles visible while locked, the URL is a secret) and a
    line in "What goes to Anthropic" (nothing; the fetch goes only to the calendar host).
    *Check:* `test/app-config.test.ts` reads both forms. The env var wins.
12. **ICS parser.** `src/core/ics.ts`: unfold/unescape, VEVENT fields, DATE/UTC/TZID/floating
    starts, the RRULE subset, EXDATE, RECURRENCE-ID, CANCELLED, expanding a date window.
    *Check:* `test/ics.test.ts` fixtures.
13. **Fetcher.** `src/server/calendar.ts`: lazy refresh, timeout, 5 MB cap, last-good cache in
    memory, URL redaction in logs.
    *Check:* tests with a local file source and a stubbed `fetch` (failure keeps the last events; the
    log has no path or query).
14. **Model and server.** `Reminder` in `src/shared/api.ts`: `kind`, `id`, optional `todo`, `end`,
    `location`. `today()` in `src/server/work.ts` sets `kind`/`id` on to-do rows. Add events once in
    `src/server/work-vaults.ts` (and in the single-vault path), then sort with `byWhen`.
    *Check:* `test/work-api.test.ts` and `test/work-vaults.test.ts` (events once, sorted, none when
    not configured).
15. **Web.** `web/src/work/Todos.tsx` (`Reminders`, `NextReminder`: key on `r.id`, event rows as in
    `design.md`), `web/src/Today.tsx` (log markers keyed on `r.id`, past events dashed, ✎ on an
    event), `web/src/app.css` (`.rem.event`).
    *Check:* `npm run build` in `web/`. By hand with a local `.ics` file: events around the NOW line
    in Projects, and Today's Reminder shows the next event.
16. **Build plan note.** Update `docs/ui-build-plan.md` Phase 5 ("Calendar events and `/remind`
    aren't wired up" → what now exists).
    *Check:* read it through.
