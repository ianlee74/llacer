---
issue: 32
type: Feature
risk: medium
files_touched:
  - package.json
  - web/package.json
  - web/package-lock.json
  - web/tsconfig.json
  - web/vitest.config.ts
  - web/test/setup.ts
  - web/test/fixtures.ts
  - web/test/chat.test.tsx
  - web/test/unlock.test.tsx
  - web/test/entries.test.tsx
  - web/test/todos.test.tsx
  - web/test/hub.test.tsx
  - CONTRIBUTING.md
---

# Spec for #32: web app tests, and one command that checks web/ too

## Goal
Add component tests for the web app's core flows, and add `npm run check`, one root command that
runs every check: the server tests, the root typecheck, the web typecheck and the web tests. It
stops at the first failure. Document it in `CONTRIBUTING.md`.

## Scope
- A test runner in `web/`, added as exact-pinned devDependencies: `vitest`,
  `@testing-library/react`, `@testing-library/dom` (a peer dependency of Testing Library for
  React 16) and `jsdom`. That's four packages, plus a `test` script (`vitest run`).
- `web/vitest.config.ts`, kept apart from `web/vite.config.ts` so the build config and its
  service-worker plugin stay as they are.
- Tests under `web/test/` for five flows: chat streaming and chips, the unlock dialog, editing
  and appending Work entries, to-do ordering, and hub tabs.
- Root scripts `web:test`, `web:typecheck` and `check`.
- `web/tsconfig.json` also covers `test` and `vitest.config.ts`, so the web typecheck checks the
  tests too.
- `CONTRIBUTING.md` points to `npm run check`.

## Non-goals
- No change to how root `npm test` or `npm run typecheck` behave. They still need no
  `web/node_modules`.
- No end-to-end or browser-driver tests against `llacer serve`. That's a follow-up issue.
- No CI workflow.
- No change to app code under `web/src`. If a component turns out to be hard to test, the test
  works around it with mocks and stubs. The app isn't refactored to suit the tests.
- No `@testing-library/jest-dom` or `user-event`. Plain Vitest `expect` with Testing Library
  queries and `fireEvent` is enough, and it means fewer dependencies (`CONTRIBUTING.md`:
  "Fewer is better").
- No coverage thresholds.

## Behaviour

### Commands
| Command | What it runs |
|---|---|
| `npm test` (root) | Unchanged: `node --test "test/**/*.test.ts"` |
| `npm run typecheck` (root) | Unchanged: `tsc -p .` |
| `npm run web:typecheck` | `npm --prefix web run typecheck` |
| `npm run web:test` | `npm --prefix web test` |
| `npm run check` | `npm test && npm run typecheck && npm run web:typecheck && npm run web:test` |
| `npm --prefix web test` | `vitest run`, once, with no watch mode |

