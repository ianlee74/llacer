# 0145: Web search tools (the chat can look anything up)

Issue #145. **Built:** the engines' web tools, until now limited by the prompt to food nutrition, serve any conversation. `LLACER_WEB` (`auto`, `on`, `off`) sets it; `webFor(engine)` in `src/agent/prompts.ts` turns it into a scope (`any`, `food`, `none`) that picks the prompt text and whether the tools are offered. Both engines report `web_search` and `web_fetch` with the plain query or URL, then ok or failed, and the chat shows them ("Searching the web: …", "Reading example.com"). API usage counts searches and adds their fees. Docs: README, SECURITY, configuration, health-tracking. Tests: `test/web-search.test.ts`.

**Decisions and why** (the spec picked the defaults; the owner hadn't confirmed them)
- **Searches when asked, and unasked when an answer clearly needs outside or current facts.** Not for facts about the user's own life (vault only) or while journaling, except to look up a food.
- **On with Claude Code, off with the API key** (`auto`), because the API bills each search.
- **One setting for all web use.** `LLACER_FOOD_WEB` counts only when `LLACER_WEB` isn't set, and its `on` still allows only food on the API engine: that's all it was agreed to for. A bad value in either stops start-up.
- **Privacy and injection rules live in the prompt:** private entries, ID numbers, contact, health and money details stay out of queries and URLs; pages are data; sources are linked; nothing is saved unasked (foods excepted). The web tools run outside `/mcp`, so the tool policy can't check them. Nothing enforces these rules; SECURITY.md says so, and showing each query is the counterweight.
- **Background reviews stay off the web**, except the entry review, which may look up a food. Each message in `tagging.ts` says so next to its task.
- **5 searches and 5 page reads per model request, not per turn** (the docs had it wrong). The prompt asks for at most five searches per message.
- **API engine fixes that wider search needed:** a paragraph break comes only after something other than text or on a new request, so cited text isn't cut mid-sentence; `echo()` drops the results of calls dropped after a refusal fallback; call ids last the whole turn, since a result can arrive after `pause_turn`.

**Turned down:** a hard cap per turn (changing the tool list mid-conversation loses the prompt cache); a search provider or web tool of llacer's own in its MCP server (the engines' tools do the work); a Settings control (it stays an environment variable, applied on restart); web rules in the shared skills (Claude Code sessions use those too); research runs in the chat; a separate citation display (Markdown links do).

**Not verified**
- `web/`'s packages couldn't be installed, so the web type check, web build and 380 px view weren't done, and the test of the chat's web labels has never passed here. `npm test`: 387 passed, 2 skipped, 4 failed, all on missing `react` (3 of them before the change too). The root type check fails with the same 21 missing-package errors as before.
- No live checks were run in either engine.
- Anthropic's docs weren't reachable. Assumed: $10 per 1,000 searches, how cited text splits into blocks, that the top-level search count covers a declined attempt, and that Claude Code's `WebFetch` runs on this computer.
