# Design: #154

No new visual style: every control already exists. Labels below are as the UI shows them.

## The title bar

`[vaults] [reminders] [lock] [gear] [assistant pane]`: same order, same icons.

| State | Gear | Accessible name | Press |
|---|---|---|---|
| Up to date | Plain | Settings | Opens Settings on General |
| A newer version | With the dot | Settings (llacer 0.3.0 is available) | The same; *About and updates* in the list says *0.3.0 is out* |

Nothing drops down in any state.

## Settings: the list

Under *This PC*: Vaults, Privacy and lock, **AI**, Research, Devices. AI keeps the chat model at its right, such as
*Sonnet 5.6*. From another device, Vaults and Research are left out, as now.

## Settings → AI

On the PC, with an API key saved:

```
AI
Which Claude answers your chats and does research, and when it may use API credits.

Claude Code (your subscription)
Ready.
Model  [Sonnet 5.5 (default)      v]   Effort  [Medium (default) v]
Search the web  [With my subscription only (default) v]

API key (fallback)
Used only while Claude Code isn't available. It spends API credits, so llacer asks
first in each conversation.
A key is saved on this PC. Remove it
Replace the key  [sk-ant-…              ]
[Save key]
API model  [Sonnet 5.5 (default)  v]   API effort  [Medium (default) v]

Research
For research into your default vault. The choices above are for your chats.
Research model                                    [Same as your chats v]
Research effort                                   [Same as your chats v]
Use API credits without Claude Code                                [off]
  While Claude Code isn't available, research goes on with your API key, which
  costs credits. Gmail and Calendar still need Claude Code.
```

The chat's part is unchanged. New or changed texts:

| Where | Text |
|---|---|
| Lead, on the PC | Which Claude answers your chats and does research, and when it may use API credits. |
| Lead, on another device | Which Claude answers, and how. They can only be changed on the PC llacer runs on. (unchanged) |
| Section heading | Research |
| Under the heading | For research into your default vault. The choices above are for your chats. |
| First row (was *Model*) | Research model |
| Second row (was *Effort*) | Research effort |
| Default choice (was *Same as the Assistant*) | Same as your chats |
| Switch and its note | Unchanged |

States of the Research section:

| State | Shows |
|---|---|
| Loading | The heading and *Loading…* |
| Couldn't be read | The heading and the error |
| Saving | Its own controls disabled; the chat's stay usable |
| Couldn't be saved | The error under its rows; the saved values stay |
| No API key, and the switch is off | The two lists, no switch |
| A saved model that isn't in the list | Its id, as an extra choice |
| Research unavailable, or another device | No section at all |

## Settings → Research

Sources, *When it runs* and *What it adds by itself* are unchanged. The *Claude* section at the end is replaced by one
line, with a link in the style of the other links in text:

> Its model, effort and use of API credits are in **Settings → AI**.

## The desktop app

Depends on the [owner's decision](spec.md#owner-decision-settings-in-the-desktop-app).

- **Option A:** the gear opens the separate Settings window, as *Settings…* in the menu did.
- **Option B:** Settings fills the main window. The top of the page is the title bar: *‹ Back to llacer*, then
  *Settings*, with the window's own buttons at the right. This is the browser's page. If something would leave a
  recovery passphrase that shows once, a reload or a tray item asks with a system dialog:

  > The recovery passphrase won't be shown again. Have you saved it?
  > [Keep it open] [Leave]

  A menu command that doesn't reload asks the same question the way Settings does now.

## User docs

- `docs/configuration.md`
  - *Settings*, first paragraph: one click on the gear opens it. Option A keeps the desktop app's own window; option B
    says it opens in the app's window there too.
  - The **Assistant** bullet becomes **AI**. It adds research's model, effort and use of API credits: on this PC only, in
    `research.json`, for each vault.
  - The **Research** bullet drops *its model and effort* and points to **AI**.
  - *Chat engines*: *Settings → Assistant* becomes *Settings → AI*.
- `docs/remote-access.md`: *Sign out* is in Settings → Devices (on a phone, also under More), not the gear's menu.
- `docs/ui-build-plan.md`: the theme is in Settings → Appearance only.
- `SECURITY.md`: *Settings → Assistant* becomes *Settings → AI*.
- `desktop/README.md` (option B): Ctrl + , opens Settings in the main window, and `settings-window.json` is no longer
  used.
