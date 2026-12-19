---
issue: 25
type: Feature
risk: medium
files_touched:
  - web/src/speech.ts
  - web/src/VoiceMode.tsx
  - web/src/App.tsx
  - web/src/chat.ts
  - web/src/app.css
  - src/shared/api.ts
  - src/server/tool-events.ts
  - src/server/server.ts
  - src/agent/prompts.ts
  - test/speech.test.ts
  - test/server.test.ts
  - docs/ui-build-plan.md
---

# Spec: #25 Voice mode: make it fully hands-free

## Goal

Make a whole voice-mode session work without touching the screen: ask, journal, confirm the save by
staying silent, and interrupt by voice. llacer also stops reading private vault content aloud unless
the user has allowed it, and this check runs in the client, not only in the prompt.

## Scope

1. **Silence confirms a save.** Claude marks its one-sentence spoken read-back with a hidden marker.
   Voice mode then runs a 3 s countdown after the read-back finishes. If no words are heard, it sends
   `save`. Any words from the user cancel the countdown and go to Claude as an ordinary turn, so
   "yes" saves and "no" or a correction changes the draft.
2. **A 1.2 s end-of-turn timer.** On the user's turn, voice mode keeps the recognizer listening
   through pauses. The turn ends 1.2 s after the last recognition result, not when the browser's
   recognizer decides speech is over.
3. **A client-side guard on private content.** The server emits a new `private_read` event when a
   tool result in the turn returned decrypted private data. The read-aloud code doesn't speak any text
   from that point on, unless private read-aloud is allowed. It says "Part of this is private, so
   it's on screen." and shows the text in captions. Allowing it: a persisted setting, or saying
   "read it aloud" during the call.
4. **Barge-in: verify only.** It's already on `main` (`mayBarge`, `falseAlarm`, `fromUser`,
   `dropEcho`, `ECHO_TAIL_MS`, tap via `touch()`). The new timer and the countdown must not break it.

## Non-goals

- Detecting headphones, or switching barge-in off on the speaker. `main`'s echo filtering covers both.
- Auto-saving in Converse outside voice mode, and changing the orb's push-to-talk (`hold`) in
  Converse. The 1.2 s timer applies to voice mode only.
- Recognising "yes" or "no" in the client. Claude already reads them (prompt: "a yes is enough to save").
- Guarding what the user said in this same turn. A read-back of words the user just spoke isn't
  vault content. Neither is the "Saved." line after a private `create_entry`.
- Finer private spans in reply text (such as Claude tagging `<private>` in prose). The guard goes by
  where data came from, not by what the model marks.
- A general settings screen. The one control lives in voice mode.

## Behaviour

### 1. Silence confirms

- **Marker.** On a spoken turn, before saving a journal entry, Claude says in one sentence what it
  will save and adds "I'll save it unless you say no." The reply ends with
  `<!-- llacer:confirm-save -->` on its own line. The prompt says to use this marker only for the
  journal read-back. It is never used for merges, deletes, unlocks, API credits or any other
  question.
- **Never shown or spoken.** `speakable()` already strips `<…>`, and Markdown rendering skips raw
  HTML. Both must be confirmed by a test, and the marker must not show in captions.
- **Detection.** A pure `asksToSave(text): boolean` in `web/src/speech.ts` returns true only when
  the marker is the last non-blank line of a finished reply.
- **When the countdown starts.** All of these must hold:
  - voice mode is open, the reply is done, and `asksToSave` is true;
  - the reply was spoken to the end: not cut by barge-in or a tap, not stopped, and nothing in it
    withheld by the private guard;
  - `canSpeak` is true;
  - the mic isn't muted and has no error;
  - no queued message is waiting;
  - the reply has no `approval` or `error`.

  The countdown starts when llacer goes quiet, at the same moment the user's turn begins.
