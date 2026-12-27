# Design

**Not approved yet.** The issue names JobTracker's AI settings as the reference, but they couldn't be
read. This proposal uses llacer's own Settings styles (`set-row`, `switch`, `pill-btn`) and layout A
from [spec.md](spec.md). Model names and prices are examples.

## Settings → AI

```
AI
Which AI models answer your chats and do research, in what order, and when they may cost money.

Models
llacer uses the first one that's on and working, then the next.

┌ 1  Claude Code · your subscription            Ready    [↑][↓]  (on) ┐
│      Sonnet 5.5                                        [↑][↓]  (on) │
│      Opus 5.6      Reached its limit. Tried again at 3:40 PM. [↑][↓] (on) │
│      ▸ Show 12 that are off                                         │
│      Effort [Medium ▾]                          Add a model id…     │
├ 2  Claude API · costs money, asks first       Ready    [↑][↓]  (on) ┤
│      Sonnet 5.5                                        [↑][↓]  (on) │
│      ▸ Show 12 that are off                                         │
│      Effort [Medium ▾]   Key saved on this PC. Remove it   Add a model id… │
├ 3  Google Gemini · costs money, asks first    Needs a key [↑][↓] (on) ┤
│      ▸ Show 4 that are off                                          │
│      API key [••••••••••]  [Save key]                               │
└─────────────────────────────────────────────────────────────────────┘

Chats
First choice   [Follow the list ▾]
Search the web [With my subscription only ▾]

Research
First choice   [Opus 5.6 · Claude Code ▾]
Effort         [Same as your chats ▾]
Use Claude API credits      (on)
Use Google Gemini credits   (off)
```

### Controls

- **Arrows** move a provider among providers, or a model within its provider. The first has no ↑, the
  last no ↓. Focus stays on the moved row, and a status line says "Opus 5.6 is now 1 of 14 in Claude
  Code." No dragging unless JobTracker has it.
- **Switches** save at once. A provider's switch dims its models and keeps their own switches.
- **Models that are off** are folded away under "Show 12 that are off", where they can be turned on or
  moved too. The fold is open when none of the provider's models is on. A row that's turned off stays in
  view until the page is opened again, so a slip is easy to undo.
- **Add a model id…** opens a field, "Model id, then Enter". A typed model starts on, comes last and has *Remove*.
- **First choice** offers *Follow the list* and the models that are on, each with its provider.
- Labels for screen readers name the row: "Move Opus 5.6 up", "Use Opus 5.6 with Claude Code".
- On a phone width, the arrows and switch go under the name.

### States

| State | What shows |
|---|---|
| Works | "Ready" by the provider |
| Provider can't run | "Not signed in", "Not installed", "Needs a key", "Out of credit" or "Can't be reached", with how to fix it below |
| Model can't run | The reason beside it, and when it's tried again |
| Fixed | "Set by LLACER_CLAUDE_MODEL" (or "Set by the --model option"). Its arrows and switch are disabled |
| Claude Code's own default | "Whatever Claude Code is set to. llacer stops it if that model is off here." |
| First choice is off | "Opus 5.6 is off, so the list is followed." |
| Every model off | Above the list: "Every AI model is turned off, so chats and research can't run. Turn one on below." |
| Saved list unreadable | "Your saved list couldn't be read, so every model is off. Turn on the ones you want." |
| Another device | Read-only, with "These can only be changed on the PC llacer runs on." No Research section, as now |
| Saving | Controls disabled, then "Saved. New conversations use it." or the error, with the old order back |

**Research's credits switches** show once that provider has a key, or while on:

- *Use Claude API credits*: "Lets research use Claude API models that are on, when the order gets to
  them. It doesn't ask each time."
- *Use Google Gemini credits*: "The same for Gemini. What research reads then goes to Google."
- Below both, when a paid provider that's allowed comes before Claude Code: "With this order, research
  uses paid credits first."

**By Gemini's key:** "What you write, and what llacer looks up in your vault to answer, goes to Google
when a Gemini model is used." Plus a line about unpaid keys, if Google's terms call for one.

The category's summary in the Settings list is the first model that chats would use ("Sonnet 5.5"), or "All off".

## Chat

**A paid model is next, and another could run without asking:**

> **Use Google Gemini for this conversation?**
> Claude Code has reached its limit. Gemini Pro is next in your list.
> Your Gemini key pays for it, and this conversation so far goes to Google. You'll be asked again in
> the next conversation.
> **[Use Gemini credits]** [Use Sonnet 5.5 (Claude Code) instead]

**Nothing else can run:** the same, with *Not now* as the second button. Choosing it shows "Not sent."
and how to get a model working.

- For the Claude API, "goes to Google" becomes "goes to Anthropic through your API key".
- When the paid model is simply first, the reason is "Gemini Pro is first in your list."
- In a call: "llacer needs your OK to use paid credits. End the call to choose."
- **Switching**, as the status line: "Sonnet 5.5 has reached its limit. Trying Opus 5.6…"
- **Afterwards**, small text under the reply, only when it wasn't the first in line: "Answered by Opus
  5.6 (Claude Code). Sonnet 5.5 had reached its limit."
- **After text or a tool:** the error, then "Send it again and llacer uses Opus 5.6."
- **Usage line:** "Claude API · …" or "Gemini API · …" in place of "API credits · …".
- **Every model off**, as the reply: "Every AI model is turned off. Turn one on in Settings → AI."

## Banner

| When | Text |
|---|---|
| Every model off | "⚠ Every AI model is turned off. Turn one on in Settings → AI." |
| Only paid models can run | "⚠ Claude Code isn't available: <reason> llacer can use the Claude API instead (Sonnet 5.5); it asks first, in each conversation." |
| None can run | "⚠ No AI model is available: <reason of the first>" |

## User docs

- **`docs/configuration.md`**: *Chat engines* rewritten around the list, waits, switching and consent;
  `GEMINI_API_KEY`, `LLACER_GEMINI_EFFORT`, `ai_models` and `gemini_effort` added; what a fixed
  `LLACER_CLAUDE_MODEL`, `LLACER_API_MODEL` and `--model` do now; `claude_model` and `api_model` marked as
  read only once; the `gemini-key` file; *What goes to Anthropic* becomes *What goes to the AI
  provider*; `LLACER_WEB` doesn't apply to Gemini; Claude Code's own helper model.
- **`SECURITY.md`**: the Gemini key among what isn't encrypted; a *What goes to Google* section next to
  Anthropic's; research and the threat model no longer name Anthropic alone; consent per provider.
- **`docs/container.md`**: the API key is no longer only a fallback; passing the Gemini key.
- **`docs/setup.md`**: choosing models, and adding a Gemini key.
- **`README.md`**: "Works with Claude" and *Web app* mention the list and Gemini.
- **`src/cli/llacer.ts`** help: the variables, and that Settings → AI holds the order.
