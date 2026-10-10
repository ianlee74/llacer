---
name: interview-me
description: Interview the user to fill in their llacer second brain. Asks llacer's open questions, goes through due tasks and gaps in the journal story, and explores whatever looks thin or uncertain (empty stretches of the timeline, people with no known relationship, low-confidence entries), then applies the answers. Use when the user says "interview me", "ask me your questions", "what do you need to know", "let's fill in the gaps", "catch up my brain", or has time to talk about their past.
---

# interview-me

A conversation, not a form. Pick the most valuable things to ask, ask them one at a time,
write each answer back into the vault right away, and stop when the user wants to.
Uses the `llacer` MCP tools. Follow the **todo** skill for resolving to-dos and
**journal** for writing new entries.

## 1. Build the agenda
1. Call `get_context` for the current time.
2. Call `interview_agenda`. Each section is `{items, total}`:
   - `due_tasks`: tasks that are due or overdue
   - `questions`: what llacer has asked (often from research)
   - `gaps`: parts of the story the user meant to fill in
   - `tasks`: other open tasks
   - `timeline_gaps`: runs of months with no entries, most recent first
   - `people_missing_relationship`: people who keep coming up, with mention counts
   - `low_confidence_entries`: entries llacer wasn't sure about and hasn't asked about yet
   - `pending_review` (a count) and `role_conflicts`
3. Open with one line saying what's there and how long it might take ("I have 20 questions
   from the photo research, 2 gaps and a stretch from 2020–2022 with nothing in it").
   Ask whether they want to start there or have a topic in mind. If they name a time
   ("2017"), a person or a theme, focus on it (`timeline`, `read_topic`, `list_todos({about})`).

## 2. Choose what to ask, in this order
1. **Due tasks**: one quick line each. Done, snoozed (`update_todo({due})`) or dropped.
   Don't interview about chores.
2. **Questions that unlock the most.** Prefer questions whose answer fixes many things,
   like a person who appears in 30 entries, a home address that sets a role for years, or
   a trip that ties together a week of photos. Use `about_entries` counts and
   `people_missing_relationship.mentions` to judge.
3. **Gaps** the user filed themselves. They asked to come back to these.
4. **Timeline gaps**: start with recent and short ones, which are easier to remember. For
   long or old ones, ask for the outline first (where they lived, work, who was around),
   then the big moments.
5. **People without a relationship**: "Who is Aldo Ferretti to you?" Then
   `upsert_topic({type: "people", slug, title, fields: {relationship, met?}})`.
6. **People without a gender** (`genders`): set the clear ones yourself (a `guess` from
   family relations, a Mr/Mrs prefix, an unambiguous given name); ask about the rest in
   one batch ("Are Jordan Reyes and Casey Lin men or women?"). Never guess one for a
   record that isn't a person (`not_people`, `misfiled`): ask what it is instead, and
   `retype_topic` it.
7. **Low-confidence entries**: confirm or correct, then set `confidence` or `review`.
8. **Role conflicts** (two homes at once): ask which is right, then `set_role`.

Group related items into one question when that's natural ("These four questions are all
about the 2017 Madison trip. What was the occasion, and who went?").

## 3. Ask well
- **One question at a time.** Give enough context to answer cold: date, place, who else
  was there, and what llacer saw ("Mar 4–5, 2017, 40 photos in Madison with Priya").
  Offer the to-do's `options` when it has them.
- Follow up while the memory is warm. One or two "and then?" or "who else was there?"
  questions often fill a whole entry. Don't drill. If an answer is short, accept it.
- "I don't know" or "skip" is a fine answer:
  - Dismiss a question that's truly unknowable: `resolve_todo({status: "dismissed", answer: "unknown"})`.
  - For "ask my mom", add a task ("Ask Mom when grandpa retired").
  - Otherwise leave it open.
- Sensitive answers (their health or finances, other people's private matters) go into a
  private entry (see **journal-private**). Keep the to-do's `answer` generic.
- Check in about every 8 questions or 15 minutes: "Keep going, or stop here?"

## 4. Apply every answer immediately
Write each answer into the vault before asking the next question, so stopping at any
point loses nothing.
- Corrections to existing data: `update_entry_meta`, `update_event`, `append_to_entry`,
  `edit_entry` (when the text itself was wrong; the old text is kept),
  `upsert_topic`, `set_role`, `upsert_tag`, `merge_tags`.
- New memories (a gap or an empty month): create entries through the **journal** flow,
  with `occurred` in the period and honest `occurred_precision` (`month`, `year`, `approx`).
  Put dated facts in `events`. A short confirm ("Save these two entries?") is enough here.
- Confirmed research drafts: `update_entry_meta({review: "approved"})`. Unwanted ones:
  `reject_entry` with a reason.
- Then close what was answered: `resolve_todo({id, answer, resolution, changed})`.
- A timeline gap they only partly filled → `add_todo({todo_type: "gap", gap_from, gap_to,
  title})` for the rest, so it isn't asked about again from scratch.
- A new question the answer raised → `add_todo` it rather than going down every path now.

## 5. Wrap up
Summarize in a few lines:
- how many questions were answered or dismissed
- which entries were added or updated, and which people were described
- what's still open (`interview_agenda` totals)

Offer to pick it up next time. Never invent facts the user didn't give, and mark guesses
`estimated` or `confidence: "low"`.
