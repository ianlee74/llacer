# Design D4, phase 3: any chat journals by itself

Follows [phase 2, the Assistant pane](design-d4-assistant.md). **Built:** every chat is potentially a journal session. llacer recognizes what belongs in the journal (what happened, and plain thoughts and ideas), saves it at once under the day it's about, and shows it as a card. Prompt: `src/agent/prompts.ts`. Cards: `web/src/JournalCard.tsx`, `journal.ts` (state shared with Today), `JournalEditor.tsx`, `journal.css`; their facts: `src/server/entry-facts.ts`, `tool-events.ts`. Taking out and putting back: `src/core/vault.ts`, `src/server/work.ts`. Tests: `test/journal-cards.test.ts`, `test/server.test.ts`, `web/test/journal.test.tsx`.

**Why:** a forgotten confirm loses an entry; one too many is a click to take out.

**Overrides**
- **Draft, then approve** (the build plan's Drafts, *docs/ui-build-plan.md*): not in the chat. No draft, no "Save it?", no question about dates. A draft is still shown when it's asked for, and in "Review with llacer" on a draft that's already open. How to write one is a guide (`GUIDES.drafts`) that comes with that review, so other chats don't carry it.
- **0025:** a spoken turn saves at once too: no read-back, no silence that confirms, no `<!-- llacer:confirm-save -->`. ([Phase 4](design-d4-voice.md) removed the countdown's code.)
- **0030:** an entry moved to another day leaves the day it was on, unless it was written that day. Then it stays, under "By entry".
- **"+ Write an entry" on Today:** gone. The last row ("Now · What happened, or what's on your mind?"), N and a click on a to-do go to the assistant's composer. Projects keeps its own editor.

**What's journaled**
- **Unsure means save.** Questions, requests, looking things up and corrections to records aren't journaled.
- **More about something already journaled is appended to that entry**, not saved as a new one.
- **Both dates are kept:** `occurred` and `created`. A day that's vague is resolved without asking, and the reply says which day it took when that could be wrong.
- **They're the user's own words**, so no `review` or `confidence`.
- **Private** as before: all of it when the user says so or it's all sensitive, else the sensitive part in place.

**The cards**
- **One per entry in a reply.** What the same reply fills in afterwards (people, moments) is part of it. Other changes stay chips.
- **Facts come with the tool call that saved it.** Turns stored before this ask `GET /api/refs`, which also says when an entry is gone, or an addition is. A private entry saved while locked can't be read back, so its card is made of the call's own values.
- **An addition's card shows how it starts**, never the words of a private part, and nothing for a private entry.
- **"Don't journal" has one path for each kind.** An entry goes to the trash, private and locked ones too (moved unread). An addition is taken out alone, with the moments, people and logs that came with it. **Undo** puts an entry back whenever (also after a reload); an addition only in the page that removed it, and not over a later change (409).
- **Every append keeps the version before it**, and each addendum has a time of its own. That's what lets one be taken out exactly.
- **The day divider counts** entries made in that chat that day and still there; additions don't count.
- **"Journal this" shows only under a message whose reply saved nothing**, and stays in the same chat.

**Today**
- **By entry** is what's about the day, plus what the user wrote that day about another (it says which). What research wrote is left out of the second group, or a backfill would fill the day. **By when it happened** has only the day's own.
- **"new"** marks what a chat added since the page opened, and "2 new from your chat" counts what shows. Both clear when you leave the day, or Today. They aren't kept across a reload.
- **Private entries while locked** (changed in phase 7): one rose row for the day, "Private entries here. Unlock to see them.", the same before and after a reload. The owner approved it on 2026-12-24 as the one exception to CONTRIBUTING.md's rule.
  - The server says one yes or no per day asked for (`has_private` in `GET /api/work/today`): not how many, when, what kind, or in which vault.
  - It goes by the day the entry is about, which its file's name has. An entry written today about last Tuesday marks last Tuesday. One dated only to a month or a year marks that period's first day, since a file name doesn't say how sure the date is.
  - It takes the place of the row for a private entry just saved in this page, and of the "Private entries aren't shown while locked" line that showed on every day.
  - The time spine and Explore are as they were: they don't say which days.

**Known differences**
- **The skills used outside the app** (`skills/journal`, `journal-private`, `journal-today`) still show a draft and wait. The app adapts their text for its chat (`chatSkill` in `prompts.ts`, which fails loudly if the lines it replaces change).
- **`GET /api/refs` says which of the ids it's asked about are gone** (`gone`). For a private entry while locked, someone who already has its id can tell it exists; `GET /api/work/entries/<id>` already answered 423 or 404 for that.
- **"Private entries weren't included"** no longer shows for `prepare_entry`: it only looks for what an entry goes with, and would say so on most saves.
