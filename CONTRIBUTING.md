# Contributing

Thanks for helping with llacer. For anything bigger than a small fix, open an issue first, so nobody
builds something that won't fit. Everyone here follows the [code of conduct](CODE_OF_CONDUCT.md).

To try your changes without touching your own journal, make a vault of invented people with
`node scripts/demo-vault.ts <empty folder>`; it prints how to open it.

A pull request's title decides the next version: `feat: …` is a minor release, `docs:`, `test:`, `ci:`,
`build:` and `chore:` release nothing, and anything else is a patch
([more](desktop/README.md#releases-github-actions)).

A few things keep llacer healthy:

- **Tests and types.** Before a pull request, run `npm run check`: the server tests (`npm test`),
  the root typecheck (`npm run typecheck`), the web typecheck (`npm run web:typecheck`) and the web
  tests (`npm run web:test`), stopping at the first that fails. Run `npm ci` and
  `npm run web:install` once first. Node 24 runs the TypeScript directly, so there's no build
  step. For changes to the web app, `npm run web:build` must pass too. Tests never call Claude: a
  fake `claude` and a fake Anthropic client stand in, so you need no account or key. The web tests
  (Vitest and Testing Library, in `web/test/`) mock `web/src/api.ts`, use invented data only and
  never touch the network.
- **The container image.** If you change what the server needs at run time (files it reads,
  settings, ports), check that `docker build -t llacer .` still works and that `/healthz`
  answers (see [docs/container.md](docs/container.md)).
- **Dependencies.** Each new library is pinned to an exact version that was published at least
  two weeks earlier, and the pull request says why it's needed and what it replaces. Fewer is
  better: a few lines of our own often beat a package and its dependencies.
- **Settings.** Every new environment variable or `config.json` key goes into
  [docs/configuration.md](docs/configuration.md).
- **Security.** Private entries must never leak while the vault is locked: not through an API
  response, a count, a log line or `/healthz`. Add a test when you touch that. The one exception for a
  day, approved by the owner on 2026-12-24: `GET /api/work/today` may tell a signed-in client whether the
  day it asks for has private entries (`has_private`, yes or no), so Today can nudge you to unlock. Never
  how many, when, or anything about them, and nowhere else. Every `/api` route
  sits behind the sign-in, and anything that changes state also needs the `x-llacer` header. The
  service worker never caches `/api`. Report vulnerabilities privately (see [SECURITY.md](SECURITY.md)).
- **No personal data, ever.** llacer handles people's lives, so the repository must not contain
  anyone's real names, places, dates, paths, accounts or vault content. Examples in tests, skills
  and docs use invented people (Maya Ortiz, Theo, Priya Raman, Aldo Ferretti, Northwind Labs, …),
  `example.com` addresses and `555` phone numbers.
- **The personal-terms guard.** Put terms you never want committed (your family's names, your
  town, your paths) in `denylist.txt` in your llacer app folder (see [docs/setup.md](docs/setup.md#what-lives-where)),
  one per line. Then run `npm run hooks` once. A pre-commit hook rejects staged changes that
  contain any of them, and `npm run check:private` scans every tracked file. The denylist stays on
  your machine, since it's personal too.
