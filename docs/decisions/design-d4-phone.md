# Design D4, phase 8: the phone app

From the approved desktop redesign (mockups "D4", the phone's Today and a chat). **Built:** a phone gets a shell and screens of its own (`web/src/phone/`) instead of the desktop layout squeezed: a header with the view's title, search and the lock, the view, and five places at the thumb: Today, Assistant, People, Health, More. Tests: `web/test/phone.test.tsx`.

**What's left out, and why.** The owner decided on 2026-12-23 that the phone is a reduced app, and approved this list then and on 2026-12-24. Everything else a phone could do before, it still does.

| Left out | What there is instead |
|---|---|
| Research | What it added is in the journal |
| Settings › Vaults, and every page but Appearance, Notifications, Voice, Privacy and lock | Which vaults are read is still picked under More |
| Explore's river, timeline, constellation, places and tags (with merging) | Search opens any record |
| People › Threads and Drift | Family, and Trace a day at a time |
| Health › Plan and Foods | Day, Trends and Goals; the day's plan is checked off next to the to-dos |
| Projects' page editor, templates and History | The list, + New project, and a project's overview, to-dos and pages to read |

An old link to one of these says "This is on the desktop app", with a button to the nearest thing there is.

**Overrides**
- **[Phase 1](design-d4-shell.md)** and **[phase 2](design-d4-assistant.md):** the Assistant is no longer a tab of the top bar on a phone. The phone has no top bar.
- **[Phase 5](design-d4-settings.md):** a phone's Settings opened its list for a page it doesn't have. Now it says where that page is.

**Decisions and why**
- **What gets it:** any window under 768 px, and a phone held sideways (touch, with a screen under 500 px on one side). The query is `PHONE` in `web/src/hooks.ts`; `journal.css` and `settings.css` repeat it. A narrow window on the PC gets it too, but there the left-out screens say to widen the window, and Settings keeps its full list.
- **Today is two pages.** The journal is over the ask bar; the reminder, plan and to-dos are a tap away (`/today?show=todos`), because a phone has no room for both. What's sent from the ask bar goes to the Assistant, and the view follows it there.
- **A check-in and a talk about a flag are chats** in the Assistant, since there's no panel beside the journal. `/?journal`, which a reminder opens, lands in today's check-in, the same one all day.
- **"+ Write an entry" on a project is a chat** that starts with "What happened on …?" and tells llacer which project to file it under. What's told may be added to an entry that already covers it.
- **Private entries on a locked day are one row, with no time and no number,** as [phase 3](design-d4-journal.md) has it. The phone mockup showed a time.
- **The voice button is a plain teal one,** as in the mockup, not the logo. A tap dictates and holding it opens voice mode, as before.
- **The keyboard:** Android makes the page shorter (`interactive-widget=resizes-content`, which tablets get too). An iPhone lays the keyboard over it, so there the shell takes the height of the visual viewport. While typing, the places and the rows around the journal step aside.
- **Back closes what's open first** (search, a sheet, voice mode, the history list), then goes back a view. An open layer adds one step to the browser's history, marked as such (`phone/back.ts`).
- **A phone doesn't load what it hasn't got.** Research, Explore, Projects' editor, Health's plan and foods, and the time strip are one part and Settings another (`web/src/lazyViews.ts`). A wide window loads both before it draws, so nothing flashes, and asks the service worker to keep them for offline. A phone starts with 239 kB of script instead of 294 kB (gzipped). Its styles aren't split.
- **The styles are all under a class only a phone's shell has** (`phone.css`), so they can't reach the desktop layout.
- **What went with those views:** a record's "On the timeline" and its tags as links, a project's "+ Page" and the bars of its sparkline as links to a week, food names as links, and the river's "interview me about this gap". Asking for an interview in a chat still works.
- **Changed on tablets too:** the plan's skip button always shows on a touch screen. It used to show only under a mouse.

**Not verified:** a real phone. The keyboard was tried by making the window shorter and in tests, not with a real one; the same goes for the notch, installing it, sharing, the camera and notifications. The Android project wasn't built (it needs JDK 17), and nothing in it changed but the README.
