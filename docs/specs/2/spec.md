---
issue: 2
type: Feature
risk: high
files_touched:
  - src/core/ai-models.ts
  - src/core/app-config.ts
  - src/core/api-key.ts
  - src/shared/api.ts
  - src/agent/engine.ts
  - src/agent/router.ts
  - src/agent/claude-code.ts
  - src/agent/api.ts
  - src/agent/gemini.ts
  - src/agent/mcp-tools.ts
  - src/agent/prompts.ts
  - src/agent/usage.ts
  - src/agent/worker.ts
  - src/server/ai-settings.ts
  - src/server/jobs.ts
  - src/server/research.ts
  - src/server/run.ts
  - src/server/server.ts
  - src/server/tagging.ts
  - src/cli/llacer.ts
  - web/src/AiModels.tsx
  - web/src/SettingsPages.tsx
  - web/src/Settings.tsx
  - web/src/settings.css
  - web/src/App.tsx
  - web/src/Message.tsx
  - web/src/VoiceMode.tsx
  - web/src/api.ts
  - web/src/chat.ts
  - test/ai-models.test.ts
  - test/router.test.ts
  - test/gemini-engine.test.ts
  - test/fixtures/fake-claude.mjs
  - test/fixtures/fake-anthropic.ts
  - test/fixtures/fake-gemini.ts
  - test/ai-settings.test.ts
  - test/api-engine.test.ts
  - test/connectors.test.ts
  - test/lanes.test.ts
  - test/photos.test.ts
  - test/research-accounts.test.ts
  - test/research-run.test.ts
  - test/server.test.ts
  - test/speed.test.ts
  - test/web-search.test.ts
  - web/test/chat.test.tsx
  - web/test/fixtures.ts
  - web/test/research.test.tsx
  - web/test/settings.test.tsx
  - web/test/shell.test.tsx
  - docs/configuration.md
  - docs/container.md
  - docs/setup.md
  - docs/decisions/0002-ai-model-list.md
  - SECURITY.md
  - README.md
---

# AI settings: enable, disable and order the available models

## Goal

The user decides which AI models llacer may use and in what order. llacer uses the first one that
works, moves on when it doesn't, never uses one that's off, and never spends money without a yes.

## Decisions for the owner

The build waits for these. The rest of the spec is written for the recommended choices.

1. **How the list is ordered, and what "pick their own model" means.**
   - **A (recommended): providers in order, and models in order inside each provider.** Chat and
     research each have a *First choice*: *Follow the list*, or one model that is on. A first choice
     that can't run is followed by the list from the top.
   - **B: one flat list** with models of different providers in any order. First choices as in A.
   - **C: only providers are ordered.** Each provider has one chat model and one research model, close
     to today. This gives up ordering the models themselves, which the issue asks for.
2. **JobTracker's look.** Its repository isn't in this Night Shift project, so its AI settings
   couldn't be read. Either add it to the project (or attach a screenshot), or approve
   [design.md](design.md), which follows llacer's own Settings.
3. **When Gemini ships.** In this change, or as a second change right after it (recommended: second.
   It's a new engine and a new company receiving data, and the list and fallback are useful without it).
   Steps 8 and 9 of [plan.md](plan.md) are Gemini's and depend on nothing after them.

## Scope

- A catalogue of models by provider, shared by settings, engines, prices and the web app.
- The ordered list with switches, saved in `config.json`, and its migration from today's settings.
- A router that walks the list, classifies failures and switches models safely.
- Consent per paid provider, in chat and for research.
- Research and background work following the same list.
- A Gemini engine, with its key, prices and docs.

## Non-goals

- Discovering models from the providers. The catalogue ships with llacer; anything else is typed in.
- Effort per model. It stays one value per provider, and research keeps its own.
- Web search or page reading with Gemini, Google sign-in or Vertex AI for Gemini.
- Spending limits or budgets.
- Other providers, though adding one should need only a catalogue entry and an engine.
- Changing which skills, tools or prompts models get.

## Behaviour

### Providers and models

Three providers, whose ids are the engines' (`EngineId`): `claude-code` (subscription), `api` (Claude
API, paid) and `gemini` (Gemini API, paid). A model is a provider plus a model id (`ModelRef`), so
Sonnet 5.5 through Claude Code and through the API are two entries.

`src/core/ai-models.ts` holds the catalogue: id, name, provider and price. It replaces `MODELS` in
`web/src/SettingsPages.tsx` and `PRICES` in `src/agent/usage.ts`. Both Claude providers list all the
models priced there today. `claude-code` also lists `default`, "Claude Code's own default".

