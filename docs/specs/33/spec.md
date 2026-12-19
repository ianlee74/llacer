---
issue: 33
type: Feature
risk: medium
files_touched:
  - web/src/Orb.tsx
  - web/src/App.tsx
  - web/src/VoiceMode.tsx
  - web/src/voiceFollow.ts
  - web/src/app.css
  - test/voice-follow.test.ts
  - docs/ui-build-plan.md
---

# Spec for #33: voice mode: long-press entry and the orb over Explore

## Goal
1. Holding the composer's orb opens voice mode.
2. On a wide screen, voice mode floats a compact orb panel over Explore instead of covering the
   whole screen, and Explore selects each person, place, entry or date that llacer mentions,
   without ending the call.

## Defaults this spec chooses
Nobody answered the intent's open questions. These are the defaults; each can be reversed
cheaply.

- **The long-press replaces push-to-talk.** A hold of 500 ms opens voice mode, and a tap still
  starts and stops listening. Two thresholds can't coexist: a push-to-talk hold lasts as long as
  the sentence, so any longer "voice mode" threshold would fire while the user is speaking.
- **The "◉ Voice mode" pill and `ConverseRail`'s voice entry stay.** They are the keyboard and
  screen-reader equivalent of the long-press, which is pointer-only.
- **Explore follows only chips in llacer's replies.** It follows the newest one, and each target
  once per reply. It doesn't follow names in the user's speech.
