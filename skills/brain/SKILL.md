---
name: brain
description: Entry point for the user's llacer second brain (chronological markdown journal + topics + private tier). Use for anything about their journal, memories, timeline, people, places, tags or second brain - "what did I do...", "when did...", "remember that...", "review research", "I moved...", "tag these as..." - and route to brain-journal, brain-journal-private or brain-research when appropriate.
---

# brain (router)

The user's second brain is the **llacer** MCP server. It holds journal entries (dated by when
things happened), events (dated facts mentioned inside entries), topic notes (people,
places, projects, orgs, pets, hobbies, media, ideas), hierarchical tags, and an encrypted
private tier. Start with `get_context` for the current time and status.

## Route
| The user wants to… | Do |
|---|---|
| record something / journal / "remember that…" / tell about their day | **brain-journal** skill |
| record something private, or their own health/finance | **brain-journal-private** skill |
| scan, research, backfill, catch up from email/calendar/photos/repos | **brain-research** skill |
| review what research found | "Review research" below |
| ask about the past | "Answering questions" below |
| change structure (tags, roles, topics) | "Maintenance" below |

If the intent is unclear, ask one short question.

## Answering questions
- **"When did…" / "What happened in…"**: use `timeline`. It includes events dated inside
  later entries (grandma's death in 2000 shows up even though it was written in 2026).
  Filter with `from`/`to`, `people`, `tags` (`work` includes `acme`), `kinds`,
  `place`, `city`, `near`.
- **"What do I know about X"**: `find_topic`, then `read_topic`. That gives the summary,
  facts (with conflicts flagged), and a chronological timeline.
- **Keyword recall**: `search`. Then `read_entry` for detail.
- **Places**: `resolve_place` with an `at_date`. "Home" means different houses at
  different times.
- **Private data**: only after `request_unlock`. The user types the passphrase in the PC
  window, never in chat. When they're remote, tell them it needs the PC.
- Cite entries by title and date. If the brain doesn't have it, say so. Don't guess.

## Review research
1. **Start with open questions:** `research_questions()`. Ask them a few at a time; the
   answers often fix many drafts at once (e.g. naming a person used across 30 photo
   entries).
   - For each answer: `research_answer_question({run_id, question_start, answer})`.
   - Then apply it: `upsert_topic` for people and relationships, `update_entry_meta`
     on the listed entries, `merge_tags` / `upsert_tag` for trips.
2. Get the pending drafts: `list_entries({review: "pending"})`. Also include private ones
   (`list_private` after unlock) if the user wants.
3. Present them in batches of about 5: date, title, one-line summary, sources, tags.
   the user picks one of:
   - **approve** → `update_entry_meta({id, review: "approved"})`
   - **edit** → `update_entry_meta` (title, tags, people, itinerary, events), or
     `append_to_entry` for body text, then approve
   - **retag** → `tag_entries`
   - **make private / public** → private items about other people: ask. Moving tiers
     means creating the entry in the other tier (`create_private_entry` /
     `create_entry` with the same content), then `reject_entry` on the original with
     reason "moved tier".
   - **reject** → `reject_entry({id, reason})`. Ask for a one-line reason; it teaches
     rules.md.
4. Audit agent-written entries any time with `list_entries({author: "agent", research_run})`.

## Maintenance
- **Moves, job changes, new roles**: `set_role`, e.g. a new home from a date. It closes
  the previous holder and lists entries to double-check. It never rewrites history.
  Create the new place first with `upsert_place` (plus `geocode_place` if needed).
- **Tags**:
  - `upsert_tag` for parents, aliases, and event date ranges (e.g. "2026 Rome, Italy
    trip" under `travel`, May 10–20).
  - `merge_tags` for duplicates.
  - Tags are data. The user can add them any time, here, in Obsidian, or with
    `brain tag add`.
- **Topics**: `upsert_topic`.
  - people: `relationship`, `met`, `birthday`, `contact_ref`
  - projects: `status` (idea | active | paused | done | dropped)
  - pets: `breed`, `vet`, `trainer`
  - media: `status`, `rating`
  - Prefer `append_summary: true` for living summaries.

## Principles
- Chronology first. Every fact gets the date *it happened*, with honest precision.
- **Link, don't copy.** Originals stay where they are; `sources` point to them.
- Never invent. Ask, or mark something `estimated` or low-confidence.
- Work stays high-level. Finances are milestones only. Others' sensitive
  matters: ask whether to keep them private.
