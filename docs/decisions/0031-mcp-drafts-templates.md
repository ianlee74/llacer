# 0031: MCP tools for drafts and templates (#31)

**Built.** Seven MCP tools in `src/mcp/tools.ts`, wrapping the existing `Drafts` and `Templates` storage (`src/core/work.ts`) the way `/api/work/drafts` and `/api/work/templates` do:
- **Drafts:** `list_drafts` (read-only), `create_draft` (blank or from a template), `update_draft` (title, type, project, view, body; optional `expected_rev`), `append_draft` (makes the journal entry; open `- [ ]` items become to-dos), `discard_draft`.
- **Templates:** `save_template` (saving with a built-in's slug makes the user's own copy) and `delete_template` (to `.llacer/trash`; deleting a copy of a built-in restores it).
- All take `vault` and are tagged with it when there are several vaults. A stale `expected_rev` writes nothing and the error gives the current rev. New `McpContext.vaultOfDraft` finds a draft without `vault` in the vaults on this computer, else falls back to the default vault.
- Converse must get a yes before `discard_draft` / `delete_template`; `tool-events.ts` reports the entry `append_draft` creates. Journal and todo skills, the tool guide and `docs/ui-build-plan.md` are updated. Tests: `test/mcp.test.ts` (spec cases 1–10), `test/mcp-vaults.test.ts` (11–12).

**Decisions and why.**
- `append_draft` is its own tool, matching the issue and the web API's separate append route.
- `update_draft` doesn't take `conversation`: only the web app sets it, and it opens and archives the review conversation to match; Claude setting it could point at a conversation that doesn't exist. `list_drafts` still shows it so Claude can tell a draft is under review.
- `interview_agenda` doesn't list work drafts; its "pending drafts" meant research entries awaiting review, so the wording was changed instead.
- The journal skill keeps writing entries directly and uses drafts only when asked or for something still going on (a meeting in progress); it removes empty `- [ ]` lines before appending.
- Drafts are plain text, so the tool guide, tool descriptions and journal skill say never to put private material in one; it goes through `create_entry`. No text scanning, as in the web editor.
- `vaultOfDraft` searches only local vaults because a remote vault's catalogue holds no drafts; name `vault` for those.
- Converse's deny-list already lets the new tools through, so only the confirm-first rule and its comment changed.

**Turned down.**
- Accepting all of `DraftPatch` in `update_draft` (the assessment's default): see `conversation` above.
- `read_draft` / `read_template`: the list tools return whole texts, and there are few.
- Sending discarded drafts to the trash: a core behaviour change, left for a separate issue.
- Changes to `src/core/work.ts`, the web API, or other skills: out of scope.