- **During the countdown (3000 ms).**
  - The status label reads "Saving in 3 s · say no to change". It counts down 3, 2, 1, and the orb
    shows a draining ring (see design.md).
  - The mic listens as normal, and echo still goes through the existing `audible()`, `fromUser` and
    `dropEcho` checks.
  - An interim or final result with words (`/[\p{L}\p{N}]/u`) from the user cancels the countdown.
    Those words go to Claude as a normal voice turn when the user's turn ends.
  - Noise without words, and llacer's own echo, don't cancel it.
  - Muting, ending the call or an error cancels it. So does a tap: tapping means the user is
    looking at the screen.
- **When it runs out.** Any listener still open is aborted, since it has heard nothing that counts.
  Voice mode then sends `save` as a voice turn through the same path a spoken final takes, so
  Claude's "Saved." is read aloud. The thread shows a "save" bubble.
- **Missing marker.** If Claude leaves the marker out, nothing auto-saves, and the user says "yes"
  as today.

### 2. The 1.2 s end-of-turn timer

- `Listener.start(h, { endAfterMs })` gains a new option, and `hold` stays as it is. With
  `endAfterMs`:
  - The recognizer runs `continuous = true`.
  - A timer starts at the first `onresult` and restarts on every later one. When it fires, it calls
    `stop()`, which keeps what was heard and leads to `onFinal`.
  - Before any result arrives, the recognizer's own `no-speech` and `onend` still lead to `onEmpty`.
  - `abort()` and `stop()` clear the timer.
  - If the recognizer ends by itself, for example from Chrome's continuous-mode limit or a network
    blip, it ends exactly as today.
- In voice mode, `END_OF_TURN_MS = 1200`.
  - **User's turn.** A listener started on the user's turn uses `endAfterMs: END_OF_TURN_MS`.
  - **llacer's turn.** The barge-in watch keeps today's non-continuous mode. With continuous mode,
    llacer's echo would pile up across a whole reply and trip `fromUser`'s "two novel words" test.
  - **Turn change.** When llacer's turn ends, the listener may still be the non-continuous one with
    nothing attributed to the user. If so, it's aborted and restarted with the timer.
  - **Cut-ins.** A cut-in caught by the non-continuous watch isn't sent when it ends. It's held as
    pending text, and a timed listener starts at once. Words heard within 1.2 s of the cut-in's last
    result are added to the pending text, and the whole lot is sent when that listener's turn ends.
    If no words come for 1.2 s, the pending text is sent as is. A pure `EndOfTurn` helper in
    `speech.ts` does this buffering (`heard(text)`, `ended()`, a timer, and `onSend(text)`), so it
    can be tested with mock timers.
- `END_PHRASE` handling, the "Are you still there?" nudge, and give-up timings stay as they are.

### 3. Private read-aloud guard

- **Server.**
  - `readsPrivate(vault, tool, args, outcome): boolean` lives in `src/server/tool-events.ts`, beside
    `hidesPrivate`. It's true only when the private tier is unlocked, the call succeeded, the tool
    isn't a write (no `change` in its `toolResultEvent`), and the result contains decrypted private
    data. That means any of:
    - an item with `"private": true`, such as a private entry in a listing or a private entry read;
    - an in-place private part `<private id="…">…</private>` (not the self-closing placeholder);
    - a topic whose encrypted `private` object (ID numbers, private notes) is present and not empty.

    The builder confirms these result shapes against `read_entry`, `read_topic`, `search`,
    `timeline`, `list_entries` and `connections` while unlocked.
  - `mcpHooks().onResult` in `src/server/server.ts` calls it and notes
    `{ t: "private_read", tool }` on the job. It must not reuse the `session.unlocked` test that
    `markPrivate` uses, because that would mark every unlocked call.
  - `JobEvent` in `src/shared/api.ts` gains `| { t: "private_read"; tool: string }`. The event is
    stored with the turn, like `unlock_needed`.
- **Client state.** `apply()` in `web/src/chat.ts` sets `Reply.privateAt` to `r.text.length` at the
  first `private_read` of the turn. Later ones in the same turn don't move it. Replayed stored turns
  (`itemsFromTurns`) get the same value.
- **Scope.** Private text read in one turn stays in Claude's context for the rest of the
  conversation. So once any reply in the conversation has `privateAt`, every later reply in it is
  guarded from character 0. A pure `speakLimit(reply, items, allowed): number | undefined` does
  this, where `undefined` means speak everything.
