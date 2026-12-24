# Design D4, phase 2: the Assistant pane

Follows [phase 1, the shell](design-d4-shell.md). **Built:** the chats are a pane on the right of every view instead of a view of their own (Converse). `web/src/Assistant.tsx` is the pane, `pane.ts` its place on this device, `chat.ts` the open chats, `drafts.ts` what's typed in each, `days.ts` the dividers, `AskBox.tsx` the top bar's "Jump or ask". Several chats answer at once (`src/server/jobs.ts`, `src/agent/worker.ts`). Tests: `web/test/assistant.test.tsx`, `web/test/shell.test.tsx`, `test/lanes.test.ts`, `test/api-engine.test.ts`.

**Overrides**
- **Converse as a view, its rail and its history sheet:** gone. `/` is Today. Ideas show in an empty chat; the history is the clock in the pane's header, archived ones included. There's no separate view of conversations.
- **The ask box at the foot of Today and Explore**, and its pill while a conversation on Today waits for an answer: there's one box, in the top bar, and the pane has a composer of its own. Enter while something waits still asks "Is this it?" first.
- **0033:** there's no "◉ Voice mode" pill. The header's wave button and the orb's long press start it.
- **One turn at a time** (the build plan's worker): see below.

**The pane**
- **It takes room from the view, never covers it.** 320 px at least, half the window at most, 440 px to begin with. The left edge drags, takes the arrow keys, and goes back to 440 px on a double-click. While dragging only a style changes; the app hears of it at the end.
- **Open, width and maximized are kept in localStorage** (`llacer.pane`), so per device. It starts hidden under 1100 px. Hidden, a 46 px strip has a dot: rose for an answer not seen, teal while one is coming.
- **Maximized hides the view but keeps it mounted.** Going anywhere, or a click on the view's own tab, brings it back. From 1100 px the things the chat touched show beside it, as Converse had them.
- **A chip** opens in Explore when Explore is showing, else in the peek sheet.
- **Explore beside the pane** puts the record under the drawing only when the view itself is narrow. (Until [phase 7](design-d4-views.md) it went by the window's width.)
- **Under 768 px it's a view at `/assistant`**, with a switcher instead of tabs. On a wide screen that address opens the pane beside Today.
- **Shortcuts:** Ctrl J, Ctrl T, Ctrl Tab. Browsers keep the last two for themselves, so there they work only in the desktop app.

**Chats**
- **Tabs are kept in sessionStorage first, then localStorage** (`llacer.chats`, ids only), so two windows don't fight over them. A tab is read from the server when it's opened, or right away if llacer is answering in it.
- **"Unseen" means not on screen:** another tab, or the pane hidden. It isn't kept across a reload.
- **A new chat replaces an unsent one**, unless something's typed or attached in it.
- **Archiving closes the tab.** Deleting asks first, with the cursor on Keep, and is off while llacer answers (the server says 409 too).
- **A reply belongs to the day its message was sent**, even when it came in after midnight. The divider counts the day's journal entries ([phase 3](design-d4-journal.md)).

**Turns side by side**
- **Lanes:** `LANE_NAMES` in `src/shared/api.ts`, and how many run at once in `LANES` in the worker: 3 for `chat`, 1 for `background` (the tag reviews), so background work never holds up a chat. A lane for research is one name, one number, and `jobs.add(…, "<lane>")`.
- **The queue, not the worker, keeps a conversation to one turn at a time.** Another conversation's turn passes one that waits.
- **A worker names itself** (`x-llacer-worker`): a turn it hands back while stopping isn't given to its own other polls. A turn whose worker hasn't been heard from for 30 seconds no longer holds its conversation.
- **Checked by reading:** usage is counted per turn, and API histories and Claude Code's files are per conversation, so engines share nothing between chats.
- **Two chats writing the same record** in the same few milliseconds could lose one change: the vault has no write lock. The web app beside a chat already had this, and tools read a record just before writing it, so none was added.
- **A browser opens at most six connections** to a server over HTTP/1.1, and each chat answering holds one. Three at once leave room; many more, or several windows, would need one shared stream.

**Not verified:** the desktop app itself (its shortcuts, and dragging the window by the new top bar); dictation in the pane (the test browser had no microphone).
