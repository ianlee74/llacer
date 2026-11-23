// What the web app is told about each tool call a conversation makes through /mcp: what was
// written (for the chat and voice mode's end-of-call summary) and when a result left private
// data out (so the chat can offer Unlock). Worked out here, from the tool results, so every
// engine gets the same events.
import type { LocalVault } from "../core/vault.ts";
import type { JobEvent, VaultRef } from "../shared/api.ts";

export type ToolOutcome = { ok: true; result: unknown } | { ok: false; error: string };

type Result = Extract<JobEvent, { t: "tool_result" }>;

/** The tool_result event for a finished call: the item it wrote, if it's a write. */
export function toolResultEvent(vault: LocalVault, tool: string, args: any, outcome: ToolOutcome, ms?: number): Result {
  const event: Result = { t: "tool_result", name: tool, ok: outcome.ok, ...(ms === undefined ? {} : { ms }) };
  if (!outcome.ok) return event;
  const r = (outcome.result ?? {}) as any;
  const entry = (id: string | undefined, extra: Partial<VaultRef> = {}): VaultRef | undefined => {
    if (!id) return undefined;
    const meta = vault.getEntry(id)?.meta;
    return { kind: "entry", id, title: extra.title ?? meta?.title, private: extra.private ?? meta?.private ?? undefined };
  };
  const topic = (slug: string | undefined, title?: string, type?: string): VaultRef | undefined => {
    if (!slug) return undefined;
    const meta = vault.getTopic(slug)?.meta;
    return { kind: "topic", id: slug, title: meta?.title ?? title, type: meta?.type ?? type };
  };
  const todo = (t: any, fallback: any = {}): VaultRef | undefined => {
    const id = t?.id ?? fallback.id;
    return id ? { kind: "todo", id, title: t?.title ?? fallback.title, type: t?.todo_type ?? fallback.todo_type } : undefined;
  };

  switch (tool) {
    case "create_entry":
      // While locked, a new private entry isn't readable: the title comes from the call.
      return { ...event, change: "created", ref: entry(r.id, { title: args.title, private: vault.getEntry(r.id) ? undefined : true }) };
    case "append_to_entry":
    case "edit_entry":
    case "update_entry_meta":
      return { ...event, change: "updated", ref: entry(args.id) };
    case "add_event":
      return { ...event, change: "updated", ref: entry(args.entry_id) };
    case "update_event":
      return { ...event, change: "updated", ref: entry(String(args.event_id ?? "").split("#")[0]) };
    case "upsert_topic":
    case "upsert_place":
      return { ...event, change: r.created ? "created" : "updated", ref: topic(r.slug ?? r.place?.slug ?? args.slug, args.title, args.type ?? (tool === "upsert_place" ? "places" : undefined)) };
    case "add_todo":
      return r.created === false ? event : { ...event, change: "created", ref: todo(r.todo, { id: r.id, ...args }) };
    case "write_project_page":
      return { ...event, change: args.page ? "updated" : "created", ref: topic(args.project) };
    case "update_todo":
      return { ...event, change: "updated", ref: todo(r.todo ?? r, args) };
    case "resolve_todo":
      return { ...event, change: "resolved", ref: todo(r.todo ?? r.resolved ?? r, args) };
    default:
      return event;
  }
}

const UNLOCK_TOOLS = new Set(["request_unlock", "unlock_status", "lock"]);

/**
 * Tools that read across entries and silently skip private ones while locked. What a private
 * entry is about can't be known without decrypting it, so these count as leaving private data
 * out whenever there are private entries (for a timeline, private entries in its range).
 */
const READS_ENTRIES = new Set(["search", "timeline", "read_topic", "connections", "find_by_source"]);

/**
 * Whether a result left private data out because the private tier is locked. Some results say
 * so: in their advice (which names request_unlock), with a `private_hidden` count, or with
 * `locked: true`; reading a private entry fails with "unlock first". Others can't tell (see
 * READS_ENTRIES).
 */
export async function hidesPrivate(vault: LocalVault, tool: string, args: any, outcome: ToolOutcome): Promise<boolean> {
  if (UNLOCK_TOOLS.has(tool) || vault.session.unlocked || !vault.config.recipient) return false;
  if (!outcome.ok) return /unlock/i.test(outcome.error);
  const text = JSON.stringify(outcome.result ?? null);
  if (/"private_(?:parts_)?hidden":\s*[1-9]|"locked":\s*true|request_unlock|"privateUnchecked":\s*true/.test(text)) return true;
  if (!READS_ENTRIES.has(tool)) return false;
  const range = tool === "timeline" ? [args?.from, args?.to] : [];
  return (await vault.listPrivateStubs(...range)).length > 0;
}
