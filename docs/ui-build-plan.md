# llacer UI: build plan

Status: draft, 2026-10-07. The visual design lives in the published design doc
("llacer Interface Design" artifact). This document covers how to build it.

## Decisions so far

| Topic | Decision |
|---|---|
| Hosting | The home PC runs everything. The PC must be on for remote use. Packaging stays Azure-compatible (container, env config). |
| Remote access | A VPN into the home network (the reference setup uses WireGuard on the home router), split-tunnel. llacer itself is never exposed to the internet. It's served over HTTPS at a hostname on the user's own domain (for example `llacer.example.com`) that resolves to the PC's local IP. |
| Sign-in | Passkeys (WebAuthn), built into llacer. |
| Private tier | Unlockable remotely, but only right after a fresh passkey check, with a shorter unlock window. |
| AI engine | Claude Code (`claude -p`) on the user's subscription, as in the PoC. Fallback: the Claude API with an API key, only when Claude Code is unavailable, and only after the user approves it for that conversation. |
| Frontend | React + Vite + TypeScript. |
| First view | Converse (chat + voice), then API fallback, remote access, Explore, Work. Since the desktop redesign the app opens on Today, and Converse is the Assistant, a pane beside every view ([decision](decisions/design-d4-assistant.md)). A phone has a reduced app of its own ([what it leaves out](decisions/design-d4-phone.md)). |
| Run mode | Background task at Windows sign-in. |
| License | MIT (already in `package.json`/`LICENSE`). |

## What we keep from the PoC (`custom-ui-claude-subscription-poc`)

Only the Claude plumbing, not its page:

- **Worker pattern.** Jobs go on an in-memory queue. The worker long-polls it (`/worker/next`), so the
  worker only makes outbound HTTP calls. It costs nothing while idle, and runs a few chats at once, one turn per conversation
  (lanes: [decision](decisions/design-d4-assistant.md); research has one, with its own tools:
  [decision](decisions/design-d4-research.md)). Keep this:
  it also lets a worker run on another machine later.
- **One `claude` process per conversation**, with stream-json in and out:
  `-p --input-format stream-json --output-format stream-json --verbose --include-partial-messages
  --no-session-persistence --permission-mode dontAsk --strict-mcp-config --mcp-config … --tools ""
  --allowedTools … --append-system-prompt …`, an empty working folder, and an idle timeout.
- `childEnv()`, which strips a parent Claude Code session's variables so the child uses its own
  claude.ai login. `translate()`, which turns stream-json into a few UI events. `explain()` for known errors.
- **Tool policy and system prompt** built from the skills (`prompts.ts`). Originally three modes
  (Ask read-only, Journal, Private); now one conversation that answers questions, journals
  what the user tells it and carries out clear instructions. Merges (topics, tags) and the
  recoverable deletes (`reject_entry`, `delete_topic`, `delete_project_page`, all to `.llacer/trash`)
  are allowed but confirmed first; imports and research runs aren't available there (they need
  files and connectors the chat doesn't have).
  Private data is handled inline (private parts, or a whole private entry when asked).
- The fake `claude` fixture for tests.

What changes:

1. **One process owns the vault.** In the PoC, the UI server and every `claude` process's stdio
   MCP server each open their own `Vault`. So unlock state, caches and the index are duplicated, and
   "the UI's Unlock button doesn't unlock the chat". Instead, the llacer server also serves MCP over
   **Streamable HTTP** at `/mcp` from the same `Vault`. Each `claude` process gets an HTTP
   `--mcp-config` entry with a **per-conversation bearer token**. The token carries the conversation's
   mode, so the server enforces the tool policy itself rather than relying only on CLI flags.
   The stdio server stays for Claude Desktop and Claude Code.
2. **The engine sits behind an interface**, so the API-key path plugs in next to Claude Code.
3. `request_unlock` gets a UI path. When a conversation needs private data, the job emits an
   `unlock_needed` event and the user's own UI shows the passkey + passphrase dialog. Opening a
   browser on the PC remains for local CLI use.

## Architecture

```mermaid
flowchart LR
  subgraph Phone["Phone / laptop browser"]
    WEB["React app (PWA)<br/>Converse · Explore · Work"]
  end
  VPN["WireGuard VPN<br/>(home router, split tunnel)"]
  subgraph PC["Home PC (one Node process: llacer serve)"]
    API["HTTPS API + SSE<br/>llacer.example.com · passkeys"]
    Q["Job queue"]
    MCPH["MCP over HTTP (/mcp)<br/>per-job token + tool policy"]
    V[("Vault<br/>markdown + SQLite index")]
    R{"Engine router"}
    CC["Claude Code engine<br/>claude -p (subscription)"]
    AK["API engine<br/>@anthropic-ai/sdk (API key)"]
  end
  WEB <-- "HTTPS (at home: LAN; away: via VPN)" --> VPN <--> API
  API --> V
  API --> Q --> R
  R -- "available" --> CC
  R -- "unavailable + user approved" --> AK
  CC -- tools --> MCPH
  AK -- tools --> MCPH
  MCPH --> V
  AK -. "HTTPS" .-> ANT["Claude API"]
  CC -. "HTTPS" .-> ANT
```

### Repository layout

```
src/core/        existing vault logic (+ new model features, see Work phase)
src/mcp/         stdio MCP server; tool registration moves into createMcpServer(vault, policy)
src/server/      HTTP API, SSE, static hosting, auth (passkeys), job queue, MCP-over-HTTP
src/agent/       Engine interface, ClaudeCodeEngine (from the PoC worker), ApiEngine, router, prompts
src/shared/      API types and zod schemas shared by server and web
web/             React + Vite app (builds to web/dist, served by src/server)
```

npm workspaces aren't needed yet. `web/` gets its own `package.json`, and the root keeps running
TypeScript directly (Node 24, no build) as it does today.

### Engine interface

```ts
interface Engine {
  readonly id: "claude-code" | "api";
  availability(): Promise<{ ok: boolean; reason?: string }>;
  // One conversation turn. Emits JobEvents: text, tool, status, usage, result (the server adds
  // tool_result, unlock_needed and private_read from /mcp).
  run(job: Job, emit: (e: JobEvent) => void, signal: AbortSignal): Promise<void>;
  close(conversation: string): void;
}
```

- **ClaudeCodeEngine.** This is the PoC worker, with the MCP config switched to the HTTP endpoint plus
  a token. It's unavailable when `claude` isn't found (ENOENT), when it reports an auth failure (the
  `api_retry` 401 path in `translate()`), or when the worker isn't polling. Availability is learned from
  real runs and a cheap `claude --version` check, never by spending a model call.
