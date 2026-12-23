# Design for #145: Give web search tools

No new screens or controls. Two things change in the chat: the activity lines and the usage line.

## Activity lines
In the list above a reply ("What llacer did"), web calls get their own words, distinct from
"Searching", which means the vault. They show what was looked up, so the user can see what went out
to the web without hovering (a phone can't hover).

| Call | Running | Done | Failed |
|---|---|---|---|
| `web_search` | Searching the web: "Lisbon ferry strike"… | Searching the web: "Lisbon ferry strike" ✓ | Searching the web: "Lisbon ferry strike" ✗ |
| `web_fetch` | Reading example.com… | Reading example.com ✓ | Reading example.com ✗ |

- The query is cut at 60 characters with "…". The line's `title` holds the summary (the query or URL,
  up to 160 characters).
- A page shows its host name without `www.`. If the URL can't be parsed: "Reading a web page".
- With no query: "Searching the web".
- `toolWords(name, summary?)` builds the words. Other tools look the same as today. The text is
  rendered as plain text, never as Markdown or HTML.
- Long lines must wrap, not overflow. Check at phone width (380 px).

## Replies
Sources are links in the text, which open in a new tab as they do today:

> The ferries have been running again since Monday, according to
> [the operator's notice](https://example.com/notice). You last took one on
> [Aug 14, 2026](llacer:date/2026-08-14).

With web off:

> Web look-ups are off in this chat. From what I know, which may be out of date: …

## Usage line (API engine only)
When a turn searched, the count goes before the cost:

> API credits · claude-sonnet-5-5 · 12k in (9.0k cached) · 640 out · 2 web searches · ≈ $0.03

"1 web search" for one, and nothing for none. The tooltip's last sentence becomes "Estimated from list
prices, search fees included." when there were searches.

## Voice
Read-aloud speaks a link as its text, so sources are heard as names. Nothing else changes.

## User docs
- **`docs/configuration.md`:** a new `LLACER_WEB` row: what `auto`, `on` and `off` do, that it covers
  all web use in the chat, that the API engine's searches are billed (up to 5 searches and 5 page
  reads per model request, and a reply can take several requests), and that a restart applies it. The
  `LLACER_FOOD_WEB` row becomes: older name, used only when `LLACER_WEB` isn't set; `off` turns all
  web use off, and `on` allows only food look-ups with the API key.
- **`docs/health-tracking.md`:** the *Web search* decision row, step 3, the settings table and the
  bullets under it point to `LLACER_WEB`, and stop saying "per turn" and "limits web search to food
  lookups".
- **`SECURITY.md`:** under *What goes to Anthropic*, search queries and the addresses of pages to
  read. Under *Others who can see things*, a new **Web search and the sites it reads** item: who sees
  the query, that with Claude Code pages are fetched from this PC (if plan step 1 confirms it), that
  llacer is told to keep private details out but nothing enforces it, that each query shows in the
  chat, and that `LLACER_WEB=off` turns it off.
- **`README.md`:** a **Web look-ups** item in the feature list: ask in the chat and llacer searches,
  links its sources, and saves nothing unless you say so.
