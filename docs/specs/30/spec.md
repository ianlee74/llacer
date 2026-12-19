---
issue: 30
type: Feature
risk: medium
files_touched:
  - src/core/time.ts
  - src/core/vault.ts
  - src/core/work.ts
  - src/server/work.ts
  - web/src/api.ts
  - web/src/work/Entries.tsx
  - web/src/Today.tsx
  - web/src/app.css
  - test/work.test.ts
  - test/work-api.test.ts
  - docs/ui-build-plan.md
---

# Spec: #30 Drafts: editable start and end times

## Goal

Let the user correct when something happened. A draft's start (`started`), and an entry's start
(`occurred`) and end (`end`), become editable in edit mode. The vault refuses an end before the
start for every caller (work API, MCP, Append). An entry's time edit keeps the earlier version in
its history and marks the entry `edited`. The Today log re-sorts the entry, or moves it to another
day.

The open questions in the intent comment weren't answered. This spec uses the defaults recorded in
`intent.md`: draft start only, `edited` + an always-kept version, moving to another day allowed, no
start more than 5 minutes in the future from the UI, and date + time inputs.

## Scope

- **`src/core/time.ts`**: three helpers:
  - `endBeforeStart(start, end)`;
  - `aheadOfNow(value, marginMs)`, the future check;
  - `whenText(value)`, which formats a time for error messages.
- **`src/core/vault.ts` `updateEntryMeta`**:
  - checks end ≥ start whenever `occurred` or `end` is in the patch;
  - lets `end: ""` clear the end;
  - keeps a history version and sets `edited` when the time actually changes;
  - takes an optional `expected_rev`.
- **`src/core/work.ts`**:
  - `DraftPatch` gains `started`, which `Drafts.save` validates and normalizes;
  - `Drafts.append` refuses an `end` before the draft's start.
- **`src/server/work.ts`**:
  - the `editEntry` handler passes `occurred`/`end`/`expected_rev` through to `updateEntryMeta`;
  - the work API (entry PATCH and draft PUT) refuses a start more than 5 minutes in the future;
  - validation errors come back as 400 with the message.
- **`web/src/api.ts`**: `editEntry` and `saveDraft` patch types gain the time fields.
- **`web/src/work/Entries.tsx`**:
  - `EntryCard` in edit mode shows a times row with Start and End inputs;
  - `DraftCard`'s "Started HH:MM" becomes an editable control.
- **`web/src/Today.tsx`**: `setEntry` drops an entry whose start moved to another day and says so.
- **`web/src/app.css`**: styles for the times row.
- **Docs**: `docs/ui-build-plan.md` (the drafts and Today notes).

## Non-goals

- A planned end on a draft before Append. Drafts still get their end at Append, and it's editable on
  the entry after that.
- History for drafts. Drafts don't keep versions today, and this issue doesn't add them.
- Renaming an entry's file when its start moves to another day. The path keeps its original date
  stamp, as it already does when MCP `update_entry_meta` changes `occurred`. Day logs and the index
  use `meta.occurred`, not the path.
- Validating `end` ≥ `occurred` in `createEntry` for agent-written entries. Only `Drafts.append`
  checks its explicit `end` there. Tightening `createEntry` could break agent writes and is left for
  a later issue.
- Changing `occurred_precision` from the UI.
- Time-zone pickers. Times are wall-clock in the server's zone, as `localIso()` writes them today.

## Behaviour

### Vault: `updateEntryMeta(id, patch)`

