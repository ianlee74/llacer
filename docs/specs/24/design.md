# Design: #24 Theme toggle

## Where

This is one round `iconbtn` (32px, the same as the notifications, add-device and sign-out buttons).
It goes in the masthead's `.top-right` cluster, right after the lock chip:

```
[ views … ]                      [Vault ▾] [nudge] [🔒 lock] [◐] [🔔] [📱] [⏻]
                                                          ^ theme
```

- **Phone:** it stays in the same cluster. `.top-right` already wraps as a flex row with an 8px gap.
  The target is 32px.
- **Desktop app:** the button is a `button`, so the existing `.desktop .masthead :is(button, …)`
  no-drag rule already covers it.
- **SignIn / Enroll:** there is no button. The stored theme still applies.

## States

The icon shows the **current** mode. A click moves to the next one.

| Current | Icon | `title` (tooltip) | `aria-label` | Click → |
|---|---|---|---|---|
| System | half-filled circle ◐ | Theme: follows the system. Switch to dark | Theme: system. Switch to dark | Dark |
| Dark | crescent moon | Theme: dark. Switch to light | Theme: dark. Switch to light | Light |
| Light | sun | Theme: light. Switch to follow the system | Theme: light. Switch to follow the system | System |

- The icons are inline SVGs: `viewBox="0 0 16 16"`, 15×15, `stroke="currentColor"`,
  `strokeWidth="1.4"`, `aria-hidden="true"`. They match the bell and phone icons beside them.
- There is no `aria-pressed` and no "on" styling. None of the three states is "on".
- Focus and hover use the existing `.iconbtn` styles.

## What changes on screen when it's clicked

- All colours switch at once through the CSS tokens: the surfaces, text, accents, topic hues, the
  Explore graph and the timeline river.
- Mermaid diagrams redraw in the matching Mermaid theme: `dark` for dark, `default` for light. The
  old drawing stays until the new one is ready, so there's no "Drawing…" placeholder.
- The browser and PWA status bar (`theme-color`) and, in the desktop app, the window buttons follow
  the resolved theme.

## User docs

- `docs/ui-build-plan.md`, Phase 0: one line saying the masthead theme button cycles system → dark
  → light, sets `data-theme` on `<html>`, and is remembered per device (`llacer.theme`), and that
  the desktop window buttons follow it.
- The repo has no other end-user UI guide, so nothing else changes.
