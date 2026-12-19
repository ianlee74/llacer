# Intent: #30 Drafts: editable start and end times

Agreed from the intent comment on the issue. Nobody had answered its open questions when this was
written, so the defaults below (from the assessment) settle them. The owner can override any of
them on the spec PR.

## Summary

In edit mode, let the user change the start time of a draft, and the start and end times of a
journal entry (including one appended from a draft). The server checks that end ≥ start, and the
version from before the edit is kept in the entry's history.

## Type and rationale

Feature. Drafts already record `started`, and Append already stores `occurred`/`end` correctly.
Nothing is broken. What's missing is the ability to edit these times, which the Interface Design
doc and `docs/ui-build-plan.md` call for (found in a gap analysis).

## Problem

Real events don't always line up with when the user writes: a meeting starts late, or the log is
written afterward. Today:

- `Drafts.create` sets `started` to now, and `DraftPatch` can't change it. `Drafts.append` uses
  `started` as the entry start and `opts.end ?? now` as the end.
- `LocalVault.updateEntryMeta` can already set `occurred`/`end`, but it doesn't check end ≥ start
  and keeps no history. The work API's `editEntry` handler only passes body/title/project/type.
  History is kept only for body edits (`editEntry` → `this.history.keep`).
- The UI only displays times: the `<time>` in the entry header, and "Started HH:MM" and a time
  stamp on drafts.

## Acceptance

- In edit mode, a draft's start can be changed, and Append uses the edited start.
- In edit mode, an entry's start and end can be changed. Outside edit mode they are read-only.
- If end < start, the server refuses with a clear message and the UI shows it.
- A time edit adds a version to the entry's history (encrypted for private entries), and the entry
  is re-sorted in the Today and hub logs.
- Conflict protection (`expected_rev`) still applies.

## Open questions and how they're settled (defaults, unanswered by the owner)

1. **A planned end on a draft before Append?** No. A draft gets an editable start only. The end is
   still set at Append (now), and can then be edited on the entry.
2. **Does a time-only edit set `edited`, and is it its own history version?** Yes to both. It sets
   `edited` and always keeps a version (`always: true`, encrypted when private), so a time change
   is never folded into a text-editing burst.
3. **Move to another day?** Yes. When the editor closes, the entry leaves the day's log and shows
   up in the other day's, sorted by its new start. Its file moves to the matching date path. A Start
   change moves End by the same amount.
4. **Start in the future?** Refused from the UI (work API and draft save) when it's more than
   5 minutes ahead of now. The vault layer itself doesn't restrict this, because agents legitimately
   write future-dated entries through MCP.
5. **Input control?** Date + time (`<input type="datetime-local">`), because of (3). An entry whose
   start is only a date (no time) gets date inputs instead.