A typed id (the pattern in `ai-settings.ts`, never starting with a dash) becomes an entry of its
provider. It can be removed; catalogue entries can only be turned off. Saved ids that aren't in the
catalogue are kept as typed ones. A model a later llacer version adds appears last in its provider, off.

### What is saved

A new `config.json` key, `ai_models`:

```json
{
  "ai_models": {
    "providers": [
      { "id": "claude-code", "on": true, "models": [{ "id": "claude-sonnet-5-5", "on": true }, { "id": "claude-opus-5-6", "on": false }] },
      { "id": "api", "on": true, "models": [{ "id": "claude-sonnet-5-5", "on": true }] },
      { "id": "gemini", "on": true, "models": [] }
    ],
    "chat": null
  }
}
```

- Array order is the order. `chat` is chat's first choice as `{provider, model}`, or null for the list.
- A model runs only when it and its provider are both on. The provider's switch keeps its models' own.
- Research's first choice stays in `research.json`, per vault, as `first: {provider, model}`. An old
  `model` string reads as a `claude-code` model.
- `claude_effort`, `api_effort` and `web` stay as they are. `gemini_effort` is new.
- A damaged `ai_models` (wrong types, unknown providers, duplicates) is repaired where possible. If
  nothing usable is left, **no** model is on, and Settings says the list couldn't be read. Falling
  back to defaults could run a model the user had turned off.

### Carrying over today's settings

The server migrates once at start, when `ai_models` is missing:

- Provider order: Claude Code, Claude API, Gemini.
- On: the saved (or default) `claude_model` and `api_model`, each first in its provider, and any model
  saved for research in any vault, after Claude Code's. Everything else is off, so no model starts
  running that the user never chose. A new install gets the same with today's defaults.
- Research's first choice becomes its saved model. `use_api` is kept, for the Claude API only.
- `claude_model` and `api_model` stay in the file, unread from then on, so an older llacer still works.
- Values from the environment or `--model` are never written to the file.

If the file can't be written, the same list is worked out in memory and tried again at the next start.

### Values fixed outside Settings

`--model` or `LLACER_CLAUDE_MODEL` fixes a Claude Code model, and `LLACER_API_MODEL` a Claude API one.
There is no such variable for Gemini's model; `LLACER_GEMINI_EFFORT` fixes its effort.

- The fixed model shows first in its provider, on, with "Set by LLACER_CLAUDE_MODEL". It can't be
  turned off or moved within the provider. If it isn't in the list, it's shown there while fixed.
- The provider can still be moved or turned off as a whole, and its other models still be ordered and
  switched. They come after the fixed one.
- Chat's first choice can't be another model of that provider. Research's can, as today.
- The server refuses a change to a fixed value, as `saveAiSettings` does now.

### Which model runs

`candidates(settings, first)` returns the first choice, if it's on, then every model that's on, in
provider order and then model order. A first choice that's off is ignored, and Settings says so.

The router takes the first candidate that is available:

| Work | List | Paid providers |
|---|---|---|
| Chat | Chat's first choice, then the list | Asks in the conversation |
| Background tagging and to-do review | As chat | Skipped, unless nothing else can run: then today's "llacer needs your OK to use API credits" |
| Research | Research's first choice, then the list | Only those research may use |
| Research through the Claude account's Gmail or Calendar | Claude Code models only, in the same order | Never |

**Open conversations keep their model** while its engine still holds them, so a new order or first
choice applies to new conversations. Once an engine has dropped a conversation (15 minutes idle), its
next message starts from the top of the list, as today. Turning a model **off** counts at once: a
running turn finishes, and the next message of an open conversation goes to the next candidate.

The router reads the settings for every turn, so a separate `llacer worker` follows them too.

### When a model is unavailable

Engines report failures as a typed `EngineFailure` (kind, message, retry time if known), not as
finished text. Cheap checks still come first and never spend a model call.

| Kind | Examples | Covers | Tried again after |
|---|---|---|---|
| `setup` | CLI missing, signed out, no key, key refused | The provider | The existing checks pass, or the key changes |
| `credit` | API account out of credit | The provider | 15 min |
| `network` | The provider can't be reached | The provider | 1 min |
| `limit` | Subscription limit, 429 | The model | The time given, else 5 min |
| `overloaded` | 5xx, 529 | The model | 1 min |
| `model` | Unknown model, no access to it, CLI too old for it | The model | 1 hour |
| `other` | A crash or error nobody recognizes | The model | 1 min |

Saving in Settings → AI clears all of these waits. They live in memory only.

**Not** unavailability, so llacer doesn't switch: the user pressing Stop, llacer shutting down, a
refusal, a reply cut off by its length, the request limit per turn, or llacer's own `/mcp` failing.

