---
name: todo
description: The To Do list in the user's llacer second brain - questions llacer needs answered, tasks the user gives themselves, and gaps in the journal story to fill in later. Use when the user says "remind me to...", "add a to-do", "I need to remember to...", "what's on my list", "what do you need from me", "review questions", "answer your questions", or wants to mark something done.
---

# todo

The To Do list holds three kinds of item. Each one is a markdown file under `todos/`,
using the `llacer` MCP tools.

| `todo_type` | What it is | Who raises it |
|---|---|---|
| `question` | llacer needs the user's answer to get something right (who, when, where, which). It links to the data it's about so the answer can be applied. | usually research (`author: "agent"`) |
| `task` | Something the user needs to do. | the user (`author: "me"`) |
| `gap` | A missing part of the journal story to fill in later, optionally a period (`gap_from`/`gap_to`). | the user, or llacer when it notices one |

Start with `get_context`. Its `todos` field shows open counts and how many are due.

## Add an item
1. Work out the type from what they said:
   - "remind me to…" or "I need to…" → `task`
   - "remind me to take my meds/vitamins every…", or a meal or workout on a schedule → not a
     to-do: it's a Health plan (`plan_list`, then `plan_set`), which Today lists under Plan.
   - "I should write about…" or "fill in what happened in…" → `gap`
2. Write a `title` that stands on its own months from now: "Call the dentist's office
   about the referral", not "call them".
3. Resolve relative dates ("Friday", "next month") against `get_context.now`.
   - Set `due` only when they give one or clearly imply it.
   - Set `priority` only when they signal it: `P0` ("!!!", do today: it goes to the top of the
     list whatever the due date), `P1` (urgent, do first), `P2`, `P3` (some day). Most items
     have none.
   - "every 6 months", "each year", "monthly" → also set `repeat` ("6 months", "1 year",
     "1 month"). A repeating item needs a `due` date: the first time it should come up.
     Resolving it opens the next one automatically. The daily journal catch-up announces
     due items, so recurring reminders come up there.
4. Link what it's about when the link is obvious:
   - `about_entries` / `about_events` (`<entry-id>#e1`)
   - `about_topics` (people, projects, places). Use `find_topic`.
5. Call `add_todo` with `author: "me"` and `origin: "manual"` (or `"journal"`).
   Confirm in one line. Don't show a draft for a simple task.
6. If the result says `created: false`, the item already existed. Say so.

A draft's unchecked `- [ ]` items (`list_drafts`) become to-dos when it's appended
(`append_draft`), so don't add them again with `add_todo`. So do new `- [ ]` items added to an
entry by `edit_entry` or `append_to_entry` (and by the web editor's Done), and `/remind <when>
<text>` lines become tasks due then. One already made isn't made again, even once it's done,
dismissed or deleted, and nothing is taken from private entries or `<private>` parts. Ticking a
line doesn't close its to-do: resolve the to-do itself. "Start notes on this task" opens a
draft (`create_draft`) titled after the to-do, with its project, as the web app's ✎ does.

For a longer session that also explores empty stretches of the timeline and people with
no known relationship, use **interview-me**.

## Show the list
- `list_todos` returns open items: due ones first, then by priority, then oldest. With
  `sort: "order"` it follows the user's own order (they drag items in the Projects view;
  `reorder_todos` sets it). A project's to-dos are the ones about it (`about: <project slug>`).
  - Filter with `todo_type`, `about`, `due_before` and `author`.
  - `status: "all"` includes finished items.
- Group the list by type: **Questions for you**, **Tasks**, **Gaps to fill**.
- Show each item's due date, and say what each question is about (entry title and date).

## Flagged items
A to-do added in the web app is looked over once, in the background, as soon as it's added:
llacer fills in the due date, project, priority, repeat and linked people its words give, and
tidies the title. What it would have asked goes in `flags` (a red ⚑ in the web app) and in the
item's notes, under "⚑ Questions from llacer:". Saving the to-do in the web app's editor clears them.
- When you list items, mention an item's flags.
- If the user answers one in chat, apply it with `update_todo` and pass the remaining `flags`
  (`[]` once they're all dealt with).
- To raise a question about a to-do yourself, pass it in `flags` too. Each new flag is added to
  the notes for you, so don't also put it in `append_details`.

## Review questions (answering what llacer asked)
Go through open questions (`list_todos({todo_type: "question"})`) **one at a time**.
1. `read_todo` for the context, then `read_entry` / `read_topic` for whatever it links to.
2. Ask the question plainly. Offer its `options` if it has them, and say what will change
   once it's answered.
3. **Apply the answer to the data it's about** with the existing tools:
   - wrong or missing date, people or place → `update_entry_meta`, or `update_event` for `<entry>#eN`
   - more detail → `append_to_entry` (or `edit_entry` when the text was wrong; the old
     text is kept)
   - who someone is → `find_topic`, then `upsert_topic`; add them to the entry's `people`
   - a draft that's now confirmed → `update_entry_meta({review: "approved"})`
   - a draft that turns out to be wrong or unwanted → `reject_entry` with a reason
   - a move or job change → `set_role`
   - sensitive answer → see "Privacy" below
4. Call `resolve_todo` with `answer` (their words, short), `resolution` (one line saying what
   you changed) and `changed` (entry ids, event ids and slugs you touched).
5. Choosing what to do with each question:
   - The user doesn't know → `resolve_todo({status: "dismissed", answer: "unknown"})`.
     If it's worth asking someone else, add a `task` ("Ask Mom when grandpa retired").
   - They'd rather answer it later → leave it open. Use `update_todo({due})` to snooze it.
   - The answer raises a new question → `add_todo` it. Don't let the current one sprawl.
6. After each batch of about 5, offer to keep going.

## Finish tasks and fill gaps
- **Task done** → `resolve_todo({id, resolution})`. If it's worth remembering ("Got the
  new passport"), offer a journal entry via **journal**.
  - A repeating task returns `next`: tell them when it's due again. To end the series,
    pass `stop_repeating: true`.
- **Gap** → run **journal** for that period, with `occurred` inside the gap and an
  honest `occurred_precision`. Then `resolve_todo` with `changed: [<new entry ids>]`.
  If they filled in only part of the gap, leave it open and append what's still missing
  with `update_todo({append_details})`.
- **No longer relevant** → `resolve_todo({status: "dismissed"})`.
- **Reopen** → `update_todo({status: "open"})`.

## Privacy
- To-do files are **not encrypted**. Don't put sensitive detail (health, finances, other
  people's private matters) in a title or details. Refer to the private entry by id
  instead, for example "Question about private entry 01J…: which clinic?".
- If an answer is sensitive, apply it to the private entry. Keep the `answer` on the to-do
  generic ("answered; see entry").
