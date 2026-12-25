# Intent: #154

Settings: open from the gear, rename Assistant to AI, move research's AI choices there.
Split from #153 (its items 1, 2 and 6). This is the intent in the issue's body, updated with the owner's answer.

## What was asked

> 1. When you press the gear icon in the title bar, it should open full-page settings instead of the current dropdown. The theme selector is already available on the Appearance tab of the Settings page. Unlock private data is already available through another icon on the title bar, so we don't need to duplicate it here. Eliminate the modal pop-up.
>
> 2. Change the "Assistant" section to be "AI".
>
> 6. Research also has questions about AI models and when to use API credits. That needs to be combined into the AI page.

## Type and goal

Feature: it simplifies settings that already work. Today the gear opens a small menu that repeats the theme and
lock controls, so reaching Settings takes a second click. AI choices are divided between the Assistant and
Research pages.

## Agreed

- One click on the gear opens Settings, with no dropdown.
- In the desktop app, Settings opens inside the main window, full-page, as in a browser. The separate Settings
  window is removed.
- Theme stays in Appearance, and the title bar lock still works.
- The update dot stays on the gear, and updating is still reachable in About and updates.
- Remote devices can still sign out (Devices has this).
- The category reads AI, and old `/settings/assistant` links still work.
- Research's model, effort and API-credit controls appear only on the AI page, and saved values are kept.
- Research settings stay limited to the PC llacer runs on.
- The chat pane keeps the name Assistant.

## Questions, answered

1. **Should the desktop app open Settings inside its main window instead of a separate one?** Yes. The owner was
   asked to choose between A (keep the separate window) and B (inside the main window), and answered **B** on the
   issue on 2026-12-25.
2. **Does the chat pane, also called Assistant, keep its name?** Yes. The same question said it would unless the
   owner said otherwise, and the answer didn't.

No questions are open.
