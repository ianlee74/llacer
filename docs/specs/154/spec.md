---
issue: 154
type: Feature
risk: medium
files_touched:
  - web/src/TopBar.tsx
  - web/src/App.tsx
  - web/src/Settings.tsx
  - web/src/SettingsPages.tsx
  - web/src/SettingsParts.tsx
  - web/src/SettingsWindow.tsx
  - web/src/leaving.ts
  - web/src/desktop.ts
  - web/src/main.tsx
  - web/src/router.ts
  - web/src/sync.ts
  - web/src/hooks.ts
  - web/src/voiceSetup.ts
  - web/src/app.css
  - web/src/shell.css
  - web/test/shell.test.tsx
  - web/test/settings.test.tsx
  - web/test/research.test.tsx
  - web/test/desktop.test.tsx
  - desktop/src/main.ts
  - desktop/src/menus.ts
  - desktop/src/window-state.ts
  - desktop/README.md
  - test/desktop.test.ts
  - test/ai-settings.test.ts
  - src/shared/api.ts
  - src/agent/api.ts
  - src/agent/claude-code.ts
  - src/agent/engine.ts
  - src/agent/prompts.ts
  - src/agent/worker.ts
  - src/core/api-key.ts
  - src/core/app-config.ts
  - src/server/ai-settings.ts
  - src/server/research.ts
  - src/server/run.ts
  - src/server/server.ts
  - docs/configuration.md
  - docs/remote-access.md
  - docs/ui-build-plan.md
  - docs/decisions/0154-settings-from-the-gear.md
  - SECURITY.md
---

# Settings from the gear, and one AI page

## Goal

One click on the gear opens Settings over the whole window, in a browser and in the desktop app. Every choice about
which Claude runs, how hard it thinks and when it may spend API credits is on one page called AI.

## Decision

