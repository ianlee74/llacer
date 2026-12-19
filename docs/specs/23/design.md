# Design: lock an entry's project selector outside edit mode (#23)

## Screens affected
- **Today** (`/today`): logged entries in the day's log, and an entry opened in the side panel (⤢).
- **Projects hub, History**: an entry opened from a project's history (`Hub.tsx`).
- **Drafts are unchanged** on both screens: they keep the live "Project" selector.

## The project in a logged entry's head row

### States
| State | Shown | Looks like |
|---|---|---|
| Reading, with a known project | Label with the project's title, e.g. `Acme Website` | Same pill colours as today (projects tint, solid border); no ▾, default cursor, symmetric padding |
| Reading, with an unknown slug | Label with the raw slug, e.g. `old-project` | Same as above |
| Reading, with no project | Label `No project` | Dashed border, muted text (the current `.pp.none` look), no ▾ |
| Editing, mode Edit or Split | Selector, unchanged: options `No project`, the projects' titles, and the raw slug when it's unknown | Today's pill with ▾ |
| Editing, mode View | Label, as in the reading states | Label |

- Tooltip on the label: `Project: <title, slug or No project>`.
- The label isn't focusable. Tab moves from the vault dot to the type selector.
- After auto-fill, the selector shows the new project at once. No toast or extra message appears.
  The save badge (`Saving…`, `Saved hh:mm`) and the card's error notice behave as today.

### Transitions
- ✎, a double-click on the text, or opening in the side panel → selector (the editor opens in
  Edit).
- The editor's **View** button or Ctrl E → label. **Edit** or **Split** → selector.
- **Done** or Escape → label. The next ✎ opens in Edit again.

## CSS (`web/src/app.css`, beside `.pp` / `.ppick`)
- A new class for the label inside `.pp`, e.g. `.pp-label`. It uses the `.ppick` pill look (border,
  background, radius, 600 11.5px body font, `max-width: 180px`, ellipsis on overflow), with
  `padding: 3px 10px` and `cursor: default`.
- `.pp.ro::after { content: none; }` hides the ▾ for the read-only variant.
- `.pp.none .pp-label` takes the dashed and muted styling that `.pp.none .ppick` has.

## User docs
- The header comment of `web/src/work/Entries.tsx` adds that an entry's project reads as text
  until ✎. While editing, the project can be picked, or filled by typing
  `[[Project]]` or `#project`.
- `docs/ui-build-plan.md`, Today paragraph (around lines 507–521) gains one sentence: "A logged
  entry's project reads as a label; it's picked while the entry is edited (not in View), and
  typing `[[Project]]` or `#project` there sets it."
- The README has no UI walkthrough of the log, so it doesn't change.
