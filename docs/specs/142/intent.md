# Intent for #142: Zoom levels

Agreed intent: the intent comment on the issue, corrected against the code. No one has answered
its open questions, so the answers below are **defaults this spec picked**, not choices the owner
confirmed. Each one says so.

## Summary
Add an app-wide zoom level to the llacer web app, so it is readable on large screens. Users change
it from a settings control in the masthead, with Ctrl + mouse wheel, and with Ctrl + plus, minus
and 0. Text, controls and layout all get bigger or smaller together.

## Type
Feature. Nothing is broken. The app has no zoom or text-size control today.

## Problem
On large monitors the UI text is small: many labels are 11–13.5 px. All sizes in
`web/src/app.css` are fixed pixels, so changing the root font-size alone would not scale anything.
The owner wants:
- an overall zoom level, set from settings;
- Ctrl + mouse wheel to zoom in and out.

## Corrections to the intent comment and the assessment
- **The theme toggle exists.** `web/src/theme.ts`, `ThemeButton` in `App.tsx` and the boot script
  in `web/index.html` built #24 (see `docs/decisions/0024-theme-toggle.md`). Zoom follows the same
  pattern: a per-device key, a boot script, and a cross-tab `storage` listener.
- **There is a desktop shell.** `desktop/src/main.ts` runs the web app in an Electron window with
  no frame, and the masthead is the title bar (`.desktop` in `app.css`, `MASTHEAD_HEIGHT = 52`).
  There is also an Android TWA (`android/`). So the app doesn't run only in a browser. Electron's
  default menu may already zoom the desktop window natively (Ctrl + / − / 0); that isn't verified,
  and it has no settings control either way.
- Decision 0024 turned down a separate settings page. "Through settings" is read here as a small
  settings popover in the masthead, not a page.

## Answers to the open questions (defaults, not confirmed by the owner)
1. **Where settings live.** A new gear button in the masthead, next to the theme button, opens a
   small "Settings" popover. For now it holds only Zoom. It is built so that other per-device
   settings (the theme, later) can be added to it. The theme button doesn't move.
2. **Whole UI or only text.** The whole UI: text, controls, spacing and layout. This uses CSS
   `zoom` on `<html>`. Converting about 127 px font sizes to rem would be a much larger change, and
   it still wouldn't scale padding, icons or fixed widths.
3. **In-app level or native zoom.** An in-app level, kept per device. The app handles Ctrl +
   wheel and Ctrl + / − / 0 and stops the browser (or Electron) from also zooming. Native zoom
   through the browser menu still works and adds to the in-app level.
4. **Which wins over views with their own wheel zoom.** The view wins. Over Timeline, River,
   Places, Graph and Family, Ctrl + wheel (and a trackpad pinch, which browsers send as Ctrl +
   wheel) zooms that view, as it does today. Anywhere else it changes the app zoom.
5. **Per device or synced.** Per device, in `localStorage` (`llacer.zoom`), like the theme.

## Levels
80, 90, 100, 110, 125 and 150 %. The default is 100 %. (Default picked by the spec. The intent
suggested about 90–150 % and the assessment 80–150 %.)

## Acceptance
- The settings popover sets the zoom, one step at a time, and resets it to 100 %.
- Ctrl + wheel and Ctrl + / − / 0 change the zoom app-wide, within 80–150 %, and the browser or
  desktop app doesn't also zoom.
- The level is remembered per device and applied before the first paint (no jump), on sign-in and
  enrol pages too.
- Text, controls and layout scale together. At 150 % nothing is clipped or overlapping, and
  diagrams and canvases still draw properly and follow the pointer.
- Ctrl + wheel over Timeline, River, Places, Graph and Family behaves as described in answer 4.
