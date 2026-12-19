---
issue: 24
type: Feature
risk: medium
files_touched:
  - web/src/theme.ts
  - web/index.html
  - web/src/main.tsx
  - web/src/App.tsx
  - web/src/app.css
  - web/src/Mermaid.tsx
  - desktop/src/main.ts
  - docs/ui-build-plan.md
---

# Spec: #24 Add a theme toggle (system / dark / light)

## Goal

Let each device choose its theme (system, dark or light) from a masthead button. Apply the choice
before first paint, remember it in `localStorage`, and redraw everything that depends on the theme
when it changes. The CSS tokens already support all three states (`web/src/theme.css`). What's
missing is something that sets `data-theme`, and redrawing for the one renderer that bakes colours
in, which is Mermaid.

## Scope

- **A new `web/src/theme.ts`.** It is the only owner of the theme state and is pure enough to
  unit-test later (#32).
- **A boot-time apply in `web/index.html`.** This is an inline script that runs before the module
  bundle and before React mounts, so SignIn and Enroll get the theme and nothing flashes.
- **`theme-color` metas that follow the resolved theme.** This covers the browser and PWA chrome,
  the Android TWA status bar, and the desktop window buttons.
- **The masthead control.** It goes in `App.tsx` `.top-right`, plus any `app.css` rules it needs.
- **`Mermaid.tsx`.** Diagrams already on screen redraw when the resolved theme changes, including OS
  changes in system mode.
- **`desktop/src/main.ts`.** The window background and the title-bar overlay symbols follow the
  page's `theme-color`, not only `nativeTheme`.
- **User docs.** One line in `docs/ui-build-plan.md` (Phase 0, where the theme tokens are
  described).

## Non-goals

- Any change to the colour tokens. This includes deduplicating the light block in `theme.css`, which
  is noted as a separate tidy-up.
- A settings page or menu.
- A control on the SignIn or Enroll pages.
- Syncing the choice across devices or storing it on the server.
- Re-theming the intentional fixed colours: the QR code, the vault identity palette, and the white
  background for transparent photos.
- Automated web tests. Web tests aren't wired into `npm test` yet (#32).
- Android native code changes. The TWA takes its status-bar colour from `theme-color`.

## Behaviour

### State model (`web/src/theme.ts`)

- Type `ThemeChoice = "system" | "dark" | "light"`. Type `Resolved = "dark" | "light"`.
- `KEY = "llacer.theme"`. Only `"dark"` and `"light"` are ever stored. Choosing system **removes**
  the key. When reading, anything other than `"dark"` or `"light"` (absent, `"system"`, junk) is
  treated as `"system"`.
- `readChoice(): ThemeChoice` and `writeChoice(c)` wrap `localStorage` in try/catch with a
  `/* private window */` comment, following the existing `llacer.*` keys. If the write throws, the
  choice still applies for the session.
- `nextChoice(c)` cycles system → dark → light → system.
- `resolve(c, systemDark: boolean): Resolved` is pure.
- `applyTheme(c)`:
  - For dark or light, it sets `document.documentElement.dataset.theme = c`.
  - For system, it calls `delete dataset.theme`. It never writes `data-theme="system"`, because
    `Mermaid.tsx`'s `dataset.theme ?? matchMedia` fallback would read that as light.
  - It sets the `content` of both `<meta name="theme-color">` tags to the resolved background:
    `#0D0F22` for dark, `#F4F1EC` for light. Keep these values in step with `--bg` in `theme.css`.
- `setChoice(c)` writes, applies and notifies subscribers.
- `subscribe(fn)` and `useResolvedTheme(): Resolved` and `useThemeChoice(): ThemeChoice` are built
  on `useSyncExternalStore`.
- The module installs one `matchMedia("(prefers-color-scheme: dark)")` change listener. In system
  mode it re-applies (so the metas update) and notifies subscribers.
- The module installs one `storage` event listener for `KEY`. Another tab's change is applied here
  and subscribers are notified.

### Boot (`web/index.html`)

- A small inline `<script>` in `<head>`, before the module script, does the following:
  - Reads `llacer.theme` inside try/catch.
  - If the value is `"dark"` or `"light"`, sets `data-theme` and the metas' `content`.
  - Otherwise does nothing, and the metas' media queries handle system mode.
- A comment in both places says this duplicates `theme.ts` and the two must stay in step: the key,
  the values, and the colours.
- With no JavaScript, or storage blocked, the page behaves as it does today and follows the system.
- The service worker precaches `index.html` and fetches navigations network-first, so the inline
  script needs no `sw.js` change.

### Control (`web/src/App.tsx`)

- An `iconbtn` in `.top-right`, after the lock chip and before the notifications button. It is shown
  whenever the signed-in app is shown, local or remote.
- A click calls `setChoice(nextChoice(current))`.
- The icon shows the **current** mode: a half-filled circle for system, a moon for dark, a sun for
  light. These are inline SVGs at 15px, in the same style as the other masthead icons.
- `title` and `aria-label` name the current mode and the next one (exact strings in `design.md`).
- No `aria-pressed`, because this is a three-state cycle and not a toggle.

### Mermaid (`web/src/Mermaid.tsx`)

- The component reads `const resolved = useResolvedTheme()` and adds it to the effect's
  dependencies: `[code, id, resolved]`.
- `want` comes from `resolved`, which replaces the local `dark()` helper. This gives one source of
  truth.
- **System → dark on a dark OS keeps the resolved value at dark, so nothing redraws.**
- While a redraw is in flight, the old SVG stays on screen. Do not clear `svg` first, and do not
  flash "Drawing…".
- The module-level `theme` stays as the "last initialize" cache. Several diagrams may redraw at
  once. Each one checks and initializes before its own `render`, and they all want the same value,
  so the order doesn't matter. The existing `live` guard drops results from a superseded run, for
  example after a fast double toggle.

### Graph and river

No code change. They colour through `var(--t-*)`. The browser re-resolves those when the attribute
changes. This is verified by hand.

### Desktop (`desktop/src/main.ts`)

- Keep `pageBg: string | null`, set from `win.webContents.on("did-change-theme-color", (_e, color)
  => …)`. Electron 45 has this event.
- `theme()` decides as follows:
  - When `pageBg` is known, `#F4F1EC` means light and anything else means dark.
  - When it isn't known (before the page loads, or `color` is null), it falls back to `nativeTheme`.
- When the event fires, it calls `setTitleBarOverlay(overlay())` (not on macOS) and
  `setBackgroundColor(theme().bg)`. This is the same as the existing `nativeTheme` "updated"
  handler.
- In system mode the page's `theme-color` already tracks the OS, so the two sources agree.

## Edge cases

| Case | Expected |
|---|---|
| `localStorage` throws on read (private mode, blocked) | The theme follows the system, and no error appears in the console or UI. |
| `localStorage` throws on write | The choice applies for this session, and the next load is back on system. |
| Stored value is `"system"`, `"Dark"`, `""` or junk | The theme is treated as system, and nothing is rewritten until the user clicks. |
| The OS switches light/dark while dark or light is forced | Nothing changes in the page or the diagrams. |
| The OS switches while in system mode | Tokens recolour (CSS), the metas update, Mermaid diagrams redraw, and the desktop buttons follow. |
| Another tab changes the theme | This tab applies it within a moment, through the `storage` event. |
| Fast double or triple click | The final state wins. Stale Mermaid renders are dropped by `live`. |
| A diagram has a syntax error | The error view stays as it is. A theme change re-runs render and shows the same error. |
| SignIn / Enroll (no masthead) | The stored theme applies, and there is no control. |
| No JavaScript | System theme, as today. |
| Desktop: forced light on a dark OS (and the reverse) | The window buttons are legible on the masthead. |

## Tests that prove it

Web tests aren't run yet (#32), so the automated checks are the typecheck and the build. Keep
`readChoice`, `nextChoice` and `resolve` free of side effects at import time (listeners are added
lazily or behind a `typeof window` guard), so #32 can unit-test them.

Automated:
- `npm run typecheck --prefix web` passes.
- `npm run build --prefix web` passes.
- `npm run typecheck --prefix desktop` passes.

Manual checklist (record the results in the pull request):
1. Fresh profile with the OS in dark: the app is dark and the button says system. Click: dark, and
   `<html data-theme="dark">`. Click: light. Click: system, and the attribute is gone.
2. Reload after each step: the same mode, with no flash of the other theme (throttle the CPU in
   DevTools to check).
3. In DevTools → Application, delete `llacer.theme`, then set it to `junk`: the theme follows the
   system in both cases.
4. Block site storage in the browser: the button still switches the theme for the session, and
   there are no console errors.
5. Open a note with a ```` ```mermaid ```` block: each switch redraws it in matching colours without
   a "Drawing…" flash. System → dark on a dark OS doesn't redraw it.
6. In system mode, switch the OS theme: the page and the diagrams follow. In forced mode they don't.
7. Explore graph and the timeline river: node, legend and stream colours change with each switch.
8. Two tabs: a switch in one shows in the other.
9. Sign out (remote) or open `/enroll`: the stored theme is applied.
10. Phone width (≤ the `PHONE` breakpoint): the masthead still fits on its rows, and the button
    has a 32px target.
11. Screen reader / keyboard: Tab reaches the button, and Enter and Space cycle it. The announced
    label names the current and next modes.
12. Desktop app on Windows: with the OS dark, force light. The minimize, maximize and close symbols
    are dark on the light masthead. Back to system: they follow the OS again.
13. Android (TWA) or a PWA install: the status bar colour follows a forced theme.

## Risks

- **A flash of the wrong theme**, if the inline script and `theme.ts` drift apart. This is covered
  by comments in both places and by checklist item 2.
- **Invisible window buttons on the desktop app**, if `did-change-theme-color` doesn't fire as
  expected, for example because the metas carry `media` attributes. Mitigation: if testing shows
  Chromium ignores `content` changes on metas whose `media` doesn't match, `applyTheme` should
  remove the `media` attributes when a theme is forced and restore them for system. Check this
  first in step 6 of the plan. This is the main reason the risk is medium.
- **Mermaid redraw cost** on pages with many diagrams. Redraws happen only on a resolved-theme
  change, which is rare.
- **The module-level `theme` cache in Mermaid** racing with concurrent renders. Every render
  re-checks before rendering, and all concurrent renders want the same value.
- **Untested logic until #32 lands.** This is mitigated by keeping the module pure and by the
  manual checklist.
