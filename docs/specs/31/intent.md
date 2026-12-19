# Intent for #31: MCP tools for drafts and templates

Agreed from the intent comment on the issue. Nobody answered its open questions. Answers 1–3
below adopt the assessment's suggested defaults. Answer 4 departs from its default, for the reason
given there. The owner can override any of them in review.

## Summary
Add MCP tools so Claude can work with drafts and templates the way it already works with entries
and project pages:
- Drafts: `list_drafts`, `create_draft`, `update_draft`, `append_draft`, `discard_draft`.
- Templates: `save_template` and `delete_template`. `list_templates` already exists.

Then update the journal and todo skills to say when to use them, and add tests.

## Type and rationale
Feature. The storage already exists (`Drafts` and `Templates` in `src/core/work.ts`), and the web
app reaches it through `/api/work/drafts` and `/api/work/templates` (`src/server/work.ts`). What's
missing is a way for Claude to reach the same things over MCP. Nothing is broken.

## Goal
The web app's Today and Projects views keep drafts. They save as you type and become journal
entries on Append, and a draft's open `- [ ]` items become To Do tasks. Claude can't see or change
these drafts, and can only read templates. The new MCP tools should do what the web API does:
- Drafts: list them; create one, blank or from a template; update its title, type, project, view or
  body, with an optional `expected_rev` that refuses the change if someone else changed the draft;
  append it, with an optional `end` time; discard it.
- Templates: save one (create it, change it, or save your own copy of a built-in); delete one (it
  goes to the trash, and deleting your copy of a built-in brings back the original).

The new tools follow the existing patterns: the `writeVault` option, `targetOf`, and the server's
`READ_ONLY` list.

## Answers to the open questions
1. **Should `interview_agenda` list work drafts?** No. The "pending drafts" it mentions are
   research entries waiting for review (`review: "pending"`, `src/core/interview.ts:91`), not work
   drafts. The agenda stays as it is. Its description is reworded so it no longer reads as if it
   meant work drafts.
2. **Should `append_draft` be its own tool?** Yes. The issue lists it, and the web API has its own
   route for it (`POST /drafts/<id>/append`).
3. **Should the journal skill save to drafts?** Only in some cases. The journal skill keeps creating
   entries directly. It uses a draft only when the user asks for one ("start a draft", "keep notes
   on this meeting") or for something still going on that will be added to over time, such as a
   meeting in progress.
4. **Should `update_draft` set `conversation`?** No. This departs from the assessment's default,
   which was to accept everything `DraftPatch` allows, `conversation` included. `conversation` ties
   a Today draft to its review conversation in the web app. Only the web app sets it, when a review
   starts or is abandoned (`web/src/work/Entries.tsx:283`, `:297`), and it opens and archives that
   conversation to match. If Claude set it, a draft could point at a conversation that doesn't
   exist, and nothing would archive it. So `update_draft` takes the rest of `DraftPatch`: `title`,
   `type`, `project`, `view`, `body` and `expected_rev`. `list_drafts` still shows `conversation`,
   so Claude can tell a draft that's being reviewed.
5. **Privacy (not asked, settled here).** Drafts are plain text ("Public entries only" in
   `src/core/work.ts`), so private material never goes into a draft. It goes through
   `create_entry`.

## Affected areas
- `src/mcp/tools.ts`: the new tools, `READ_ONLY`, the tool guide text, and the
  `interview_agenda` description.
- `src/core/work.ts`: `Drafts` and `Templates`, used as they are.
- `src/server/work.ts`: the web API the tools match. It doesn't change.
- `src/agent/prompts.ts`: confirm first before `discard_draft` and `delete_template`.
- `src/server/tool-events.ts`: `append_draft` reports the entry it made.
- `skills/journal/SKILL.md`, `skills/todo/SKILL.md`.
- `docs/ui-build-plan.md`: its MCP tool list.
- `test/mcp.test.ts`, `test/mcp-vaults.test.ts`.

## Acceptance hints
- All seven tools are registered, and `list_drafts` is marked read-only.
- Appending a draft makes an entry and turns its `- [ ]` items into to-dos. A stale `expected_rev`
  gives a conflict error.
- Saving a template with a built-in's slug makes your own copy. Deleting that copy brings back the
  built-in. Deleting an unchanged built-in is an error.
- The tools work with the `vault` option when there is more than one vault.
- The skills say when to use drafts and templates.
- Tests in `test/mcp.test.ts` cover each tool.
