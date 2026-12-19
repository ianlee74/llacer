# Intent: lock an entry's project selector outside edit mode (#23)

Agreed intent, from the intent comment on the issue. Nobody answered its open questions, so the
spec takes the defaults recorded under **Decisions taken** below. The owner can still overrule
any of them in review.

## Summary
In the Work log, you can change a logged entry's project only while you're editing the entry,
inline or in the side panel. Outside that, the project shows as a plain read-only label instead
of a `<select>`.

## Type and rationale
Feature. The app works today. This change tightens editing to match the Interface Design doc and
`docs/ui-build-plan.md`. The gap turned up in an analysis of `main` against those docs.

## Problem or goal
`EntryCard` (`web/src/work/Entries.tsx:157`) always renders `ProjectPill` as a live `<select>`
that calls `meta({ project })` on change. It never passes the `disabled` prop the component
already supports, so a stray click while reading the log can move an entry to another project.
The card has two states: `editing`, opened by ✎, a double-click or `startEditing` in the side
panel, and the editor's `mode` (`"edit" | "split" | "view"`, from `Editor.tsx`).

The goal has three parts:
- When the card isn't being edited, it shows a static project label.
- The selector shows only while you're editing, and turns back into a label when the editor
  switches to View.
- Typing `[[Project]]` or `#project` while editing fills in the project. No such auto-fill exists
  anywhere in the client, server or docs, so this part is new work.

## Affected areas
- `web/src/work/Entries.tsx`: `ProjectPill`, `EntryCard` (head row, `editing`/`mode` state, `meta()`)
- `web/src/work/Editor.tsx`: `EditMode`, `MdEditor` (read only; not changed)
- `web/src/Today.tsx` (inline log; side panel with `startEditing focused`) and
  `web/src/work/Hub.tsx` (an entry opened from project history): callers, not changed
- Styles for `.pp` / `.ppick` in `web/src/app.css`

## Acceptance hints
- A logged entry that isn't being edited shows its project as a label (or "No project"), with no
  focusable control.
- After ✎, a double-click or opening the entry in the side panel, the selector appears, and
  changing it saves the project.
- Done, Escape, or switching the editor to View turns the selector back into a label.
- Typing `[[Project]]` or `#project` in the editor sets the entry's project, but only for known
  project topics.
- Drafts (`DraftCard`) are always being written, so they keep their selector.

## Decisions taken (the open questions were unanswered)
1. **What "switches to View" means: both.** The selector shows only when
   `editing && mode !== "view"`. Split counts as editing. Closing the editor and the editor's View
   mode both give the label. Opening the editor always starts in Edit, so ✎ never reopens
   straight into View.
2. **Auto-fill is in scope, for logged entries only.** Drafts keep their selector and get no
   auto-fill in this change.
3. **Only newly typed mentions count.** Mentions already in the text when the editor opened never
   change the project.
4. **The latest new mention wins.** A newly typed mention of a known project sets the project,
   even when one is already picked. The selector is on screen while you type, so you can see the
   change and undo it. A manual pick stands until you type another new mention.
5. **Unknown names are ignored.** Mentions inside `<private>` parts are ignored too, because the
   project is plaintext metadata.
6. **Several new mentions at once** (for example, a paste): the last one in the text wins.
7. **`TypePick` isn't locked.** Its behaviour is unchanged; locking it is a possible follow-up.
8. **An unknown project slug shows as raw text** in the label, as the selector already does.
