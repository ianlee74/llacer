# Plan: #25 Voice mode: make it fully hands-free

Build in this order. Each step leaves `npm test` and `npm run typecheck` green.

1. **The `private_read` event (server).**
   - Changes `src/shared/api.ts` (new `JobEvent` member), `src/server/tool-events.ts`
     (`readsPrivate`, next to `hidesPrivate`) and `src/server/server.ts` (`mcpHooks().onResult`
     notes the event).
   - First, read real results while unlocked (`read_entry`, `read_topic`, `search`, `timeline`,
     `list_entries`, `connections`) to confirm the three signals: `"private": true`, in-place
     `<private id="…">…</private>`, and a non-empty topic `private` object.
   - Exempt `prepare_entry`.
   - Also emit `private_read` (tool `"history"`) when a turn goes out with an unlocked private
     conversation's history: find where the server builds the job's `history`.
   - Check: new `test/server.test.ts` cases (unlocked private read emits it, locked doesn't, public
     doesn't, a private `create_entry` doesn't, `prepare_entry` doesn't, and the private-history
     resume does).

2. **Carry it into the reply (client state).**
   - Changes `web/src/chat.ts`: `Reply.privateAt`, the `apply()` case for `private_read` (first one
     only), and clearing it in `restart()`. Export `apply` if tests need it.
   - Check: typecheck (the `apply` switch is exhaustive), plus a test that `itemsFromTurns` or
     `apply` sets `privateAt` from stored events.

3. **The read-aloud guard (shared hook).**
   - Changes `web/src/speech.ts`: `speakLimit()`; `useReadAloud` gets `limit` and `onWithheld` and
     the spoken notice "Part of this is private, so it's on screen."; the `READ_PRIVATE` regex; and a
     `readPrivateSetting()` / `setReadPrivate()` pair over `localStorage` key
     `llacer.voice.readPrivate`.
   - Changes `web/src/App.tsx`: pass `limit` to Converse's `useReadAloud` (around line 245).
   - Check: `test/speech.test.ts` cases for `speakLimit`, the feed never passing `limit`, and
     `READ_PRIVATE` (matches the trigger, not the notice).

4. **Voice mode uses the guard.**
   - Changes `web/src/VoiceMode.tsx`:
     - pass `limit` from `speakLimit(reply, items, allowed)`, where `allowed` is the setting OR a
       per-call ref;
     - `onWithheld` turns captions on and sets the caption hint;
     - the top-bar pill "Private: on screen" / "Private: read aloud";
     - `READ_PRIVATE` is handled beside `END_PHRASE`: it sets the per-call allow, replays the last
       reply's withheld part and sends nothing.
   - Changes `web/src/app.css` for the pill and hint.
   - Check: run by hand with an unlocked demo vault (see the memory note on demo vaults: clear
     `LLACER_VAULT`).

5. **The 1.2 s end-of-turn timer.**
   - Changes `web/src/speech.ts`: `Listener.start(…, { endAfterMs })` (continuous, timer restarted
     on each result, cleared on stop and abort), plus the `EndOfTurn` buffer.
   - Changes `web/src/VoiceMode.tsx`:
     - `END_OF_TURN_MS = 1200`, with timed mode on the user's turn only;
     - restart the listener in timed mode when llacer's turn ends and it has heard nothing from the
       user;
     - route cut-ins through `EndOfTurn`;
     - factor the "send what was heard" code out of `onFinal` so cut-ins, timed turns and the
       countdown share it.
   - Check: `test/speech.test.ts` with a fake recognizer and `mock.timers` (the Listener and
     `EndOfTurn` cases in spec.md). Then by hand: pause about 1 s mid-sentence and the turn doesn't
     end. Talk over llacer on the speaker and on headphones, and barge-in still works.

6. **The confirm-save marker (prompt).**
   - Changes `src/agent/prompts.ts`. Rewrite the "Don't read private entries or private notes
     aloud" bullet, so Claude answers normally, public part first, and the app decides what's read
     aloud.
   - In the "Spoken turns" bullet on saving and the spoken-turn sentence in `DRAFT`:
     - the read-back ends "Saving it in a few seconds." and then `<!-- llacer:confirm-save -->` on
       its own line;
     - the marker is only for the journal read-back, never for merges, deletes or other questions;
     - "no" means ask what to change;
     - "save" (what silence sends) saves exactly what was read back;
     - a "save" with nothing pending gets "There's nothing to save."
   - Check: the prompt assertions in `test/server.test.ts`. The existing prompt tests
     (`card-changes`, `logged`, `speed`, `api-engine`) still pass.

7. **Silence confirms (client).**
   - Changes `web/src/speech.ts`:
     - `asksToSave()`, and `ANSWER_WORDS`;
     - a small `ConfirmCountdown`: start, pause and resume (at least 1 s left), cancel, fire after
       3000 ms;
     - `Listener`'s optional `onSpeechStart`.
   - Changes `web/src/VoiceMode.tsx`:
     - start the countdown when the reply is done, `asksToSave`, spoken to the end (track cut, stop
       and withheld), `canSpeak`, not muted, no error, no queued message, and no approval or error;
     - pause it on speech start;
     - cancel it on a worded result that is `fromUser` or holds an answer word, and send those words
       even if `fromUser` is false;
     - also cancel it on mute, a tap, `end()` and unmount;
     - when it fires, abort the listener and send `save` as a voice turn;
     - the label "Saving in 3 s · say no to change" with a countdown, and the orb ring.
   - Changes `web/src/app.css`, and `web/src/Orb.tsx` if the ring needs a new orb state, for the
     countdown ring.
   - Check: `test/speech.test.ts` cases for `asksToSave`, `speakable` dropping the marker, and the
     countdown with mock timers. Then by hand: steps 3–5 of the manual script.

8. **Docs.**
   - Changes `docs/ui-build-plan.md`:
     - remove "confirming a save by 3 s of silence" from "Not done here";
     - describe silence-confirm, the 1.2 s end of turn, `private_read` and the guard, the "Private:"
       pill and "read it aloud";
     - add `private_read` to the event list.
   - Check: read it through.

9. **Done-when run.** Run the manual script in spec.md in Chrome on localhost, then on Android Chrome
   over HTTPS, on the phone speaker and then on headphones, without touching the screen. Record what
   was run in the PR. If continuous recognition misbehaves on Android, turn `endAfterMs` off there and
   note it.
