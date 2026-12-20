# 0023: Lock an entry's project selector outside edit mode (#23)

**Built.** A logged entry's project in the Work log is a plain, non-focusable label (its title, the raw slug if the project is unknown, or a dashed "No project"; tooltip `Project: …`). `EntryCard` shows the selector only when `editing && mode !== "view"`, so Edit and Split show it, and View, Done and Escape show the label. Closing the editor resets the mode to Edit. While editing, a newly typed `[[Project]]` (also `|label` and `#heading` forms, matched by slug, then title) or `#project` (by slug) of a known project sets the project. The pure matcher is `src/shared/project-mentions.ts` (`projectMentions`, `newMention`), tested in `test/project-mentions.test.ts`. Label CSS and one line in `docs/ui-build-plan.md` were added.

**Decisions and why.**
- "Switches to View" means both the editor's View mode and closing the editor. Split counts as editing, because the user is still typing.
- Only mentions typed since the editor opened count, so opening an entry whose text already links a project never moves it.
- The newest new mention wins, even over a manual pick. The selector is on screen when this happens, so the change is visible and can be undone. A paste with several mentions takes the last one.
- Unknown names and mentions inside `<private>` parts, fenced code (an unclosed fence runs to the end) and inline code are ignored. The project is plaintext metadata, so private text must not leak into it.
- The check runs after a 900 ms pause (like autosave) and once more on Done or Escape, which wait for the auto-filled project to save before closing.
- `meta()` saves pending text first, avoiding an "edited elsewhere" conflict from the patch's new rev. It does so only while the entry's text is loaded in the editor, since `TypePick` still works outside edit mode and flushing there could send stale text.
- The baseline is the text as it was when the editor opened, not a list of its mentions, so a project list that loads late doesn't make old mentions look new. "Load theirs" resets the baseline.

**Turned down.**
- Passing the pill's existing `disabled` prop: the design calls for a plain label with no `<select>` or disabled control at all.
- Filling the project only when it's empty: less surprising, but the issue asks for typing to fill it in. It's a one-condition change if the owner prefers it.
- Locking `TypePick`, auto-fill for drafts, MCP or server-side auto-fill: out of scope. Drafts keep their live selector.
- A web component-test runner: the repo has none. The UI lock is covered by typecheck, build and the spec's manual checks, which weren't run.

**Known limit.** A mention counts as used even if saving the project fails, so retyping it is the only retry.