The owner chose to open the desktop app's Settings inside its main window (option B, 2026-12-25; see
[intent.md](intent.md#questions-answered)). This overrides two choices in `docs/decisions/design-d4-settings.md`:
the gear's menu, and the desktop app's separate Settings window. Decision record 0154 says so.

## Scope

1. The gear is a plain button that opens Settings.
2. Settings opens inside the desktop app's main window, and the separate window is removed.
3. The settings category Assistant becomes AI, with the id `ai`. `assistant` still opens it.
4. Research's model, effort and *Use API credits without Claude Code* move from the Research page to the AI page.
5. Texts and docs that say *Settings → Assistant*, or describe the gear's menu or the Settings window, are updated.

## Non-goals

- Renaming the chat pane, its `/assistant` address on a phone, or Appearance's *Assistant pane* row.
- Changing how or where any setting is stored. There's no server route, file format or migration in this change.
- Turning models on or off, or ordering them (#155, which builds on this page and comes after it).
- Changing the phone's More list, or adding AI to a phone's short Settings list.
- Rewriting old decision records.

## Behaviour

### The gear

- One press calls `openSettings()` with no category. The click event must not be passed on as the category.
- Nothing drops down. The button has no `aria-haspopup` or `aria-expanded`.
- With a newer version out, it keeps its dot, its accessible name `Settings (llacer X is available)` and its
  title. It still opens Settings on the first category, not on About.
- `SettingsMenu` in `TopBar.tsx` is replaced by `SettingsButton({ update, onOpen })`. Styles only the menu used go.
  `.settings` (which places the dot) and `.settings-dot` stay.
- What the menu had, and where it is now:

| In the menu | Now |
|---|---|
| Theme | Appearance |
| Lock or unlock private data | The lock in the title bar, and Privacy and lock |
| Update to X… | About and updates, whose place in the list says *X is out* |
| Sign out (another device) | Devices; on a phone also More and the foot of the Settings list |

### Settings in the desktop app

- It's the browser's Settings: a view of the app at `/settings/<category>`, with *‹ Back to llacer*. Chats, drafts and
  a call in progress carry on while it shows.
- The gear, Ctrl + , the tray's *Settings…*, *Add a phone…* and *About and updates…*, and the menu's *Settings…* and
  *About llacer* all open it in the main window. A hidden or minimized window comes up first.
- With the page loaded, main sends it the existing `settings:<category>` command, and nothing reloads. With no page
  loaded, main opens the `/settings` address instead.
- *Settings…* while Settings is showing changes nothing. A command with a category goes to that category, replacing
  the step in history as the list does.
- *‹ Back to llacer* and Escape go back to the view Settings was opened from. After a reload on Settings, or if
  Settings was the first thing opened, that's Today.
- *New chat* while Settings is showing goes back to that view, then starts the chat.
- With a dialog open (`aria-modal`), a settings command brings the window up and changes nothing else, as Ctrl + , does
  in a browser. *New chat* does the same while Settings is showing. Nothing typed in a dialog is lost.
- `/settings` addresses load the whole app, so a reload there (also the one after an update) keeps the way back.
- `SettingsWindow.tsx`, `SettingsAlone`, `openSettingsWindow`, `settingsCategory`, `SETTINGS_SIZE` and `inWindow` go. An
  existing `settings-window.json` is ignored, not deleted.

### The recovery passphrase that shows once

Making a vault shows its recovery passphrase once, in Settings → Vaults. Losing it can make private entries unreadable,
so every way of leaving asks first: *The recovery passphrase won't be shown again. Have you saved it?*

| Way of leaving | Who asks |
|---|---|
| Another category, *‹ Back to llacer*, Escape | Settings, as now |
| A settings command with another category, *New chat* | The page, with the same question |
| Back in history (a mouse's Back button) | The page. Staying puts the address back |
| A reload, or an item that loads an address (*Journal now*, *Unlock…*, a notification) | Main, from `will-prevent-unload` on the main window |
| Closing the window | Nobody: it only hides, and the passphrase is still there |
| Quitting llacer | Nobody, as now |

- The check moves out of `Settings.tsx` into `leaving.ts`, so all of these use the same one.
- Back isn't checked today. The Settings window had no history to go back through, but the main window has, so this
  is needed to keep the desktop app as safe as it was. A browser on the PC gets it too.
- Main shows the window before it loads an address in it. Otherwise its question would be about a hidden window.

### The AI category

- `CATEGORIES` has `id: "ai"`, `label: "AI"`, in the same place in the list. Its summary is still the chat model.
- `Settings` turns the id `assistant` into `ai` once, before it looks up either `current` or `elsewhere`. So the old
  address works at any width, and a phone's "This is on the desktop app" names *Settings › AI*. The address itself
  isn't rewritten until another category is picked.

### Research's choices on the AI page

- The page has the chat's settings as they are, then a **Research** section with *Research model*, *Research effort*
  and *Use API credits without Claude Code*. Labels are in [design.md](design.md).
- They still save with `api.research.save` (`model`, `effort`, `use_api`), so values already in `research.json` show
  and are kept. An empty choice still saves `null`, and research then follows the chat's model and effort.
- The switch shows on the same condition as now: `r.use_api || (ai && ai.api_key !== "none")`. Saving a key makes it
  appear without a reload. It stays after the key is removed while it's on, so it can be turned off.
- The section is only there when `host.local` is true. Another device never sees it and never asks for research.
- The chat's part and the Research section load, fail and save on their own. Neither hides or disables the other, and
  each shows only its own error. That needs their read errors kept apart: today every read shares `data.error`.
- If the default vault can't be researched (`unavailable`), the section is left out. The Research page says why.
- The Research page keeps its sources, schedule and how sure it must be. Its *Claude* section is replaced by one line
  with a link to the AI page.
- The link goes through Settings' own `pick`, so it follows the same rules as the list. `Host` gets
  `openCategory(id: string): void` for it.

### Texts that name the page

- *Settings → Assistant* becomes *Settings → AI* in what people see (`src/shared/api.ts`, two errors in
  `src/agent/api.ts`), in code comments and test names, in `SECURITY.md` and in `docs/configuration.md`.
- The reason research gives when Claude Code isn't available (`src/server/research.ts`) ends "turn that on in
  Settings → AI."

## Edge cases

- **An unknown category** still shows the first one. Only `assistant` has an alias.
- **A command while the first page is still loading:** signing in finishes first, then the last address asked for
  opens. Loading over the sign-in link could otherwise leave the window signed out.
- **Staying on the passphrase cancels the load**, which makes `loadURL` reject. Main catches it.
- **The window's title** follows the page, so the taskbar says *General · llacer settings* while Settings shows.
- **A narrow desktop window** shows the list first, then a page over it, as a narrow browser window on the PC does.
- **Voice needs setting up:** dictating or starting a call opens Settings → Voice in place of the view, as in a browser.
- **Research can't be read, but the AI settings can,** or the other way round: the part that was read works.
- **A model set by hand in `research.json`** that isn't in the list must not look like the default. The list adds
  the saved value as its own choice, as `Pick` does for the chat's models. Today it shows as "Same as the Assistant".
- **Several vaults:** research's choices are saved for the default vault, the chat's for the whole PC. The section
  says so.
- **`LLACER_CLAUDE_MODEL` or `--model` fixes the chat's model:** research's own model can still be changed.

## Tests that prove it

Invented data only. `web/test/shell.test.tsx`:

- One click on the gear calls `onOpen` once, with no arguments, and no `dialog` appears.
- With an update, the button's name and dot say so; without one, there's no dot.
- The menu's own tests go. Theme, lock, updates and sign-out have tests on their pages and on `LockButton`.

`web/test/settings.test.tsx`:

- Both lists of names have *AI* where *Assistant* was, and the summary reads `AISonnet 5.5`.
- `open("assistant")` shows the AI page and marks AI in the list. On a phone it names *Settings › AI*.
- *Research model* and *Research effort* show saved values, save through `api.research.save`, and save the default as
  `null`. `api.ai.save` isn't called.
- The API-credits switch: absent without a key, there with a key or when already on, and it saves `use_api`.
- From another device there's no Research section and `api.research.get` isn't called.
- Unavailable: no Research section, and the chat's settings still work.
- A failed research save or read shows its error once and leaves *Model* usable. A failed AI read leaves the Research
  section usable.
- A saved research model that isn't in the list shows as itself.
- The existing passphrase test still passes, now through `leaving.ts`.

`web/test/research.test.tsx`: the Research page has no model, effort or API-credits control, and its link asks for `ai`.

`web/test/desktop.test.tsx` (new):

- `settings:` and `settings:about` from another view and from Settings; `new-chat` from Settings and from another view.
- The same commands with a passphrase showing, both staying and leaving, and with a dialog open.
- Back in history with a passphrase showing: staying keeps the route and the address, leaving goes back. Without a
  passphrase nothing is asked.

`test/desktop.test.ts` keeps the menu's actions, and drops the Settings window's size and address tests.
`test/ai-settings.test.ts` changes only its names. The server's research tests pass unchanged, which shows that
storage didn't change.

`desktop/src/main.ts` has no unit tests, so [plan.md](plan.md#6-one-window-in-the-desktop-app) has a list to go through
by hand. The build must say in the pull request which items it couldn't check.

Before the pull request: `npm run check`, `npm run web:build` and `npm --prefix desktop run typecheck`.

## Risks

- **Losing a recovery passphrase (the most serious).** The warning is attached to the window that goes away, and the
  main window can be left in ways the Settings window couldn't. The table above lists them all.
- **Losing the way back.** `main.tsx` mounts Settings alone for any `/settings` address in the desktop app. If that
  stays, a reload leaves the main window without the app.
- **Little automated cover for `main.ts`.** Showing, loading and the system dialog are only checked by hand.
- **Settings and a chat can't be seen side by side** in the desktop app any more. The owner accepted this.
- **Controls with nearly the same name.** *Model* and *Research model* are now on one page. Distinct visible labels and
  the section's note tell them apart.
- **Showing research to another device.** The section must check `host.local`. The server also refuses these routes to
  other devices, and that doesn't change.
- **Merge conflicts.** #156 and #157 may touch the same settings pages. Neither has to come first. #155 comes after.
