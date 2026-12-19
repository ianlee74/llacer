# Plan for #32

1. **Add the test runner.** Add `vitest`, `@testing-library/react`, `@testing-library/dom`
   (the peer dependency Testing Library 16 needs) and `jsdom` to `web/package.json`
   devDependencies.
   - Pin exact versions, each published at least two weeks ago.
   - Vitest's peer range must include `vite@8.3.3`, and Testing Library's must include
     React 19.3.
   - Add `"test": "vitest run"`. Update `web/package-lock.json` with `npm --prefix web install`.
   - Files: `web/package.json`, `web/package-lock.json`.
   - Check: `npm --prefix web ls vite` shows one Vite and no peer-dependency warnings.

2. **Configure Vitest.** Create `web/vitest.config.ts` (React plugin, jsdom, include
   `test/**/*.test.{ts,tsx}`, setup file, `restoreMocks`). Create `web/test/setup.ts` with the
   `cleanup()` afterEach, the stubs for `scrollIntoView` and `matchMedia`, the `fetch` that
   throws, and the storage clearing. Use `clearMocks: true`, not `restoreMocks`. Add `"test"` and `"vitest.config.ts"` to `include` in
   `web/tsconfig.json`. Add a throwaway `web/test/smoke.test.tsx` that renders `<p>hi</p>`.
   - Files: `web/vitest.config.ts`, `web/test/setup.ts`, `web/tsconfig.json`.
   - Check: `npm --prefix web test` passes, and `npm --prefix web run typecheck` passes. If either
     fails because of a version mismatch, fix it here before going on.
   - Delete the smoke test at the end of step 8.

3. **Fixtures.** Create `web/test/fixtures.ts`: typed builders for `WorkEntry`, `WorkTodo`,
   `WorkProject`, `ProjectHub`, `WorkDraft`, `UnlockResponse` and `JobCreated`, with invented
   data only.
   - Check: the web typecheck passes.

4. **To-do ordering tests.** Create `web/test/todos.test.tsx` (spec section 4). This is the
   simplest component, so it also settles the `vi.mock("../src/api.ts")` pattern the other
   files copy.
   - Check: `npm --prefix web test -- todos` passes.

5. **Hub tab tests.** Create `web/test/hub.test.tsx` (spec section 5).
   - Check: `npm --prefix web test -- hub` passes.

6. **Unlock dialog tests.** Create `web/test/unlock.test.tsx` (spec section 2).
   - Check: `npm --prefix web test -- unlock` passes.

7. **Work entry edit and append tests.** Create `web/test/entries.test.tsx` (spec section 3).
   Use fake timers or `waitFor` for the autosave delay in `useAutosave` (`Editor.tsx`).
   - Check: `npm --prefix web test -- entries` passes.

8. **Chat streaming and chip tests.** Create `web/test/chat.test.tsx` (spec section 1). The
   harness renders `Message` for each item and holds on to the handlers that `follow` was given.
   Delete `web/test/smoke.test.tsx`.
   - Check: `npm --prefix web test` passes with every file. Run it three times to show the
     results are stable.

9. **Root scripts.** In the root `package.json` scripts, add:
   - `"web:typecheck": "npm --prefix web run typecheck"`
   - `"web:test": "npm --prefix web test"`
   - `"check": "npm test && npm run typecheck && npm run web:typecheck && npm run web:test"`

   Leave `test` and `typecheck` as they are.
   - Files: `package.json`.
   - Check: `npm run check` passes. Break one web test on purpose, and separately add a type
     error in a web file. `npm run check` must exit non-zero each time. Revert both.
     `npm test` still passes, `test/speech.test.ts` included.

10. **Docs.** In the "Tests and types" bullet of `CONTRIBUTING.md`:
    - Name `npm run check` as the one command to run before a pull request: server tests, root
      typecheck, web typecheck and web tests.
    - Say to run `npm run web:install` once first.
    - Keep `npm run web:build` for web changes.
    - Say that web tests mock `web/src/api.ts`, use invented data, and never touch the network.

    - Files: `CONTRIBUTING.md`.
    - Check: read it through.

11. **Final checks.**
    - `npm run check`, `npm run web:build` and `npm run check:private` all pass.
    - `git status` shows only the files listed in the spec.
    - The PR description says why each new dependency is needed.
