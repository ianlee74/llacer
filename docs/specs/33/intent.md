# Intent for #33: Voice mode: long-press entry and the orb over Explore

This is the intent comment on the issue. The comments didn't answer its open questions, so the
spec picks defaults (see "Open questions: answers" below). The owner can reverse any of them.

## Summary
Two voice-mode details from the Interface Design doc that aren't built yet:
1. A long-press on the composer's orb opens voice mode.
2. On desktop, voice mode shows the orb floating over Explore instead of taking the whole
   screen. Explore opens the chips (people, places, entries, dates) as they come up in the
   conversation.

## Type and rationale
Feature. Both behaviours are new. `docs/ui-build-plan.md` lists them under "Not done here", so
nothing that exists is broken.

## Problem or goal
- **Entry:** the `Orb` in `web/src/Orb.tsx` starts and stops listening on a tap, and a 350 ms
  hold starts push-to-talk (`onHoldStart`/`onHoldEnd`). Voice mode opens only from a pill button
  in the dock's transcript row (`App.tsx`) or from `ConverseRail`'s `onVoice`. The design wants a
  long-press on the orb to open it. That gesture clashes with push-to-talk, so the mapping has to
  be decided.
- **Orb over Explore:** `VoiceMode` is a full-screen overlay. Its chips open a peek sheet, not
  Explore. On desktop the design keeps Explore visible with the orb floating over it, and moves
  Explore's selection to whatever llacer mentions. Today `explore()` also closes voice mode.

## Affected areas
`web/src/Orb.tsx`, `web/src/App.tsx`, `web/src/VoiceMode.tsx`, `web/src/app.css`,
`docs/ui-build-plan.md`. There will also be a new pure helper module with its test.

## Acceptance hints
- A long-press on the composer orb opens voice mode, and tap-to-listen still works.
- On a desktop-width screen, voice mode shows Explore with a floating orb and keeps its captions
  and controls. When a person, place, entry or date is mentioned, Explore selects it without
  ending the call.
- On a phone, voice mode stays full screen.
- It respects reduced motion and works with the keyboard and screen readers. The long-press needs
  an equivalent.

## Open questions: answers (defaults chosen by the spec, no owner answer yet)
- **Push-to-talk vs long-press:** the long-press replaces push-to-talk. A hold of 500 ms opens
  voice mode, and a tap still starts and stops listening. Different thresholds can't work: a
  push-to-talk hold lasts as long as the sentence, so any longer threshold would fire in the
  middle of speaking. `ui-build-plan.md` already describes push-to-talk as the stand-in for this
  gesture.
- **Voice mode button and `ConverseRail` entry:** both stay, as the keyboard and screen-reader
  equivalent of the long-press.
- **What Explore follows:** only the chips in llacer's replies, not the user's speech. It follows
  the newest one, and each target once per reply.
- **Locked/private entries:** they open in Explore as they do anywhere else. The record panel
  shows its existing "Unlock to read it", and no unlock dialog pops up by itself.
- **Desktop width and view:** the existing `wide` breakpoint (`(min-width: 1100px)`). Opening
  voice mode at that width switches to Explore, and the orb floats there.
- **Coordination with #25:** build after #25 (PR #133) merges, and rebase onto it. The two
  aren't functionally dependent, but both edit `VoiceMode.tsx` and the same paragraph of
  `ui-build-plan.md`.
