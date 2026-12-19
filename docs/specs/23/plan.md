# Plan: lock an entry's project selector outside edit mode (#23)

1. **Mention matcher.** Create `src/shared/project-mentions.ts` with `ProjectRef`,
   `projectMentions(md, projects)` and `newMention(before, after)`, following spec.md: wikilink and
   hashtag rules, slug matches before title matches, and private parts (`parseParts`), code fences
   and inline code ignored. Keep it free of DOM and React imports so the server-side test runner
   and the web app can both use it.
   *Check:* `npm run typecheck`.

2. **Matcher tests.** Create `test/project-mentions.test.ts` with the cases listed under "Tests
   that prove it" in spec.md.
   *Check:* `npm test` passes, including the new file. Run it on its own with
   `node --test test/project-mentions.test.ts`.

3. **Read-only pill.** In `web/src/work/Entries.tsx`, give `ProjectPill` a `readOnly?: boolean`
   prop. When it's true, render
   `<span className="pp ro[ none]"><span className="pp-label" title="Project: …">{title | slug | "No project"}</span></span>`
   with no `<select>`. Leave the `disabled` prop as it is.
   In `web/src/app.css`, add `.pp.ro::after { content: none; }`, `.pp-label` (pill look, no caret
   padding, `cursor: default`, ellipsis) and `.pp.none .pp-label` (dashed, muted).
   *Check:* `npm --prefix web run typecheck`.

4. **Lock in `EntryCard`.** In `web/src/work/Entries.tsx`:
   - Pass `readOnly={!(editing && mode !== "view")}` to the entry's `ProjectPill`.
   - In `close()`, call `setMode("edit")` after `setEditing(false)`.
   - In `meta()`, `await auto.flush()` first, and return without patching if it fails.
   - Leave `DraftCard` and `TypePick` alone.
   *Check:* typecheck, then manual checks 1–5, 10 and 11 from spec.md in `npm run web:dev`.

5. **Auto-fill in `EntryCard`.** In `web/src/work/Entries.tsx`:
   - Add a `baseline` ref, set to `projectMentions(text, projects)` whenever `editing` turns true.
   - Add a debounced effect (900 ms on `text`, only while `editing && entry.body !== undefined`)
     that computes `now` and `newMention(baseline, now)`, sets `baseline = now`, and calls
     `meta({ project: s })` when `s !== entry.project`.
   - Run the same check once at the start of `close()`, before the flush.
   *Check:* typecheck, then manual checks 6–9 from spec.md.

6. **Docs.** Update the header comment of `web/src/work/Entries.tsx` and add the one sentence to the
   Today paragraph of `docs/ui-build-plan.md`, as worded in design.md.
   *Check:* proofread. `npm test`, `npm run typecheck` and `npm --prefix web run typecheck` all
   pass.