- **"Desktop" means the existing `wide` media query** (`(min-width: 1100px)` in `App.tsx`;
  `ui-build-plan.md`'s 1180 px refers to the Converse dock, not this). Opening voice mode at that
  width goes to Explore.
- **Locked and private entries behave as they do anywhere else.** The record panel shows its
  locked state, and no unlock dialog opens by itself.

## Scope
- `Orb.tsx`: the hold opens voice mode (`onLongPress`), replacing `onHoldStart` and
  `onHoldEnd`. The tooltip mentions the hold.
- `App.tsx`:
  - Wire the long-press.
  - Move `VoiceMode`'s mount out of `.conv-main` so it renders on every view.
  - Pick its layout from `wide`.
  - Go to Explore when a floating call starts.
  - Follow mentions in Explore.
  - Stop `explore()` from ending a floating call.
  - Send chip clicks during a floating call to Explore.
- `VoiceMode.tsx`: a `layout` prop (`"full"` | `"float"`) and an `onMention` callback. In
  `"float"` there's no pocket mode, it isn't modal, and the end-of-call Summary shows in the
  floating panel.
- `voiceFollow.ts` (new, pure): `LONG_PRESS_MS` and `nextFollow()`, which decides what Explore
  follows next.
- `app.css`: the floating panel, which respects reduced motion.
- `test/voice-follow.test.ts` (new): unit tests for `voiceFollow.ts`.
- `docs/ui-build-plan.md`: drop the two "Not done here" items this builds, and describe the
  behaviour.

## Non-goals
- No push-to-talk. It goes away as a gesture. `Listener.start`'s `{ hold }` option in
  `speech.ts` stays, unused, and is not edited.
- No following of entities in the user's own speech, and no server-side entity resolution.
- The floating panel can't be dragged, resized or docked elsewhere.
- No change to the phone or narrow-screen voice mode. It stays full screen, with chips opening
  the peek sheet.
- None of #25's work: silence-confirms, voice barge-in changes, the end-of-turn timer and the
  private speech guard.
- No new keyboard shortcut for voice mode, and no Escape-to-end.
- No web component-test runner (that's #32). UI behaviour is covered by typecheck, build and the
  manual checks below.

## Behaviour

### 1. Orb gestures (composer, every view)
| Gesture | Before | After |
|---|---|---|
| Tap (pointer up before 500 ms), Enter or Space | Start listening, or stop and send, or stop reading aloud | Unchanged |
| Hold ≥ 350 ms | Push-to-talk until release | — |
| Hold ≥ 500 ms | — | Opens voice mode the moment the threshold passes (not on release). The click after the hold is swallowed, as today. |

- The hold timer starts on a primary-button `pointerdown` and is cleared on `pointerup`,
  `pointerleave` and `pointercancel`, as today. Only the time changes, from 350 to
  `LONG_PRESS_MS` = 500.
- What a long-press does depends on the state:
  - **Can't listen** (`listenProblem()` returns a reason): voice mode doesn't open. The reason
    shows in the transcript line (`setVoiceError`), as a tap shows it.
  - **Listening** (a tap started it): the listener is aborted, so nothing heard is sent, and
    voice mode opens.
  - **Reading a reply aloud:** reading stops and voice mode opens.
  - **llacer thinking (`busy`):** voice mode opens. Anything said goes next, through the
    existing queue.
- The orb only shows while the ask box is empty (otherwise it's the Send button), so a long-press
  never discards typed text or photos.
- The orb unmounts as voice mode opens (`dock` is `null` while `voiceOpen`), so the release lands
  on something else. It must not interrupt llacer (VoiceMode reacts to `pointerdown`, not
  `pointerup`), press a control, or select anything in Explore.
- `.orb` gets `-webkit-touch-callout: none` and `user-select: none` if it doesn't have them yet,
  so a long-press on a phone doesn't bring up the callout.

### 2. Entry points
- The orb's long-press, the "◉ Voice mode" pill (Converse's transcript row) and `ConverseRail`'s
  voice entry all go through one `openVoice()` in `App.tsx`. It stops reading aloud, opens voice
  mode and, when `wide`, goes to Explore (below).

### 3. Layout: full screen vs floating
- `layout = wide ? "float" : "full"`, read live. `phone` is always narrow, so it's always full.
- `VoiceMode` mounts once, outside `.app` (next to `PeekSheet`), so it isn't inside a
  `display: none` parent on Explore, Today, Projects or Health. When the window crosses 1100 px
  mid-call, only the layout prop and the styling change. The component must not remount, because
  a remount would restart the call.
- **Full** (narrow): exactly today's voice mode. It is a full-screen `role="dialog"`
  `aria-modal="true"`, with pocket mode after 20 s, the Pocket button, tap-anywhere-to-interrupt,
  chips opening the peek sheet (date chips open Explore and end the call, as today), and the
  full-screen Summary.
- **Float** (wide): a fixed card at the bottom left of the viewport, clear of Explore's record
  panel on the right. It isn't modal, so Explore stays usable underneath.
  - It is `role="region"` with `aria-label="Voice mode"`, not `aria-modal`.
  - It has the same parts at a smaller size: the top row ("Voice" and the clock), a small
    `LoopOrb` with its state label, up to 5 chips, captions, and CC, ✕ (End) and Mute.
  - No pocket mode: there's no Pocket button and no 20 s timer, so Explore never goes black. The
    wake lock stays on.
  - Tap-to-interrupt works only on the card (its own `onPointerDown`). Clicking Explore doesn't
    interrupt llacer.
  - The end-of-call Summary shows inside the card, scrolling, capped at about 70 vh. Its chips
    and "Review entry" select in Explore, and Done closes the card.

### 4. Starting a floating call
- If the current view isn't Explore, `openVoice()` goes to `{ view: "explore" }` (a normal
  history push, like the Explore tab). If it is Explore, the route doesn't change.
- When the call ends, the view stays on Explore.
- If the user switches view mid-call (Converse, Today…), the card stays and the call goes on.
  Following pauses while Explore isn't showing and picks up again when the user comes back. The
  app never navigates back to Explore by itself.
- If the window widens past 1100 px mid-call, the call turns into the card but stays on the
  current view. The app goes to Explore only when the call opens.

### 5. Explore follows what llacer mentions (float only)
- The targets are the chips of the reply on screen: `llacerLinks(reply.text)`, the same list
  that feeds the voice chips (topic, entry and date links).
- As the reply streams in, `nextFollow(links, followed)` returns the **last** link in the reply
  if it isn't in this reply's `followed` set, and otherwise `null`. Each new chip is followed as
  it appears, and Explore ends on the last one mentioned. A link that is already followed is
  never followed again in the same reply, so streaming tokens don't drag the user back after
  they click elsewhere. `followed` resets with each new reply.
- `VoiceMode` calls `onMention(target)`. `App` then does the following:
  - Nothing unless `route.view === "explore"`, and nothing if the target is already selected.
  - Otherwise it calls `go(selectIn(route, sel), { replace })`. `selectIn` keeps the current lens
    and moves river and graph to their own selection, as a jump does.
  - The first follow of a call pushes a history entry, and later follows in that call
    **replace** it. Back then leaves the call's browsing in one step instead of stepping through
    every mention.
- Clicking a chip (in the card, the Summary or any other `Chip` in the app) during a floating
  call selects it in Explore in the same way, without ending the call, instead of opening the
  peek sheet.
- `explore()` (Search, the ask box's jump list, the peek sheet's "Open in Explore") ends the call
  only in full layout. A floating call keeps going.
- **Private entries:** the selection goes through. If the vault is locked, the record panel shows
  its existing "◌ This entry is private. Unlock to read it". No unlock dialog opens by itself.
  Spoken replies already avoid reading private content aloud.

### 6. Reduced motion
- Under `prefers-reduced-motion: reduce` the card appears without its fade and slide.
  `LoopOrb` already stands still. Explore's selection changes don't add any animation.

## Edge cases
- **Release after the long-press** lands on the new surface. It doesn't interrupt, click or
  select (manual check M3).
- **Long-press, then the pointer drifts off the orb before 500 ms:** `pointerleave` clears the
  timer, so nothing happens.
- **Long-press while voice mode is already open:** impossible, because the orb isn't rendered.
- **Several chips arrive in one chunk:** only the last one is followed. The earlier ones count
  as skipped, not followed, so they won't be followed later unless they become the last link.
- **A reply repeats a link already followed in that reply:** it isn't followed again.
- **The next reply mentions the same target:** it is followed again (a new reply), but App skips
  it when it's already the selection.
- **The user picks something in Explore by hand:** the next *new* chip in a reply still moves the
  selection. The newest mention wins, as in decision 0023.
- **A chip for a topic or entry that doesn't exist:** Explore shows whatever its record panel
  shows today for an unknown selection. No special case.
- **Crossing 1100 px mid-call:** the same `VoiceMode` instance keeps the mic, clock and captions.
  Going narrow turns it into full screen, and pocket mode's timer starts from then.
- **A PeekSheet is open when the call starts on wide:** `openVoice()` closes it (`setPeek(null)`),
  because Explore now shows what the sheet would. The card's z-index sits below dialogs, so the
  unlock dialog stays on top.
- **The unlock dialog during a floating call** (a tool waits for an unlock): it shows on top, as
  today. The call keeps listening.
- **The dock:** it stays hidden while `voiceOpen`, as today, so Explore's foot has no ask box
  during the call.

## Tests

### Unit (`test/voice-follow.test.ts`, run by `npm test`)
`voiceFollow.ts` must stay erasable-syntax TS with no imports from `.tsx` (the root test runner
strips types and doesn't compile JSX). Its link type is its own `{ kind: string; id: string }`.
1. `LONG_PRESS_MS` is 500.
2. `nextFollow([], new Set())` is `null`.
3. One link, not yet followed: returns it. With its key in the set: `null`.
4. Links `[a, b]`, set empty: returns `b`, not `a`.
5. A stream: `[a]` → `a`; after adding `a`, `[a, b]` → `b`; after adding `b`, `[a, b]` → `null`;
   `[a, b, a]` → `null` (the last is `a`, already followed).
6. Keys are `kind/id`: `topic/x` and `entry/x` are different targets.

### Typecheck and build
- `npm run typecheck`, `npm --prefix web run typecheck` and `npm --prefix web run build` pass.
- `npm test` passes.

### Manual checks
Use a demo vault, not the real one. Clear `LLACER_VAULT` before starting the server, because the
session's environment may point at the real vault. Use a browser at ≥1100 px and one at
<760 px.
- **M1.** Converse at a wide width: tap the orb → listening. Tap again → sends. Hold the orb for
  about 0.6 s → voice mode opens while still holding, the view switches to Explore, and the card
  sits at the bottom left.
- **M2.** A quick hold (about 0.3 s) does nothing special: it acts as a tap (listening starts).
  No push-to-talk.
- **M3.** Hold over Explore's canvas area, then release: llacer isn't interrupted, nothing is
  selected, and no control is pressed.
- **M4.** Ask about a person, then a place. Explore's selection moves to each as it's mentioned,
  the lens stays the same (try Timeline), and the call doesn't end. Back after the call leaves
  Explore's call browsing in one step.
- **M5.** Click a chip in the card → it's selected in Explore with no peek sheet, and the call
  goes on. Use Ctrl K to jump to something → the call goes on.
- **M6.** Lock the vault and ask about a private entry. The record panel shows "Unlock to read
  it", and no dialog opens by itself.
- **M7.** Leave the card for 30 s: no pocket mode. Click Explore while llacer speaks: it keeps
  speaking. Click the card's empty area: it stops.
- **M8.** Mid-call, shrink the window below 1100 px → full screen, with the same clock and the
  mic still on. Widen again → the card, and the call wasn't restarted.
- **M9.** End the call from the card: the Summary shows in the card, and "Review entry" selects
  the entry in Explore. Done closes the card, and the view stays on Explore.
- **M10.** Phone width: hold the orb → full-screen voice mode exactly as before, with chips
  opening the peek sheet and pocket mode after 20 s.
- **M11.** Keyboard only: Tab to the "◉ Voice mode" pill → Enter opens voice mode. The orb with
  Enter or Space still only taps. A screen reader announces the card as the "Voice mode" region.
- **M12.** Reduced motion on: the card appears without animating, and the orb is still.
- **M13.** No mic permission: a long-press shows the reason in the transcript line and doesn't
  open voice mode.

## Risks
- **Losing push-to-talk.** Users who relied on hold-to-talk lose it, and a hold now opens a
  hands-free call. Tap-to-listen covers a single spoken question. If the owner wants
  push-to-talk back, the turned-down alternatives are below.
- **The mount move.** Moving `VoiceMode` out of `.conv-main`, and the layout switching without a
  remount, are the riskiest parts. A remount mid-call would drop the mic and restart the clock
  (M8).
- **Mic in a hidden tree.** Before this change, opening voice mode from a non-Converse view would
  run the mic under a hidden overlay. The new mount point removes that, and M1 and M10 check it.
- **Release after the long-press.** A stray release on Explore's canvases (pan/zoom handlers)
  could act on them (M3).
- **Merge conflicts with #25** (PR #133, open). Both edit `VoiceMode.tsx` and the "Not done
  here" paragraph at `ui-build-plan.md` about line 283. Build after #25 merges and rebase onto
  it.

## Alternatives turned down
- **Different thresholds** (350 ms push-to-talk, about 800 ms voice mode, or the other way
  round). This can't work, because a push-to-talk hold lasts the whole sentence.
- **A speech-gated hold** (a hold escalates to voice mode only if nothing has been heard yet).
  This is fragile: background noise or the first syllable decides which mode the user gets.
- **Hold, then slide up to lock into voice mode.** This keeps push-to-talk but needs a new
  visual affordance the design doesn't have. It can be added later if push-to-talk is missed.
- **Opening on release after the threshold.** This is safer for the release (the orb is still
  mounted), but there's no feedback for when to let go.
- **Removing the "◉ Voice mode" pill.** That would leave keyboard and screen-reader users without
  a way in.
- **Following every mention, or the user's speech.** Every mention makes Explore jump around,
  and following speech needs entity resolution the client doesn't have.
