# Contributing

Thanks for helping with llacer. A few things keep it healthy:

- **Tests and types.** `npm test` and `npm run typecheck` must pass. Node 24 runs the TypeScript
  directly, so there's no build step.
- **No personal data, ever.** llacer handles people's lives, so the repository must not contain
  anyone's real names, places, dates, paths, accounts or vault content. Examples in tests, skills
  and docs use invented people (Maya Ortiz, Theo, Priya Raman, Aldo Ferretti, Northwind Labs, …),
  `example.com` addresses and `555` phone numbers.
- **The personal-terms guard.** Put terms you never want committed (your family's names, your
  town, your paths) in `denylist.txt` in your llacer app folder (see [docs/setup.md](docs/setup.md#what-lives-where)),
  one per line. Then run `npm run hooks` once. A pre-commit hook rejects staged changes that
  contain any of them, and `npm run check:private` scans every tracked file. The denylist stays on
  your machine, since it's personal too.
