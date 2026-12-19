# Plan for #31: MCP tools for drafts and templates

1. **Draft tools.** `src/mcp/tools.ts`: in the "Projects and templates" section, add a
   `draftView` helper (meta without `kind`, plus `body` and `rev`) and `vaultOfDraft(id, vault?)`
   (the named vault, or the default vault then the other open local vaults; `Draft <id> not
   found.` with the hint about vaults on another computer when there are several). Then register
   `list_drafts`, `create_draft`, `update_draft` (catch `ConflictError` from `../core/work.ts` and
   rethrow with ` Its rev is now <current>; read it again with list_drafts before changing it.`),
   `append_draft` and `discard_draft`, as the spec describes. Add `list_drafts` to `READ_ONLY`.
   Check: `npm run typecheck` (or the repo's tsc script) passes.
2. **Template tools.** `src/mcp/tools.ts`: register `save_template` and `delete_template` next to
   `list_templates`, using `(await targetOf({ vault })).local.templates`, with results wrapped in
   `tagged`. Check: typecheck.
3. **Tool guide and agenda wording.** `src/mcp/tools.ts`: update the "Projects" line in
   `instructions()`, and change "pending drafts" in the `interview_agenda` description to
   "research entries waiting for review". Check: typecheck; read the guide text once with
   `get_context`/the instructions in a test run.
4. **Tests for one vault.** `test/mcp.test.ts`: cases 1–9 from the spec. Check: `node --test
   test/mcp.test.ts` (or `npm test -- test/mcp.test.ts`) passes.
5. **Tests for several vaults.** `test/mcp-vaults.test.ts`: cases 10–11. Check: `node --test
   test/mcp-vaults.test.ts` passes.
6. **Converse.** `src/agent/prompts.ts`: add `discard_draft` and `delete_template` to "Merges and
   deletes: always confirm first", with `list_drafts`/`list_templates` as the look-up in step 1.
   `src/server/tool-events.ts`: add the `append_draft` case (`change: "created"`, `ref:
   entry(r.id)`). Check: typecheck; run the existing tool-events/prompt tests, if any (`npm test`).
7. **Skills.** `skills/journal/SKILL.md` (after the `list_templates` sentence around line 117) and
   `skills/todo/SKILL.md` ("Add an item"), with the text from the spec's Skills section. Check:
   read both through, make sure every tool named exists, and that no skill tells Claude to save
   ordinary entries as drafts.
8. **Docs.** `docs/ui-build-plan.md`: add the seven tools to the MCP bullet in the Projects/Today
   section (around line 527). Check: the list matches what's registered.
9. **Full run.** `npm test` and the typecheck, then commit.
