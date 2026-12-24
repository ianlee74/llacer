# The `llacer: research` scheduled task

llacer ships no schedules, so this is a copy of the prompt behind the `llacer: research` scheduled
task in Claude. Create the task with the schedule `*/10 * * * *` (every 10 minutes, local time)
and paste the prompt below as its instructions. Keep this file in sync if you change the task.

The task polls often but does almost nothing most of the time. A cheap gate runs first and ends the
run at the first failing check, so a skip costs four turns (`food_queue`, tool load, `get_usage`, final message).
Real research starts only when all of these hold:

1. The 5-hour limit resets within 30 minutes.
2. At least 20% of the 5-hour limit is free, and the weekly all-models limit is at most 80% used.
3. No other session is active. Sessions started by `llacer:` scheduled tasks don't count.

Foods waiting for a web lookup are the exception. Foods logged from the web app's chat in API mode
are saved from a database or an estimate and marked `pending: web-lookup`, and the day's totals rest
on them. So every poll first asks `food_queue`. When foods wait, it looks them up as soon as at most
90% of the 5-hour and weekly limits are used, without waiting for the reset or an idle machine, and
then goes on to the gate as usual.

The research steps follow the `llacer:research` skill in unattended mode. Like every scheduled
task, it only fires while the Claude app is open.

## Prompt

````markdown
---
name: llacer-research-nightly
description: Opportunistic, unattended llacer research run over Gmail, Calendar, git, photos and documents; runs near the session reset when budget is spare and the machine is idle
---

Opportunistic unattended research run for Ian's llacer second brain. This task fires every 10 minutes but only does real work when the gate below passes. Nobody is watching, so do not ask questions.

## Food lookups (every poll, before the gate)

1. Call `food_queue` (llacer). If it lists nothing (or errors), go straight to the Gate.
2. Foods wait: call `get_usage`. If the "5-hour limit" or the "Weekly · all models" window is over 90% used, go to the Gate.
3. Otherwise look them up as the `llacer:research` skill's "Food lookups first" section says (web search for the official nutrition facts, `food_upsert` with `source: {type: "web", ref: <url>}` and `pending: null`), up to 10 foods, most used first. Then go to the Gate.

## Gate (check first, cheaply; checks run strictly in order, one per turn, and the FIRST failing check ends the run immediately with a one-line message such as "Skipped: <reason>". Never run a later check once one has failed, and never call any other llacer tool when skipping.)

Load the schemas for both `get_usage` and `list_sessions` (ccd_session_mgmt) in a single ToolSearch call up front. Do not call `list_sessions` unless check 1 passes.

1. Call `get_usage` (ccd_session_mgmt). Find the "5-hour limit" window.
   - Reset proximity: its `resetsAt` must be within the next 30 minutes (resetsIn <= 30m).
   - Headroom: its `percentUsed` must be <= 80 (at least 20% of the limit still available).
   - Also require the "Weekly · all models" window to have percentUsed <= 80, so a run never eats the last of the week's budget.
2. Only if check 1 passed: call `list_sessions` (ccd_session_mgmt; it already excludes this session). Ian has an active session if any non-archived session is running or has had activity in the last 10 minutes. Ignore sessions that were themselves started by scheduled tasks (titles beginning "llacer:"). If any active session remains, skip.

## Run (only if the whole gate passed)

Follow the `llacer:research` skill exactly, in **unattended** mode, using the `llacer` MCP server plus the Gmail and Google Calendar connectors.

1. Call `get_context`. If it errors with "No llacer vault", stop and report that `llacer init` hasn't been run.
2. Call `research_begin({mode: "unattended"})`. If another run holds the lock, stop and report it. Do not force.
3. For each enabled source (gmail, calendar, git, photos, files):
   - Process the **forward** window first, then **one backfill chunk**.
   - Budget: about 40 candidates per source.
   - For photos, if `scan_local` returns `indexing`, skip photos this run without checkpointing.
   - Stop early and go to step 6 if the run is clearly consuming the budget faster than expected (e.g. re-check `get_usage` between sources; if the 5-hour window passes 95% used, or Ian has started a session, wrap up). Runs are resumable, so stopping early is fine.
4. For each candidate:
   - Give each entry `author: "agent"`, `research_run` and an honest `confidence_pct` (0-100). llacer adds it at or above the line `research_begin` returned (`review.auto_add_at`), and keeps the rest for Ian; give those a `review_question`.
   - Ian's own health or finances, and sensitive matters about other people, always go through `create_private_entry` with `review: "pending"`. Writing doesn't need an unlock. Never call `request_unlock` in this task.
   - Work (SavvyFi) items: high-level only. No code, numbers, or customer names.
   - Never copy files, email bodies, or photos into the vault. Summarize and link via `sources`.
   - A person or organization record the run creates is enriched from the public web with the `llacer:research-contact` and `llacer:research-company` skills (profiles, a published email; company type, ticker, size, website, jobs page). Confirmed matches only; at most 10 people and 5 organizations per run, about a minute each.
5. After each batch:
   - Call `research_record` for every reviewed item (recorded, skipped, or deferred).
   - Then call `research_checkpoint`.
   - This order matters: it is what lets a crashed run resume.
6. Call `research_end` with per-source counts (auto-saved, pending, private pending, skipped) and how far the backfill has reached.
7. Final message: a short summary, ending with "Say 'review research' to go through N pending items" when N > 0.
````

## Optional: run the gate without a model

Every poll above starts a Claude session, even when it only skips. `scripts/research-gate.ts`
makes the same checks with no model: it calls Claude's usage endpoint and looks at recent session
transcripts. Run it from a timer (Windows Task Scheduler) and start the research only on a go.

```bash
npm run research:gate -- --probe       # first: confirm the usage response matches what the script expects
npm run research:gate                  # exit 0 = go, 10 = skip (with the reason), 2 = error
npm run research:gate -- -- <command>  # run <command> only on a go
npm run research:gate -- --vault <path> # also go whenever foods there wait for a web lookup (≤ 90% used)
```

The usage endpoint (`/api/oauth/usage`) is undocumented, and the script's field names come from
third-party reports. Run `--probe` first. If it can't parse the response, the gate skips forever
and says so, so a changed endpoint can't trigger runs by mistake. The script reads your Claude
login token from `~/.claude/.credentials.json` (or `CLAUDE_CODE_OAUTH_TOKEN`) and sends it only to
`api.anthropic.com`. It never prints it.

"No other session" means no transcript under `~/.claude/projects` written in the last 10 minutes,
ignoring scratch workspaces, where scheduled tasks run.