1. With `patch.expected_rev` set and different from `entryRev(entry)`, it throws `ConflictError`
   (same message as `editEntry`). Without it, behaviour is unchanged (MCP doesn't send it).
2. `occurred` → `normalizeDate`, as now. `end`:
   - `undefined`: unchanged;
   - `""`: `delete m.end`;
   - anything else: `normalizeDate`.
3. With the new values, if `end` is set and comes before `occurred`, it throws
   `Error("The end (HH:MM, D Mon) is before the start (HH:MM, D Mon).")`. Nothing is written.
   - The comparison is by instant when both values have a time (`Date.parse` of the offset form).
   - Otherwise it compares their wall-clock keys (`startKey(occurred)` against the latest moment
     `end` can mean). So a date-only end on the same day as a timed start is fine.
4. If the normalized `occurred` or `end` differs from what was stored:
   - before changing anything, it calls
     `history.keep("entries/<id>", stringifyDoc(oldMeta, entry.body), { encrypt: !!m.private, always: true })`;
   - it sets `m.edited = localIso()`.
   An identical value (for example the same time sent again) keeps no version and doesn't set
   `edited`.
5. It writes through `saveEntry`, as now, so the index and the entry list see the new `occurred`
   at once.

Every caller gets checks 2–4: the work API, MCP `update_entry_meta`, and anything else.

### Drafts

- `Drafts.save(id, { started })`:
  - normalizes it with `normalizeDate`;
  - refuses a date-only value ("Give the start a time.");
  - stores it. `saved` updates as usual. `expected_rev` is still checked (it covers `started`,
    because `revOf` covers the meta).
- `Drafts.append(id, { end })`:
  - if `end` is given and comes before `started`, it throws the same end-before-start error;
  - with no `end`, the end is now. If the edited start is later than now (within the 5-minute
    margin), the end is the start, so end ≥ start always holds.
- `Drafts.list()` already sorts by `started`, so an edited draft takes its new place.

### Work API (`src/server/work.ts`)

- `PATCH /api/work/entries/:id` accepts `occurred`, `end` (`""` clears it) and `expected_rev`
  alongside today's fields:
  - when `occurred`/`end` is present, the handler calls
    `vault.updateEntryMeta(id, { occurred, end, expected_rev })`;
  - a body edit in the same request keeps its existing path (`editEntry` with `expected_rev`) and
    runs first. The time update then goes without `expected_rev`, because the body edit just
    changed the rev and the request already passed the check once;
  - a start more than 5 minutes after now is refused with 400 "The start can't be in the future.".
- `PUT /api/work/drafts/:id` passes `started` through (the body already goes straight to
  `drafts.save`) and refuses a future `started` the same way.
- Errors:
  - `ConflictError` → 409 `{ error, conflict: true, rev }` (existing mapping);
  - end-before-start, future-start and bad-date errors → 400 `{ error }`. `handleWork` already maps
    any plain `Error` to 400, so the messages must not contain "unlock" or "not found", which map to
    423 and 404.
- The response is the updated `WorkEntry`/`WorkDraft`, with its new `rev`, `occurred`, `end` and
  `edited`.

### Web: entry (`EntryCard`)

- **Read mode**: no change. The `<time>` shows start (and end). There are no inputs.
- **Edit mode**: a times row appears under the header, above the editor (see `design.md`).
  - **Start** is a `datetime-local` input with the stored wall clock (`occurred.slice(0, 16)`), or a
    `date` input when `occurred` is date-only. **End** works the same way and is empty when there's
    no end.
  - A change commits on blur or Enter, not on each keystroke. It calls
    `api.work.editEntry(id, { occurred | end, expected_rev: rev.current })`, then updates
    `rev.current` and calls `onChanged(next)`.
  - It waits for `auto.flush()` first, so a pending body autosave doesn't race it and turn into a
    409.
  - The values go as offsetless wall-clock (`YYYY-MM-DDTHH:mm`). The server adds its own offset,
    matching how `localIso()` stamps new drafts and entries.
  - On a 400, the input goes back to the stored value, the message shows in the card's existing
    `notice` slot, and the input gets `aria-invalid` until the next change.
  - On a 409, the existing conflict banner shows ("This entry changed somewhere else…").
  - The client also sets `min` on End (the start value), as a hint only. The server still decides.
- The footer note becomes "Saves as you type. The earlier text and times are kept."

### Web: draft (`DraftCard`)

- A draft is always being edited, so its edit mode is the card itself. "Started 09:12" in the
  footer becomes a link-button. Clicking it swaps in a `datetime-local` input ("Start") with
  Save on Enter or blur and Cancel on Escape. A commit:
  - waits for `auto.flush()` (so the body save and the time save don't collide);
  - calls `api.work.saveDraft(id, { started, expected_rev: rev.current })`;
  - updates `rev.current` and calls `onChanged`.
  Errors show in the card's `error` paragraph.
- The `<time>` at the left of the card shows the new start.
- While the draft is being reviewed with llacer (`draft.conversation`), the start isn't editable.
  The review's first message has already given llacer `d.started`.
- `Review.tsx` needs no code change. It reads `d.started` when the review starts, so an edited start
  is the one llacer is told to use.

### Web: Today log

- The log already re-sorts by `e.occurred.slice(11, 16)` on every render, so a new time moves the
  card.
- `setEntry` in `Today.tsx`: if `e.occurred.slice(0, 10) !== date`, the entry leaves the day's list
  and a notice says "Moved to Fri 18 Dec." with a "Go there" link-button that opens that day.
  Otherwise the entry is replaced in place, as now.
- The project hub (`Hub.tsx`) already reloads on `onChanged()`, so it needs no change.

## Edge cases

- **End equal to start**: allowed.
- **End cleared** (`""`): allowed. The entry becomes a point in time.
- **Only `occurred` changes, and the new start is after the stored end**: refused. The user moves
  the end first, or sends both in one request (the API accepts both and checks the pair).
- **The UI sends one field per request**: moving an entry forward past its end takes two steps:
  end first, then start. The error message says which field is wrong, so the user can see what to
  do.
- **Across DST or offsets**: the comparison uses instants, so `09:30-05:00` against `09:00-06:00`
  is ordered correctly.
- **Date-only entries** (`occurred_precision` day/month/year): date inputs. Comparing a date-only
  start with a timed end uses the start of the day.
- **Private entry, locked**: the entry API already answers 423 while locked. The times row isn't
  reachable, because the card can't open for editing.
- **Private entry, unlocked**: the history version is encrypted (`encrypt: true`).
- **Inline private parts on a public entry**: the version stores `entry.body` as stored (sealed), as
  body edits already do.
- **Time edit during llacer's background review** (`tagging.going`): opening edit mode already
  stops the review. Done after a time change starts it over (`changed.current = true`).
- **Draft start later than now but within the margin, then Append right away**: end = start (see
  Drafts).
- **Future start through MCP**: allowed (itineraries, plans). Only the UI paths restrict it.
- **Invalid input** (a blank start, or junk typed into a browser that falls back to text):
  `normalizeDate` throws, and the API gives 400 with its message. A blank Start in the UI just
  doesn't send (start can't be cleared).
- **Same value sent again**: no version is kept, `edited` isn't set, and the rev doesn't change.
- **Entry in another vault on the Projects view**: the PATCH route already finds the entry's vault.
  `occurred`/`end` go through the same lookup, so no new routing is needed. Check this in
  `test/work-vaults.test.ts` if that path differs.

## Tests that prove it

`test/work.test.ts` (vault and drafts):

1. `updateEntryMeta` with an `end` before `occurred` rejects with /before the start/, and the
   entry is unchanged on disk.
2. `updateEntryMeta` with `occurred` past the stored `end` rejects. With both moved together, it
   succeeds.
3. A time change keeps exactly one history version, even twice within the burst window
   (`always`), and sets `edited`. Sending the same value again keeps none.
4. On a private entry (unlocked), a time change keeps an `.md.age` version.
5. `end: ""` clears `end`.
6. `updateEntryMeta` with a stale `expected_rev` throws `ConflictError`. Without it, it succeeds.
7. Moving `occurred` to another day: `allEntries()` reports the new `occurred`, and the entry file
   path is unchanged.
8. Comparison across offsets: `occurred 2026-10-07T09:30:00-05:00`, `end 2026-10-07T09:00:00-06:00`
   is accepted (it's 10:00 in -05:00).
9. `Drafts.save({ started })` changes `started`, a date-only value is refused, and `Drafts.append`
   gives the entry that `occurred`.
10. `Drafts.append(id, { end })` with `end` before `started` rejects, and the draft is still there.

`test/work-api.test.ts` (HTTP):

11. `PATCH /entries/:id { occurred, end }` returns the updated entry with a new `rev` and `edited`.
    `GET /today?date=` for the new day lists it, and the old day doesn't.
12. `PATCH` with end < start → 400 with the message, not 500.
13. `PATCH` with a start 1 hour ahead → 400 "The start can't be in the future."
14. `PATCH` with a stale `expected_rev` → 409 `{ conflict: true }`.
15. `PUT /drafts/:id { started }` → the draft shows the new start. A future start → 400.
16. `GET /entries/:id/history` lists the version from before the time edit.

Web (no automated web tests yet, #32). Manual checklist, also in `plan.md`:
- edit an entry's start and end and watch it re-sort;
- set the end before the start and see the message;
- move an entry to yesterday and see the notice and link;
- edit a draft's start and Append it;
- check that read mode has no inputs.

## Risks

- **Every caller now gets the end ≥ start check**: an existing MCP flow that sets `end` before
  `occurred` will start failing. That's intended, but agents may need a clear error (the message
  names both times).
- **History noise**: every time edit keeps a version (`always`). A user nudging the time several
  times creates several versions. Accepted, because each is a real change and history is cheap.
- **Wall-clock and time zone**: the inputs show and send the server's wall clock. A browser in a
  different zone than the server (remote TWA) sees server-zone times. That matches what the log
  already displays (`hm()` slices the stored string).
- **Race with body autosave**: guarded by `auto.flush()` before a time save. If that guard is
  missed, the user sees spurious 409s.
- **Moving day leaves a stale path date**: cosmetic, and consistent with the existing MCP
  behaviour. File-browsing users may be surprised.
- **Medium risk overall**: a change to a core vault write path (`updateEntryMeta`) that MCP, the
  work API and health/meal flows all use. The new checks only apply when `occurred`/`end`/
  `expected_rev` is in the patch, so other patches behave exactly as before.
