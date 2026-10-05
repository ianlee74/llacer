---
name: brain-research
description: Mine the user's data sources (Gmail, Google Calendar, git repos, photo metadata, documents, Google Contacts exports) for events worth remembering and write summarized, linked journal entries into their llacer second brain. Resumable; remembers what it has reviewed. Use when the user asks to research, backfill, catch up, scan their email/calendar/photos/repos/contacts, or when the nightly research task fires.
---

# brain-research

Turn raw activity into a timeline of **summaries that link to originals**. Never copy
email bodies, documents or photos into the vault. Summarize, then put pointers in
`sources`.

## Modes
- **Interactive** (the user is present):
  - Show proposed entries in batches of up to 10.
  - The user approves, edits or skips them, then you write them.
- **Unattended** (scheduled):
  - Ask nothing; write as you go.
  - **Auto-save** (`review: "approved"`, `author: "agent"`) only when all three hold:
    high confidence, not sensitive, and clearly matches rules.md "Always capture".
  - Everything else is saved with `review: "pending"`, `author: "agent"`.
  - Sensitive items (the user's health or finances, or sensitive matters about others) are
    **always** saved with `create_private_entry`, `review: "pending"`.
  - Respect a budget: about 40 items per source per run. Stop cleanly.
  - **Never wait on the user.** When something only they can settle comes up, file a
    question (see "Questions" below) and keep going.

## Run protocol
1. Call `research_begin` with `{ mode }`. It returns the `run_id`, per-source `windows`
   (`forward`: new since last run; `backfill`: walks backward toward the 1-year limit),
   `rules`, and `sources`.
   - Read `rules` carefully. It is the user's guidance and grows from their rejections.
   - If the lock is held, report it and stop. Use `force` only if the user confirms a crash.
2. For each enabled source, do the **forward** window first, then one **backfill** chunk.
   - **git / photos / files** use `scan_local({source, direction, budget})`:
     - It returns candidates that aren't in the ledger yet, plus
       `checkpoint_after_recording`.
     - Photos may return `indexing` instead of candidates: the metadata index is still
       building. Don't checkpoint; just move on.
   - **gmail**: use the Gmail connector (e.g. `search_threads`) with date-bounded
     queries for the window (`after:YYYY/MM/DD before:YYYY/MM/DD`).
     - Skip promotions, social, newsletters and receipts unless they're notable.
     - Refs look like `gmail:<threadId>`.
     - Call `research_seen` before reading threads in detail.
   - **calendar**: use the Google Calendar connector (`list_events` for the window).
     - Refs look like `calendar:<eventId>:<date>`.
     - Recurring holds and routine standups → skip unless something notable happened.
   - **contacts**: `scan_local({source: "contacts", budget})`. There's no Contacts
     connector; this reads vCard exports (contacts.google.com → Export → vCard, or Google
     Takeout) found under `contacts.paths` in sources.yaml.
     - It has no windows: skip forward/backfill. Each scan returns contacts that are new or
       changed since they were reviewed, most significant first (`score`). Repeat until
       `remaining` is 0 or the budget is spent.
     - If it returns `advice` (no export found), pass the advice on to the user and move on.
     - See "Contacts" under step 3.
3. For each candidate, decide **record**, **skip**, or **defer** (needs the user; file a question).
   - Before writing, call `find_by_source` with the ref. If it's already recorded,
     mark it `skipped`.
   - **Merge related signals into one entry**: a calendar event, its confirmation email,
     and photos the same day at that place → one entry with several `sources`.
   - Entry shape:
     - `occurred` = when it happened (not now)
     - `author: "agent"`, `confidence`, `research_run: run_id`, `sources: [{type, ref, title}]`
     - `itinerary` from calendar locations, booking emails and photo clusters
     - people → `find_topic` (create person topics only when clearly significant)
     - tags → `resolve_tags`; event tags that cover the date (trips) are suggested
       automatically
     - **Tags are categories and events, never people.** Put people in `people`, not
       `tags`. The server moves a person slug out of `tags` and warns, but don't
       rely on that.
     - dated facts about other times → `events`
   - **Photos**:
     - A cluster at a `known_place` → entry at that place.
     - Otherwise `reverse_geocode` for the city.
     - Multi-day clusters away from home suggest a trip: propose an event tag
       (`upsert_tag` with `kind: "event"` and start/end).
   - **Git**: one entry per repo per day at most. Prefer a weekly or project-level
     summary when there are many days.
     - Work repos (`work: true`) are **high-level only**: "Worked on <area> in
       <repo>". No code, numbers or customer names.
   - **Files**: record notable documents only (contracts, plans, important letters).
     Link the path; don't read or copy the contents unless needed to summarize, and
     never paste them.
   - **Contacts** become **person topics**, not journal entries:
     - Keep only people in the user's life: family, friends, close colleagues, people
       who show up in their email, calendar or journal (check `find_topic` and existing
       entries). Skip the long tail (one-off vendors, auto-saved addresses,
       email-only contacts) as `skipped`.
     - A candidate with `topic` already has a person topic: update that topic, don't
       create a new one. `changed_since_review` means the export changed since the last
       review; update only what changed.
     - `upsert_topic({type: "people", title, aliases (nickname), fields: {contact_ref,
       birthday, anniversary, relationship, org, job_title}, summary})`.
       - Always set `contact_ref` to the candidate's `contact_ref` (not `ref`).
       - `birthday` may be `--MM-DD` when the year is unknown. Keep it that way; don't
         guess a year.
       - `related` names (spouse, child, parent) → find or create those topics only when
         they're clearly significant, and mention the relationship in the summary.
       - The summary is a line or two in your own words (how the user knows them, from
         `note`, `org` and `groups`). Never paste the note verbatim.
     - **Never put phone numbers, street addresses or emails in the vault.** The scan
       leaves out phones and streets on purpose. Emails are there only to match people
       to Gmail and Calendar.
     - Dated facts about the user's own life (e.g. their own wedding date on a spouse's
       contact) → a pending entry with `events`, if the journal doesn't already have it.
     - If you can't tell who a contact is or whether they matter, batch them into one
       question ("Who are these 6 contacts with birthdays saved?").
     - Record each candidate's `ref` (with the `@hash`) in the ledger, with the topic slug
       in `note`. No checkpoint needed.
   - **Questions**: when an entry hinges on something you can't tell from the sources, don't
     guess and don't drop it. Typical cases: who an unnamed person is, which of two people,
     whether a booking actually happened, the real date or place, or whether it's worth
     keeping.
     1. Write the best-effort entry with `review: "pending"` and `confidence: "low"`, leaving
        out the uncertain part (or marking it `estimated`).
     2. `add_todo({todo_type: "question", author: "agent", origin: "research", research_run,
        about_entries: [id], about_events?, about_topics?, title, details, options?})`.
        - **title**: one specific question with enough context to answer it cold
          ("Who is 'J.' on the 2025-05-14 dinner reservation at Harbor & Vine?").
        - **details**: what the sources say, what is uncertain, and what you'll change once
          it's answered.
     3. Record the ledger item as `outcome: "recorded"` with `note: "question <todo id>"`.
     4. If you can't even write a draft (e.g. you don't know whether it's worth keeping),
        record the item as `deferred` with the todo id in `note`, link `about_topics`
        where possible, and put the source ref in `details`.
     - Batch similar questions ("Who are these 4 people from the May 2025 calendar?")
       instead of filing dozens of tiny ones.
     - About private entries: refer to the entry id and keep sensitive detail out of the
       question text (to-dos are not encrypted).
     - Re-filing an identical open question is harmless: `add_todo` returns the existing one.
     - Questions live only in the vault's To Do list. **Never write question files or notes
       anywhere else**, especially not in a code repository or the current working directory.
   - **Gaps**: if the backfill shows a stretch with real activity but no entries, and you
     can't reconstruct it from the sources, file a `gap` with `gap_from`/`gap_to`.
4. After each batch:
   - `research_record({run_id, source, items:[{ref, outcome, entry_id?}]})`
   - then `research_checkpoint({source, ...checkpoint_after_recording})`
   - For gmail and calendar, checkpoint `forward` to the window end, or `backfill` to the
     window start, once the whole window is recorded.
   - Recording before checkpointing is what makes a crashed run resume safely.
5. Finish with `research_end({run_id, summary: {per_source_counts, auto_saved, pending, private_pending, questions, notes}})`.
6. Report to the user:
   - what was found, auto-saved, and left pending
   - how many questions were filed (`list_todos({research_run})`)
   - how far the backfill has reached
   - "say 'review research' to go through questions and pending items"

## Quality bar
- **One good entry beats five thin ones.** Skip the mundane.
- Write titles that would help the user find this in 5 years: "Flew ORD→LIS for the Lisbon trip",
  not "Email from Delta".
- Keep work summaries free of anything confidential.
- **Never invent details.** If a time or place is unclear, leave it out or set
  `estimated: true` and `confidence: "low"`.
