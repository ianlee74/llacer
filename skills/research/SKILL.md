---
name: research
description: Mine the user's data sources (Gmail, Google Calendar, git repos, photo metadata, documents, Google Contacts exports) for events worth remembering and write summarized, linked journal entries into their llacer second brain. Resumable; remembers what it has reviewed. Use when the user asks to research, backfill, catch up, scan their email/calendar/photos/repos/contacts, or when the nightly research task fires.
---

# research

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
    **always** saved with `create_entry({private: true})`, `review: "pending"`.
  - Respect a budget: about 40 items per source per run. Stop cleanly.
  - **Never wait on the user.** When something only they can settle comes up, file a
    question (see "Questions" below) and keep going.

## Several brains
The user may keep separate vaults ("brains"), e.g. personal and work. `get_context` lists them
under `brains` (with one brain there's no list, and none of this applies). Each brain has its own
sources (its `.brain/research/sources.yaml`: the work Gmail and calendar in the work brain, the
personal ones in the personal brain), rules, cursors and ledger.
- Run the protocol below **once per brain**, passing `brain` to `research_begin`; a nightly run
  goes through every brain in turn. Ask which brain only when the user names a source and it's
  unclear.
- Entries and to-dos created with the run's `research_run` go to that brain by themselves. Pass
  the same `brain` to `research_status`, `scan_local`, `research_seen`, `research_checkpoint` and
  `import_contacts`; `research_record` and `research_end` find the brain from `run_id`.
- Never write what one brain's sources found into another brain.
- A brain on another computer (`get_context` shows it with the rest) works the same: its research
  tools run on that computer's server, so `scan_local` scans that computer's repos, photos and files.
  If it can't be reached, skip it and say so in the report.

## Run protocol
1. Call `research_begin` with `{ mode }` (and `brain`, with several brains). It returns the `run_id`, per-source `windows`
   (`forward`: new since last run; `backfill`: walks from the most recent to the oldest,
   with no lower date limit), `rules`, and `sources`.
   - **Always work newest → oldest.** Backfill keeps going back until the source has nothing
     older left; there is no cutoff date.
   - Read `rules` carefully. It is the user's guidance and grows from their rejections.
   - If the lock is held, report it and stop. Use `force` only if the user confirms a crash.
2. For each enabled source, do the **forward** window first, then one **backfill** chunk.
   - **git / photos / files** use `scan_local({source, direction, budget})`:
     - It returns candidates that aren't in the ledger yet, plus
       `checkpoint_after_recording`.
     - Backfill returns every unreviewed item older than the forward window, newest first,
       however old. `done: true` means this batch is the last; otherwise call it again in a
       later batch (`remaining` says how many are left).
     - Photos may return `indexing` instead of candidates: the metadata index is still
       building. Don't checkpoint; just move on.
   - **gmail**: use the Gmail connector (e.g. `search_threads`) with date-bounded
     queries for the window (`after:YYYY/MM/DD before:YYYY/MM/DD`).
     - The backfill window is the next 30 days back from the cursor. Work newest first.
       When a `before:<cursor>` query finds nothing older at all, checkpoint
       `backfill_done: true`. The same applies to calendar.
     - Skip promotions, social, newsletters and receipts unless they're notable.
     - Refs look like `gmail:<threadId>`.
     - Call `research_seen` before reading threads in detail.
   - **calendar**: use the Google Calendar connector (`list_events` for the window).
     - Refs look like `calendar:<eventId>:<date>`.
     - Recurring holds and routine standups → skip unless something notable happened.
   - **contacts**: `import_contacts`. There's no Contacts connector; this reads vCard
     exports (contacts.google.com → Export → vCard, or Google Takeout) found under
     `contacts.paths` in sources.yaml. It has no windows: skip forward/backfill.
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
     - **Duplicate topics**: when two topics turn out to be the same person, place or
       thing under different names ("Bobby" and "Bob Smith", "acme-corp" and "acme"),
       `merge_topics` the newer or thinner one into the better one. Run it with
       `dry_run: true` first and check `conflicts` (fields where the two disagree;
       the kept topic's value wins). Only merge when the evidence is clear (same email,
       phone, or the source says so); otherwise file a question with both slugs in
       `about_topics`. A topic that should not exist at all → `delete_topic`.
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
   - **Contacts**: the user keeps **everything** about everyone they know. Don't filter.
     1. `import_contacts({dry_run: true, run_id})` first. Check `matched_existing`,
        `merged` and `ambiguous`:
        - A contact that should belong to an existing topic but didn't match (maiden or
          married names, "Sr."/"Jr.", the user's own card) → pass
          `links: {contact_ref: slug}`. `"new"` forces a separate topic.
        - A wrong match or merge → link it to `"new"` (or the right slug).
        - If you can't tell, ask the user (interactive) or file one batched question.
     2. `import_contacts({run_id, links})` writes one **contact record** per person or
        organization (its topic). The record is the single starting point for everything
        about them: names, emails, phones, addresses, websites, dates (birthday,
        anniversary, death, custom; they show on the timeline from the record),
        organization, labels and `relations`. It merges field by field: what the user or
        research changed since the last import is kept, and real disagreements become
        To Do questions (`conflicts`). Existing public notes (the body) are kept.
        The address book's **notes** go to the encrypted **private notes** (queued while
        locked, merged at the next unlock). Re-running never duplicates anything.
     3. `notes_with_dates` lists dates written only in notes (IDs masked). Add each one
        to the record's `dates` (`upsert_topic` `fields.dates`, the whole list) or to
        `birthday`. Skip ID issue and expiry dates. Relationships named in notes
        ("Spouse: X", "late husband Walter") → add `relations` with `upsert_topic` (one
        side only). Then `genders` for the people still without one: set the clear
        ones (family `guess`, Mr/Mrs, an unambiguous given name) and leave the rest.
     4. **Only ID numbers and private notes are private.** Never copy them into public
        fields, entries or titles. ID numbers go in `upsert_topic` `private.ids`; private
        remarks in `private.notes`. Everything else about a contact belongs on the record.
     5. Old installs with encrypted contact cards under `private/contacts`: after unlock,
        run `migrate_contact_cards({dry_run: true})`, show the user the result, then run
        it without `dry_run`.
     - `connections({slug})` shows how someone relates to others and who they appear
       with; `connections({slug, other})` finds the shortest paths between two people.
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
   - how far back the backfill has reached (oldest date reviewed per source)
   - "say 'review research' to go through questions and pending items"

## Quality bar
- **One good entry beats five thin ones.** Skip the mundane.
- Write titles that would help the user find this in 5 years: "Flew ORD→LIS for the Lisbon trip",
  not "Email from Delta".
- Keep work summaries free of anything confidential.
- **Never invent details.** If a time or place is unclear, leave it out or set
  `estimated: true` and `confidence: "low"`.
