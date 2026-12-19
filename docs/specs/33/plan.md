# Plan for #33

0. **Sequence after #25.** Wait for PR #133 (#25, voice mode hands-free) to merge, then branch
   from or rebase onto the new `main`. Read its changes to `VoiceMode.tsx` and to the "Not done
   here" paragraph in `ui-build-plan.md` before editing them.
   - Check: `git log main --oneline | grep "#25"` shows it merged.

1. **Pure helper and its tests.** Create `web/src/voiceFollow.ts` with
   `export const LONG_PRESS_MS = 500`, a `FollowLink = { kind: string; id: string }` type,
   `followKey(l)` (`kind/id`) and `nextFollow(links, followed: ReadonlySet<string>)` (the last
   link if its key isn't in `followed`, otherwise `null`). Use erasable syntax only and no
   imports from `.tsx` files. Create `test/voice-follow.test.ts` with cases 1–6 from the spec.
   - Files: `web/src/voiceFollow.ts`, `test/voice-follow.test.ts`.
   - Check: `npm test` and `npm run typecheck` pass.

2. **Orb: the hold opens voice mode.** In `web/src/Orb.tsx`:
   - Replace `onHoldStart`/`onHoldEnd` with `onLongPress()`, fired once when `LONG_PRESS_MS`
     passes.
   - Keep the `held` flag that swallows the following click. Drop `holding`, since nothing waits
     for the release.
   - Update the doc comment ("Tap to start and stop listening; hold for voice mode").
   - Add the idle tooltip from `design.md`, keeping the aria-label as it is.
   - Files: `web/src/Orb.tsx`.
   - Check: the web typecheck fails only at the `App.tsx` call site (fixed in step 3).

3. **App: one way in, and the mount moved.** In `web/src/App.tsx`:
   - Add `openVoice()`, which runs `listenProblem()`. If there's a reason, it calls
     `setVoiceError` and stops there. Otherwise it aborts a running listener, stops reading
     aloud, calls `setVoiceOpen(true)` and, if `wide`, closes any peek sheet (`setPeek(null)`)
     and, if `route.view !== "explore"`, calls `go({ view: "explore" })`.
   - Use `openVoice()` from the orb (`onLongPress`), the "◉ Voice mode" pill (add the title from
     `design.md`) and `ConverseRail`'s `onVoice`.
   - Drop the `hold` argument from `listen()` and the `listen(true)`/`stop` hold wiring.
   - Move `{voiceOpen && <VoiceMode …/>}` from inside `.conv-main` to beside `PeekSheet`, still
     inside `RefsProvider`, and pass `layout={wide ? "float" : "full"}`.
   - Files: `web/src/App.tsx`.
   - Check: the web typecheck passes (with a stub `layout` prop added in step 4 first if
     needed). Manual M1 opening and M10.

4. **VoiceMode: the floating layout.** In `web/src/VoiceMode.tsx`, add the props
   `layout: "full" | "float"` and `onMention?(t: LinkTarget): void`. When the layout is
   `"float"`:
   - The root is `className="voice float"`, `role="region"` and `aria-label="Voice mode"`, with
     no `aria-modal`.
   - Leave out the Pocket button and skip the pocket timer. Also clear `pocket` if the layout
     switches to float while it's on.
   - Pass `float` to `Summary` so it renders as `voice float summary` (a region, not a dialog).
   - Keep the hooks in the same order in both layouts. Only the markup and classes differ, so a
     layout change never remounts the component or restarts the call.
   - Update the file's header comment to describe both layouts.
   - Files: `web/src/VoiceMode.tsx`.
   - Check: the web typecheck passes. Manual M7 and M8.

5. **Floating styles.** In `web/src/app.css`, add `.voice.float`:
   - Fixed at the bottom left (`left: 20px; bottom: 20px; inset: auto`), about 340 px wide,
     `max-height: 70vh`, a card surface with border and shadow, and `z-index` below dialogs but
     above Explore.
   - The smaller `.vorb` (about 120 px), `.vcap .cur` font, `.vbtn` (44 px) and `.vctl` padding.
   - The `.voice > *` max-width rule should stay harmless inside the card.
   - An entrance fade and slide, turned off under `@media (prefers-reduced-motion: reduce)`.
   - `.voice.float.summary` scrolls.
   - Add `-webkit-touch-callout: none; user-select: none` to `.orb` if it doesn't have them.
   - Files: `web/src/app.css`.
   - Check: `npm --prefix web run build`. Manual M1, M9 and M12 at 1100 px and 1600 px, light and
     dark themes. The card doesn't cover the record panel.

6. **Following and chips in Explore.**
   - In `VoiceMode.tsx`, keep a `followed` ref (a `Set`) that resets when `replyKey` changes. Add
     an effect on `reply?.text` that, in float layout, runs
     `nextFollow(llacerLinks(reply.text), followed)` and, on a hit, adds its key and calls
     `onMention`.
   - In `App.tsx`, add `followMention(t)`:
     - Do nothing unless `routeRef.current.view === "explore"`.
     - Skip it if the target is already the selection.
     - Otherwise call `go(selectIn(route, sel), { replace: followedThisCall.current })` and then
       set `followedThisCall.current = true`. Reset `followedThisCall` whenever voice mode opens.
   - Pass `followMention` as `onMention`. In float layout, also pass it as VoiceMode's `onOpen`
     (used by "Review entry"), so the Summary's chips select in Explore too.
   - Change `openChip`: when `voiceOpen && wide`, call `followMention`-style selection, pushing
     history and leaving the call running, instead of `peekChip` or the aside.
   - Change `explore()`: call `setVoiceOpen(false)` only when `!wide`.
   - Files: `web/src/VoiceMode.tsx`, `web/src/App.tsx`.
   - Check: both typechecks and `npm test` pass. Manual M4, M5, M6 and M11.

7. **Docs.** In `docs/ui-build-plan.md`:
   - Remove "and the orb's long-press into voice mode (a Voice mode button instead; the orb's
     hold is push-to-talk)" from the Phase 1 "Not done here" note. Keep the other items, as #25
     left them.
   - Remove "and Converse's orb floating over Explore in voice mode" from the Phase 4 note.
   - Add a short bullet near the voice notes covering four things: hold the orb (500 ms) for voice
     mode, tap to talk; the pill and rail entry kept for the keyboard; on wide screens a
     floating card over Explore, with no pocket mode, where Explore follows the newest chip of
     each reply; phone unchanged.
   - Files: `docs/ui-build-plan.md`.
   - Check: `git diff docs/ui-build-plan.md` touches only those lines.

8. **Final pass.** Run `npm test`, `npm run typecheck`, `npm --prefix web run typecheck` and
   `npm --prefix web run build`. Then run manual checks M1–M13 against a demo vault, with
   `LLACER_VAULT` cleared.
