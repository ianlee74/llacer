---
name: journal-today
description: Make sure today's daily questions are answered in the user's llacer second brain (to-dos due today, health, pets, meals, vitamins, anything memorable, exercise, weight), logging meals, exercise and weight for the Health view. Checks today's journal entries, lists every question that's still open in one go, journals what the user sends, and replies with whatever is still open until all are answered. Then offers llacer's most important research question, and keeps asking them one at a time until the user stops. Use when the user says "journal today", "journal-today", "daily check-in", "what haven't I answered today", "today's questions", or when the journal nudge's "Journal now" brings them in.
---

# journal-today

Every day, a fixed set of questions should be answered in the journal. This skill finds the
ones today's entries haven't answered yet and lists **all of them at once**, so the user can
cover them in whatever they write. After each reply it saves what was answered and lists
what's **still** open, until nothing is. Then it offers llacer's most important open research
question, and keeps going one question at a time for as long as the user wants. Uses the
`llacer` MCP tools.

## The daily questions

| # | Key | Question | Answered by |
|---|---|---|---|
| 1 | todos | Were today's to-dos accomplished? | each to-do due today (or overdue) is resolved, snoozed, or mentioned in an entry with how it went |
| 2 | health | How was your health? | anything about how the user felt physically or mentally today: sleep, energy, pain, illness, mood, a doctor visit |
| 3 | pets | How was your pet's health and temperament? | for **each** pet (see below): its health and its behavior or mood today |
| 4 | meals | What did you eat for breakfast? Lunch? Dinner? Snacks? | **what** was eaten at each meal separately: breakfast, lunch, dinner, snacks (the foods, e.g. "oatmeal with blueberries, coffee"). That they ate isn't enough: "had lunch" or "ate out" leaves the meal partly answered until they say what. A meal that's still ahead (dinner at 2 PM) isn't due yet; "skipped breakfast" or "no snacks" is an answer |
| 5 | vitamins | Did you take your vitamins? | a yes or no for today |
| 6 | memorable | Did anything memorable happen? | a highlight, or an explicit "nothing special" |
| 7 | exercise | What exercise did you get? | any activity (a walk, a workout, yard work), or an explicit "none" |
| 8 | weight | Did you weigh in this week? | a weight logged in the last 7 days (today included). Weekly is enough; more often is fine but never needed. Ask only when they track weight (a weight in the last 30 days) and none in the last 7 (`health_summary` for those ranges). A "no" today leaves it for tomorrow's check-in, not done for the week |

"Today" is the user's local day from `get_context.now`. If it's before about 4 AM and they
haven't checked in since yesterday's evening, ask whether they mean yesterday, and use that
date throughout.

## 1. Gather
1. `get_context`: the current time and the private tier's state.
2. **Today's entries**: `list_entries({from: <today>, to: <today>})`, then `read_entry` for
   each one (the body is where the answers are). Entries written by research
   (`author: "agent"`) count only for facts the user would recognize (a calendar event they
   went to), never for how they felt.
3. **Private data**: health and vitamins usually live in private parts or private entries.
   - If `list_entries` reports `private_hidden`, or `read_entry` reports
     `private_parts_hidden`, those may already hold answers. Call `request_unlock` once and
     say why ("your health notes for today are private").
   - Still locked? Don't assume they're unanswered: ask those questions with "if you haven't
     already noted it privately", and say that unlocking lets you check.
4. **To-dos due today**: `list_todos({due_before: <today>})` (it includes that day), which
   also returns anything overdue. Also `list_todos({status: "all", due_before: <today>})` and
   keep those `resolved` today, so a to-do finished this morning counts as answered.
5. **The day's plan**: `plan_list({date: <today>})`: the meals, vitamins, medications and
   workouts planned for today, and which are already checked off (in Today, or by plan_check).
   A planned meal, vitamin or workout checked off as done answers that question (part of it, for
   a meal) and is already logged: don't log it again.
6. **Pets**: `list_topics({type: "pets"})`. Leave out pets that have died or were rehomed
   (a death date or `to` on their `pet-of` relation, see `read_topic`). No pets → skip
   question 3 entirely. More than one → each pet gets its own answer.

