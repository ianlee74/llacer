# Plan for #31: MCP tools for drafts and templates

1. **Draft tools.** `src/mcp/tools.ts`:
   - In the "Projects and templates" section, add a `draftView` helper: the meta without `kind`,
     plus `body` and `rev`.
   - Add `McpContext.vaultOfDraft(id)`, modelled on `vaultOfTodo`. It checks `local.drafts.get` in
     the vaults on this computer and falls back to the default vault. With `vault`, the tools use
     `targetOf({ vault })` instead.
   - Register `list_drafts`, `create_draft`, `update_draft`, `append_draft` and `discard_draft`
     as the spec describes. `update_draft` catches `ConflictError` from `../core/work.ts` and
     rethrows it with ` Its rev is now <current>; read it again with list_drafts before changing
     it.`.
   - The descriptions say what the spec gives for each tool, including the note that drafts are
     public.
   - Add `list_drafts` to `READ_ONLY`.

   Check: `npm run typecheck` passes.
2. **Template tools.** `src/mcp/tools.ts`: register `save_template` and `delete_template` next to
   `list_templates`, using `(await targetOf({ vault })).local.templates`, and wrap the results in
   `tagged`. Check: `npm run typecheck`.
3. **Tool guide and agenda wording.** `src/mcp/tools.ts`: update the "Projects" line in
   `instructions()`, and change "pending drafts" in the `interview_agenda` description to
   "research entries waiting for review". Check: `npm run typecheck`, and test 10 in step 4.
4. **Tests for one vault.** `test/mcp.test.ts`: cases 1–10 from the spec. Check: `node --test
   test/mcp.test.ts` passes.
5. **Tests for several vaults.** `test/mcp-vaults.test.ts`: cases 11–12. Check: `node --test
   test/mcp-vaults.test.ts` passes.
6. **Converse.**
   - `src/agent/prompts.ts`: add `discard_draft` and `delete_template` to "Merges and deletes:
     always confirm first", with `list_drafts` and `list_templates` as the look-up in step 1.
   - `src/server/tool-events.ts`: add the `append_draft` case (`change: "created"`, `ref:
     entry(r.id)`).

   Check: `npm run typecheck`, then `npm test`.
7. **Skills.** Add the text from the spec's Skills section to `skills/journal/SKILL.md` (after the
   `list_templates` sentence, around line 117) and to `skills/todo/SKILL.md` ("Add an item").
   Check: read both through and make sure that:
   - every tool they name exists;
   - no skill tells Claude to save ordinary entries or private material as drafts;
   - the journal skill says to remove empty `- [ ]` lines before appending.
8. **Docs.** `docs/ui-build-plan.md`: add the seven tools to the MCP bullet in the Projects/Today
   section (around line 527). Check: the list matches the tools that are registered.
9. **Full run.** `npm run typecheck` and `npm test`, then commit.
