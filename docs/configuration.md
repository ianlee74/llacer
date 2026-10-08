# Configuration reference

llacer reads its settings from command-line flags, environment variables and one small file
in the app folder. Nothing here lives in the vault.

## Environment variables

| Variable | Used by | Default | What it does |
|---|---|---|---|
| `LLACER_VAULT` | everything | the vault saved by `brain setup`, else `~/llacer` | The vault folder. `--vault <path>` wins over it. |
| `LLACER_DATA` | everything | `%LOCALAPPDATA%\llacer` (Windows), `~/.config/llacer` (Linux), `~/Library/Application Support/llacer` (macOS) | The app folder: `config.json`, the browser sign-in code, `server.json`, the worker's empty folder. |
| `LLACER_INDEX` | everything | the app folder (Windows), `~/.cache/llacer` elsewhere | The search index file (a cache; safe to delete). |
| `PORT` | `brain serve` | `4823` | The port, when `--port` isn't given. The server listens on 127.0.0.1 only. |
| `ANTHROPIC_API_KEY` | `brain serve`, `brain worker` | not set | Turns on the API-key fallback (below). Never passed to Claude Code. |
| `LLACER_API_MODEL` | the API fallback | `claude-sonnet-5-5` | The model the fallback uses. |
| `LLACER_API_EFFORT` | the API fallback | `medium` | `low`, `medium`, `high`, `xhigh` or `max`. Lower is cheaper and faster; higher thinks harder. |
| `ANTHROPIC_BASE_URL` | the API fallback | the Claude API | Read by the Anthropic SDK, for a proxy or gateway. |
| `LLACER_DENYLIST` | `npm run check:private`, the pre-commit hook | `<app folder>/denylist.txt` | Personal terms that must not be committed (contributors only). |

## Command-line flags

`brain serve [--port N] [--no-worker] [--no-open] [--new-token] [--claude <path>] [--model M]`

- `--claude <path>`: the Claude Code command, if it isn't on `PATH` as `claude`.
- `--model M`: the model for Claude Code turns (passed to `claude --model`). The API fallback
  uses `LLACER_API_MODEL` instead.
- `--no-worker`: serve without running chat turns; start `brain worker` separately (same flags).
- `--new-token`: a new browser sign-in code, which signs every browser out.

## The app folder's `config.json`

Written by `brain setup`. Today it only holds `vault`, the default vault for this computer.

## Chat engines

Chat turns run in one of two engines:

1. **Claude Code** (`claude -p`) on your Claude subscription. This is always preferred.
   It's unavailable when the `claude` command isn't found, when it isn't signed in
   (`claude auth status`), or after a run failed to authenticate. Those checks never make a
   model call.
2. **The Claude API**, with `ANTHROPIC_API_KEY`. This spends API credits, so it's only a
   fallback:
   - It's used only while Claude Code is unavailable.
   - The first message of a conversation doesn't run. The chat says why Claude Code isn't
     available and asks "Use API credits for this conversation?". Yes sends the message; the
     rest of that conversation uses the API without asking again. The yes is kept in the
     server's memory for that conversation only, never saved, and the next conversation asks again.
   - A conversation that has started on the API stays on it while its history lasts (15 minutes
     without a message), because switching back to Claude Code would lose what was said. Start a
     new conversation (↺) to go back to Claude Code once it works.
   - Each reply shows the tokens it used and an estimated cost at list prices. That's a guide:
     the Claude Console shows what was actually billed.
   - It has the same llacer tools as Claude Code (through `/mcp`, with the same per-mode
     policy) and the same system prompts. Requests stream, use adaptive thinking at
     `LLACER_API_EFFORT`, cache the system prompt and tool list, and turn on server-side
     refusal fallbacks (`fallbacks: "default"`): if the model declines, the API retries on the
     fallback model Anthropic picks for that kind of refusal.

Without a key, a turn that can't run on Claude Code ends with how to fix Claude Code.

`ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` are removed from Claude Code's environment, so it
always uses your claude.ai login and never bills the key without asking.

## What goes to Anthropic

Both engines send the conversation to Anthropic: your messages, llacer's system prompt (built
from the skills), and the results of the tools Claude calls, which can include vault content
(private entries only while the private tier is unlocked). With Claude Code that's under your
Claude subscription's terms; with the API key, under the API's. llacer itself keeps the
conversation in memory only (the job queue and the API engine's history) and writes none of it
to disk.
