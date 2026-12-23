# Intent for #145: Give web search tools

Agreed intent: the intent comment on the issue, corrected against the code. Its five open questions
have no answers yet, so the answers below are **defaults this spec picked**, not choices the owner
confirmed. Each can be changed later without redoing the rest.

## Summary
Let llacer's chat look things up on the web during any conversation, and use what it finds to answer
questions or add context to what's being discussed.

## Type
Feature. The web tools are already wired into both chat engines, but on purpose they're limited to
food nutrition look-ups. This widens that; nothing is broken.

## Problem
The owner wants llacer to look things up on the internet and bring in outside context. Today:
- the system prompt allows web search "for one thing only" (a food's nutrition facts);
- `LLACER_FOOD_WEB` controls access: `auto` (the default) means Claude Code only, because the API
  engine's searches are billed; `on` means both engines; `off` means neither;
- with web off, the prompt says "You can't browse the web".

So with Claude Code and default settings, the tools are there and only the prompt forbids using them.

## Answers to the open questions (defaults, not confirmed by the owner)
1. **On its own, or only when asked?** Both. llacer searches when asked, and unprompted when a good
   answer clearly needs outside or current facts. It doesn't search for things only the vault can
   answer, or while just recording a journal entry.
2. **On by default?** As for food today: on with Claude Code, opt-in for the billed API engine.
3. **One setting or two?** One, `LLACER_WEB` (`auto`, `on`, `off`), for all web use. When it isn't
   set, an existing `LLACER_FOOD_WEB` still counts: `off` keeps the web off. `on` still allows only
   food look-ups on the billed API engine, because that's all it was agreed to for.
4. **May queries include details from the vault?** Public names (a place, a company, a product, a
   public figure) may, when the question is about them. People in the user's life are searched only
   when the user asks for a web search about them. Private data, ID numbers, and health or money
   details from the vault never go into a query or URL.
5. **Is 5 uses enough, and do fees show?** 5 per API request stays. Search fees are added to the
   estimated cost under the reply.

## Corrections to the intent comment
- The cap of 5 is per model request, not per turn as the docs say. One turn can make several
  requests. The docs get corrected.
- Activity lines need more than labels: web tools never report a result to the UI in either engine,
  and the API engine doesn't report the calls at all.
- More searching would expose two faults in the API engine: replies with citations would be split
  into paragraphs mid-sentence, and a refusal fallback can leave a search result in the history
  without its call. Both are in scope.
- Clickable links need no UI work: the chat already opens `http(s)` links in a new tab.

## Acceptance
- With web on, a non-food question that needs outside or current information gets a searched answer
  with clickable source links.
- Vault questions are still answered from the vault, and replies make clear what came from the web.
- Page content is treated as data, never as instructions.
- Private vault details aren't put into queries or fetched URLs.
- Web findings are saved only when the user asks or approves. Food look-ups save as they do today.
- The chat shows when it's searching, and for what, in both engines.
- With web off, llacer says it can't look things up, and food look-ups still queue.
- Spoken replies stay short.
