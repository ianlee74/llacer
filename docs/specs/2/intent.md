# Intent: AI settings to enable, disable and order the available models

Issue: ianlee74/llacer#2. Source: the issue and its intent comment of 2026-12-27. Nobody has answered
the comment's open questions, so the last section says how the spec treats each one.

## Summary

Replace the one Claude Code model and one Claude API model in Settings → AI with an ordered list of
every provider's models. Each model can be enabled, disabled and reordered. Add Google Gemini. llacer
uses the first enabled, available model and moves on when one is unavailable.

## Type and reason

Feature: new controls, a new provider and broader fallback. Today's behaviour is as documented.

## Problem

The owner wants control over which models run, and in what order. Today:

- `EngineRouter` always prefers Claude Code. It uses the API only when Claude Code is unavailable,
  after approval in each conversation.
- Availability covers a missing CLI, sign-in or key. Rate limits and model errors end the turn
  instead of trying another model.
- Research has its own model, but the API engine ignores it and uses the chat's API model.
- API requests to non-Haiku models let Anthropic pick a refusal fallback model, which could be one
  the user disabled.

## Settled by the issue

- The list holds all models of all providers, Google Gemini included.
- llacer moves to the next model when anything makes the current one unavailable.
- The provider order is the same for everything. Chat and research can each pick their own model.
- JobTracker's AI settings are the reference for look and feel.

## Done when

- Every available model is listed and can be enabled, disabled and reordered, and that persists.
- New conversations use the first enabled model that is available, then the next in order.
- A disabled model never runs, including in research, background tagging and refusal fallbacks.
- Paid API use, Gemini included, still needs consent: per conversation in chat, an opt-in for research.
- Saved models and efforts carry over. Values set by `LLACER_*` variables or `--model` show as fixed.
- With every model disabled, chat and research say so clearly and point to Settings → AI.
- The Gemini key is protected like the Anthropic key, and the docs say what goes to Google.

## Open questions, and how the spec treats them

| Question | Status |
|---|---|
| Which parts of JobTracker's AI settings should be matched? | **Owner decides.** The repository couldn't be read. |
| Are models ordered freely across providers, or within an ordered provider list? | **Owner decides.** The spec recommends an ordered provider list. |
| How does chat's or research's own pick interact with the shared order? | **Owner decides**, with the question above. Recommended: the pick is tried first, then the list. |
| Could Gemini ship second? | **Owner decides.** The plan works either way. |
| Are models discovered or a maintained list? Do typed ids stay? | Assumed: a list kept in llacer, and typed ids stay. |
| If a model fails mid-conversation or after tools ran, switch? | Assumed: switch only while nothing has been shown and no tool has run in that turn. |
| Does consent cover all paid providers or each one? | Assumed: each one, because the data goes to a different company. |
| Is Gemini API-key only? Must it support web search and research at launch? | Assumed: key only; research yes, web search no. |