## 2. Compare
For each question, decide **answered**, **partly answered** (e.g. breakfast and lunch but no
snacks; one pet of two) or **open**, from what today's entries actually say. Judge by meaning,
not keywords: "walked Biscuit around the lake for an hour" answers exercise *and* part of the
pet question. A meal counts only when the food is named: "lunch with Sam at Pho 99" says where
and with whom, but not what they ate. Don't count a plan ("going to the gym later") as an answer.
A plan item that isn't checked off yet makes a good question: "Did you have your oatmeal for
breakfast? Take your vitamin D?" When the user says yes, check it off with `plan_check` (done, or
skipped when they didn't) instead of logging its foods or exercise on the entry; anything they
had beyond the plan is logged as usual.

## 3. List what's open
Never ask the questions one at a time. Reply with **one checklist of every open question**:
- Start with one line of what's covered: "Today's journal already covers health, lunch and
  exercise." If everything is answered, say so and stop.
- Then the open questions, in the table's order, as a numbered list. For partly answered ones,
  list only the missing part ("Meals: what did you eat for dinner? Any snacks?"; "Lunch at
  Pho 99: what did you have?"; "Pets: how was Luna today?"). Always ask what they ate, never
  just whether they ate.
- **To-dos**: one sub-item per to-do due today or overdue, with its due date if it's overdue
  ("Due today: renew passport"), asking whether it's done. No to-dos due today → leave the
  question out and don't mention it.
- End with one line inviting them to answer any or all of it in their own words, in any order:
  one message or several, and "skip" for anything they'd rather not answer today.
- On a spoken turn, say how many are open and read the list briefly (at most a few words each).

## 3a. After each reply
The user answers in free form: a paragraph about their day, short answers, or a mix.
1. Work out which open questions the reply answers (by meaning, as in **Compare**). One sentence
   can answer several ("walked Biscuit for an hour after a salad lunch" covers exercise, part of
   pets and lunch, since a salad is a food; "had lunch, then walked Biscuit" leaves lunch open:
   what was it?). Anything else they mention is journal material too.
2. Apply to-do answers: done → `resolve_todo` (status done; for a recurring one, say when it's
   next due from `next.due`). Not done → ask, in the checklist, whether to snooze it
   (`update_todo({due})`) or leave it due. Skip this time on a recurring one → resolve as
   `dismissed` (it still repeats).
3. Save what they said (see **Save the answers**).
4. Reply with the **updated checklist**: one line on what was just saved, then every question
   that's still open (or partly open), in the same format as before. "Skip" or "not today"
   closes a question for today; don't list it again.
5. When nothing is left and it's all saved, say that today's check-in is complete, stop
   listing, and go on to **Research questions** (section 6).

## 4. Save the answers
Save after each reply, so nothing is lost if the user stops partway. Use the **journal** skill's rules
for structure, tags, people and topics, and its sensitivity check (but not its one-question-at-a-time interview: the checklist replaces it):
- Collect the answers into **one entry for today's check-in**: title "Daily check-in" plus the
  date ("Daily check-in: Oct 10"), `type: "reflection"`, tag `daily-check-in`
  (`resolve_tags` first), `occurred` today, linking each pet in `topics`.
  - Already a check-in entry for today (that tag, from step 1)? `append_to_entry` to it
    instead of creating a second one.
  - Something memorable that deserves its own entry (an event, a trip, a conversation) gets
    one through the **journal** flow; the check-in just links it with a `[[wikilink]]` or a line.
- Body: one short section per answered question, in the user's words:
  `## Health`, `## Pets` (a line per pet), `## Meals` (Breakfast / Lunch / Dinner / Snacks, each with what they ate in their words,
  plus where or with whom if they said),
  `## Vitamins`, `## Memorable`, `## Exercise`, `## Weight`, `## To-dos`.
- **Log meals, vitamins, exercise and weight too**, following the journal skill's section 3a:
  each food in `intake` (with its `meal`), each vitamin or supplement as a supplement food, each
  activity in `activity`, a weigh-in in `weight`. When appending to today's check-in, add them
  with `update_entry_meta` (`add_intake`, `add_activity`, `weight`). Planned items are checked
  off with `plan_check` instead (Gather, item 5), so they aren't counted twice.
- **A photo answers a meal** too: a plate photo logs that meal as the journal skill's "Photos"
  section says (estimated amounts, the photo in the check-in's `photos`, or `add_photos` when
  appending). A label photo goes into the food library, and doesn't answer a meal by itself.
- **Private by default**: the user's health (how they felt, symptoms, illness, appointments)
  and any medications go in `<private>…</private>` parts (as the journal skill says for their
  own health). Meals, vitamins, exercise, weight and pets stay public unless they ask otherwise;
  a meal note that's really about a health condition is private.
- The first time, show a compact draft and ask "Save it?", with the updated checklist of
  what's still open after it, so the user can confirm and answer more in one message. Later
  replies in the same check-in are appended after a one-line confirmation, again followed by
  the checklist.
- Fill `mood` and `energy` (1–5) only if the user gave them.

## 5. Wrap up the check-in
- Say what's now covered and what was skipped.
- Give the day's totals: the last save's `day_so_far` line. If foods are still waiting for a
  lookup (`food_queue`), say their numbers are estimates until research finds them.
- **Goals**, when `goal_list` has any: `goal_progress` for the day. In two or three lines: the
  targets met and what's left, any streak worth mentioning, the week's exercise so far, and the
  weight goal's pace ("on pace for Feb 12"). Weights in lb unless the user uses kg.
- **Coaching, in the evening only** (after 5 PM, or once dinner is logged; never after an ordinary
  entry): for a minimum still short or a maximum close to being passed, one practical suggestion
  from the user's own foods (the ones they log often, found with `food_find`): "62 g short on
  protein; your usual shake has 30 g". At most two suggestions, no lecture, and nothing when the
  day went fine.
- **A proposal** (`goal_progress` returned `proposal`): say its text in a line and ask yes or no.
  Yes: change the budget as the question to-do's details say (`goal_set` with the new max and
  `basis`). No: `goal_set` with `declined_tdee`. Either way, `resolve_todo` the question
  (`proposal.todo`) with the answer.
