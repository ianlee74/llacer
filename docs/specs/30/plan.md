# Plan: #30 Drafts: editable start and end times

1. **Time helpers** (`src/core/time.ts`).
   - Add `endBeforeStart(start, end): boolean`. It compares instants when both have a time, and
     otherwise the start's earliest key against the end's latest moment.
   - Add `aheadOfNow(value, marginMs = 5 * 60_000): boolean`.
   - Add `whenText(value)` for messages ("09:12, 7 Oct", or "7 Oct" for a date only).
   - Check: `npm run typecheck`. Then a few direct assertions in `test/work.test.ts` (test 8 in the
     spec covers the offset case).

2. **Vault validation and history** (`src/core/vault.ts` `updateEntryMeta`).
   - Accept `expected_rev` and check it against `entryRev`.
   - Handle `end: ""` (clears the end).
   - Compute the new `occurred`/`end`, and throw if the end comes before the start, before anything
     is mutated.
   - If either time changed, `history.keep(..., { encrypt: !!m.private, always: true })` with the
     pre-edit meta, and set `m.edited`.
   - Compare at minute resolution.
   - When `occurred` changes, move the file to `entryRel(...)`: write the new file, unlink the old
     one, then `store.removePath(old)` for public entries.
   - Grep for code that stores entry paths instead of ids, and confirm it re-derives them from the
     index.
   - Widen the patch type to take `expected_rev` and allow `end: ""`.
   - Check: spec tests 1–8 in `test/work.test.ts`. Also check that the existing `updateEntryMeta`
     tests still pass (`npm test`).

3. **Drafts** (`src/core/work.ts`).
   - Add `started` to `DraftPatch`.
   - In `Drafts.save`, normalize it, refuse a date-only value and store it.
   - In `Drafts.append`, refuse an explicit `end` before `started`, and use
     `max(now, started)` as the default end.
   - Check: spec tests 9–10. The existing test at `test/work.test.ts:85` (Append uses `started`)
     still passes.

4. **Work API** (`src/server/work.ts`).
   - In `editEntry`, pass `occurred`/`end`/`expected_rev` to `updateEntryMeta`. With a body edit in
     the same request, the body goes first with `expected_rev`, then the times go without it.
   - Refuse a start that `aheadOfNow` flags, with "The start can't be in the future.".
   - In the drafts PUT route, apply the same future check to `started`.
   - Check: spec tests 11–16 in `test/work-api.test.ts`, then `npm test` (including
     `test/work-vaults.test.ts`).

5. **Client types** (`web/src/api.ts`).
   - Add `occurred?: string; end?: string` to the `editEntry` patch type, and `started` to the
     `saveDraft` patch type.
   - Check: `npm run typecheck` (web).

6. **Entry times row** (`web/src/work/Entries.tsx` `EntryCard`, `web/src/app.css`).
   - In edit mode, render the times row (`design.md`). Commit on blur or Enter after
     `auto.flush()`, with `expected_rev: rev.current`.
   - A Start change sends `{ occurred, end }`, with End shifted by the same amount when there is
     one. An End change sends `{ end }`.
   - Add an optional `onClosed(entry)` prop, called at the end of `close()`. When the start's date
     differs from the date the card was opened on, the row says "Moves to {date} when you're done."
   - On 400, put the stored value back, show the message in `notice` and set `aria-invalid`. On 409,
     show the conflict banner.
   - Set `changed.current = true` on success, and update the footer note.
   - Check: web build. Manual check: edit the start and end on Today, watch the card re-sort and
     "edited HH:MM" appear, and see the entry's history list the old version.

7. **Draft start control** (`web/src/work/Entries.tsx` `DraftCard`).
   - "Started HH:MM" becomes a link-button that opens a `datetime-local` input. Enter or blur saves
     through `saveDraft({ started, expected_rev })` after `auto.flush()`. Escape cancels.
   - The control is hidden while the draft is being reviewed.
   - Check: manual. Edit a draft's start to 20 minutes ago, Append, and confirm the entry's `<time>`
     shows that start and an end of now.

8. **Moving day on Today** (`web/src/Today.tsx`).
   - Pass `onClosed` to both `EntryCard`s (inline and side panel). If the entry's date differs from
     the shown `date`, drop it, clear `focusEntry` if it was focused, and set the notice
     "Moved to Fri 18 Dec." with a "Go there" link-button that opens that day.
   - In `appended()`, when the new entry's date differs, skip the insert and set the notice
     "Appended to Fri 18 Dec." with "Go there".
   - Check: manual.
     - Move an entry to yesterday: the card stays while editing. On Done, see the notice and the
       restarted review. Follow the link and find it there in time order, with the same duration.
     - Do the same from the side panel.
     - Append a draft whose start was set to yesterday.

9. **User docs** (`docs/ui-build-plan.md`).
   - In the drafts note (around line 492), add: "Its start can be changed (Started HH:MM ✎); Append
     uses the edited start."
   - In the Today/entry notes, add: "In edit mode an entry's Start and End can be changed (date and
     time). End must not be before start, and a start can't be in the future. Each time change keeps
     the earlier version in history."
   - Check: read it back. No other doc files change.

10. **Full check**: `npm run typecheck`, `npm test`, web build. Then the manual checklist from
    `spec.md` (Tests → Web) in the browser.
