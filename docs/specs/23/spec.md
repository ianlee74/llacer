---
issue: 23
type: Feature
risk: medium
files_touched:
  - web/src/work/Entries.tsx
  - web/src/app.css
  - src/shared/project-mentions.ts
  - test/project-mentions.test.ts
  - docs/ui-build-plan.md
---

# Spec: lock an entry's project selector outside edit mode (#23)

## Goal
A logged entry's project can change only while the entry is being edited. When it isn't, the
project reads as a plain label, so a stray click while reading the log can't move the entry to
another project. While editing, typing `[[Project]]` or `#project` fills in the project.

## Scope
- `ProjectPill` gets a read-only variant: a non-focusable label.
- `EntryCard` shows the selector only when `editing && mode !== "view"`. Otherwise it shows the
  label.
- `EntryCard` resets the editor mode to `"edit"` when the editor closes.
- `EntryCard.meta()` flushes pending text before it patches the project or type. This removes a
  save race, which matters more now that the selector exists only while typing.
- A new pure module, `src/shared/project-mentions.ts`, finds project mentions in Markdown and
  picks the newly typed one.
- Auto-fill in `EntryCard` while editing.
- CSS for the label variant.
- One line in `docs/ui-build-plan.md`, plus the header comment of `Entries.tsx`.

## Non-goals
- `DraftCard`: it keeps its live selector and gets no auto-fill.
- `TypePick`: it stays a live `<select>` on logged entries. Locking it the same way is a possible
  follow-up.
- Server changes. `PATCH /api/work/entries/<id>` already validates `project` against projects
  topics.
- Auto-fill from the MCP tools (`edit_entry`) or from llacer's background review.
- A web component-test runner. The repo has none, and adding one is out of scope.

## Behaviour

### Project display on a logged entry (`EntryCard`)
| Card state | What the head row shows |
|---|---|
| Not editing (reading the log, Hub history, side panel before ✎) | Label |
| Editing, mode Edit | Selector (`<select aria-label="Project">`, as today) |
| Editing, mode Split | Selector |
| Editing, mode View (View button or Ctrl E) | Label |

The label is a `<span>` with no tabindex, no `<select>`, no `disabled` control and no click
handler. Its text is:
- the project's title when the slug is in `projects`,
- the raw slug when the slug isn't in `projects` (the `!known` case),
- "No project" when the entry has none. This keeps the dashed `.pp.none` look.

It has `title="Project: <text>"`. Screen readers read its text in the head row. It has no ▾ caret,
no pointer cursor, and no 22px right padding (the room the caret needs).

- Opening the editor (✎, a double-click on the text, or `startEditing` in the side panel) shows
  the selector. Changing it saves the project through `meta({ project })`, as today.
- Done or Escape (`close()`) turns the selector back into the label and resets `mode` to `"edit"`,
  so the next ✎ opens in Edit.
- Switching to View shows the label. Switching back to Edit or Split shows the selector again.

### Saving a project change
`meta(patch)` runs `await auto.flush()` before `api.work.editEntry(id, patch)`. If the flush fails
(conflict or error), the project isn't sent, and the existing banner or badge shows why. This is
the same order `DraftCard.details` uses. On success, `rev.current` takes the returned rev, as
today.

### Auto-fill from `[[Project]]` / `#project` (logged entries, while editing)
The pure module `src/shared/project-mentions.ts` exports:

```ts
export interface ProjectRef { slug: string; title: string }
/** Known-project mentions in the text, as slugs in text order (repeats kept). */
export function projectMentions(md: string, projects: ProjectRef[]): string[];
/** The newest mention in `after` that isn't in `before`: the last slug whose count went up. */
export function newMention(before: string[], after: string[]): string | undefined;
```

The matching rules:
- **Wikilinks**: `[[X]]`, `[[X|label]]` and `[[X#heading]]`. These are the same forms
  `web/src/Markdown.tsx` renders. `X` is trimmed and matched case-insensitively against a
  project's slug or its title.
- **Hashtags**: `#x`, where `#` is at the start of the text or follows whitespace or `(`, `x` is
  `[A-Za-z0-9_-]+`, and the next character is the end of the text or a character outside that
  class. `x` is matched case-insensitively against slugs only.
  - `# Heading`, `## Notes`, `page#anchor` and `fill:#fff` don't match.
- **Ignored**: anything inside `<private>…</private>` parts or locked placeholders (found with
  `parseParts` from `src/shared/private-parts.ts`), and anything inside fenced code blocks or
  inline code spans.
- Mentions that match no known project are dropped.