- Questions that can only be answered later today (dinner at 2 PM) stay off the list for now;
  mention them in one line ("dinner's still to come"), so running this skill again in the
  evening picks them up.
- Only once every daily question is answered (or skipped) **and saved**, go on to section 6.
  If the user stops before then, don't bring up research questions.

## 6. Research questions, one at a time
Research files questions when it can't settle something on its own (who's in these photos,
which trip this was). The check-in is a good moment to answer one.
1. **Pick the most important one.** `list_todos({todo_type: "question", author: "agent"})`
   (open ones). Rank them:
   1. "!!!" (`P0`) first, then due or overdue, then by `priority` (P1 before P2 before P3 before none);
   2. then the one whose answer fixes the most: the most linked entries, events and topics
      (`about_entries`, `about_events`, `about_topics`), or a person who keeps coming up;
   3. then the oldest.
   Skip any the user already put off today. None open → say there's nothing from research and stop.
2. **Offer it in the same reply as the "check-in complete" line**, as the only question:
   `read_todo`, then `read_entry` / `read_topic` for what it links to, and ask it plainly with
   enough context to answer cold (date, place, who else, what llacer saw: "Mar 4–5, 2017,
   40 photos in Madison with Priya"). Offer its `options` if it has them, and say in a few
   words what the answer will fix. Add that they can say "stop" anytime, and say how many
   more are waiting.
3. **When they answer**, apply it the way the **todo** skill's "Review questions" says: update
   the entries, events and topics it's about, then `resolve_todo` with `answer`, `resolution`
   and `changed`. "Don't know" → dismiss it as unknown (or add a task, "Ask Mom…"); "later" →
   leave it open. If applying it needs a tool this conversation doesn't have (rejecting a
   draft, for example), leave it open and say it can be finished from "review research".
4. **Then ask the next one**: confirm in one line what changed, and ask the next most
   important question, **one at a time**, the same way. Group two only when they're clearly
   about the same thing (the same trip, the same person).
5. **Stop** when the user says stop, done, not now, or changes the subject, or when none are
   left. Say how many answered, how many remain, and that "interview me" picks them up later.
   Don't ask about research questions again in this conversation after they've stopped.

Never invent answers. "I don't remember" is a fine answer to record as such.
