// What Claude is told for each kind of conversation, and which llacer tools each may use.
// The policy is enforced twice: by the /mcp endpoint (src/server/mcp-http.ts), which only
// registers the allowed tools, and by the engine (e.g. Claude Code's --allowedTools).
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ToolPolicy } from "../mcp/policy.ts";
import type { JobMode } from "../shared/api.ts";

const SKILLS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "skills");

/** A skill's instructions without its frontmatter. */
function skill(name: string): string {
  return readFileSync(path.join(SKILLS, name, "SKILL.md"), "utf8").replace(/^---[\s\S]*?\n---\n/, "").trim();
}

const READ_TOOLS = [
  "get_context", "read_entry", "list_entries", "timeline", "search", "find_by_source", "list_topics", "read_topic",
  "find_topic", "connections", "list_places", "resolve_place", "list_tags", "resolve_tags", "list_todos", "read_todo",
  "interview_agenda", "current_location", "request_unlock", "unlock_status", "lock",
];

/** Tools a journal job may not touch: bulk, destructive and research operations. */
const JOURNAL_DENIED = [
  "merge_topics", "delete_topic", "merge_tags", "reject_entry", "import_contacts", "migrate_contact_cards", "scan_local",
  "research_begin", "research_record", "research_checkpoint", "research_end", "research_seen", "research_status",
];

export function toolPolicy(mode: JobMode): ToolPolicy {
  if (mode === "ask") return { allow: READ_TOOLS };
  return { deny: JOURNAL_DENIED, alwaysPrivate: mode === "private" };
}

const HEADLESS = `You are llacer's assistant, running behind its local web UI (not a terminal).
- The user types in a chat box and reads your replies there, rendered as Markdown. Keep replies short and well structured.
- You only have llacer's MCP tools. You can't read files, browse or use other connectors (no Gmail or Calendar here).
- The conversation continues: when you need an answer or a confirmation, ask and stop; the user's reply arrives as the next message.
- Unlocking: your tools read the same vault as the UI, so when the user unlocks with the UI's Unlock button, private data shows up in your tools too. When a locked result says private data is hidden and it matters, ask the user to unlock (or call request_unlock, which opens a passphrase page on the PC), then try again.`;

const ASK = `## This conversation: questions about the user's life
Answer from the llacer vault, using the read-only tools. You can't change anything here; if the user wants to record or change something, tell them to use Journal.
Follow these instructions (the "tellme" skill). Where it routes to another skill, tell the user which mode to switch to instead.

${skill("tellme")}`;

const JOURNAL = `## This conversation: journaling
Follow these instructions (the "journal" skill). Show the draft and wait for "save" before calling create_entry.
If the entry should be private, don't save it here: tell the user to switch to Private, which keeps nothing on disk unencrypted.

${skill("journal")}`;

const PRIVATE = `## This conversation: a private journal entry
Everything saved here is private: always create_entry with private: true. Follow the "journal-private" skill, which uses the "journal" flow below.
Nothing of this conversation is written to disk except the encrypted entry, so don't repeat sensitive details in to-do titles.

${skill("journal-private")}

### The journal flow it refers to

${skill("journal")}`;

export function systemPrompt(mode: JobMode): string {
  return `${HEADLESS}\n\n${mode === "ask" ? ASK : mode === "journal" ? JOURNAL : PRIVATE}`;
}