- **Read-aloud.**
  - `useReadAloud(key, text, done, { limit, onWithheld })` feeds `SentenceFeed` only
    `text.slice(0, limit)`, and treats that slice as final once `limit` is set.
  - When the reply is done and text was withheld, it says once "Part of this is private, so it's on
    screen." and calls `onWithheld`.
  - `VoiceMode` and `App.tsx` both pass `limit`. `App.tsx:245` reads spoken answers aloud in
    Converse, so the guard is in the shared hook, not only in voice mode.
- **On screen.**
  - In voice mode, `onWithheld` turns captions on, and the caption hint reads
    `Say "read it aloud" to hear it`. Pocket mode stays on. The user sees it when they look.
  - In Converse the reply is already on screen.
- **Allowing it.**
  - **Setting.** It's stored in `localStorage` key `llacer.voice.readPrivate` (`"on"` or missing),
    default off. In voice mode it's a pill in the top bar: "Private: on screen" or "Private: read
    aloud" (see design.md). Converse's read-aloud obeys the same setting.
  - **By voice.** `READ_PRIVATE = /^(please )?read (it|that|them)( out)? ?(aloud|out loud)[.!]*$/i`
    is checked like `END_PHRASE` and never sent to Claude. It reads the withheld part of the last
    reply, and allows private read-aloud for the rest of this call without saving the setting.
  - The notice doesn't contain the trigger words, so llacer's own echo can't trigger it.
- **The prompt rule stays.** "Don't read private entries or private notes aloud…" remains as the
  first layer. The client guard is the backstop.

### 4. Barge-in (unchanged)

Verify by hand, and by the existing `test/speech.test.ts` tests. Talking over llacer holds it.
Noise lets it resume. A real cut-in stops it and is sent, now through `EndOfTurn`. A tap stops it.
On the speaker, llacer's echo doesn't trigger a cut-in.

## Edge cases

- **Silence after a non-save question.** Nothing happens unless the marker is there. The marker is
  only valid as the last line, and the prompt forbids it outside the journal read-back.
- **User starts talking at 2.9 s.** The first interim with words cancels the countdown, and the
  words go to Claude.
- **"No, make it Tuesday".** This is an ordinary turn, and Claude edits and reads back again,
  possibly with a new marker. The countdown restarts for the new reply only.
- **Queued message.** The user spoke while llacer was still thinking, and the message is waiting.
  There's no countdown, because the queued message goes next.
- **Read-back cut by barge-in that turns out to be noise.** `falseAlarm` resumes the read-back. The
  countdown only counts it as spoken to the end if it actually finished. A resumed sentence that
  finishes is fine.
- **Read-back withheld by the private guard.** There's no countdown, and the user says "read it
  aloud" or "yes".
- **Private read mid-reply.** Text streamed before the read ("Let me check.") is spoken. Everything
  after it is withheld.
- **Vault locked.** Results hold no private data, so there's no `private_read`. The existing
  `unlock_needed` flow is unchanged.
- **Unlock happens mid-call.** Later reads may emit `private_read`, and the guard applies from then
  on.
- **Recognizer ends on its own in continuous mode** (Android Chrome, roughly a 60 s cap). What was
  heard goes as `onFinal`, as now, and voice mode listens again.
- **Long silence on the user's turn.** The 1.2 s timer never arms without a result. The existing
  `silence()` path handles it, as now.
- **`speechSynthesis` missing.** There's no read-aloud and no countdown. The guard is moot.
- **Reopened conversation that touched private data.** `privateAt` is rebuilt from stored events, so
  the guard holds after a reload.

## Tests that prove it

Run `npm test` (node --test). Every rule that can be tested is a pure function or class with faked
globals and `node:test` mock timers.

`test/speech.test.ts`:
- `Listener` with a fake recognizer and `endAfterMs: 1200`. It sets `continuous = true`. It doesn't
  stop before 1200 ms after the last result, it stops at 1200 ms and reports `onFinal` with
  everything heard, and each new result restarts the timer. With no results, `onEmpty` comes from
  the recognizer's end. `abort()` clears the timer. Without `endAfterMs`, `continuous` stays false.
