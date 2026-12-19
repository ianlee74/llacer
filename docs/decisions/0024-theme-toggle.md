# 0024: Theme toggle (system / dark / light)

Issue #24. **Built:** a masthead `iconbtn` after the lock chip cycles system → dark → light (half circle, moon, sun; `title`/`aria-label` name the current and next mode; no `aria-pressed`, since it's a three-way cycle). `web/src/theme.ts` owns the state: dark/light set `data-theme` on `<html>`, system removes it (never `data-theme="system"`, which Mermaid's fallback would read as light). Choice stored per device as `llacer.theme` (`dark`/`light` only; system deletes the key; junk reads as system), every access in try/catch. An inline script in `web/index.html` applies it before first paint, so SignIn/Enroll get it with no flash; it duplicates `theme.ts` and comments in both say to keep them in step.

**Decisions and why**
- **Shared module with `useSyncExternalStore`** instead of per-component `matchMedia` checks: one source of truth. Listeners (OS `prefers-color-scheme`, cross-tab `storage`) install lazily and nothing touches `window` at import, so #32 can unit-test it.
- **Listeners also start from `applyTheme`**, not only on subscribe, so SignIn/Enroll follow other tabs.
- **Both `theme-color` metas follow a forced theme** (same colour in both, so whichever `media` matches is right); in system mode each gets its own scheme's colour back. Needed for browser/PWA/TWA chrome and the desktop window buttons.
- **Mermaid redraws only when the resolved theme changes** (`[code, id, resolved]`), keeping the old SVG until the new one is ready. Each render uses its own id: Mermaid deletes any element with the render id, which would have removed the diagram on screen (and lost it after a fast triple click).
- **Graph and river: no code.** They colour through `var(--t-*)`; intentional fixed colours (QR, vault palette, photo backdrop) stay.
- **Desktop** (`desktop/src/main.ts`) follows the page's `theme-color` via `did-change-theme-color`, falling back to `nativeTheme`; otherwise a forced theme opposite the OS left the window buttons near-invisible.

**Turned down:** a control on SignIn/Enroll or a settings page (masthead is enough); syncing across devices or storing server-side (per-device by design); dropping/restoring meta `media` attributes (only needed if Chromium ignores `content` changes; unconfirmed); token changes; automated web tests (not wired up until #32).

**Not verified:** the spec's manual checklist (browser, Electron, TWA) was not run in the build; typechecks, web build and `npm test` passed.