Claude Code retries overloads itself, up to several minutes. When another candidate could run without
asking, llacer stops waiting at the third retry and moves on. Otherwise Claude Code keeps trying.

### Switching safely

- llacer switches within a turn only if that turn has shown no text and started no tool. Tools write
  to the vault, so running a turn twice could save things twice. After that point the turn ends with the
  error and "Send it again and llacer uses <model>", and the wait above makes that true.
- The router holds back a failed `result` until no candidate is left. The user sees a status line,
  "Sonnet 5.5 has reached its limit. Trying Opus 5.6…", and the reply records which model answered.
- The next model gets the conversation so far. The worker asks the server for it
  (`GET /worker/jobs/<id>/history`), which uses the same code, 40,000 character limit, `"locked"`
  answer and `private_read` note as `/worker/next`.
- While a conversation's turn is running, an engine closing it must not tell the server the
  conversation is closed. That would revoke the MCP token the next engine is about to use. It's
  reported after the turn, if no engine holds the conversation.
- If every candidate fails, one message lists each model tried and why, and points to Settings → AI.

### Consent to paid use

- Consent is **per provider**. A yes to the Claude API doesn't cover Gemini, since the conversation
  would go to another company.
- In chat it's asked per conversation, kept in the server's memory only, and covers all of that
  provider's models that are on. The next conversation asks again.
- llacer follows the order. If a paid model comes first, it asks first, even when Claude Code works.
- The question names the provider, the model, why it's asking, and that the conversation so far goes to
  that provider. If another model could run without a new yes, the "no" button is *Use <model>
  instead*; the no is kept for the conversation, and the message goes there. Otherwise *Not now*
  leaves the message unsent, as today.
- `approval_needed` carries `provider`, `model`, `reason` and optionally `next`. Stored events in the
  old form (`engine: "api"`) still show.
- `POST /api/jobs` takes `approve: <provider>` or `decline: <provider>` in place of `approve_api`.
- Research has one switch per paid provider: `use_api` (Claude API, carried over) and `use_gemini`
  (off). Research never asks, so providers that are off here are skipped.

### A disabled model never runs

- **Refusal fallbacks.** `fallbacks: "default"` lets Anthropic choose. Send instead the list form the
  SDK has (`BetaFallbackParam[]`), with only Claude API models that are on, in order. Check in the
  current API docs which targets each model accepts; leave the field out when none qualifies.
- **`default` and aliases** ("opus") can resolve to a model that's off. When Claude Code's `init`
  message names the model, the engine compares it with the list. If that model is there and off,
  llacer stops the process at once and treats the entry as `model` unavailable, saying which model it
  was. An id with a date suffix counts as the same model.
- **Research** no longer passes its own `--model` past the router; the router gives the engine the model.
- **Claude Code's own helpers.** Claude Code may use a small model of its own for internal work such as
  reading a web page. llacer can't list or switch that, so the docs say so.

### Research

- The API engines honour research's model and effort. `default` effort means the provider's own.
- The usage limits (80%, or 90% for a run the user started) apply when the model about to be used is a
  Claude Code one, and not to paid ones. A limit reached there makes research **wait**, as now; it does
  not move on to paid credits.
- Gmail and Calendar through the Claude account need a Claude Code model that's on and working, and
  always use the usage limits. Without one, that source says why and the other sources go on.
- `api_only` in `ResearchView` becomes: no Claude Code model can run.

### No model on

With no candidate at all, nothing is started and nothing is asked:

- Chat, as the reply: "Every AI model is turned off. Turn one on in Settings → AI."
- The banner says the same with a link. Research's *Run now* and its status say it, a scheduled run
  waits with that reason, and background tagging reports it.
- Settings shows it above the list. Turning the last one off is allowed.

"On but unavailable" has different words: it names the models and what's wrong with each.

### Gemini

- `src/agent/gemini.ts` implements `Engine` with `fetch` and streamed responses, so no new dependency.
  Its client can be replaced in tests, as `MessagesClient` can.
- Its MCP connection and tool calls are the Claude API engine's, moved to `src/agent/mcp-tools.ts`.
- It gets the same system prompt, tools, photos and history rules. The model's parts are sent back
  unchanged, since Gemini may need the signatures in them. A blocked answer counts as a refusal.
- `webFor("gemini")` is always `none`, so the prompt tells it that it can't browse, whatever `LLACER_WEB` says.
- The key comes from `GEMINI_API_KEY`, or is saved in Settings in its own file, `gemini-key` in the app
  folder: mode 0600, never logged, never returned, never in a URL or error message.
- `childEnv()` also strips `GEMINI_API_KEY` and `GOOGLE_API_KEY` from Claude Code's environment.
- All Gemini models start off. Saving a key doesn't turn any on.
- **To check first in Google's current docs**, which couldn't be opened while writing this: model ids,
  prices, the streaming format, the tool schema subset, thinking levels, and the terms for unpaid keys.

