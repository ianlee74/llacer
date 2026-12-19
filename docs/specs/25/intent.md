# Intent: #25 Voice mode: make it fully hands-free

Issue #25 has no comments, so there is no `<!-- sdlc:intent -->` comment and there are no answered open
questions. This intent comes from the issue body, checked against `main` at 7ca35fd.

## What the owner wants

A whole spoken session runs in voice mode (`web/src/VoiceMode.tsx`) without touching the screen:
ask a question, journal something, confirm the save by staying silent, and interrupt llacer by
talking. Privacy for read-aloud must not rest only on the system prompt.

## The four items, and where each stands

1. **"Silence confirms" before saving: to build.** llacer reads back in one sentence what it will
   save. About 3 s of silence after that saves it. "Yes" saves it too, and "no" (or a correction)
   changes it. `docs/ui-build-plan.md` lists this under "Not done here".
2. **Interrupting by voice: already built; verify only.** Commits 500af89 and a7d7bea keep the mic
   open while llacer talks. Speech holds llacer (`mayBarge`) and noise lets it carry on (`falseAlarm`).
   llacer's own voice is filtered out (`fromUser`, `dropEcho`, `ECHO_TAIL_MS`), and tapping still
   interrupts. The issue asked to listen while llacer talks only on headphones and to keep
   tap-to-interrupt on the speaker. That is replaced by `main`'s echo filtering, which works on both
   without detecting headphones (browsers can't reliably detect them). Headphone detection is not
   wanted.
3. **An explicit ~1.2 s end-of-turn silence timer: to build.** It replaces the browser recognizer's
   own end-of-speech, so short pauses mid-thought don't end the user's turn.
4. **A client-side guard on private content: to build.** Text that came from private vault data is
   not sent to `speechSynthesis` unless the user has allowed it. llacer offers to show it on screen
   instead. The prompt rule (`src/agent/prompts.ts:81`, cited as line 55 in the issue) stops being
   the only guard. spec.md explains why it is reworded.

## Done when

A full spoken session works without touching the screen: ask, journal, confirm by silence and
interrupt by voice. Voice needs HTTPS or localhost.
