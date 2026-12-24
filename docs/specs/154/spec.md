---
issue: 154
type: Feature
risk: medium
files_touched:
  # Both options
  - web/src/TopBar.tsx
  - web/src/App.tsx
  - web/src/Settings.tsx
  - web/src/SettingsPages.tsx
  - web/src/app.css
  - web/src/shell.css
  - web/test/shell.test.tsx
  - web/test/settings.test.tsx
  - web/test/research.test.tsx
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
  - test/ai-settings.test.ts
  - docs/configuration.md
  - docs/remote-access.md
  - docs/ui-build-plan.md
  - docs/decisions/0154-settings-from-the-gear.md
  - SECURITY.md
  # Option B only
  - web/src/desktop.ts
  - web/src/main.tsx
  - web/src/router.ts
  - web/src/leaving.ts
  - web/src/lazyViews.ts
  - web/src/SettingsParts.tsx
  - web/src/SettingsWindow.tsx
  - web/test/desktop.test.tsx
  - desktop/src/main.ts
  - desktop/src/menus.ts
  - desktop/src/window-state.ts
  - desktop/README.md
  - test/desktop.test.ts
---

# Settings from the gear, and one AI page

## Goal

One click on the gear reaches Settings, and every choice about which Claude runs, how hard it thinks and when it
may spend API credits is on one page called AI.

## Owner decision: Settings in the desktop app

In a browser, Settings already takes the app's place at `/settings/<category>`. In the desktop app it's a separate
window. "Full-page settings" and "Eliminate the modal pop-up" can be read either way there. The dropdown goes in
both options.

| | A: keep the separate window | B: open inside the main window |
|---|---|---|
| The gear | Opens the Settings window | Settings fills the main window, with *‹ Back to llacer* |
| Tray and menu items | As today | Bring up the main window, on Settings |
| Looking at Settings and a chat side by side | Yes | No |
| Same as in a browser | No | Yes |
| Size and risk | Small: nothing in `desktop/` changes. Low risk | Larger: the window, menu commands and the recovery passphrase's warning change. Medium risk |

