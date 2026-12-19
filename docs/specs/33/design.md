# Design for #33

## Composer orb
| State | aria-label (unchanged) | Tooltip (title) |
|---|---|---|
| idle | Talk to llacer | **Tap to talk · hold for voice mode** (new) |
| listening | Listening. Tap to send | same as the label |
| thinking | llacer is thinking | same as the label |
| speaking | Speaking. Tap to stop | same as the label |
| muted | Voice unavailable (or the `listenProblem()` reason) | same as the label |

- The orb looks the same. There is no hold-progress ring.
- Holding the orb for 500 ms opens voice mode while the pointer is still down.

## "◉ Voice mode" pill (Converse transcript row)
- Text unchanged: **◉ Voice mode**.
- New title: **Talk hands-free (or hold the orb)**.
- `ConverseRail`'s voice entry is unchanged.

## Voice mode: narrow screens (< 1100 px, phones)
No change: the full-screen dialog with the top row (Voice · 00:00 · Pocket), the big orb, the
state label, chips, captions and controls (CC, ✕, Mic), pocket mode after 20 s, and the
full-screen Summary.

## Voice mode: wide screens (≥ 1100 px): the floating card
The card sits over Explore, at the bottom left of the window, about 340 px wide. Explore's lens
tabs, canvas and record panel stay visible and usable.

```
┌ Explore ─────────────────────────────────────────────┬─ Record ──────┐
│  River  Timeline  Constellation  People …            │  Maya Lee     │
│                                                      │  person · …   │
│        (canvas follows what llacer mentions)         │               │
│ ┌──────────────────────────────┐                     │               │
│ │ VOICE                  02:14 │                     │               │
│ │          ( ◯ orb )           │                     │               │
│ │          LISTENING           │                     │               │
│ │  [Maya Lee] [Lisbon]         │                     │               │
│ │  llacer: …you met Maya in…   │                     │               │
│ │  YOU  “and when was that?”   │                     │               │
│ │     (CC)    (✕)    (🎤)      │                     │               │
│ └──────────────────────────────┘                     │               │
└──────────────────────────────────────────────────────┴───────────────┘
```

- **Top row:** "VOICE" (eyebrow) and the clock. **No Pocket button.**
- **Orb:** the stitched `LoopOrb` at about 120 px, with the same state colours and the state
  label below it: Listening, Interrupted · listening, llacer, Thinking, Waiting for unlock, Tap
  the mic to talk, Mic muted, or the error.
- **Chips:** up to 5 from the current reply. Clicking one selects it in Explore and opens no peek
  sheet.
- **Captions:** the same two lines, in a smaller type. CC hides them as before.
- **Controls:** CC, End conversation (✕) and Mute or Unmute microphone. Their aria-labels are
  unchanged, at 44 px.
- **Clicking the card's background** interrupts llacer while it speaks. Clicking Explore doesn't.
- **Screen readers:** a region named "Voice mode", not a modal dialog. The state label and
  captions stay `aria-live="polite"`.
- **Ending the call:** the card shows the Summary ("Conversation ended · 2 min 14 s", "Here's
  what we did" / "Nothing was saved", the Mentioned chips, Review entry and Done) and scrolls when
  it's long. Review entry and the chips select in Explore. Done closes the card, and Explore stays.
- **Motion:** the card fades and slides in. With reduced motion it simply appears.

### States
| State | What shows |
|---|---|
| Call starts from Converse or Today | The view switches to Explore and the card appears at the bottom left |
| Call starts on Explore | The card appears and Explore keeps its lens and selection |
| llacer mentions a person, place, entry or date | The selection moves to it in the current lens, and the record panel opens |
| Mentioned entry is private and the vault is locked | The record panel shows "◌ This entry is private. Unlock to read it" |
| User switches to another view mid-call | The card stays on that view and following pauses |
| Window narrows below 1100 px | The call becomes the full-screen voice mode, without restarting |
| Call ended | The Summary shows inside the card |

## User docs
`docs/ui-build-plan.md` is the only document that describes voice mode. Its two "Not done here"
items for these features go away, and one bullet describes the new behaviour (see plan step 7).
No other user doc changes.