`npm run check` stops at the first command that fails and exits non-zero. `&&` works in both
cmd.exe (npm's default shell on Windows) and sh. If `web/node_modules` is missing, the web steps
fail with npm's or tsc's own "not found" error. `CONTRIBUTING.md` says to run
`npm run web:install` once first.

### Test runner config (`web/vitest.config.ts`)
- `plugins: [react()]`, the same React plugin the app uses.
- `test.environment: "jsdom"`.
- `test.include: ["test/**/*.test.{ts,tsx}"]`.
- `test.setupFiles: ["test/setup.ts"]`.
- `test.clearMocks: true`. This clears every `vi.fn()`'s call history between tests, so
  assertions like "called once" don't leak from one test into the next. Each file sets its stubs'
  return values in a `beforeEach`. Don't rely on `restoreMocks`: in Vitest 3 and later it only
  restores `vi.spyOn` originals.
- Cleanup after each test: call `cleanup()` from Testing Library in an `afterEach` in
  `setup.ts`, because Vitest's globals are off.

### Setup (`web/test/setup.ts`)
- Stubs for what jsdom lacks and the components call:
  - `Element.prototype.scrollIntoView`, which `Hub.tsx` calls on the selected tab.
  - `window.matchMedia`, returning "doesn't match".
- A `fetch` that throws ("tests never use the network"). Any call that isn't mocked fails loudly
  and never reaches the network.
- Clearing `sessionStorage` and `localStorage` after each test.
- No `EventSource`. Chat tests mock `follow` from `web/src/api.ts`, so none is opened.

### Fixtures (`web/test/fixtures.ts`)
Small builders for `WorkEntry`, `WorkTodo`, `WorkProject`, `ProjectHub`, `WorkDraft`,
`UnlockResponse` and `JobCreated`. Each builder takes partial overrides and is typed against
`../../src/shared/api.ts`, so a type change there breaks the typecheck rather than silently
breaking the tests. Data is invented only: projects like "Northwind Labs" and "Garden shed",
people like Maya Ortiz and Priya Raman, and `example.com` addresses.

### Mocking
Each test file calls `vi.mock("../src/api.ts", async () => ({ ...actual, api, follow,
passkeys, passkeyUnlock }))`, where `actual` comes from `vi.importActual`.
- Everything else stays real: the error classes (`Locked`, `NotFound`, `NotSignedIn`,
  `Unreachable`, `PasskeyNeeded`, `Conflict`), `PRIORITIES` (which `Todos.tsx` imports from
  `api.ts`), `EXPLORE_STREAMS`, `FIX_CLAUDE_CODE`, `noteActivity` and the vault-selection
  functions.
- `api` is a nested object of `vi.fn()` stubs, covering only what each file needs: for example
  `api.unlock`, `api.send`, `api.job`, `api.conversation`, `api.refs`, and `api.work.hub`,
  `editEntry`, `entry`, `saveDraft`, `appendDraft`, `orderTodos`, `todos` and `patchTodo`.
- `api.refs` resolves to `{ topics: {}, entries: {} }` in every file that renders a `Chip`.
  `RefsProvider` calls it 60 ms after a chip mounts.

Claude, the server and the network are never involved.

### The tests

**1. Chat streaming and chips** (`chat.test.tsx`: `useChat` in `chat.ts`, and `Message.tsx`)
- A small harness component calls `useChat` and renders each item with `Message`, plus a send
  button. `api.send` resolves to a `JobCreated` with `engine.ok: true`. `follow` records the
  `{ event, end, lost }` handlers it's given.
- Sending "Coffee with Maya Ortiz" shows the user's bubble, then a reply with status "Queued…".
- Feeding the events below through the recorded handler, inside `act`, shows:
  - `text` events "Logged " and "it." → the reply reads "Logged it." (the text is appended).
  - a `tool` event for `search` → the line "Searching…" while the turn runs.
  - a matching `tool_result` with `ok: true` → "Searching ✓".
  - a `tool_result` for `create_entry` with `change: "created"` and an entry `ref` → a chip with
    the entry's title, rendered by `Chip`.
- A `tool_result` that comes before its `tool` line still marks that line ✓ once the line
  arrives (the `early` path in `apply`).
- Calling `end` finishes the turn: busy is false, and `onTurnDone` is called with the
  conversation id.
- A message sent while a turn is still going shows as a queued bubble. `api.send` isn't called
  again until `end`, and then it's called once with the queued text.
- A `result` event with `ok: false` and `error: "Something broke"` shows that error on the reply.
- A reply whose text has a `llacer:` link, `[Maya Ortiz](llacer:topic/maya-ortiz)`, renders a
  chip button labelled "Maya Ortiz". The slug has no `/`, because `parseLlacerLink` doesn't
  accept one. The harness wraps everything in `RefsProvider`, and clicking the chip calls
  `onOpen` with `{ kind: "topic", id: "maya-ortiz" }`.
- The tool list is `aria-label="What llacer did"`. Query it by that role and name.

**2. Unlock dialog** (`unlock.test.tsx`: `UnlockDialog` in `Dialogs.tsx`)
- `passkeyUnlock.state` rejects, so the dialog falls back to asking for the passphrase (the field
  labelled "Vault passphrase").
- Typing "correct horse" and clicking "Unlock" calls
  `api.unlock("correct horse", undefined, undefined)`, then `onUnlocked`.
- With the field empty, "Unlock" is disabled and nothing is called.
- `api.unlock` rejecting with `Error("Wrong passphrase.")` shows "Wrong passphrase.", keeps the
  dialog open and doesn't call `onUnlocked`.
- A response with `unlocked: ["home"]` and `still_locked: ["work"]` (vaults named "Home" and
  "Work") calls `onProgress`, not `onUnlocked`. The dialog then shows "✓ Home unlocked. Work uses
  a different passphrase…", the field "Passphrase for Work" and the button "Unlock Work".
  Submitting again calls `api.unlock(…, "work", true)` ("Remember" is ticked by default), and
  then `onUnlocked`.

**3. Work entry edit and append** (`entries.test.tsx`: `EntryCard` and `DraftCard` in
`Entries.tsx`)
- `EntryCard` in view mode shows the body as Markdown, and the project selector is read-only.
  This also guards the #23 behaviour.
- Clicking "Edit <title>" opens the editor: a textarea labelled "Text of <title>", holding the
  body. After typing, once the 900 ms autosave delay has passed (`useAutosave`, using fake timers
  or `waitFor`), it calls `api.work.editEntry(id, { body, expected_rev })`. `onChanged` gets the
  result, and the save badge reads "Saved …".
- "Done" saves anything still unsaved and closes the editor.
- `editEntry` rejecting with a real `Conflict` shows "This entry changed somewhere else." with
  "Load theirs" and "keep mine", and the badge reads "Changed elsewhere".
- `DraftCard` without `review`: clicking "Append to log" saves the draft first (`saveDraft`, only
  if something changed), then calls `api.work.appendDraft(id)`. `onAppended` gets the entry and
  `todos_created.length`.
- `appendDraft` rejecting shows the error, and "Append to log" works again.

**4. To-do ordering** (`todos.test.tsx`: `TodoItems` in `Todos.tsx`)
- Each to-do's grip is a button labelled `Move "<title>" (Alt ↑ / ↓)`. The keyboard handler is
  on the grip, and the drag handlers are on the row around it. The to-dos have no
  `review.going`, so no polling timer starts.
- Three to-dos A, B, C. Alt+ArrowDown on A's grip reorders the list on screen to B, A, C, and
  calls `api.work.orderTodos(["B","A","C"], false)`.
- Alt+ArrowUp on the first to-do, or Alt+ArrowDown on the last, does nothing and doesn't call
  the API.
- With `group` (two groups, `{A,B}` and `{C}`), moving B down past the group boundary does
  nothing. Moving A down saves only that group's order: `orderTodos(["B","A"], true)`.
- Dragging and dropping (`fireEvent.dragStart` on A, `dragOver`, then `drop` on C, with a stub
  `dataTransfer`) gives the order B, C, A.
- With `reorder={false}`, no grip button is rendered.
- `orderTodos` rejecting calls `onError` with its message.
- `sameDayAndPriority` and `PRIORITY_RANK`: a P0 to-do groups with every other P0 in its vault,
  whatever the date, and P0 ranks before P1, which ranks before none.

**5. Hub tabs** (`hub.test.tsx`: `Hub` in `work/Hub.tsx`)
- `api.work.hub` resolves to a hub with two pages ("Goals", "Risks") and 3 open to-dos. The tab
  list "Project sections" shows these tabs in this order: Overview, History, "To-dos 3", Goals,
  Risks.
- With no `tab`, Overview is `aria-selected="true"` and the weekly sparkline shows. With
  `tab="history"`, History is selected and the sparkline isn't shown.
- Clicking a tab calls `go` with `"overview"`, `"history"`, `"todos"` or `{ page: "goals" }`.
- `api.work.hub` rejecting shows its error message.
- The Overview tab fetches nothing beyond the hub, but its chips call `api.refs`, which is
  stubbed. Tests don't open History, To-dos or page tabs, because those fetch more (History, the
  entries; To-dos, `api.work.todos`). They only check that `go` gets the right value.

