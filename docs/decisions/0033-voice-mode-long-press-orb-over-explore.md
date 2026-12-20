# 0033: Voice mode: long-press entry and the orb over Explore (#33)

**Built.** Holding the composer orb for 500 ms (`LONG_PRESS_MS`) opens voice mode while still held; a tap still starts and stops listening. The orb, the "◉ Voice mode" pill and `ConverseRail` share one `openVoice()` in `App.tsx`: a `listenProblem()` reason shows in the transcript line and voice mode stays shut; otherwise a running listener is aborted (nothing sent) and reading aloud stops. At ≥ 1100 px (`wide`) the view goes to Explore and `VoiceMode` shows as a floating card at the bottom left (`role="region"`, no Pocket, Summary inside, 44 px buttons, entrance off under reduced motion). Phones keep the full-screen dialog. Explore selects the newest chip of each llacer reply once (`nextFollow` in `web/src/voiceFollow.ts`, tested in `test/voice-follow.test.ts`); chip clicks during a floating call select in Explore, and `explore()` ends the call only on narrow screens.

**Decisions and why.**
- The hold replaces push-to-talk: no pair of thresholds works, since a push-to-talk hold lasts the whole sentence. `ui-build-plan.md` already called push-to-talk a stand-in for this gesture.
- The pill and rail entry stay as the keyboard and screen-reader equivalent of the hold.
- `VoiceMode` is mounted once outside the views with `layout={wide ? "float" : "full"}` and the same hook order, so crossing 1100 px mid-call restyles without remounting (no dropped mic or reset clock), and the mic never runs under a hidden view.
- Follow only llacer's chips, newest per reply, only while Explore shows, skipping the current selection. The first follow of a call pushes history and later ones replace it, so Back leaves the call's browsing in one step; a manual chip click pushes its own entry and the next follow pushes again, so Back still reaches the click.
- The Summary's chips and Review entry use the chip-click path, so they work when Explore isn't showing.
- Locked private entries open in Explore with the existing "Unlock to read it"; no unlock dialog pops up.
- `Orb.tsx` swallows the pointerup and click that end a long-press, since Explore's pan/zoom treats an unmatched pointerup as a tap.
- The card's top row wraps to fit #25's "Private" pill.

**Turned down.** Separate thresholds for push-to-talk and voice mode; a speech-gated hold (noise decides the mode); hold-then-slide-to-lock (needs a new affordance; possible later); opening on release (no cue when to let go); removing the pill (strands keyboard users); following every mention (Explore jumps around) or the user's speech (needs entity resolution the client lacks).

**Open.** Manual browser checks M1–M13 were not run. M5's "Ctrl K to jump" can't work mid-call because the ask box is hidden in voice mode.
