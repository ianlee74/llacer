# Plan

Read [spec.md](spec.md) first. It's written for the recommended answers to its *Decisions for the
owner*; if the owner chose otherwise, adjust steps 1, 2 and 7 before starting. After every step,
`npm run check` passes and the app works. Run `npm ci` and `npm run web:install` once first.

If Gemini ships second, stop after step 7, do step 10 without the Gemini parts, and leave `gemini`
out of the catalogue and the settings until its engine exists.

## 1. Catalogue and order

- **Change:** new `src/core/ai-models.ts` (catalogue, `ModelRef`, reading and repairing `ai_models`, fixed
  models, `candidates()`); `src/core/app-config.ts` (the `ai_models` type); `src/shared/api.ts` (shared
  types); `src/agent/usage.ts` (prices from the catalogue).
- Keep it free of Node-only imports where the web app uses it, or put the shared part in `src/shared/`.
- **Check:** new `test/ai-models.test.ts`; the price tests in `test/api-engine.test.ts` pass unchanged.

## 2. Settings API and migration

- **Change:** `src/server/ai-settings.ts` (new GET and PATCH shapes, migration), `src/server/run.ts` (migrate
  before the worker starts), `src/server/research.ts` (read research's old model for the migration),
  `src/server/server.ts` (the route).
- Until step 7, keep the old fields in the GET answer so the current Settings page still works.
- **Check:** `test/ai-settings.test.ts`, with a config from today's version in each variant the spec
  names. Start a copy of a real app folder (`LLACER_DATA`) and compare the list with the old settings.

## 3. Typed failures and a model per turn

- **Change:** `src/agent/engine.ts` (`EngineFailure`; the job carries model and effort),
  `src/agent/claude-code.ts` (use them, classify errors, check the model in `init`, stop at the third
  retry when told another model is ready), `src/agent/api.ts` (use them, for research too; classify
  before `describe()`; `fallbacks` from the models that are on), `test/fixtures/fake-claude.mjs` and
  `fake-anthropic.ts` (produce each failure).
- First look up what the real CLI prints for a reached limit, an unknown model and an overload, and
  which fallback targets the API accepts.
- **Check:** `test/api-engine.test.ts`, `test/speed.test.ts`, `test/web-search.test.ts`; one test per failure kind and engine.

## 4. The router walks the list

- **Change:** `src/agent/router.ts` (candidates, waits, holding back failed results, switching),
  `src/agent/worker.ts` (status per model, history request, closing reported after the turn),
  `src/server/server.ts` (`/worker/jobs/<id>/history`, sharing code with `/worker/next`; status),
  `src/server/jobs.ts` (engine report), `src/server/run.ts`.
- Paid providers still ask as they do today; step 5 changes that.
- **Check:** new `test/router.test.ts`; `test/server.test.ts`, `test/lanes.test.ts`. By hand: set a
  model id that doesn't exist first in the list, and see the next one answer.

## 5. Consent per provider

- **Change:** `src/server/jobs.ts` (yes and no per conversation and provider), `src/server/server.ts`
  (`approve`, `decline`), `src/agent/router.ts`, `src/server/tagging.ts` (skip paid, new reasons),
  `src/shared/api.ts` (`approval_needed`), `web/src/chat.ts`, `web/src/Message.tsx`, `web/src/VoiceMode.tsx`.
- **Check:** the consent tests in the spec; `test/photos.test.ts` and `test/web-search.test.ts` with the new
  field; `web/test/chat.test.tsx`, with a stored conversation in the old form.

## 6. Research

- **Change:** `src/server/research.ts` (`first`, `use_gemini` reserved, `engine()` from the candidates,
  `gate()` by the model about to be used, Claude-account sources on Claude Code only),
  `src/shared/api.ts` (`ResearchView`, `ResearchPatch`).
- **Check:** `test/research-run.test.ts`, `test/research-accounts.test.ts`, `web/test/research.test.tsx`.
  Confirm that a reached usage limit makes research wait instead of spending credits.

## 7. Settings page, banner and wording

- **Change:** new `web/src/AiModels.tsx` (the list), `web/src/SettingsPages.tsx` (use it; drop `MODELS`),
  `web/src/Settings.tsx` (summary), `web/src/settings.css`, `web/src/App.tsx` (banner), `web/src/api.ts`,
  `src/shared/api.ts` (`FIX_CLAUDE_CODE`). Then drop the old fields kept in step 2.
- **Check:** `web/test/settings.test.tsx`, `web/test/shell.test.tsx`, `npm run web:build`. By hand: dark and
  light, wide and phone width, keyboard only, and from another device.

## 8. Gemini key and shared tool client

- **Change:** `src/core/api-key.ts` (one function set for both keys), `src/agent/claude-code.ts` (`childEnv()`),
  `src/server/ai-settings.ts` (`gemini_key`, `gemini_effort`), new `src/agent/mcp-tools.ts` (moved out of `api.ts`).
- **Check:** `test/ai-settings.test.ts`, `test/connectors.test.ts`; `test/api-engine.test.ts` passes
  unchanged after the move.

## 9. Gemini engine

- First check the points listed under *Gemini* in the spec against Google's current docs, and write
  what you found in the decision record.
- **Change:** new `src/agent/gemini.ts`, `src/core/ai-models.ts` (its models and prices),
  `src/agent/prompts.ts` (`webFor`), `src/agent/router.ts` and `src/server/run.ts` (wire it in),
  `src/server/research.ts` (`use_gemini`), `web/src/AiModels.tsx`, `web/src/SettingsPages.tsx`.
- **Check:** new `test/gemini-engine.test.ts` with `test/fixtures/fake-gemini.ts`. By hand, with a real
  key and a demo vault: a chat that saves an entry, a photo, a switch from Claude, and a research run.

## 10. Docs and command line help

- **Change:** `docs/configuration.md`, `docs/container.md`, `docs/setup.md`, `SECURITY.md`, `README.md`,
  `src/cli/llacer.ts`, new `docs/decisions/0002-ai-model-list.md`. [design.md](design.md) says what changes in each.
- **Check:** search the docs and the web app for "fallback", "Claude Code isn't available" and
  `LLACER_API_MODEL`, and fix what's no longer true. `npm run check` and `npm run check:private` pass.
