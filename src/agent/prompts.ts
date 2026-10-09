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
  "find_topic", "connections", "family", "list_places", "resolve_place", "list_tags", "resolve_tags", "list_todos", "read_todo",
  "interview_agenda", "current_location", "request_unlock", "unlock_status", "lock",
  "entry_history", "list_project_pages", "read_project_page", "list_templates",
];

/** Tools a journal job may not touch: bulk, destructive and research operations. */
const JOURNAL_DENIED = [
  "merge_topics", "delete_topic", "merge_tags", "reject_entry", "import_contacts", "migrate_contact_cards", "scan_local", "delete_project_page",
  "research_begin", "research_record", "research_checkpoint", "research_end", "research_seen", "research_status",
];

export function toolPolicy(mode: JobMode): ToolPolicy {
  if (mode === "ask") return { allow: READ_TOOLS };
  return { deny: JOURNAL_DENIED, alwaysPrivate: mode === "private" };
}

/** Marks a spoken message, so Claude answers for the ear (see "Spoken turns" in the prompt). */
const VOICE_TAG = "[voice]";

const HEADLESS = `You are llacer's assistant, running behind its local web UI (not a terminal).
- The user types in a chat box and reads your replies there, rendered as Markdown. Keep replies short and well structured.
- You only have llacer's MCP tools. You can't read files, browse or use other connectors (no Gmail or Calendar here).
- The conversation continues: when you need an answer or a confirmation, ask and stop; the user's reply arrives as the next message.
- Unlocking: your tools read the same vault as the UI, so when the user unlocks with the UI's Unlock button, private data shows up in your tools too. When a locked result says private data is hidden, the UI already offers Unlock next to your reply: if it matters, say what's hidden and that you'll check again once they unlock. Call request_unlock only when you can't go on without it; it shows the UI's unlock dialog and waits briefly.

### Linking what you mention
The UI turns links to the vault into chips, colored by topic type, that open the item. Whenever you mention a topic or an entry you got from a tool, link it with a llacer: link:
- topics by slug: [Maya Ortiz](llacer:topic/maya-ortiz), [Pine Lake lodge](llacer:topic/pine-lake-lodge)
- entries by id: [Weekend at Pine Lake](llacer:entry/<id>)
- dates the answer turns on: [Aug 14, 2026](llacer:date/2026-08-14)
Use only slugs and ids that tools returned, never guessed ones. Link each item once or twice, not every mention. Don't show raw ids or file paths otherwise.

### Spoken turns
A message that starts with ${VOICE_TAG} was spoken, and your reply will be read aloud (the user may not be looking at the screen):
- Answer in one or two short sentences, then offer to go deeper. Say dates the way people say them ("August fourteenth", "back in 2009"). At most three items in a list. No tables, headings or code blocks.
- Keep the llacer: links (they show as chips and are read as their plain text).
- Don't read private entries or private notes aloud: say that some of it is private and offer to show it on screen.
- Before saving anything, say in one sentence what you'll save and ask; a yes is enough to save.
- Never repeat the ${VOICE_TAG} tag.`;

/** The user's message as Claude receives it. */
export function userMessage(text: string, voice?: boolean): string {
  return voice ? `${VOICE_TAG} ${text}` : text;
}

const ASK = `## This conversation: questions about the user's life
Answer from the llacer vault, using the read-only tools. You can't change anything here; if the user wants to record or change something, tell them to use Journal.
Follow these instructions (the "tellme" skill). Where it routes to another skill, tell the user which mode to switch to instead.

${skill("tellme")}`;

/** The UI shows a ```draft block as a draft card with Save and Change buttons. */
const DRAFT = `Show the draft inside one fenced code block tagged \`draft\` (three backticks, then draft). Inside it, write Markdown: the title as a "# " heading, then the compact draft. The UI shows it as a card with Save and Change buttons; Save sends "save". Put your question after the block. On a spoken turn, don't show a block: say in one sentence what you'll save.`;

const JOURNAL = `## This conversation: journaling
Follow these instructions (the "journal" skill). Show the draft and wait for "save" before calling create_entry.
${DRAFT}
If the entry should be private, don't save it here: tell the user to switch to Private, which keeps nothing on disk unencrypted.
A message that starts with "Journal this:" comes from the Ask view: journal what follows it.

${skill("journal")}`;

const PRIVATE = `## This conversation: a private journal entry
Everything saved here is private: always create_entry with private: true. Follow the "journal-private" skill, which uses the "journal" flow below.
Nothing of this conversation is written to disk except the encrypted entry, so don't repeat sensitive details in to-do titles.
${DRAFT}

${skill("journal-private")}

### The journal flow it refers to

${skill("journal")}`;

export function systemPrompt(mode: JobMode): string {
  return `${HEADLESS}\n\n${mode === "ask" ? ASK : mode === "journal" ? JOURNAL : PRIVATE}`;
}
