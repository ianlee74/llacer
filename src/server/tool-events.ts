// What the web app is told about each tool call a conversation makes through /mcp: what was
// written (for the chat and voice mode's end-of-call summary) and when a result left private
// data out (so the chat can offer Unlock). Worked out here, from the tool results, so every
// engine gets the same events.
import type { LocalVault } from "../core/vault.ts";
import type { VaultReader } from "../core/union.ts";
import { replaceParts } from "../shared/private-parts.ts";
import type { JobEvent, VaultRef } from "../shared/api.ts";
import { entryFacts, factsFromCall } from "./entry-facts.ts";

export type ToolOutcome = { ok: true; result: unknown } | { ok: false; error: string };

type Result = Extract<JobEvent, { t: "tool_result" }>;

/** How an addition starts, for its card (private parts left out, links by name). */
function opening(vault: Pick<VaultReader, "getTopic">, text: string, max = 140): string | undefined {
  const line = replaceParts(text, () => "").split("\n").map((l) => l.replace(/^[#>*\-\s]+|\[[ x]\]\s*/g, "").replace(/\[\[([^\]|]*)(?:\|([^\]]*))?\]\]/g, (_, slug, name) => name ?? vault.getTopic(slug)?.meta.title ?? slug).trim()).find(Boolean) ?? "";
  return line.length > max ? `${line.slice(0, max).replace(/\s+\S*$/, "")}…` : line || undefined;
}

/** The tool_result event for a finished call: the item it wrote, if it's a write. `vault`: the one the call was about. */
export function toolResultEvent(vault: Pick<VaultReader, "getEntry" | "getTopic">, tool: string, args: any, outcome: ToolOutcome, ms?: number): Result {
  const event: Result = { t: "tool_result", name: tool, ok: outcome.ok, ...(ms === undefined ? {} : { ms }) };
  if (!outcome.ok) return event;
  const r = (outcome.result ?? {}) as any;
  const entry = (id: string | undefined, extra: Partial<VaultRef> = {}): VaultRef | undefined => {
    if (!id) return undefined;
    const meta = vault.getEntry(id)?.meta;
    const card = extra.card ?? (meta ? entryFacts(vault, meta) : undefined);
    return { kind: "entry", id, title: extra.title ?? meta?.title, private: extra.private ?? meta?.private ?? undefined, ...(card ? { card } : {}) };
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
      // While locked, a new private entry isn't readable: its title and facts come from the call.
      return { ...event, change: "created", ref: entry(r.id, { title: args.title, private: args.private || undefined, card: vault.getEntry(r.id) ? undefined : factsFromCall(vault, args) }) };
    case "append_draft":
      return { ...event, change: "created", ref: entry(r.id) };
    case "append_to_entry": {
      const ref = entry(args.id);
      if (ref?.card && r.appended) ref.card = { ...ref.card, added: { at: String(r.appended), text: ref.private ? undefined : opening(vault, String(args.text ?? "")) } };
      return { ...event, change: "updated", ref };
    }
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
 * Reads that don't count as reading private data. prepare_entry runs on every journal turn and
 * lists the day's private entries only so Claude can spot a continuation; counting it would keep
 * almost every journal read-back on such a day from being read aloud.
 */
const NOT_PRIVATE_READS = new Set(["prepare_entry", ...UNLOCK_TOOLS]);

/** An in-place private part with its text (`<private id="…">`), not the locked placeholder (`<private id="…"/>`). */
const OPEN_PART = /<private(?:\s[^>]*)?(?<!\/)>/;

/**
 * Whether a finished call's result holds decrypted private data, so what Claude says after it
 * shouldn't be read aloud unless the user allowed it (the `private_read` event). Errs broad:
 * - an item marked `"private": true` (a private entry read or listed);
 * - an in-place private part with its text;
 * - a topic's `private` object (ID numbers, private notes) with something in it;
 * - a search hit of kind "private" or "contact" (private notes and ID numbers), or a journal hit
 *   on an entry with private parts (its snippet may come from one);
 * - any item whose `id` (or `entry_id`) is a private entry, flagged or not (connections).
 * Writes (a `change` in their tool_result) don't count: what they say back is what the user said.
 */
export function readsPrivate(vault: LocalVault, tool: string, args: any, outcome: ToolOutcome): boolean {
  if (!outcome.ok || NOT_PRIVATE_READS.has(tool) || !vault.session.unlocked) return false;
  if (toolResultEvent(vault, tool, args, outcome).change) return false;
  const hasContent = (v: unknown): boolean =>
    typeof v === "string" ? v.trim() !== "" : Array.isArray(v) ? v.some(hasContent) : v !== null && typeof v === "object" ? Object.values(v).some(hasContent) : typeof v === "number" || v === true;
  const meta = (id: unknown): any => (typeof id === "string" && id ? vault.getEntry(id)?.meta : undefined);
  const sealed = (id: unknown) => !!meta(id)?.private_parts;
  // Some results name a private entry without saying so (connections' "recent" entries).
  const privateEntry = (o: Record<string, unknown>) => meta(o.id)?.private === true || meta(o.entry_id)?.private === true;
  const walk = (v: unknown, depth: number): boolean => {
    if (depth > 12) return false;
    if (typeof v === "string") return OPEN_PART.test(v);
    if (Array.isArray(v)) return v.some((x) => walk(x, depth + 1));
    if (v === null || typeof v !== "object") return false;
    const o = v as Record<string, unknown>;
    if (o.private === true) return true;
    if (o.private && typeof o.private === "object" && !(o.private as any).locked && hasContent(o.private)) return true;
    if (o.kind === "private" || o.kind === "contact") return true;
    if (privateEntry(o)) return true;
    if (tool === "search" && o.kind === "journal" && sealed(o.id)) return true;
    return Object.entries(o).some(([k, x]) => k !== "private" && walk(x, depth + 1));
  };
  return walk(outcome.result, 0);
}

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
  // prepare_entry only looks for what an entry goes with: nothing the user asked to see is missing.
  if (tool === "prepare_entry" || UNLOCK_TOOLS.has(tool) || vault.session.unlocked || !vault.config.recipient) return false;
  if (!outcome.ok) return /unlock/i.test(outcome.error);
  const text = JSON.stringify(outcome.result ?? null);
  if (/"private_(?:parts_)?hidden":\s*[1-9]|"locked":\s*true|request_unlock|"privateUnchecked":\s*true/.test(text)) return true;
  if (!READS_ENTRIES.has(tool)) return false;
  const range = tool === "timeline" ? [args?.from, args?.to] : [];
  return (await vault.listPrivateStubs(...range)).length > 0;
}