- **ApiEngine** uses the official `@anthropic-ai/sdk`. Tools are the same llacer MCP tools, listed and
  called through an MCP client connected to `/mcp` with the same per-conversation token. That way
  both engines see identical tools and policy.
  - The loop: the SDK's beta tool runner with JSON-schema tools, or a small manual loop if per-turn
    streaming of tool events is easier that way. Both are documented SDK patterns; pick one at build time.
  - **Model:** `claude-sonnet-5-5` by default, with adaptive thinking and effort `medium` (Sonnet 5.5's
    default is `high`; `medium` is the recommended start for multi-step tool use). Both are
    configurable (`LLACER_API_MODEL`, `LLACER_API_EFFORT`).
  - **Streaming** always. Prompt caching on the stable prefix (system prompt + tool list, which are
    deterministic per mode). Server-side refusal fallbacks are on by default (`fallbacks: "default"`).
  - **Conversation history** is kept in memory, append-only, and never written to disk (same privacy
    stance as the PoC). It's dropped after the idle timeout.
  - **Cost visibility:** each API reply emits a `usage` event (tokens and estimated $), which the
    chat shows under the reply.
- **Router.** Prefers ClaudeCodeEngine. If it's unavailable and `ANTHROPIC_API_KEY` is configured,
  the job doesn't start. The UI instead shows "Claude Code isn't available (reason). Use API credits for
  this conversation?" Approval is per conversation and is never remembered across conversations.
  Without a key, it explains how to fix Claude Code.

### Auth and private data

- **Library:** `@simplewebauthn/server` + `@simplewebauthn/browser`. The relying-party ID is the public
  hostname (configurable: `LLACER_PUBLIC_ORIGIN`).
- **Enrollment** happens only from the PC. `llacer passkey add` prints a one-time link valid for
  10 minutes.
- **Sessions** use an HttpOnly, Secure, SameSite=Strict cookie, with idle and absolute expiry.
  State-changing requests also require a custom header, as CSRF defense on top of SameSite.
- **Localhost** keeps the PoC's launch-link cookie, so the PC works without a passkey. The host check
  allows `127.0.0.1`, `localhost` and the configured public host only (DNS-rebinding protection).
- **Remote unlock:**
  1. A passkey assertion with user verification, less than 60 seconds old.
  2. Then the passphrase in a UI dialog over TLS, decrypted in the server's memory.
  3. The remote unlock window is shorter (default 5 minutes, configurable).
  4. "Lock now" is always visible.
  5. Every unlock and lock is logged with its origin.
- **Credentials and server state** (passkeys, settings) live in the app data folder
  (`%LOCALAPPDATA%\llacer`, override `LLACER_DATA`), never in the vault.
- **API key:** an environment variable or the app data config. On Azure: App Settings or Key Vault.

### Remote access and run mode

- `llacer service install` registers a Windows scheduled task at sign-in that runs `llacer serve`
  (server + Claude Code worker). There's also `llacer service remove|status`. The Claude Code login is the
  user's own, so the task runs as the user, not as SYSTEM.
- **Reaching it from away: a VPN, not a public endpoint.** The reference setup is the home router's
  WireGuard server, with the phone's WireGuard client in **split-tunnel** mode (Allowed IPs = the home
  subnet only, so other traffic goes straight to the internet). It's set to connect automatically when
  the phone is off home Wi-Fi. Any VPN into the home network works the same way (Tailscale, OpenVPN, …).
  `docs/remote-access.md` also describes Cloudflare Tunnel as an alternative for people without a VPN,
  noting that a tunnel decrypts traffic at Cloudflare's edge.
- **HTTPS everywhere, even on the LAN.** Voice (microphone), passkeys and the PWA need a secure
  context, and a bare `http://192.168…` address isn't one.
  - **Name:** a hostname on the user's domain (`llacer.example.com`) resolves to the PC's local IP.
    Use a public DNS record pointing at the private address, or a local DNS record on the router if
    its DNS-rebinding protection blocks that. The same name works at home and over the VPN, so passkeys
    (bound to that name) work in both places.
  - **Certificate:** a free Let's Encrypt certificate obtained with the **DNS-01 challenge**, through
    the domain's DNS provider API. Nothing has to be reachable from the internet.
  - **Serving:** `llacer serve` listens on HTTPS using a certificate and key from disk
    (`LLACER_TLS_CERT`, `LLACER_TLS_KEY`) and reloads them when they change. Renewal is left to a
    standard ACME client (for example win-acme, certbot or lego with the DNS provider plugin), which
    the setup doc shows. A built-in ACME client for common DNS providers can come later.
