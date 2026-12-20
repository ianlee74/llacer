# Design for #142: Zoom levels

## Masthead
A new round `iconbtn` (a gear, a 15 px stroke icon like the others) sits right after the theme
button in `.top-right`. It shows on every view, at every width, in the browser, the desktop app
and the TWA.

- `title`: "Settings: zoom"
- `aria-label`: "Settings"
- `aria-haspopup="true"`, and `aria-expanded` follows the popover.
- While the zoom isn't 100 %, the title is "Settings: zoom 125 %" (with the current level), so
  hovering the gear tells you the level.

## The popover
It is anchored under the gear and right-aligned with it, with the same surface, border, radius and
shadow as `.vault-menu`. At ≤ 600 px wide it is fixed full-width under the masthead, as the vault
menu is.

```
┌──────────────────────────────────┐
│ Settings                         │
│                                  │
│ Zoom          [−]  125 %  [+]    │
│                         [Reset]  │
│ Ctrl + scroll, or Ctrl + / − / 0 │
└──────────────────────────────────┘
```

- Heading: "Settings" (small caps label style, like the vault menu's headings).
- Row label: "Zoom".
- "−" button: `aria-label` "Zoom out", `title` "Zoom out (Ctrl −)". It is disabled at 80 %.
- Value: "125 %", in `aria-live="polite"`, so screen readers hear the new level. It's the
  number, a no-break space, and "%".
- "+" button: `aria-label` "Zoom in", `title` "Zoom in (Ctrl +)". It is disabled at 150 %.
- "Reset" (`pill-btn`): `title` "Back to 100 %". It is disabled at 100 %.
- Hint line (small, `--fg-3`): "Ctrl + scroll, or Ctrl + / − / 0". On a Mac
  (`navigator.platform` or `userAgentData` says macOS) it reads "Pinch or Ctrl + scroll, or ⌘ + / − / 0". It
  is hidden on touch-only devices (`(hover: none)`), where the shortcuts don't apply.
- The buttons are at least 32 px (44 px on `(hover: none)`), like the other masthead controls.

### States
- **Closed:** only the gear.
- **Open:** the popover. Focus moves to the "−" button (or "+" when "−" is disabled). Tab moves
  through −, +, Reset. Escape closes it and returns focus to the gear. A click outside closes it,
  and so does clicking the gear again.
- **Changing the level** (buttons, keys, wheel, or another tab): the value and the disabled states
  update at once, the popover stays open, and the whole page, the popover included, resizes.
- **At a limit:** that button is disabled. Keys and wheel do nothing more.

## Shortcuts (no visible UI)
- Ctrl + scroll (a trackpad pinch too) over anything except a drawing: one level per notch.
- Over Timeline, River, Places, Graph and Family: Ctrl + scroll zooms the drawing, as today.
- Ctrl (⌘ on a Mac) + `=` or `+`: zoom in. `−`: zoom out. `0`: back to 100 %.

## User docs
- `docs/ui-build-plan.md`: one line after the theme button's line (the text is in plan step 8).
- No other user doc mentions the masthead controls or browser zoom, so nothing else changes.
  `desktop/README.md` doesn't change.