In `EntryCard`:
- When the editor opens, `baseline = projectMentions(text, projects)`.
- When typing pauses (debounced, 900 ms, like the autosave), and once more in `close()` before it
  flushes, compute `now = projectMentions(text, projects)` and `s = newMention(baseline, now)`,
  then set `baseline = now`.
- If `s` is set and differs from `entry.project`, call `meta({ project: s })`. The selector, which
  is on screen at that point, shows the new project.
- Mentions already in the text when the editor opened never change the project.
- A manual pick in the selector stands until a new mention is typed.
- Auto-fill is skipped when `entry.body === undefined` (the body isn't loaded or readable).

## Edge cases
- **The project isn't in the `projects` list** (another vault, or a deleted project topic): the
  label shows the raw slug, and the selector keeps its extra `<option>` for it, as today.
- **`projects` is empty**: the label shows the raw slug or "No project", and auto-fill never fires.
- **Escape while a `meta()` call is pending**: `close()` still flushes and closes. The pending
  `meta()` updates the entry through `onChanged` when it returns.
- **Partly typed tokens**: `[[Acm` doesn't match, because the closing `]]` is required. Typing
  `#acme-website` passes through `#acme`. The debounce means only the text at a pause counts, so a
  project `acme` is filled only if the user pauses on `#acme`.
- **Deleting a mention**: nothing happens. Only increases count.
- **Typing a second `[[Acme]]` when one already existed**: Acme's count goes up, so it counts as a
  new mention.
- **A paste with several new mentions**: the last one in the text wins.
- **A title that matches one project and a slug that matches another**: slug matches win.
- **The PATCH fails** (for example, the server rejects the project): the error shows in the card's
  notice (`setNotice`), as today, and the editor stays open.
- **The entry is in the side panel and in the log at once**: each `EntryCard` has its own state.
  The panel copy is editing, so it shows the selector. The log copy isn't, so it shows the label.
  Both update through `onChanged`.
- **Hub history** (`Hub.tsx:178`): the card opens without `startEditing`, so it shows the label
  until ✎.

## Tests that prove it
Automated tests, in a new file `test/project-mentions.test.ts`, run by `npm test` (`node --test`):
- `[[Acme Website]]` matches by title, and `[[acme-website]]` matches by slug. Both are
  case-insensitive.
- `[[acme-website|the site]]` and `[[acme-website#Goals]]` match.
- `#acme-website` matches, and `#ACME-website` matches.
- `# Heading`, `##acme`, `x#acme`, `fill:#acme` and a `#acme` at the end of a longer token
  (`#acme2`, with no project `acme2`) don't match.
- Unknown `[[Someone]]` and `#nothing` are dropped.
- Mentions inside `<private>…</private>`, inside a fenced block and inside `` `code` `` are
  ignored.
- `projectMentions` keeps text order and repeats.
- `newMention([], ["a"])` returns `"a"`. `newMention(["a"], ["a"])` returns `undefined`.
  `newMention(["a"], ["a", "a"])` returns `"a"`. `newMention(["a"], ["b", "a", "c"])` returns
  `"c"`. `newMention(["a", "b"], ["b"])` returns `undefined`.

Type checks: `npm run typecheck` and `npm --prefix web run typecheck`.

Manual checks in the browser (`npm run web:dev` against a demo vault):
1. On Today, a logged entry shows the project as a label. Tab doesn't stop on it, and clicking it
   does nothing.
2. ✎ shows the selector. Pick another project, and it saves (the label shows it after Done).
3. In the editor, View shows the label, and Edit and Split show the selector.
4. Escape, then ✎ again, opens in Edit with the selector.
5. ⤢ opens the side panel already editing, with the selector shown.
6. While editing, type `see [[<Project title>]] ` and pause. The selector switches to that
   project, and the label shows it after Done.
7. Type `#<slug> ` and pause. The project switches.
8. Open an entry whose text already links a project, without typing a new mention. The project
   doesn't change.
9. Type `[[Nobody]] `. Nothing changes.
10. Drafts still show a live selector.
11. An entry with no project shows a dashed "No project" label.

## Risks
- **Auto-fill moves an entry unexpectedly**, for example when someone mentions another project in
  passing. Mitigation: only newly typed mentions count, the selector is on screen when it
  happens, and you can change it back. If the owner prefers "fill only when empty", the change is
  one condition in `EntryCard`.
- **Save race between autosave and the project patch**: an edit conflict would show the "changed
  somewhere else" banner. Mitigation: `meta()` flushes first. A small window remains if the user
  types during the PATCH. The server's meta update doesn't check `expected_rev`, and `rev.current`
  takes the returned rev.
- **No component tests**: the lock itself is checked by typecheck and the manual list only.
- **Muscle memory**: users who changed projects straight from the log now need ✎ first. This is
  what the design asks for.
