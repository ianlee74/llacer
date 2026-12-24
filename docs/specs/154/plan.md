# Plan: #154

Steps 1 to 4 are the same for both options in [spec.md](spec.md#owner-decision-settings-in-the-desktop-app). Steps 5
and 6 are for option B only. Step 7 is for both. Run a single web test file with
`npm --prefix web test -- test/<file>`.

## 1. Make the gear a button

Files: `web/src/TopBar.tsx`, `web/src/App.tsx`, `web/src/app.css`, `web/src/shell.css`, `web/test/shell.test.tsx`

- Replace `SettingsMenu` with `SettingsButton({ update, onOpen }: { update?: string; onOpen(): void })`. Call it with
  `onClick={() => onOpen()}`. Keep the `.settings` wrapper, the dot, the name and the title.
- Remove `THEMES` and the imports of theme and React state that nothing else in `TopBar.tsx` uses. Update the comments
  at the top of the file.
- In `App.tsx`, render `<SettingsButton update={ctx?.update} onOpen={() => openSettings()} />`. `signOut` and
  `toggleLock` are still used elsewhere.
- In `app.css`, remove `.settings-menu` (with its media query), `.settings-row`, `.settings-name` and
  `.settings-links`. Keep `.settings`, `.settings-dot` and `.settings-pane`. In `shell.css`, take `.settings-menu` out of
  the no-drag rule.
- Replace the `SettingsMenu` tests with the gear's, and remove the `setChoice` and `KEY` imports if they're unused.

Check: `npm --prefix web test -- test/shell.test.tsx`, `npm run web:typecheck`, and no match for
`settings-menu|SettingsMenu|settings-links|settings-row|settings-name` in `web/`.

## 2. Rename the category

Files: `web/src/Settings.tsx`, `web/src/SettingsPages.tsx`, `web/test/settings.test.tsx`

- Rename the entry to `id: "ai"`, `label: "AI"`, and `AssistantPage` to `AiPage`. Use the lead in
  [design.md](design.md).
- Add `const RENAMED: Record<string, string> = { assistant: "ai" }`. In `Settings`, work out the wanted id once and use
  it for both `current` and `elsewhere`. Use an own-property check, since the id comes from the address.
- Update the names and summary in the tests. Open `ai` in the page tests, and add the old link's tests.

Check: `npm --prefix web test -- test/settings.test.tsx`.

## 3. Move research's choices

Files: `web/src/SettingsPages.tsx`, `web/src/Settings.tsx`, `web/test/settings.test.tsx`, `web/test/research.test.tsx`

- Take `save`, `busy` and `error` out of `ResearchPage` into a hook, `useResearchSave(host)`. The Research page and the
  new section each call it.
- Make `AiPage` render the chat's settings (today's `AssistantPage` body, with its own `Waiting`) and then
  `ResearchAi`, so neither waits for the other.
- `ResearchAi` returns nothing unless `host.local`, or when `r.unavailable` is set. While `r` is missing it shows its
  heading and `Waiting`. Otherwise it shows the three rows, moved as they are apart from their labels, and the extra
  option for a saved model that isn't in `MODELS`.
- Remove the *Claude* section from `ResearchPage`, and add the line with the link.
- Add `openCategory` to `Host`, set to `pick` in `Settings`. `host` is built before `pick`, so pass a function that calls
  it, or move `host` down.
- Add the tests listed in the spec. The settings tests need a full research view (the one in `research.test.tsx` shows
  the shape), and the hosts built by hand in `research.test.tsx` need `openCategory`.

Check: `npm --prefix web test -- test/settings.test.tsx test/research.test.tsx`, and `npm run web:typecheck`.

## 4. Update the texts

Files: `src/shared/api.ts`, `src/agent/api.ts`, `src/agent/claude-code.ts`, `src/agent/engine.ts`,
`src/agent/prompts.ts`, `src/agent/worker.ts`, `src/core/api-key.ts`, `src/core/app-config.ts`,
`src/server/ai-settings.ts`, `src/server/research.ts`, `src/server/run.ts`, `src/server/server.ts`,
`test/ai-settings.test.ts`, `SECURITY.md`