- `EndOfTurn`: words within 1.2 s are joined, and words after 1.2 s go as a new send. `ended()` with
  nothing pending sends nothing.
- `asksToSave`: true for a reply ending in the marker, and false when the marker is mid-text,
  missing, or the reply isn't done.
- `speakable("Save it? <!-- llacer:confirm-save -->")` doesn't contain "llacer" or "confirm".
- `SentenceFeed` and the limit: with `limit` set, nothing past `limit` is ever returned across
  streaming calls.
- `speakLimit`: an earlier private reply guards later ones from 0, `allowed` returns `undefined`,
  and a reply with no private read returns `undefined`.
- `READ_PRIVATE` matches "read it aloud" and "Read that out loud." It doesn't match "Part of this is
  private, so it's on screen."
- A silence-confirm countdown helper with mock timers: it fires `save` after 3000 ms, a worded
  interim cancels it, and a wordless one doesn't.
- The existing hold, resume and cancel tests still pass.

`test/server.test.ts`:
- With the fake engine and an unlocked vault, reading a private entry (or a public entry with a
  private part) emits `private_read`. The same read while locked doesn't. Reading a public entry
  doesn't. `create_entry` with `private: true` doesn't.
- The prompt asserts `/llacer:confirm-save/` and `/unless you say no/` in the spoken-turns section.
  It also asserts the marker is limited to the journal read-back.
- `itemsFromTurns` on stored events with `private_read` gives `privateAt`. If `chat.ts` can't be
  imported in node because of React, test the pure `apply` (exported) instead.

Manual (the done-when), in Chrome on localhost and on Android Chrome over HTTPS, phone speaker and
then headphones:
1. Open voice mode, put the phone down, and ask "what's on my to-do list?" The answer is spoken.
2. While it answers, say "wait, just the first one". llacer stops, and the answer is about the
   first one.
3. Say "journal: had lunch with Priya, um… at the lake". The pause before "at the lake" doesn't end
   the turn. llacer reads back and adds "I'll save it unless you say no."
4. Stay silent. The countdown shows, and after about 3 s "save" is sent and "Saved" is spoken.
5. Repeat step 3 and say "no, it was dinner". llacer reads back the change, and silence saves it.
6. Unlock, then ask about a private entry. llacer says "Part of this is private, so it's on screen."
   Captions show it. Saying "read it aloud" reads it.
7. Say "that's all". The summary lists the saved entries. The screen was never touched.

## Risks

- **Echo with continuous recognition.** If the timed listener runs while llacer is still audible,
  echo builds up. This is mitigated by using timed mode only on the user's turn, plus the existing
  2.5 s echo tail. It needs the manual check on the phone speaker.
- **Android Chrome continuous mode** repeats or resets results on some versions. `Listener` takes
  `final` and `interim` from `resultIndex`, as now. If it misbehaves, keep `endAfterMs` off on
  Android and note it.
- **Wrong auto-save.** A stray marker after a non-save question would send `save`. The prompt gains a line: a
  `save` with no draft pending gets "There's nothing to save." and saves nothing. The prompt also
  restricts the marker, and the client sends
  `save`, never `yes`, so a misplaced marker can't confirm a merge or delete.
- **Over-withholding.** The conversation-wide guard can silence a whole unlocked session after one
  private read. That's deliberate, because it's the safe default, and "read it aloud" or the setting
  lifts it. The finer per-reply option was weighed and set aside: later turns would again rely on
  the prompt.
- **Gaps in the guard.** Private data that reaches Claude without a matching result shape isn't
  caught. Examples are a tool result shape not covered by `readsPrivate`, and the resumed-history
  transcript of a private conversation. The prompt rule still covers these. The builder should add
  the history case if it's cheap: emit `private_read` when a turn is sent with unlocked private
  history.
- **Timing interplay** between the countdown, the 1.2 s timer, `ECHO_TAIL_MS` and `again()`
  restarts in `VoiceMode.tsx`. Keep each timer in its own ref, and clear them all in `end()` and on
  unmount.