- The app keeps working on `localhost` without a certificate (a secure context by definition).
- **PWA:** the manifest plus a service worker that caches only the app shell. Data is never cached,
  so an offline phone shows "can't reach llacer" (the design doc's offline state).

### Azure compatibility (not deployed now)

- The server reads all config from the environment (`PORT`, `LLACER_VAULT`, `LLACER_DATA`,
  `LLACER_PUBLIC_ORIGIN`, `ANTHROPIC_API_KEY`, …). Windows-only bits (opening a browser,
  scheduled tasks) live in the CLI, not the server.
- A `Dockerfile` (`node:24-slim`) builds `web/` and runs `llacer serve`. In a container the API engine
  is the norm, since the Claude Code engine needs a signed-in CLI.
- `/healthz`, structured logs to stdout, a single instance (the in-memory queue and sessions are
  fine for one user).
- Hosting there later would need the vault somewhere Azure can reach (for example Azure Files), and a
  public HTTPS endpoint, either App Service's own or a private endpoint reached over a VPN. That's out
  of scope while "the PC must be on".

### Open-source hygiene

- No personal data in the repo. Fixtures and screenshots use the invented sample people from the design doc.
- `CONTRIBUTING.md`, a configuration reference, a threat model section (what's encrypted, what the
  server sees, what goes to Anthropic), and `SECURITY.md`.
- Tests run without Claude: the fake `claude` fixture, plus a fake Anthropic client for ApiEngine.

## Phases

Each phase ends with passing `npm test` and `npm run typecheck`, and is verified in the browser.

### Phase -1: open-source readiness
The whole repository is meant to become public eventually, and anyone should be able to clone it and
set it up for themselves. For now it stays private.
- **Fictional examples everywhere.** Replace every real-life example in tests, skills, README and
  code comments with the invented cast from the design doc: Maya Ortiz, Theo, June, Priya Raman,
  Aldo Ferretti, Northwind Labs, Pine Lake lodge and so on. That covers names, places, dates, trips,
  file and drive paths and coordinates. Use neutral photo and file names.
- **Neutral defaults.** No hard-coded personal folders (cloud-sync folders, code roots). `llacer setup` asks for the vault path,
  suggesting `~/llacer`. Research roots are detected or asked for, never hard-coded. Personal routines
  (journal nudge times, the morning brief) become configurable examples.
- **`llacer setup`, a guided first run:**
  1. Choose the vault folder and passphrase (the current `init`).
  2. Write the app config (`%LOCALAPPDATA%\llacer` / `~/.config/llacer`).
  3. Register the MCP server with Claude Code (`claude mcp add …`) and/or print the Claude Desktop config.
  4. Install the skills plugin.
  5. Optionally install the background service, then print next steps (VPN, HTTPS name and certificate, passkey).

  The MCP server also accepts `--vault`.
- **Docs:** README quick start with placeholders (`<repo>`, `<vault>`); `docs/setup.md`;
  `docs/remote-access.md` (VPN + local HTTPS name + DNS-01 certificate, with Cloudflare Tunnel as
  an alternative, all using `example.com`); a
  configuration reference. Windows-only features (location, file and photo scanning) are marked as such.
- **Guard against regressions:** a local pre-commit hook scans staged changes against a denylist of
  personal terms. The denylist lives outside the repo, in the user's config folder, since it is
  itself personal. Add `.claude/` to `.gitignore`.
- **Clean this repository, and keep it private.** Clean HEAD first. Then rewrite the history of the
  branches being kept with `git filter-repo --replace-text`, using the same denylist, and force-push.
  Delete stale `claude/*` and feature branches. Nothing goes public yet. If it does later, publish to a
  **new** repository from the cleaned history, because GitHub keeps old commits reachable through
  this repository's pull-request refs.

### Phase 0: foundations
Built. Notes from building it:
- `/mcp` is stateless (a fresh MCP server per request on one shared `McpContext`), so there are
  no MCP sessions to lose. Tokens live in memory, are revoked when the engine closes the
  conversation, and expire after 2 hours unused.
- The server enforces the policy by registering only the allowed tools.
- Availability also uses `claude auth status` (no model call): a signed-out CLI shows up before
  the first turn, not only after a failed one.
- The browser API needs an `x-llacer: 1` header on state-changing calls (CSRF), on top of the cookie.
- Bring the PoC's `jobs.ts`, `prompts.ts` and `worker.ts` onto this branch under `src/agent/` and `src/server/`.
  Drop its `index.html`.
- Refactor `src/mcp/server.ts`: `createMcpServer(vault, { policy })`, used by both stdio and HTTP.
- Add `/mcp` (Streamable HTTP) to the server, with per-conversation tokens and policy enforcement.
- Engine interface. ClaudeCodeEngine runs against `/mcp`.
- Scaffold `web/` (Vite, React, TS), using the design doc's theme tokens and fonts as CSS variables.
- Theme is System, Dark or Light in the top bar's gear menu and in Settings → Appearance
  ([decision](decisions/design-d4-settings.md)). It sets `data-theme` on `<html>` (none
  for system), is remembered per device (`llacer.theme`), and the desktop window buttons follow it.
- Settings → Appearance sets the zoom (80–150 %; Ctrl + scroll, Ctrl + / − / 0),
  remembered per device (`llacer.zoom`); over a drawing, Ctrl + scroll zooms the drawing.
- Add `llacer serve`, which serves `web/dist` and the API. Use `vite dev` with a proxy during development.
- **Verify:** an Ask round trip with the fake `claude` and with the real CLI. The UI's Unlock now also
  unlocks the chat's tools (the same `Vault`).

### Phase 1: Converse + voice
Built. Converse has since become the Assistant pane ([decision](decisions/design-d4-assistant.md)), which replaces
what's said here about its layout, rail and voice mode pill. Notes from building it:
- **What tools did comes from the server, not the engine.** `/mcp` reports each finished call
  (`createMcpServer`'s `onResult` hook), and the server adds `tool_result` (with the entry, topic
  or to-do written), `unlock_needed` and `private_read` events to the conversation's running job. Both engines
  get them for free. The chat's "Saved entry" cards and voice mode's end-of-call summary use them.
- **`unlock_needed`** fires when a result says private data was hidden (`private_hidden`,
  `locked: true`, advice naming request_unlock, "unlock first"), and, while locked with private
  entries present, for tools that read across entries and can't tell (search, timeline,
  read_topic, connections, find_by_source). In web conversations `request_unlock` doesn't open the
  PC page: it sends `unlock_needed` with `waiting: true`, the app opens its dialog, and the tool
  carries on once unlocked (45 s wait). The CLI and stdio paths still open the PC page.
- **Unlock dialog:** `POST /api/unlock {passphrase}` unlocks in process (`UnlockPrompt.submit`);
  five wrong tries lock it out for a minute. Local only until passkeys (Phase 3).
- **Spoken turns** reach Claude prefixed `[voice]`; the system prompt's "Spoken turns" section
  asks for short, ear-friendly answers (what's private isn't read aloud: see the `private_read`
  guard below).