- *Settings → Assistant* becomes *Settings → AI*. Only strings, comments and test names change.
- In `src/server/research.ts`, name the page in the reason for not running.

Check: no match for `Settings → Assistant` outside `docs/specs/`, and `npm test` passes.

## 5. Option B: the page takes the desktop app's commands

Files: `web/src/App.tsx`, `web/src/desktop.ts`, `web/src/leaving.ts` (new), `web/src/Settings.tsx`, `web/src/main.tsx`,
`web/src/router.ts`, `web/src/lazyViews.ts`, `web/src/SettingsParts.tsx`, `web/src/SettingsWindow.tsx` (deleted),
`web/test/desktop.test.tsx` (new), `web/test/settings.test.tsx`

- Move `losing` and `mayLeave` out of `Settings.tsx` into `leaving.ts`, so `App` can ask too without loading Settings.
- `openSettings` no longer checks `inDesktopApp()`. Remove `openSettingsWindow`.
- Put what a command does in a function that takes the route and callbacks, so it can be tested without mounting `App`:
  - `settings:` with no category does nothing on Settings, and opens Settings elsewhere.
  - `settings:<category>` goes there, after `mayLeave()` when it would leave another category.
  - `new-chat` on Settings asks `mayLeave()`, goes back to the view before, then starts the chat.
  - The zoom commands stay as they are.
- In `main.tsx`, always mount `App` (or `Enroll`), and remove `SettingsAlone`.
- Remove `inWindow`, `SettingsWindow.tsx` and its export, and update the comments that mention the window.
- Leave `App`'s own Ctrl + , skipped in the desktop app: the menu has that key.

Check: `npm --prefix web test`, `npm run web:typecheck`, `npm run web:build`.

## 6. Option B: one window in the desktop app

Files: `desktop/src/main.ts`, `desktop/src/menus.ts`, `desktop/src/window-state.ts`, `test/desktop.test.ts`,
`desktop/README.md`

- `openSettings(category)` sends `settings:<category>` to a loaded main window after showing it. Otherwise it calls
  `show()` with the `/settings` address. `page()` can do both.
- Remove `settingsWin`, `SETTINGS_FILE`, `SETTINGS_SIZE`, `settingsCategory`, and their uses in `page`, `followTheme` and
  `setWindowOpenHandler`.
- Attach `will-prevent-unload` to the main window, with the same question. The second button reads *Leave*, since the
  window doesn't close. Catch the rejection when a cancelled `loadURL` ends.
- Don't ask while quitting: `quit()` ends the app without closing its windows, as now.
- Update `test/desktop.test.ts` and the README's *The window* and app files paragraphs.

Check: `node --test test/desktop.test.ts`, `npm --prefix desktop run typecheck`. Then start the app from the checkout
with `LLACER_DATA` and `PORT` set to a scratch folder and a free port, on a demo vault, and go through this list:

1. The gear, Ctrl + , and each tray and menu item open the right category. Try them with the window showing, hidden,
   minimized, and never opened (`--hidden`).
2. Start typing in a chat, open Settings and go back: the text is still there.
3. Reload on Settings (Ctrl + R): *‹ Back to llacer* still works.
4. Make a vault, and with its recovery passphrase showing try *New chat*, *About and updates…*, *Journal now* and a
   reload. Each asks, and staying keeps the passphrase. Closing the window and opening it again keeps it too.
5. The window can be dragged by the top of Settings, and its buttons don't cover anything.

## 7. Docs and the full check

Files: `docs/configuration.md`, `docs/remote-access.md`, `docs/ui-build-plan.md`,
`docs/decisions/0154-settings-from-the-gear.md` (new)

- Make the changes listed in [design.md](design.md#user-docs).
- The decision record says what it overrides in `design-d4-settings.md`: the gear's menu, and for option B the separate
  desktop window. It also says which option the owner picked. Leave the old records as they are.

Check: `npm run check`, `npm run web:build` and `npm run check:private` pass. Look at the AI page and the gear in dark
and light, in a wide and a narrow window, and once from another device or with a remote context.
