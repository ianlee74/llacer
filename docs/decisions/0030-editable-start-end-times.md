# 0030: Editable start and end times

Issue #30. **Built:** in edit mode an entry (Today, hub History, side panel) shows a Start/End row (`datetime-local`, or `date` for a date-only entry) that saves on blur or Enter; changing Start moves End by the same amount. A draft's "Started HH:MM" is a link-button that opens a start input (Enter/blur saves, Escape cancels, hidden while reviewing), and Append uses the edited start. `LocalVault.updateEntryMeta` (`src/core/vault.ts`) refuses an end before the start ("The end (08:50, 19 Dec) is before the start (09:12, 19 Dec).") before touching anything, takes `expected_rev`, and `end: ""` clears the end. Time helpers `endBeforeStart`, `aheadOfNow`, `whenText` live in `src/core/time.ts`. The work API passes times through and returns 400/409.

**Decisions and why**
- **end ≥ start is checked in the vault**, so MCP agents get the same rule and message (tool description updated). It compares instants to the minute when both values have a time, otherwise wall-clock keys, so offsets and stray seconds don't cause false refusals.
- **No future start is a work-API rule only** (more than 5 minutes ahead → 400 "The start can't be in the future."); agents legitimately write future-dated entries through MCP.
- **A real time change always keeps a history version** (`always: true`, encrypted for private entries) and sets `edited`, so it's never folded into a text-editing burst. Resending the same value keeps nothing.
- **A new start moves the file** to its new `journal|private/YYYY/MM/` path (write new, unlink old, `removePath`), so a locked private entry also lists on its new day. Other holders of entry paths (`remote.ts`) re-derive them from the index.
- **Body then times in one PATCH:** the body edit checks `expected_rev`; the times follow without it.
- **Moving day on Today:** the card stays while editing ("Moves to {day} when you're done."); on Done it leaves the log and side panel with a "Moved to {day}. Go there" notice. A draft appended to another day gets "Appended to {day}. Go there" instead of being inserted.
- **Blur-save waits before Done/Append/Review/Discard** (found in review): otherwise Today kept the card on the old day and the review didn't restart.
- **`moveDraft` keeps `started`** when a draft moves to its project's vault (it used to reset to now).
- Append with no end uses now, or the start if it's slightly ahead, so the end is never before the start.

**Turned down:** a planned end on drafts before Append (end is set at Append, then editable); a Save button (blur/Enter is enough); time-only inputs (can't move day); times rows for month- or year-only entries (date inputs can't show them); the design's literal "Fri 18 Dec." (day labels use the browser locale).

**Not verified:** the spec's manual browser checklist was not run; typecheck, web build and `npm test` (341 pass, 2 skipped on Windows) passed.