## Edge cases
- **TypeScript 7 typechecking the tests.** `web/tsconfig.json` has `types: ["vite/client",
  "node"]`. Tests import `describe`, `it`, `expect` and `vi` from `"vitest"` explicitly, so no
  global types are needed.
- **Vitest and Vite 8.** Pick a Vitest release whose peer range includes `vite@8.3.3`, so npm
  doesn't install a second Vite. Check `npm ls vite` shows one copy. If no release published at
  least two weeks ago supports Vite 8, stop and report back rather than pinning a newer one.
- **The root runner.** `node --test "test/**/*.test.ts"` globs from the repo root. `web/test/`
  is outside it, so Vitest files never run under Node's runner. The root `tsconfig.json`
  includes `test`, meaning root `test/` only, so it doesn't see `web/test/` either.
- **`test/speech.test.ts`.** It keeps importing `web/src/speech.ts` under Node's runner, and
  stays unchanged.
- **`npm run web:build`.** It runs `tsc -p .`, which now also typechecks `web/test`. That needs
  the devDependencies, which a build installs anyway (Vite is a devDependency). The bundle is
  unchanged, because nothing under `web/src` imports the tests.
- **The Dockerfile.** The `web` stage runs a full `npm ci` (devDependencies included), copies
  all of `web/` and runs `npm run build`. So the image build now also typechecks `web/test`, and
  the test packages are installed in that stage. That works, but it adds install time. The final
  image copies only `web/dist`, so its size doesn't change. Neither file needs editing, and a
  test type error now also fails `docker build`. That's intended.
- **Module state.** `chat.ts` keeps a module-level key counter. Tests assert on text and roles,
  never on keys.
- **Private-terms guard.** Test data must pass `npm run check:private`.

## Tests that prove it
- `npm --prefix web test` passes, with tests for each of the five flows above.
- `npm run check` passes from a clean checkout after `npm ci` and `npm run web:install`.
- Making one web test fail (for example, changing an expected label) makes `npm run check` exit
  non-zero. So does adding a type error to a web file. Check both by hand, then revert.
- `npm test` and `npm run typecheck` behave as before, `test/speech.test.ts` included.
- `npm run web:build` still works, and `web/dist` has the same files as before (no test code).
- `npm --prefix web ls vite` shows a single Vite.

## Risks
The overall risk is medium. No app code changes, but four new dev dependencies on very new majors
are what could go wrong.

- **Dependency weight and supply chain (medium).** Vitest, the two Testing Library packages and
  jsdom add many transitive packages to `web/`, though only as devDependencies. Mitigations: exact pins
  published at least two weeks earlier, and no jest-dom or user-event. The PR says why each one
  is needed.
- **Vitest/Vite 8/TS 7 compatibility (medium).** These are very new majors. Mitigation: the
  first plan step proves a trivial test runs before any real tests are written.
- **Brittle tests (low).** Tests that query by CSS class break when the styles change. Query by
  role, label and visible text instead.
- **jsdom gaps (low).** jsdom lacks drag events' `dataTransfer`, `scrollIntoView` and
  `EventSource`. These are stubbed or mocked as above.