**Recommended: B.** It's the closest reading of "full-page", and it makes the desktop app and browser work the
same way. It reverses a deliberate choice in `docs/decisions/design-d4-settings.md` ("The desktop window isn't a
second app"), so it needs the owner's yes. The rest of this spec applies to both, except where it says *Option B*.

## Scope

1. The gear is a plain button that opens Settings.
2. The settings category Assistant becomes AI, with the id `ai`. `assistant` still opens it.
3. Research's model, effort and *Use API credits without Claude Code* move from the Research page to the AI page.
4. Texts and docs that say *Settings → Assistant*, or describe the gear's menu, are updated.
5. *Option B:* Settings opens inside the desktop app's main window, and the separate window is removed.

## Non-goals

- Renaming the chat pane, its `/assistant` address on a phone, or Appearance's *Assistant pane* row.
- Changing how or where any setting is stored. There's no server route, file format or migration in this change.
- Turning models on or off, or ordering them (#155, which builds on this page and should come after it).
- Changing the phone's More list, or adding AI to a phone's short Settings list.
- Rewriting old decision records.

## Behaviour

### The gear

- One press calls `openSettings()` with no category. The click event must not be passed on as the category.
- Nothing drops down. The button has no `aria-haspopup` or `aria-expanded`.
- With a newer version out, it keeps its dot, its accessible name `Settings (llacer X is available)` and its
  title `Settings: llacer X is available`. It still opens Settings on the first category, not on About.
- What the menu had, and where it is now:

| In the menu | Now |
|---|---|
| Theme | Appearance |
| Lock or unlock private data | The lock in the title bar, and Privacy and lock |
| Update to X… | About and updates, whose place in the list says *X is out* |
| Sign out (another device) | Devices; on a phone also More and the foot of the Settings list |

- `SettingsMenu` in `TopBar.tsx` is replaced by `SettingsButton({ update, onOpen })`. Styles only the menu used go.
  `.settings` (which places the dot) and `.settings-dot` stay.

### The AI category

- `CATEGORIES` has `id: "ai"`, `label: "AI"`, in the same place in the list. Its summary is still the chat model.
- `Settings` turns the id `assistant` into `ai` once, before it looks up either `current` or `elsewhere`. So the old
  address works in a browser, in the desktop app and in a narrow window, and a phone's "This is on the desktop app"
  names *Settings › AI*. The address itself isn't rewritten until another category is picked.

### Research's choices on the AI page

- The page has the chat's settings as they are, then a **Research** section with *Research model*, *Research effort*
  and *Use API credits without Claude Code*. Labels are in [design.md](design.md).
- They still save with `api.research.save` (`model`, `effort`, `use_api`), so values already in `research.json` show
  and are kept. An empty choice still saves `null`, and research then follows the chat's model and effort.
- The switch shows on the same condition as now: `r.use_api || (ai && ai.api_key !== "none")`. Saving a key makes it
  appear without a reload. It stays visible after the key is removed while it's on, so it can be turned off.
- The section is only there when `host.local` is true. Another device never sees it and never asks for research.
- A research error shows in the Research section and a chat settings error in the chat's part. Neither hides or
  disables the other. The two saves have their own busy state.
- While research loads, its section says so. If the default vault can't be researched (`unavailable`), the section is
  left out; the Research page already says why.
- The Research page keeps its sources, schedule and how sure it must be. Its *Claude* section is replaced by one line
  with a link to the AI page.
- The link goes through Settings' own `pick`, so it follows the same rules as the list. `Host` gets
  `openCategory(id: string): void` for it.

### Texts that name the page

- *Settings → Assistant* becomes *Settings → AI* in what people see (`src/shared/api.ts`, two errors in
  `src/agent/api.ts`), in code comments and test names, in `SECURITY.md` and in `docs/configuration.md`.
- The reason research gives when Claude Code isn't available (`src/server/research.ts`) ends "turn that on in
  Settings → AI."

### Option B: Settings in the desktop app's main window

- The gear, Ctrl + , the tray's *Settings…*, *Add a phone…* and *About and updates…*, and the menu's *Settings…* and
  *About llacer* all show Settings in the main window. If it's hidden or minimized, it comes up first; if it was
  never opened, it opens at that address.
- With the page already open, main sends it `settings:<category>`, as it sends other commands, and it doesn't reload.
  Chats, drafts and a call in progress carry on, as in a browser.
- *Settings…* while Settings is showing changes nothing. A command with a category goes to that category.
- *‹ Back to llacer* and Escape go back to the view it was opened from (Today if Settings was opened first).
- *New chat* from the menu while Settings is showing leaves Settings, then starts the chat.
- A reload at `/settings/...` stays on Settings, with the way back to the app. This includes the reload after an update.
- **The recovery passphrase that shows once is still protected.** Any command that would leave it asks first, with the
  question Settings uses now. A reload, or a tray item that loads another address, asks through the main window's
  `will-prevent-unload`. Closing the window only hides it, so nothing is lost and nothing is asked.
- `SettingsWindow.tsx`, `openSettingsWindow`, `settingsCategory`, `SETTINGS_SIZE` and `inWindow` go, with their tests.
  An existing `settings-window.json` is ignored, not deleted.

## Edge cases

- **An unknown category** still shows the first one. Only `assistant` has an alias.
- **An update and a phone:** More still has its own *Update to X…* row on the PC.
- **A narrow window on the PC** has the AI page with its Research section. A phone has neither.
- **Research can't be read, but the AI settings can:** the chat's part works, and the Research section shows the error.
- **The AI settings can't be read, but research can:** the Research section still works, as it does today.
- **A model set by hand in `research.json`** that isn't in the list must not look like the default. The list adds
  the saved value as its own choice, as `Pick` does for the chat's models. Today it shows as "Same as the Assistant".
- **Several vaults:** research's choices are saved for the default vault, while the chat's are for the whole PC. The
  section says so.
- **`LLACER_CLAUDE_MODEL` or `--model` fixes the chat's model:** research's own model can still be changed.
- *Option B:* choosing to keep the passphrase open cancels the page load. Main must catch the rejected `loadURL`.
- *Option B:* a second desktop command while the page loads goes to the last address asked for.

## Tests that prove it

Invented data only. `web/test/shell.test.tsx`:

- One click on the gear calls `onOpen` once, with no arguments, and no `dialog` appears.
- With an update, the button's name and dot say so; without one, there's no dot.
- The tests of the menu's theme, lock, update and sign-out go. Theme, lock, update and sign-out keep their existing
  tests on their own pages and `LockButton`.

`web/test/settings.test.tsx`:

- Both lists of names have *AI* where *Assistant* was, and the summary reads `AISonnet 5.5`.
- `open("assistant")` shows the AI page and marks AI in the list. On a phone it names *Settings › AI*.
- On the PC, *Research model* and *Research effort* show saved values, save through `api.research.save`, and save the
  default as `null`. `api.ai.save` isn't called.
- The API-credits switch: absent without a key, there with a key or when already on, and it saves `use_api`.
- From another device there's no Research section and `api.research.get` isn't called.
- Unavailable: no Research section, and the chat's settings still work.
- A failed research save shows its error and leaves *Model* usable. A failed research read leaves the chat's part usable.
- A failed AI read leaves the Research section usable.
- A saved research model that isn't in the list shows as itself.

`web/test/research.test.tsx`: the Research page has no model, effort or API-credits control, and its link asks for `ai`.

Server: `test/ai-settings.test.ts` keeps passing with only its names changed. The existing research tests keep passing,
which shows that storage didn't change.

*Option B:* `test/desktop.test.ts` keeps the menu's actions and drops the window's size and address tests.
`web/test/desktop.test.tsx` covers what a `settings:` or `new-chat` command does: from another view, from Settings, with
no category, and with a passphrase showing (stay and leave). `desktop/src/main.ts` has no unit tests, so plan.md has a
list to go through by hand.

Before the pull request: `npm run check` and `npm run web:build`. *Option B* also needs
`npm --prefix desktop run typecheck`.

## Risks

- **Losing a recovery passphrase (Option B, the most serious).** The warning is attached to the window that goes away.
  It has to move to the main window and cover menu commands, which don't unload the page.
- **Losing the way back (Option B).** `main.tsx` mounts Settings alone for any `/settings` address in the desktop app.
  If that stays, a reload leaves the main window without the app.
- **Controls with nearly the same name.** *Model* and *Research model* are now on one page. Distinct visible labels and
  the section's note tell them apart.
- **Showing research to another device.** The section must check `host.local`. The server also refuses these routes to
  other devices, and that doesn't change.
- **One click more for some things.** Theme and sign-out now take a page visit. The issue asks for this.
- **#155** changes the same page. Do this first.
