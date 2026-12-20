---
issue: 142
type: Feature
risk: medium
files_touched:
  - web/src/zoom.ts
  - web/index.html
  - web/src/main.tsx
  - web/src/App.tsx
  - web/src/app.css
  - web/src/panzoom.ts
  - web/src/Places.tsx
  - web/src/Timeline.tsx
  - web/src/River.tsx
  - desktop/src/main.ts
  - test/zoom.test.ts
  - docs/ui-build-plan.md
---

# Spec for #142: Zoom levels

## Goal
Make the whole llacer UI bigger or smaller with one per-device zoom level. Users change it from a
Settings popover in the masthead, with Ctrl + mouse wheel, and with Ctrl + plus, minus and 0. Text,
controls and layout scale together. The level is remembered on the device and applied before the
first paint. The defaults are set out in `intent.md`. The owner hasn't confirmed them.

## Scope
- New `web/src/zoom.ts`: the levels, reading and writing the stored level, applying it, stepping,
  a React hook, cross-tab sync, the wheel and key handlers, and a pointer helper for drawings.
  Nothing in it touches `window` when it is imported, so tests can import it (like `theme.ts`).
- `web/index.html`: the boot script also applies the stored zoom.
- `web/src/main.tsx`: syncs `zoom.ts` with what the boot script applied (like `applyTheme`).
- `web/src/App.tsx`: a `SettingsButton` (a gear) after `ThemeButton` in `.top-right`, with its
  popover. It also installs the global Ctrl + wheel and Ctrl + / − / 0 handlers.
- `web/src/app.css`: styles for the popover, and fixes for the viewport-unit rules that zoom
  breaks (`.shell`, `.side.sheet-full`, `.desktop .masthead`).
- `web/src/panzoom.ts`, `web/src/Places.tsx`, `web/src/Timeline.tsx`, `web/src/River.tsx`:
  pointer positions in the drawing's own pixels, so wheel zoom, drag and pinch stay under the
  pointer when the app is zoomed.
