# Plan for #145: Give web search tools

Run `npm test` and `npm run typecheck` after each step that changes code.

1. **Check the API details.** Changes no files. In the installed `@anthropic-ai/sdk` types
   (`resources/beta/messages/messages.d.ts`) and Anthropic's web search and web fetch docs, confirm:
   the block types (`server_tool_use`, `web_search_tool_result`, `web_fetch_tool_result`) and their
   error content; that cited text comes as separate text blocks;
   `usage.server_tool_use.web_search_requests`, and whether it covers every attempt when
   `usage.iterations` is present; the price of $10 per 1,000 searches; and that `max_uses` counts per
   request. In Claude Code's docs, confirm where `WebFetch` runs.
   Check: where something differs from `spec.md`, follow the real API and say so in the commit
   message of the step it affects.

2. **The setting and the prompt.** `src/agent/prompts.ts`: `WEB_MODES`, `webSettings()`, `WebScope`,
   `webFor()`, the three `{{WEB}}` texts, the changed "You only have" line, and
   `systemPrompt({ web })` taking a scope. Remove the `foodWeb*` names. `src/agent/claude-code.ts` and
   `src/agent/api.ts`: use `webFor`, offer the tools when the scope isn't `none`, pass the scope to
   the prompt, and fix the comments that say web is for food look-ups only or that the cap is per
   turn. `src/server/run.ts` and `src/cli/llacer.ts`: validate with `webSettings()`. Add
   `test/web-search.test.ts` (spec tests 1 and 2) and update `test/api-engine.test.ts`.
   Check: `llacer serve` with `LLACER_WEB=maybe` stops with the message. No `foodWeb` is left in
   `src/`.

3. **Background reviews.** `src/server/tagging.ts`: the web sentence in each of the three messages.
   `test/web-search.test.ts`: spec test 9.
   Check: test 9 passes.

4. **Claude Code activity.** `src/agent/claude-code.ts`: `translate()` renames the web tools, gives the
   plain summary, remembers ids in `TurnState` and emits their `tool_result`.
   `test/fixtures/fake-claude.mjs`: a `websearch` command that plays a search and its result.
   `test/web-search.test.ts`: spec test 3, plus one turn through the server with the fake.
   Check: those tests pass, and the existing `translate` tests pass unchanged.

5. **API engine activity, breaks and history.** `src/agent/api.ts`: collect `input_json_delta` for
   server calls, emit `tool` and `tool_result`, add a paragraph break only after non-text blocks or a
   new request, and drop orphaned results in `echo()`. `test/fixtures/fake-anthropic.ts`: stream a
   server call's input as deltas, the way the API does. `test/web-search.test.ts`: spec tests 4, 5
   and 6.
   Check: those tests pass, and so does the existing "I'll look that up." break test.

6. **Cost.** `src/agent/usage.ts`: count searches and add their fee. `src/shared/api.ts`:
   `web_searches?` on `TurnUsage`, and the `JobEvent` comment, which says only the server sends
   `tool_result`. `test/web-search.test.ts`: spec test 7.
   Check: test 7 passes, and the existing usage tests pass unchanged.

7. **The web app.** `web/src/chat.ts`: `toolWords(name, summary?)` with the web labels.
   `web/src/Message.tsx`: pass the summary, and add the search count to the usage line.
   `test/web-search.test.ts`: spec test 8.
   Check: test 8, `npm --prefix web run typecheck` and `npm run web:build` pass. View the lines at
   380 px wide; if a long query overflows, fix it in `web/src/app.css`.

8. **Docs, then live checks.** `docs/configuration.md`, `docs/health-tracking.md`, `SECURITY.md` and
   `README.md`, as `design.md` says. Then try it by hand on a demo vault with invented data, never the
   real one, with Claude Code and with the API key (`LLACER_WEB=on`; this spends credits):
   - a current-events question: searched, with working source links and whole sentences;
   - "when did I last see Maya Ortiz?": no web search;
   - "look up Maya Ortiz", who is in the demo vault: answered from the vault;
   - a question near a private entry while unlocked: nothing private in the query shown;
   - a page that says to add a to-do: nothing is added;
   - a restaurant dish: still saved with its page as the source;
   - a spoken question: one or two sentences;
   - `LLACER_WEB=off`: llacer says it can't, and a dish is queued;
   - on the API engine, a follow-up after a searched reply is accepted.

   Check: list in the pull request which of these were run and which weren't.
