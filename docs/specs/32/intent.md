# Intent for #32: web app tests, and one command that checks web/ too

As agreed in the intent comment on the issue. No one has answered its open questions yet, so
this file records the defaults the assessment suggested. The spec builds to them, and the owner
can still change them (see "Decisions taken by default" below).

## Summary
Add automated tests for the React web app (`web/`) and add a single root command that runs the
server tests, the root typecheck, the web typecheck and the web tests. Update `CONTRIBUTING.md`
to match.

## Type and rationale
Feature. It adds test coverage and tooling, and nothing that exists today is broken. It closes a
gap found when `main` was compared with the Interface Design doc and `docs/ui-build-plan.md`.

## Problem
- The root `tsconfig.json` includes only `src`, `test` and `scripts`. `web/` has its own
  `tsconfig.json` (bundler resolution, DOM libs, JSX), and only `npm --prefix web run typecheck`
  or `npm run web:build` checks it.
- Root `npm test` is `node --test "test/**/*.test.ts"`. The only test that touches web code is
  `test/speech.test.ts`, which imports `web/src/speech.ts`. No component is tested, and
  `web/package.json` has no test runner or test script.
- `CONTRIBUTING.md` asks people to run the web typecheck and build by hand. There is no CI, and
  the pre-commit hook only checks for private terms, so web type errors and regressions can slip
  through.

## Goal
Component tests for the core flows:
- chat streaming and chips
- the unlock dialog
- editing and appending Work entries
- to-do ordering
- hub tabs

Plus one command that checks the whole repo.

## Acceptance
- One documented root command runs the server tests, the root typecheck, the web typecheck and
  the web tests, and fails if any of them fails.
- Each flow listed has web tests. They never call Claude or the network, and they use only
  invented example data (no real names or vault content, per `CONTRIBUTING.md`).
- `npm test` still runs `test/` with Node's built-in runner, and `test/speech.test.ts` still
  passes.
- `CONTRIBUTING.md` describes the new command or commands.

## Decisions taken by default (the open questions, unanswered)
1. **Change `npm test` / `typecheck`, or add `npm run check`?** Add `npm run check`. Root
   `npm test` and `npm run typecheck` stay as they are, so they still work without
   `web/node_modules`. Root aliases `web:test` and `web:typecheck` are added as well.
2. **Vitest or `node --test` for the web tests?** Vitest, with `@testing-library/react` and
   `jsdom`. Vitest uses the app's own Vite and React plugin, so JSX, the `../../src/shared`
   imports and the `.tsx` files work as they do in the build.
3. **End-to-end smoke tests now, and with which browser driver?** Not now. They're left as a
   follow-up issue, because a browser driver is a large dependency and needs its own decision.
4. **A CI workflow as part of this?** No. That's a separate decision.

The issue says `brain serve`. The command is now `llacer serve`, and docs say "vault", not
"brain".