- **Drafts** (later only when asked for or in "Review with llacer": a chat saves entries at once and
  shows them as cards, see [the decision](decisions/design-d4-journal.md)): Journal and Private show the draft in a ```` ```draft ```` block, which the app turns
  into a card with Save (sends "save") and Change.
- **Chips:** `llacer:topic/<slug>`, `llacer:entry/<id>`, `llacer:date/<date>` and `[[wikilinks]]`.
  `GET /api/refs` gives titles and types for colors; `GET /api/peek` backs the chip's sheet
  (the full record view is Explore, Phase 4). Suggestions: `GET /api/suggestions`.
- **Ideas** (the suggestions) are questions llacer asks. Tapping one opens a new conversation
  with the question as llacer's bubble and sends nothing; the user's answer is the first
  message, posted with the question as its `opening` (`POST /api/jobs`), stored on the turn, and
  framed for Claude by `userMessage()` so it acts on the answer instead of asking again.
- **Markdown:** react-markdown + remark-gfm, raw HTML skipped, images shown as their alt text,
  only `llacer:` and http(s) links.
- `translate()` puts a paragraph break between text blocks of a turn.
- Not done here: voice on a phone needs Phase 3's HTTPS.
- **Into voice mode, and the orb over Explore** (issue #33): holding the composer's orb for 500 ms
  opens voice mode (it opens while still held; a tap still starts and stops listening, and there's
  no push-to-talk). The "◉ Voice mode" pill and the rail's entry stay, as the keyboard and
  screen-reader way in. (Since the desktop redesign voice mode runs in the Assistant's pane or full
  screen, and starting a call no longer goes to Explore; the card is for when the pane is hidden
  ([decision](decisions/design-d4-voice.md)). A tap now dictates into the composer.) On a wide screen (≥ 1100 px) voice mode is a card floating at the bottom
  left over Explore (a "Voice mode" region, not a modal; no pocket mode), and starting a call goes
  to Explore. Explore selects the newest chip of each llacer reply as it streams in (each once per
  reply, in the current lens; the first follow pushes history, later ones replace it), and chips
  clicked during the call select there too, without ending it. On a phone or narrow window voice
  mode is full screen as before.
- **Hands-free voice mode** (issue #25):
  - **Silence confirms a save:** gone. A spoken entry is saved at once, like a typed one
    ([the decision](decisions/design-d4-journal.md)).
  - **A 1.2 s pause ends the user's turn,** not the browser recognizer's own end of speech: on the
    user's turn recognition runs continuously and `Listener`'s `endAfterMs` timer ends it 1.2 s
    after the last result. On llacer's turn the barge-in watch stays non-continuous (its echo would
    pile up); a cut-in it catches is held (`EndOfTurn`) while a timed listener hears whether the
    user carries on, and goes after 1.2 s without words.
  - **Private read-aloud guard.** The server adds `private_read` to a turn when a tool result held
    decrypted private data (`readsPrivate` in tool-events.ts: an item marked `private: true`, an
    in-place private part with its text, a topic's private notes or ID numbers, a search hit of
    kind private or contact, a journal hit on an entry with private parts, or any item whose id is
    a private entry, as in connections; `prepare_entry` and writes don't count), and when a private conversation's earlier turns go to Claude decrypted
    (`tool: "history"`). Nothing after it is read aloud, and once a conversation has had one, every
    later reply in it is guarded from the start. llacer says "Part of this is private, so it's on
    screen." instead, and voice mode turns captions on with a hint. Allowing it: the voice-mode
    pill "Private: on screen" / "Private: read aloud" (kept in `localStorage`
    `llacer.voice.readPrivate`, and obeyed by Converse's read-aloud too), or saying "read it aloud"
    during a call, which reads what was withheld and allows it for the rest of that call. The
    prompt no longer holds private details back from spoken replies; it only puts a public answer
    first, and the app decides what's read aloud.
- **Talking over llacer:** a message typed or spoken while a turn is in flight shows as a queued
  bubble (dashed; "Take back" removes it) and goes as the next turn when the answer is done,
  several together as one message (`useChat`'s queue, client side only: a reload drops it).
  Voice mode keeps the microphone open on llacer's turn too: speaking stops llacer at once and it
  listens (barge-in), and speaking while it thinks queues what's said. Without headphones the
  mic hears llacer itself (echo cancellation doesn't cover speechSynthesis), so what's heard while
  llacer is audible (and 2.5 s after) counts only if it isn't mostly words llacer just said
  (`fromUser`, `dropEcho` in speech.ts).

- Chat with streaming text, tool-activity lines, one conversation for asking, journaling and
  fixing (originally Ask / Journal / Private modes), "Journal this" (at first a draft to
  approve; now saved at once, like anything the user tells it), and suggested prompts from `interview_agenda`/to-dos.
- **Citation chips:** the system prompt asks Claude to link vault items as `llacer:` links
  (`[Maya Ortiz](llacer:topic/maya-ortiz)`, `[…](llacer:entry/<id>)`). The UI renders them as
  type-colored chips, so no extra model call is needed.
- **Voice** (in the desktop app, and where asked for, Whisper on the PC listens instead:
  [decision](decisions/design-d4-voice.md)): Web Speech API recognition (interim results into the transcript line) and
  `speechSynthesis` for spoken replies. Feature-detected with a text fallback. HTTPS (the local
  hostname with its certificate) or localhost is required.
- **Voice mode** (full screen, turn taking, interrupting, pocket mode, screen wake lock, end-of-call
  summary from the job's tool calls).
- Locked-private banner and `unlock_needed` dialog (local passphrase only, until Phase 3).
- **Verify:** on the PC and on a phone over the LAN (voice needs HTTPS, so test voice on localhost
  until HTTPS arrives in Phase 3).

### Phase 2: API-key fallback
Built. Notes from building it:
- **The loop** is a small manual one (`src/agent/api.ts`), not the tool runner: each model request
  streams, its text goes to the UI as it arrives, the tool calls go to `/mcp` through an MCP client
  with the conversation's token, and all results go back in one user message. A turn stops after
  25 model requests. `eager_input_streaming` is off: the UI doesn't show tool input as it streams,
  and leaving it off keeps the API's own input validation (`/mcp` validates as well).
- **The router** (`src/agent/router.ts`) is an Engine itself, so the worker didn't change. The yes
  to API credits travels with the message: the chat sends it again with `approve_api: true`, the
  job queue keeps the conversation's yes in memory, and each of that conversation's jobs carries
  `api_approved`. A conversation already running on the API stays there while its history lasts
  (switching back would lose the context).
- **Events:** the router adds `approval_needed` (the turn didn't run), the API engine adds `usage`
  (tokens, cache reads and writes, estimated $ from a list-price table in `src/agent/usage.ts`,
  per attempt when a refusal fallback ran). `tool_result` and `unlock_needed` come from `/mcp` as before.
- **History** is append-only. After a mid-reply refusal fallback, the declined model's thinking and
  tool calls before the `fallback` marker are left out, as the API asks. A failed or refused turn
  rolls the history back to its last complete tool round.
- `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` are removed from Claude Code's environment: with
  them, `claude -p` bills the key instead of the subscription, without the per-conversation OK.
- Settings are in `docs/configuration.md` (the configuration reference).

- Add the ApiEngine, router, approval prompt, usage events, and config for model and effort.
- **Verify:** rename `claude` on PATH (or point `--claude` at a missing file). The UI asks before using
  the key, the conversation works with the same tools, and usage shows under each reply.
  Tests use a fake Anthropic client.

### Phase 3: remote access
Built. Notes from building it:
- **Two listeners.** Plain HTTP on 127.0.0.1 stays as it was (launch-link cookie, no
  certificate). With `LLACER_PUBLIC_ORIGIN` + `LLACER_TLS_CERT`/`LLACER_TLS_KEY` (env, or the
  app folder's `config.json`), `llacer serve` also listens over HTTPS on the origin's port
  (443 by default) on every interface. A half-done setup stops `llacer serve` at start.
- **Who's asking** decides everything: a loopback connection naming `127.0.0.1`/`localhost` is
  the PC; a TLS connection naming the public host is remote; anything else gets 403 (the host
  check). `/mcp`, `/worker/*` and `/signin` are local only, and the launch-link cookie means
  nothing remotely. Remote responses carry HSTS.
- **Certificate reload** polls both files (`fs.watchFile`, 5 s; renewals often replace files,
  which `fs.watch` can miss) and swaps them in with `setSecureContext` only once the pair loads
  together, so a half-written renewal keeps the old pair. It warns when the certificate doesn't
  name the host or has expired.
- **Passkeys** (`src/server/auth.ts`): discoverable credentials, user verification required for
  enrollment and every sign-in, attestation `none`. `passkeys.json`, `sessions.json` (cookie
  hashes) and `enrollment.json` (link hash) are in the app folder; the server re-reads
  `passkeys.json` when the CLI changes it, so `llacer passkey remove` signs browsers out at once.
  Challenges are in memory, good once, for 5 minutes. Sessions: `__Host-llacer`, 7 days idle,
  30 days at most (configurable), and they survive a restart.
- **The fresh check** is the same sign-in ceremony: verifying a passkey while signed in replaces
  the session with one whose `verified` time is now. `/api/unlock` from afar needs it under 60 s
  old (`passkey_needed` otherwise) and a passphrase (no PC page from afar), and unlocks for
  `LLACER_REMOTE_UNLOCK_MINUTES` (5). The dialog fetches the passkey options ahead, so the
  browser's sheet opens straight from the tap.
- **The audit log** (`unlock.log` + stdout): unlock, lock, auto-lock (from the vault session's
  new lock listeners), refused unlocks, sign-ins, enrollments and sign-outs, with origin, IP and
  passkey name.
- **`llacer service`**: a task XML (logon trigger, `InteractiveToken`, `LeastPrivilege`, no time
  limit, on battery too) running a PowerShell script in a hidden window. The script keeps the
  output in `service\serve.log` and restarts the server after a crash (up to 10 times), since
  Task Scheduler's restart-on-failure doesn't fire on a non-zero exit.
- **PWA:** a Vite plugin builds `sw.js` with the shell's file list and a build hash. Navigations
  are network-first with the cached shell offline; hashed `/assets/*` are cache-first (fonts
  cached on first use); nothing else, the API included, is touched. The offline banner names the
  VPN.
- Tests need no hardware or openssl: `test/fixtures/soft-authenticator.ts` answers WebAuthn
  options (EC P-256, attestation `none`) and `test/fixtures/self-signed.ts` makes certificates
  with `node:crypto`.

- HTTPS in `llacer serve` (certificate files and reload), passkeys (enroll, sign in, sessions), the
  host check for the configured hostname, passkey-gated remote unlock, the service task, the
  remote-access doc, and the PWA manifest and service worker.
- Reference setup: router WireGuard server, phone WireGuard client in split tunnel with connect-on-demand
  when off home Wi-Fi, a DNS record for the hostname, and a DNS-01 certificate with automatic renewal.
- **Verify:** from a phone on cellular with the VPN on. Sign in with a passkey, use voice, chat,
  unlock (passkey + passphrase), and confirm auto-lock after 5 minutes. Confirm other apps still use
  the phone's own connection (split tunnel), that llacer is unreachable with the VPN off, and that
  the service survives a reboot.
- **Follow-up (optional): a QR code for the enrollment link**, so it needn't be copied to the phone.
  Built. Notes from building it:
  - **Encoder:** `src/shared/qr.ts`, no dependency: byte mode, ECC M (L available), versions 1–10
    (213 bytes at M; a typical link is version 4 or 5), all eight masks with the standard penalty.
    Shared by the CLI and the web app. Tests decode it with a separate test-only decoder (format and
    version BCH, Reed–Solomon syndromes) and match the Python `qrcode` package module for module.
  - **Terminal:** `llacer passkey add` draws it with half blocks (two rows per line, about 45×23
    characters), black on white with ANSI 256 colors whatever the theme. Only on a terminal:
    piped output and `--no-qr` print just the link.
  - **The PC's web app:** an "Add a device" button in Settings → Devices (on 127.0.0.1, when remote access is set up)
    calls `POST /api/passkeys/link`, which is local only like `/signin` (404 from the HTTPS name,
    even signed in), needs the launch-link cookie and the `x-llacer` header, and answers
    `no-store`. The link lives only in the dialog's state and is never logged; the service worker
    still leaves `/api` alone.

### Phase 4: Explore
Built. Notes from building it:
- **Endpoints** (`src/server/explore.ts`, types in `src/shared/api.ts`), all `GET`, behind the
  same sign-in as the rest of `/api`: `/api/explore/river` (per-year counts by stream, with milestones, rough-date spans and open gap to-dos since #27),
  `/api/explore/river/<year>` (per-month counts, items dated only to the year as "undated", and the
  year's items), `/api/explore/date?d=`, `/api/explore/graph` (nodes and edges, the 500
  best-connected topics by default, `?limit=` up to 1000), `/api/explore/path?from=&to=`
  (`ConnectionGraph.paths`, up to six hops), `/api/explore/topic/<slug>`, `/api/explore/entry/<id>`
  and `/api/explore/search?q=`.
- **Streams** are people, orgs, places, projects, pets and "other" (any other topic type, or none),
  in the design's validated order. An item counts once per stream it involves, so the river's
  thickness isn't an entry count (the table view says so). Items are entries, their dated events
  and contact records' dates (birthdays…), placed at their interval's start.
- **Graph edges:** relations as the stored side records them (deduplicated per pair and kind,
  with a job title as the label) and "together" from `ConnectionGraph` (people in the same
  entries, with the count). Layout is d3-force, run for a fixed number of ticks so it doesn't wobble;
  panning, wheel and pinch zoom are hand-rolled pointer events.
- **Private data:** everything reads through the vault, which leaves private entries out while
  locked, so no count, node, edge, title, date or search hit can include them. Responses carry
  only `hidden_private` (how many there are, from the file names) and Explore offers Unlock with
  the existing dialog (the remote passkey step included). A private entry opened by link while
  locked returns only `{locked: true}`. Explore reloads when the tier locks or unlocks.
- **Routes:** `/explore`, `/explore/river/<year>`, `/explore/timeline`, `/explore/graph`, `/explore/places`, `/explore/tags`, `/explore/<slug>`,
  `/explore/entry/<id>`, `/explore/date/<date>`, `/explore/path/<a>/<b>`, with `?lens=` when the
  lens isn't the selection's own. The server answers anything under `/explore/` with the app,
  dots included (a slug like `st.-louis`).
- **Chips:** a topic or entry chip still opens the peek sheet, which gains "Open in Explore"; a
  date chip opens Explore at that date. Ctrl K (⌘K) works from every view.
- **Layout** (before the Assistant pane): at 1180 px and up, Converse docks in a 380 px column beside Explore (its header now
  uses container queries). Below that, Converse and Explore are tabs; under 900 px the record panel
  is a bottom sheet (half or full height).
- **Libraries:** `d3-shape` 3.2.0 (stack, silhouette offset, monotone areas) and `d3-force` 3.0.0.
  Scales and zoom are a few lines each, so `d3-scale`/`d3-zoom` (and their transitive modules)
  aren't needed.
- **The river's pins, rough dates and gaps** (issue #27). `GET /api/explore/river` also returns
  `milestones`, `spans` and `gap_todos`; the year counts don't change (an item still counts once,
  in its start year).
  - **Milestone pins** under the axis: dated births, deaths, marriages, divorces, adoptions,
    graduations, moves and new jobs (`new-job` is a job) of the owner (the `relationship: self`
    record) and immediate family (parents, children, spouse or partner, siblings), from entry
    events and contact records' dates. An entry event naming nobody is the owner's. Each span of
    the owner's `home` role starts a move ("Moved to …") and each `work` role a new job ("Started
    at …"); an event of the same kind in the same month wins over the role start. At most 200, by
    rank (life events, then moves and jobs). Labels go in lanes (2 wide, 1 narrow); the rest are
    dots, and a rough date's pin is hollow, at the middle of its range.
  - **Rough-date bars:** items dated to a year, a decade or "about", or across years, are blurred
    bars over their whole interval (3 lanes wide, 2 narrow; at most 500, the narrowest first),
    with `‹ ›` where the zoom cuts them off and "+N more rough dates in the table".
  - **Gaps:** empty years under a decade or "about" bar are *rough gaps* (`ROUGH · a–b`, lighter
    hatching). Tapping a gap (or Enter on the chart with the year in one) opens a menu: "Add a gap
    to-do" (`POST /api/work/todos` with `todo_type: "gap"`, `gap_from` and `gap_to`, titled
    "Write about a–b", with no `work` tag) and "Interview me about these years", which opens
    Converse, as an idea does, with an outline-first question (home, work, who was around) and
    context pointing llacer at the interview-me skill for that period. A gap with an open gap
    to-do says `· TO-DO`.
  - The table view adds Milestones, Gaps (with both actions) and Rough dates.
- The fuzzy bars and the day-level zoom came later, in the zoomable timeline below.
- **More lenses** (issue #26): River, Timeline, Constellation, Places and Tags. Since the desktop redesign
  the lenses are a list beside the drawing and the record a tile, by the room there is, and the time strip
  moves the window of the lenses that have one ([decision](decisions/design-d4-views.md)).
  - **Timeline** (`Timeline.tsx`, `GET /api/explore/timeline?from=&to=&people=&tags=&places=&limit=`):
    one axis that zooms continuously from decades to days (buttons, keys 1–4, `+`/`-`, the scroll wheel,
    which is also a trackpad pinch, and two-finger pinch). Drag, a sideways scroll or the arrow keys
    pan; Home fits everything. Entries are above the axis and events below. Each label gets its own
    room in a lane, and items without room are unlabeled marks by the axis (still clickable and in
    the list). A date coarser than a day is a blurred bar over its whole interval
    (`time.ts` `interval`). The server returns the window plus a view's width on each side (an
    even sample past 2000 items), the filtered set's extent and years (gaps; an item counts in
    every year its date could mean), and the people, tags and places to filter by. Filters AND
    across kinds and OR within one; tags include the tags under them; a place matches entries
    written there, with a stop there or about it, and the events in them. The zoom, center and
    filters are in the address (`/explore/timeline?z=months&at=2025-09-19&people=maya-ortiz`),
    written with replaceState as the view settles; filters push, so Back undoes one. A record opened
    from the timeline keeps it (`/explore/entry/<id>?lens=timeline&…`).
  - **Places** (`Places.tsx`, `GET /api/explore/places`): place topics on a Web Mercator map
    (hand-rolled, like the graph's pan and zoom), sized by the entries that involve them, with the
    current home marked. **Map tiles are off by default**: without `map_tiles`/`LLACER_MAP_TILES` the
    map is a plain latitude/longitude grid and nothing is fetched from elsewhere. With it, tiles load
    with `referrerpolicy="no-referrer"` and each device can still turn them off (kept in
    localStorage). Places without coordinates are in the list, which is always there (open when
    nothing has coordinates). **Role history** draws every role (home on places, work on orgs…) as
    bands through time from the topics' `roles`, with fuzzy boundaries fading, and marks today's
    holder with `resolveRole`.
  - **Tags** (`Tags.tsx`, `GET /api/explore/tags`): `vault.tags.tree()` as an indented tree (a
    tag with two parents shows under both) with entries per tag, with and without the tags under
    it, and their first and last dates; event tags show their own dates. Picking a tag opens the
    timeline filtered to it (zoomed to an event tag's dates). While locked, a tag that no visible
    entry uses and nobody set up (no kind, dates, parent or children) is left out, since it may have
    come from a private entry.
  - Each lens has a list or table view for screen readers and keyboards, works down to phone width
    (the record panel is the bottom sheet as before), and follows reduced motion (no animated
    zoom). The record panel gains "On the timeline" for people and places, and clickable tags. (A phone
    now has only Family and Trace: [decision](decisions/design-d4-phone.md).)
  - `setRole` with a month or year date ("2024-03") now closes the previous holder on the right
    day (it produced an invalid date before).

- Timeline river (overview streamgraph by topic type, year/month detail), constellation graph
  (`ConnectionGraph` from `src/core/connections.ts`, with relation and together edges and path mode
  via `paths()`), record panel (`readTopic`), Ctrl K search, and deep links from chat chips.
- New read endpoints: per-year counts by topic type, and graph nodes and edges.

### Phase 5: Work
Built. Notes from building it:
- **Edits and history** (`Vault.editEntry`, `src/core/work.ts`): an entry's text can be rewritten;
  the text before an editing burst is kept as `.llacer/history/entries/<id>/<stamp>.md` (`.md.age`,
  encrypted to the vault's key, for a private entry, so editing one needs unlock and leaves nothing
  readable on disk). A burst is 5 minutes, so autosave while typing keeps one version, not hundreds.
  Topics that only the old text linked drop off. `append_to_entry` stays for new information.
- **Stale writes** are caught with a content fingerprint (`rev`, a hash of the frontmatter and
  text) rather than `updated`, which has one-second resolution. Every edit (entry, draft, page)
  carries `expected_rev`; a mismatch is a 409 with the current rev, and the editor offers "Load
  theirs" or "keep mine".
- **`project`** is a field on the entry (a projects topic, validated), also added to `topics`.
  Moving an entry to another project drops the old one from its topics.
- **Drafts** (`.llacer/drafts/<ulid>.md`) are public only: they're plain text until appended.
  Append makes a journal entry from `started` to now, with the draft's project and type, and turns
  each `- [ ]` line into a task linked to the entry and the project. Its start can be changed
  ("Started HH:MM" in the draft's footer opens a date and time input; Enter or leaving it saves,
  Escape cancels), and Append uses the edited start. It needs a time, can't be more than 5 minutes
  in the future, and isn't editable while the draft is reviewed with llacer. Append refuses an
  explicit end before the start; with none, the end is now (or the start, if that's a little ahead).
- **Templates:** Meeting, 1:1, Standup and Decision record are built in (no file). Changing one
  saves your copy in `templates/`; deleting your copy restores the original. `{{date}}`,
  `{{time}}`, `{{project}}` are filled in when a draft starts.
- **Project pages** live in `topics/projects/<slug>/`, which the index now skips (only
  `topics/<type>/<slug>.md` is a topic). Order is a number in each page's frontmatter; deleting
  moves the page to `.llacer/trash/pages/<project>/`. Merging or deleting a project topic doesn't
  move its pages yet.
- **To-do priority** is `P1`–`P3` or none, stored as text. The old 1–5 scale is read as 4–5 → P1,
  3 → none, 1–2 → P3, and rewritten on the item's next save; the MCP tools accept either. A manual
  `order` (set by dragging) and `sort: order | priority | due` join the default urgency sort.
- **Today's panel** shows P1s, items due within two days, questions and anything added today, with
  "+N more" per project. Reminders are to-dos due today (with a time when the due date has one);
  ones that have fired also show in the log as dashed markers. (#28 later wired up the rest; see
  below.)
- **Capture, `/remind` and calendar events** (#28). `- [ ]` items become tasks on a draft's
  append and, for an existing entry, at an explicit finish: the editor's Done
  (`POST /api/work/entries/<id>/capture`) and MCP `edit_entry` / `append_to_entry`, never on
  autosave (`PATCH`), where half-typed lines would count. `captureEntry` (`src/core/work.ts`)
  reads the stored, sealed text (never a private entry or a `<private>` part), skips fenced code,
  and records each item in the entry's `captured` list, so a task done, dismissed or deleted isn't
  made again. `/remind <when> <text>` (`src/core/remind.ts`) makes a task due then and rewrites the
  line to `⏰ <date> <time> — <text>` (the typed line stays in history). Done's notice says what was
  added ("Saved. 2 to-dos added from its checklist, 1 reminder."). Calendar events come from an
  opt-in ICS source (`calendar_ics`, docs/configuration.md#calendar), parsed by our own code
  (`src/core/ics.ts`) and fetched by the server (`src/server/calendar.ts`), in memory only. They
  are `Reminder` rows of kind `event`, added once per server after the vaults are merged: among
  the reminders around Projects' NOW line (`📅`, with the time span and location, no checkbox), as
  Today's single "Reminder" when one is next, and as dashed `📅` markers in Today's log once past.
- **Today** (`Today.tsx`, `/today[/<date>]`) later moved the day's log out of Work into its own
  view, for tasks and journaling: every entry that day (work or not), drafts written inline
  (later a new entry is told to the assistant instead: the day's last row, N and a to-do go to its
  composer, see [the decision](decisions/design-d4-journal.md)),
  reminders, and every to-do that matters today (`/api/work/today?scope=all`: personal ones too,
  llacer's questions only when P1 or due; ones added there aren't tagged work), with "Check in
  with llacer" for the daily journal conversation. Its reminders are tasks only (never questions
  or gaps): overdue, due that day, or due within two days, grouped as Overdue / today / Coming up.
  Today later trimmed its panel to a single "Reminder" (the next one coming up: later today, then
  today's all-day ones, then the days ahead), since the to-do list below already has the rest; ✎
  on it or on any to-do started a draft about it in the journal (its title and project). Templates
  moved from a "From template" button beside "+ Write an entry" into the draft's editor: "Template ▾"
  copies one in, after anything already written, filling {{date}}, {{time}} and {{project}} and
  setting the draft's type and project when it has none (Projects' side-panel drafts too).
  An entry can be deleted there (🗑, then "Delete it?"): `DELETE /api/work/entries/<id>` moves it to
  `.llacer/trash` (`trashEntry`), so it can be recovered. A logged entry's project reads as a
  label; it's picked while the entry is edited (not in View), and typing `[[Project]]` or
  `#project` there sets it. In edit mode an entry's Start and End can be changed (date and time
  inputs, or date inputs for a date-only entry), saving on blur or Enter; read mode has no inputs.
  End must not be before start (`updateEntryMeta` refuses it for every caller, MCP too, comparing
  instants at minute resolution), and a start can't be more than 5 minutes in the future from the
  web app (MCP may still date entries ahead). A new Start moves End by as much, so the entry keeps
  its length. Each time change keeps the earlier version in history (always, not once per burst;
  encrypted for a private entry) and marks the entry edited. A start on another day moves the
  entry's file to that day's `YYYY/MM/<stamp>_…` path; on Today the card stays while it's edited
  ("Moves to … when you're done") and leaves on Done, with a "Moved to …" notice and "Go there". A
  draft whose start was set to another day is appended there ("Appended to …", "Go there"). Work, since renamed Projects (`/projects` opens the last project), keeps
  projects, hubs and work to-dos; an entry started there is written in the side panel.
- **API:** `/api/work/*` (`src/server/work.ts`): `today`, `projects[/<slug>[/entries|/pages…]]`,
  `entries/<id>[/history]`, `entries/<id>/restore` (from the trash, or `{file, expected_rev}` to undo
  a removed addendum), `entries/<id>/addenda/<at>` (DELETE takes one addendum out), `drafts`, `templates`, `todos`. A private entry while locked is a 423
  and is left out of every list.
- **MCP:** `edit_entry`, `entry_history`, `list_project_pages`, `read_project_page`,
  `write_project_page`, `delete_project_page` (confirmed first in Converse), `list_templates`,
  `save_template`, `delete_template` (confirmed first), `list_drafts`, `create_draft`,
  `update_draft` (with `expected_rev`), `append_draft`, `discard_draft` (confirmed first),
  `reorder_todos`, `project` on entries, P1–P3 on to-dos. The journal, todo, interview-me and tellme
  skills say when to edit rather than append.
- **Mermaid** (`mermaid` 11.17.2, strict security) loads only when a page has a diagram, in its own
  chunks. The service worker now precaches only the entry script and styles; lazy chunks are
  cached on first use like fonts.
- **Layout:** Work takes the whole width (Converse isn't docked beside it). Under 900 px the three
  columns become Projects / Log / To-dos tabs and the side panel is full screen. Keys: N (new
  entry), Ctrl E (write/read), Ctrl Enter (append), Esc (close an entry's editor), Alt ↑/↓ (move a
  to-do).

- Vault model changes, which must also be reflected in the MCP tools and skills:
  - Entries become editable, with version history (the previous body kept under `.llacer/history/`).
    Today the body is append-only.
  - Drafts (`.llacer/drafts/`, autosaved) become an entry on Append, with start and end times.
  - Entry `type` (Meeting, 1:1, …) and one `project` per work entry.
  - Templates as Markdown files (`templates/`).
  - Project pages: a project topic owns ordered pages (`topics/projects/<slug>/<page>.md`).
    They follow the topic: `merge_topics` moves them (and their history) to the project kept, a
    clashing page name getting `-2` (reported in `pages` and `warnings`), and refuses to merge a
    topic with pages into a non-project. `delete_topic` counts them as references (`pages`), so a
    project with pages needs `force`, which moves them and their history to the trash
    (`.llacer/trash/pages/<slug>/`, `.llacer/trash/page-history/`). Dry runs report both.
  - To-dos gain `priority`, `due` and a manual `order`.
- UI: Today log (inline editing, drafts, side panel, templates), project hub (Overview, History,
  To-dos, pages with Mermaid), and the reminders and to-dos panel.
  - The hub's sparkline is a row of week buttons: one opens History for that week
    (`/projects/<slug>/history?week=<Monday>`, the API's `week` on `…/entries`), with a
    "Week of … · Show all" chip that clears it. Search and type still apply.
  - Overview starts with the project's Goal: its `goal` field, else the opening section of its
    Goals page (an untouched template is no goal; capped at about 600 characters, with Open Goals or
    Read the rest). Its To-dos section lists the first 5 open to-dos in the user's order, with their
    priorities, and links to the full list.
  - Page tabs can be dragged into order, or moved with Alt+←/→ on a focused tab; the page editor's
    ← → buttons stay (the way on a phone).

### Phase 6: packaging
Built. Notes from building it:
- **Behind a proxy** is an explicit opt-in, `LLACER_BEHIND_PROXY=true`, which needs
  `LLACER_PUBLIC_ORIGIN` and refuses certificate files. llacer then listens over plain HTTP on
  `LLACER_LISTEN_HOST` (`0.0.0.0`) at `PORT` for the proxy. The PC's 127.0.0.1 listener moves to
  a free port, for the worker and the engines only. Nothing changes without the variable.
- **The listener decides who's asking, not the address.** Each listener has its own handler:
  127.0.0.1 is the PC (loopback plus a local name), while HTTPS and the proxy's port are other
  devices on the public name only. That matters because a sidecar proxy connects from
  127.0.0.1. As a side effect, the HTTPS listener no longer treats a loopback `Host: localhost`
  as the PC, which it never needed to. `/mcp`, `/worker/*`, `/signin` and `/api/passkeys/link`
  stay 404 off the PC's listener.
- **X-Forwarded-\*:** `X-Forwarded-Proto` must be `https`, or the request gets 403. Only the
  last value (the nearest proxy's) counts, so a client can't vouch for itself.
  `X-Forwarded-For`'s last value goes into the audit log and nothing else, and only if it looks
  like an address. `X-Forwarded-Host` is ignored: `Host` must be the public name, so the proxy
  has to pass it through. Passkeys, cookies, CSRF and HSTS are exactly as over HTTPS.
- **`/healthz`** is answered before sign-in and is `{"status":"ok"}` (200) or
  `{"status":"unavailable"}` (503, the vault's folder is gone). It's byte for byte the same
  locked or unlocked, signed in or not: no counts, no lock state, no version. Probes address a
  container by IP, so the proxy and HTTPS listeners skip the host check for it. 127.0.0.1 keeps
  it, so a web page can't use DNS rebinding to find out llacer is running.
- **Logs:** `LLACER_LOG_FORMAT=json` prints one object per line (`time`, `level`, `source`,
  `msg`, plus an audit event's fields), through the same calls as the text lines. Neither format
  logs request paths, content, passphrases, cookies or tokens; a test checks it against a locked
  vault, an unlock and a lock.
- **`llacer serve`** stops cleanly on SIGTERM as well as Ctrl+C. It doesn't try to open a browser
  behind a proxy, and a missing `xdg-open` no longer crashes it.
- **Dockerfile:** two `node:24-slim` stages. `web/` is built in the first, and the second gets
  `npm ci --omit=dev`, `src/`, `bin/`, `skills/` and `web/dist`. It runs as `node`, with `/data`
  as the one volume (`/data/vault`, `/data/app`), `PORT=8080`, JSON logs, a `HEALTHCHECK` on
  `/healthz`, and `vault` as the entry point (`serve --no-open` by default, `init` to create the
  vault). The search index stays on the container's disk (SQLite and network shares don't mix).
  No key or remote settings are baked in.
- **Engines in a container:** the image has no Claude Code, so that engine is "not found" and
  each conversation asks once before using `ANTHROPIC_API_KEY`, as on the PC. The router stays
  unchanged, so there's no "API without asking" switch. The worker runs in the same process and
  can't be moved out, since `/worker/*` only listens on the container's loopback. Running Claude
  Code in a derived image works only with a saved login on a volume: `childEnv()` strips
  `CLAUDE_CODE_*` variables. All of this is in `docs/container.md`, with an Azure Container Apps
  outline.
- **Docs:** `docs/container.md`, `SECURITY.md` (reporting, and the threat model: what's
  encrypted, what the server sees, what goes to Anthropic, who else can see what), new settings
  in `docs/configuration.md`, and `CONTRIBUTING.md` (web checks, the image, the dependency rule,
  security rules).
- No new libraries.

- `Dockerfile`, the env reference, `/healthz`, and the open-source docs listed above.
  An Azure deployment guide is optional.