- `desktop/src/main.ts`: resets the window's own (native) zoom to 100 % on load. If plan step 6
  shows the window zooming twice (Electron's default menu has its own Ctrl + / − / 0), it also sets
  a menu without the zoom roles.
- `test/zoom.test.ts`: unit tests for the pure parts of `zoom.ts`.
- `docs/ui-build-plan.md`: one line next to the theme button's line.

## Non-goals
- No settings page, and no settings on the sign-in or enrol pages. Those pages do get the stored
  zoom from the boot script.
- The theme button stays where it is. Moving it into the popover is for later.
- Nothing is synced across devices or stored on the server.
- No rem conversion of `app.css`, and no token changes.
- Breakpoints don't react to the zoom: media queries and `useMedia` still see the real window
  width (see Risks).
- The views' own zoom (Timeline, River, Places, Graph, Family) doesn't change, apart from the
  pointer-coordinate fix.
- Pinch zoom on touch screens (phones, the TWA) is left to the browser.
- No automated browser tests. The web UI has none yet (#32).

## Behaviour

### Levels and storage
- `LEVELS = [80, 90, 100, 110, 125, 150]` (per cent). The default is 100.
- Key `llacer.zoom`. It holds the percentage as a string, e.g. `"125"`. Setting 100 removes the
  key. Every access is in try/catch. In a private window the level applies for that session only.
- `parse(v)`: a value that is one of `LEVELS` is used as it is. Any other finite number between 50
  and 300 snaps to the nearest level (a tie goes to the lower one). Anything else (null, junk,
  out of range) is 100.
- `step(level, dir)`: the next level up (`+1`) or down (`-1`), stopping at 80 and 150. `step(x, 0)`
  is 100.

### Applying it
- `applyZoom(level)` sets `document.documentElement.style.zoom` to `level / 100`, and the custom
  property `--zoom` on `<html>` to the same number. At 100 it removes both, so the page is exactly
  as it is today.
- The boot script in `web/index.html` does the same from `localStorage` before first paint. It
  repeats the levels and the parsing (it can only handle exact levels; a value it doesn't know
  leaves the page at 100, and `main.tsx` then snaps it). There are comments in both files saying to
  keep them in step, like the theme's.
- `setZoom(level)` writes, applies and tells subscribers. `useZoom()` uses
  `useSyncExternalStore`, as `useThemeChoice` does. A `storage` event for `llacer.zoom` (or a
  cleared storage, `key === null`) from another tab applies the new level there too.

### The Settings popover (see design.md)
- A gear `iconbtn` after `ThemeButton` opens a popover anchored under it. The popover is styled
  like `.vault-menu` (fixed full-width under the masthead at ≤ 600 px).
- It has one section, "Zoom", with a "−" button, the current level ("125 %"), a "+" button, and a
  "Reset" button. "−" is disabled at 80, "+" at 150, and "Reset" at 100. Under them there is a hint
  line naming the shortcuts.
- It closes on Escape (which returns focus to the gear), on a click outside, and when the gear is
  clicked again. It stays open while the level changes, so the user can see the effect.
- The level updates live, also when changed by the keyboard, the wheel or another tab.

### Ctrl + wheel
- A `wheel` listener on `window`, `{ passive: false }`, in the bubble phase, installed once by
  `App`.
- It acts only when `e.ctrlKey` is set (not `metaKey`: on a Mac, Cmd + wheel isn't a zoom gesture,
  and a trackpad pinch comes as `ctrlKey`) and `!e.defaultPrevented`.
- **Priority rule.** The views with their own wheel zoom (Timeline, River, Places, and Graph and
  Family through `panzoom.ts`) call `preventDefault()` in a listener on their own element, which
  runs before the window's. So over a drawing the view zooms (as today) and the app zoom doesn't
  change. Anywhere else the app zoom changes. No view needs changing for this.
- When it acts, it calls `preventDefault()`, so neither the browser nor Electron zooms as well.
- **Gathering deltas.** It adds `deltaY` (lines × 33 and pages × 800, as Timeline does) to a
  running total. When the total reaches ±60, it steps once (negative = scrolling up = zoom in) and
  resets the total. The total also resets after 250 ms without a wheel event, and when the
  direction changes. One wheel notch (about 100 px, or 3 lines in Firefox) is one step. A trackpad
  pinch needs a deliberate movement and doesn't race through the levels. It steps at most once per
  event.

### Keyboard
- In the existing global `keydown` handler (`App.tsx`, the Ctrl K one), Ctrl or Cmd, without Alt:
  - `e.key` `"="` or `"+"` zooms in, `"-"` zooms out, and `"0"` resets to 100. The numpad keys
    give the same `e.key` values.
  - It works while typing too, as browser zoom does. It calls `preventDefault()`.
- At a limit the key does nothing more, but it still calls `preventDefault()`, so the browser
  doesn't take over.

### Pointer positions in drawings
- With CSS zoom on `<html>`, `clientX` and `getBoundingClientRect()` are in screen-sized CSS
  pixels, while a drawing's own layout (`clientWidth`, the SVG's user units, `view.x`) is in zoomed
  pixels. So the code that computes `clientX - rect.left` and uses it as a local position is off by
  the zoom factor.
- `zoom.ts` exports `localPoint(e, el)`, which returns `{ x, y }` in the element's own layout
  pixels: `(e.clientX - r.left) / z` and `(e.clientY - r.top) / z`, where `z` is
  `el.currentCSSZoom`, or the current level / 100 where a browser doesn't have `currentCSSZoom`
  (only `<html>` is zoomed, so the two agree).
- `panzoom.ts` (`local`), `Places.tsx` (`local` and the wheel's `zoomAt` point), `Timeline.tsx`
  (`localX` and the wheel's point) and `River.tsx` (the wheel's point at line ~349, which subtracts
  `M.l` and divides by `PW`, both in layout pixels) use it. River's hover and click handlers
  (~412–433), People, Hub and Todos only compare positions or use ratios of `rect.width`, so they
  are right as they are. Plan step 5 checks this empirically.
  If a browser turns out to report the rect in layout pixels already, the helper is the only place
  to change.

### Viewport units
- With CSS zoom, viewport units inside `<html>` are multiplied by the zoom too, so
  `.shell { height: 100dvh }` would be taller than the window at 125 %. The fix is
  `height: calc(100dvh / var(--zoom, 1))`. The same goes for `.side.sheet-full`'s `max-height`
  and the `.desktop .masthead` `padding-right` (`100vw` and `env(titlebar-area-*)`). Plan step 4
  checks whether each one needs it, and only those that do get it.

### Desktop window
- The window's buttons are drawn over the masthead's right end with a fixed 52 px height
  (`MASTHEAD_HEIGHT`). At 125 % and 150 % the masthead is taller (65 and 78 px), and the buttons
  stay at the top of it, which is acceptable. At 80 % and 90 % it is shorter (about 42 and 47 px),
  so the buttons overhang its bottom edge. That is also accepted, if they don't cover anything
  clickable. The masthead's right padding (it scales with the zoom) must keep its controls clear of
  the buttons at every level, and most likely needs the `--zoom` divisor below 100 % (plan step 6).
- Electron has no application menu set, so its default View menu probably zooms the window
  natively on Ctrl + / − / 0, and may remember that zoom per origin. This isn't verified. Once the
  page takes those keys, a native zoom set earlier could get stuck with no way back. So
  `desktop/src/main.ts` resets it: `win.webContents.setZoomFactor(1)` on `did-finish-load`.
- If the default menu's accelerators still fire after the page's `preventDefault()` (so the page
  zooms twice), `desktop/src/main.ts` also sets an application menu without the zoom roles, and
  keeps reload, devtools, copy and paste.

## Edge cases
- **Stored junk** (`"abc"`, `"0"`, `"9999"`): 100. **`"115"`** snaps to 110, and **`"137.5"`**
  snaps to 125 (the tie goes to the lower level).
- **Private window or storage turned off:** reads give 100, writes fail silently, and the level
  lasts for the session.
- **Native browser zoom on top:** the browser's menu and pinch on a touch screen still zoom. The
  two multiply. That's harmless and isn't detected.
- **Ctrl + wheel with the pointer over a scrollable list:** the app zoom changes and the list
  doesn't scroll, as with browser zoom.
- **Ctrl + wheel over a drawing at its own zoom limit:** the view still calls `preventDefault()`,
  so the app zoom doesn't change. That's fine: the rule is "over a drawing, the drawing".
- **Open dialogs and sheets** (`.scrim`, `.sheet`, the search palette): they're inside `<html>`,
  so they scale too, and they stay centred and fit at 150 %.
- **Mermaid diagrams** are SVGs inside the page, so they scale with it. They aren't redrawn.
- **Sign-in and enrol pages** get the stored zoom from the boot script. They don't have the
  popover or the shortcuts. (`App` installs them, and those pages render `Enroll` or `SignIn`.)
- **Two tabs:** changing the level in one changes the other through the `storage` event.
- **A browser without CSS zoom** (Firefox before 126): setting `style.zoom` does nothing. The
  control still shows and stores the level. Nothing breaks.
- **Narrow windows at 150 %:** the layout still uses the window's real width for breakpoints, so
  just above each `min-width` breakpoint some views get crowded. Plan step 7 checks the main views
  at 150 % at 1100, 1280 and 1440 px (just above the 1100 and 1440 px breakpoints, where the
  wide layouts begin) and at the desktop's minimum width (380 px), and fixes any clipping it finds
  with `min-width: 0`, wrapping or overflow. A view that only gets crowded is accepted.

## Tests that prove it
`test/zoom.test.ts` (node:test, importing `../web/src/zoom.ts`, like `voice-follow.test.ts`):
1. `LEVELS` is `[80, 90, 100, 110, 125, 150]`, and `DEFAULT` is 100.
2. `parse`: `null`, `""`, `"abc"`, `"0"`, `"9999"` and `"NaN"` give 100. `"125"` gives 125.
   `"115"` gives 110. `"137.5"` gives 125. `"79"` gives 80, and `"200"` gives 150.
3. `step`: `step(100, 1)` is 110, `step(110, 1)` is 125, `step(150, 1)` is 150, `step(80, -1)` is
   80, `step(125, -1)` is 110, and `step(150, 0)` is 100.
4. The wheel gatherer (a pure function or a small class taking `{ deltaY, deltaMode, time }`):
   one event of +100 px gives one step out. +30 then +30 within 250 ms gives one step out. +30,
   then +30 after 300 ms, gives none. One line-mode event of 3 lines gives one step. −100 gives one
   step in. +40 then −40 gives none (the direction changed).
5. `keyAction`: `{ ctrlKey, key: "=" }` and `{ metaKey, key: "+" }` are "in", `"-"` is "out",
   `"0"` is "reset". With `altKey`, or without Ctrl or Cmd, it's null.
6. Storage, with a stub `localStorage` on `globalThis`: `writeLevel(100)` removes the key,
   `writeLevel(125)` stores `"125"`, and a storage that throws doesn't throw out of
   `readLevel`/`writeLevel`.

`npm test`, `npm run typecheck` and the web build pass.

Manual checks (plan steps 4–8), in Chrome or Edge, Firefox, the desktop app (its Chromium can
differ from the browser's), and a phone (Android Chrome or the TWA, and iOS Safari if available):
- Each level from the popover, the keys and the wheel. Reload: same level, and no visible jump.
- At 150 %: the masthead, Converse, Today, Projects, Explore (each lens), Health, the search
  palette and a sheet show no clipped text, no overlap and no page-level scrollbar (no
  horizontal scroll, and the shell's height is the window's).
- In Timeline, River, Places, Graph and Family, at 80 % and 150 %: the wheel zooms about the point
  under the pointer, a drag keeps the drawing under the pointer, and a tap opens what is under it.
  Ctrl + wheel there zooms the view and leaves the app zoom alone.
- Desktop, at 80 % and 150 %: the page zooms once per key press, the window drags from the
  masthead, and the masthead controls stay clear of the window buttons. A window that had native
  zoom before opens at 100 % native.
- Phone: the gear and popover work, and at 150 % the pages fit the width and the drawings still
  follow a drag and a pinch.

## Risks
- **CSS zoom side effects (medium).** Standardized CSS zoom is newer (Chromium 128, Firefox 126).
  How it treats viewport units, client rects and `env()` is what the plan's checks are for. The
  fixes are contained: one `--zoom` divisor in a few CSS rules and one pointer helper. If a
  drawing still goes wrong, the fallback is to leave that view's own coordinates alone and recheck.
- **Breakpoints don't follow the zoom.** At 150 % in a mid-width window, the wide layout gets
  crowded. That's mitigated by capping the level at 150 % and by the layout check. Making
  `useMedia` and the CSS breakpoints follow the zoom would be a bigger, separate change.
- **Wheel priority is implicit.** It relies on each drawing calling `preventDefault()` before the
  window listener. A future view that uses the wheel must do the same. `zoom.ts` has a comment
  saying so.
- **The desktop masthead.** Electron's window buttons don't grow or shrink with the masthead, and
  its default menu may double the keyboard zoom. Both are checked in plan step 6, at 80 % and
  150 %, with a small, contained fix. Resetting native zoom on load drops any native zoom a user
  set as a workaround. The app zoom replaces it.
- **Two copies of the boot logic** (`index.html` and `zoom.ts`) can drift. The test pins the levels,
  and comments in both files point at each other, as for the theme.
