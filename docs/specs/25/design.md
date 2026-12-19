# Design: #25 Voice mode: make it fully hands-free

Voice mode keeps its layout: the top bar, the orb with its status label, chips, captions and the
three controls. This change adds one pill to the top bar, one new state, and one caption hint.

## Top bar

`Voice · 00:42 · [Private: on screen] [Pocket]`

- **The new pill** reads "Private: on screen" by default. Tapping it switches to "Private: read
  aloud", and tapping again switches back. It's a toggle (`aria-pressed`) with the accessible name
  "Read private things aloud".
- **What it saves.** The choice is kept in `localStorage` (`llacer.voice.readPrivate`) and also
  applies to spoken answers in Converse.
- **After "read it aloud".** Saying "read it aloud" during a call allows private read-aloud for the
  rest of that call. The pill then reads "Private: read aloud (this call)", and the stored setting
  doesn't change.

## Orb and status label: states

| State | Label | Orb |
|---|---|---|
| Listening (unchanged) | Listening | listening |
| Interrupted (unchanged) | Interrupted · listening | listening |
| Thinking (unchanged) | Thinking / Waiting for unlock | thinking |
| Speaking (unchanged) | llacer | speaking |
| **Confirming (new)** | Saving in 3 s · say no to change (counts 3 → 2 → 1) | listening, plus a thin accent ring that drains over 3 s |
| **Saving** (the countdown ran out) | Thinking | thinking (the "save" turn is in flight) |

- **Leaving Confirming.** It goes back to Listening when the user starts talking, and the ring
  disappears. A tap or mute also cancels it.
- **Pocket mode.** The ring is drawn with the same dim ring as the pocket screen, so a glance at a
  pocketed phone shows it. The read-back itself ends "Saving it in a few seconds." That phrase
avoids "no" and "yes", so its echo on the speaker can't be mistaken for an answer.

## Captions

- **Confirming.** The current line shows llacer's read-back. The marker never shows.
- **Withheld private text.** Captions turn on if they were off, and show the whole reply. Under it,
  in muted small text, a hint reads: `Private — not read aloud. Say "read it aloud" to hear it.`
- **The spoken notice** is "Part of this is private, so it's on screen."
- **The thread.** A "save" sent by silence shows in the Converse thread as the user's bubble "save"
  (with the voice mark), like any spoken turn.

## Converse (outside voice mode)

The layout doesn't change. When a spoken answer is withheld, llacer says "Part of this is private,
so it's on screen." The reply is already on screen.

## User docs

The only user-facing doc for voice is `docs/ui-build-plan.md`:

- Drop "confirming a save by 3 s of silence" from "Not done here".
- Describe silence-confirm (3 s, "say no to change").
- Describe the 1.2 s pause that ends a turn.
- Describe the private guard: the "Private:" pill, "read it aloud", and the `private_read` event.

The README has no voice-mode section, so nothing else changes.
