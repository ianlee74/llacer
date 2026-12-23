# 0032: Web app tests, and `npm run check` for the whole repo

Issue #32. **Built:** component tests for the web app in `web/test/`, run by Vitest with Testing Library and jsdom: chat streaming and chips, unlock dialog, Work entry edit and append, to-do ordering, hub tabs. One root command, `npm run check`, runs the server tests, root typecheck, web typecheck and web tests, and stops at the first failure. Root aliases `web:test` and `web:typecheck` were added, and CONTRIBUTING.md says to run `check` before a pull request. Nothing under `web/src` changed.

**Decisions and why** (the spec picked the defaults; the owner hadn't confirmed them)
- **A new `check` command; root `npm test` and `npm run typecheck` stay as they were,** so they still work without `web/node_modules`.
- **Vitest, not `node --test`, for the web tests.** It uses Vite and the app's React plugin, so JSX, `.tsx` files and the `src/shared` imports work as in the build. Its config is `web/vitest.config.ts`, apart from `vite.config.ts`, so the build and its service-worker plugin are untouched.
- **Four exact-pinned dev dependencies,** each published more than two weeks before: `vitest`, `jsdom`, `@testing-library/react` and its required peer `@testing-library/dom`.
- **Tests mock `web/src/api.ts` and use invented data.** `web/test/setup.ts` makes any unmocked `fetch` throw. A component can still swallow a failed call: the "Done" test passed that way until its `captureEntry` call was stubbed and asserted.
- **Fixtures are typed against `src/shared/api.ts`,** so a type change there fails the typecheck instead of leaving tests out of date.
- **The web typecheck covers the tests.** `web:build` and the Docker image's web stage run it too, so a type error in a test fails them. That's intended.

**Turned down:** changing root `npm test` and `typecheck` to include `web/` (they would need its packages); end-to-end tests against `llacer serve` (a browser driver is a large dependency and needs its own decision); a CI change (a separate decision); `jest-dom` and `user-event` (plain `expect` and `fireEvent` are enough); refactoring app code to suit the tests; coverage thresholds.

**Checked:** `npm run check` passes (server 408 passed, 2 skipped on Windows; web 33 of 33) and fails on a deliberate web type error or broken web test. `web:build` and `check:private` pass.

**Not verified or left open**
- The Docker image build wasn't run.
- npm reported 5 vulnerabilities in `web/` (1 critical) and 8 at the root (1 critical). `npm audit` couldn't be run, so it isn't known which packages are affected or whether the new ones are.
- `desktop.yml` doesn't run the web tests; adding `npm --prefix web test` there is a possible follow-up.