### API between server, worker and web app

- `GET /api/settings/ai` returns the providers in order, each with `on`, its effort, key source and
  models (`id`, `name`, `on`, `custom`, `fixed` with its variable), plus `chat`, `web` and `editable`.
- `PATCH /api/settings/ai` takes the whole `providers` list, `chat`, the efforts, `web`, `api_key` and
  `gemini_key`: all of it or none. `claude_model` and `api_model` are no longer accepted.
- `POST /worker/status` reports each model that's on: ok, reason and when it's tried again. The
  server's `EngineStatus` is built from that; `ok` means a model can run without asking, and `paid`
  replaces `api` as the first paid model that could.
- As today, only the PC can change these settings, and changes need the `x-llacer` header.

## Edge cases

- **A key is removed** while a conversation uses it: the next message moves on, with the history.
- **A model is turned off while the approval question shows:** a yes re-runs the list, so it doesn't run.
- **A private conversation while the vault is locked** switches models: the next one is told the
  transcript is locked, as after a restart today.
- **Photos** go along when switching, since they're part of the job.
- **Two browser tabs** edit the list: the last save wins, and each tab shows what the server answered.
- **A typed model that doesn't exist** fails as `model`, and Settings shows the reason beside it.
- **Research's first choice is turned off:** research follows the list, and Settings says so.
- **The same id typed twice** in one provider is refused. In two providers it's fine.
- **A failed attempt that used paid tokens** keeps its own usage line, so no cost is hidden.
- **An interrupted turn** starts over from the top of the list, still marked `interrupted`.

## Tests that prove it

None call a real provider.

- `test/ai-models.test.ts`: `candidates()` for order, switches, first choices and fixed models; repair
  of a damaged list; a new catalogue model arrives last and off; every catalogue id has a price or is `default`.
- `test/ai-settings.test.ts`: migration with defaults, saved models, typed ids, research models of
  several vaults, and variables set (never written). It runs once. Order and switches persist. Changes to
  fixed values, duplicates and bad ids are refused, all or nothing. Neither key is ever returned.
- `test/router.test.ts`, with fake engines: takes the first available; moves on for every kind in the
  table; doesn't for those listed as not unavailability; never switches after text or a tool; waits end
  on time and on save; one final message; the MCP token survives a switch; history reaches the next
  model, and is `"locked"` when it should be.
- Consent, in `test/router.test.ts` and `test/api-engine.test.ts`: asks when a paid model comes first; a
  yes covers one provider and one conversation; a no goes to the next model; background work never spends.
- Disabled models: `fallbacks` holds only models that are on; `default` resolving to one that's off
  is stopped; an open conversation leaves a model that's turned off; no engine starts when all are off.
- `test/research-run.test.ts` and `research-accounts.test.ts`: first choice and effort reach every
  engine; `use_api` doesn't allow Gemini; limits apply only to Claude Code and don't lead to paid use;
  a Claude-account source with a paid model first uses Claude Code.
- `test/gemini-engine.test.ts`: streaming, tool rounds, photos, history, stop, blocked answers, failure
  kinds, usage, and no key in any error. `test/connectors.test.ts`: the Gemini key isn't in the child's environment.
- `web/test/settings.test.tsx`: the states in [design.md](design.md), by keyboard too, and read-only on another
  device. `web/test/chat.test.tsx`: both forms of the question, old stored events, and which model answered.
- `npm run check` and `npm run web:build` pass. By hand: one real turn per provider and a real limit or
  bad model id, since the fakes can't show how the real CLI words its errors.

## Risks

- **Money.** A wrong consent check spends credits. Consent is checked in the router, just before a paid
  engine starts, and tested per kind of work.
- **Privacy.** Switching to Gemini sends the conversation so far, vault content included, to Google.
  Hence consent per provider, and wording that says so. Google's terms for unpaid keys may let it use
  what's sent to improve its products; check them, and say it in Settings and SECURITY.md if so.
- **Saving things twice** if a turn is re-run after a tool ran. The rule above prevents it, at the cost
  of some turns ending in an error.
- **Claude Code's error texts aren't a documented interface.** One that isn't recognized counts as
  `other`, so llacer still moves on, but may try that model again too soon.
- **The catalogue ages** between releases. Typed ids cover the gap.
- **Quality differs by model.** The skills were written for Claude, and Gemini may use the tools less
  well. Its models start off.
- **Size.** It touches the router, consent, research and settings at once. The plan keeps each step
  working by itself, and moving Gemini to a second change makes the first one smaller.
