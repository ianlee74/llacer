// llacer's MCP tools, registered on a fresh McpServer. Used by the stdio server (server.ts) for
// Claude Desktop and Claude Code, and by `brain serve`'s /mcp endpoint for the web UI's engines.
// A thin adapter over src/core.
import { FamilyGraph, genders } from "../core/family.ts";
import { existsSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { publicMeta, type Vault } from "../core/vault.ts";
import { Research, LOCAL_SOURCES } from "../core/research.ts";
import { PRIORITIES, TODO_SORTS, TODO_STATUSES, TODO_TYPES } from "../core/todos.ts";
import { interviewAgenda } from "../core/interview.ts";
import { UnlockPrompt } from "../core/unlock.ts";
import { currentLocation } from "../core/location.ts";
import { Geocoder } from "../core/geocode.ts";
import { localIso } from "../core/time.ts";
import { importContacts, migrateContactCards } from "../core/contacts-import.ts";
import { connections } from "../core/connections.ts";
import { PRECISIONS } from "../core/time.ts";
import { permits, type ToolPolicy } from "./policy.ts";

/**
 * What every MCP server on one vault shares: the vault itself (so unlock state, caches and the
 * index exist once), the research ledger, the unlock prompt and the geocoder cache.
 */
export class McpContext {
  readonly vault: Vault;
  readonly research: Research;
  readonly unlock: UnlockPrompt;
  readonly geocoder: Geocoder;
  private opened: boolean;

  /** `opened`: the caller already opened the vault; otherwise the first tool call opens it. */
  constructor(vault: Vault, opts: { opened?: boolean; unlock?: UnlockPrompt } = {}) {
    this.vault = vault;
    this.opened = !!opts.opened;
    this.research = new Research(vault);
    this.unlock = opts.unlock ?? new UnlockPrompt(vault);
    this.geocoder = new Geocoder(vault.root);
  }

  async ready(): Promise<Vault> {
    if (!this.opened) {
      await this.vault.open();
      this.opened = true;
    }
    await this.vault.refresh();
    return this.vault;
  }
}

function instructions(root: string): string {
  return `llacer is the user's second brain: a chronological markdown vault (Obsidian-compatible) at ${root}.
- Journal entries: one file per entry, dated by \`occurred\` (when it happened). Add to the text with append_to_entry; rewrite it with edit_entry only when the user asks for a change (the previous text is kept in history: entry_history). A work entry has one \`project\` (a projects topic).
- Projects: a projects topic can own ordered pages (Goals, a Mermaid diagram, a decision log…): list_project_pages / read_project_page / write_project_page. Templates (list_templates) give meeting notes and other repeated entries their shape.
- Dated facts mentioned inside an entry ("grandma died 2009-11-02") go in \`events\`, each with its own date/precision, so they land in the right place on the timeline. Resolve relative dates ("last week") against the entry's occurred date.
- People, places, projects, orgs, pets, hobbies, media, ideas are topic notes (slugs are unique). Link them via people/topics/[[wikilinks]].
- Places: a place topic is a physical location. Names like "home"/"mom's" are time-bound roles resolved at the entry's date (resolve_place / set_role).
- Tags are ad hoc and hierarchical (filtering by "work" includes "acme"). Unknown tags are auto-registered; heed near-duplicate warnings.
- Private data is age-encrypted: private entries, private parts of public entries (<private>…</private> in the text), and any topic's ID numbers and private notes (a contact's, or a place's, a project's…). Writing needs no unlock. Reads use the same tools as public data and include private data only while unlocked; locked results say when something is hidden. Unlocking takes request_unlock (the user types the passphrase on the PC, never in chat).
- Contacts: every person, organization and pet has one contact record (its topic), the starting point for everything about them: names, emails, phones, addresses, dates, organization, relations and public notes (the body). Only ID numbers and private notes are encrypted (upsert_topic \`private\`, which any topic can have, not just contacts). read_topic returns the whole record plus its timeline. Never put ID numbers or private-note content in public fields, entries or titles.
- Connections: topics carry \`relations\` [{kind, with}] (spouse, parent, member-of, works-at...). \`connections\` answers how people relate and when they were together; \`family\` names a person's relatives a few generations out.
- Never copy source files into the vault; link them in \`sources\`.
- To Do list (add_todo / list_todos / resolve_todo): questions llacer needs the user to answer, tasks for the user, and gaps in the journal story. When unsure during research, file a question linked to what it's about and keep going instead of waiting or guessing. interview_agenda gathers everything worth asking the user.
- Current local time: call get_context.`;
}

export interface McpServerOptions {
  /** Which tools exist on this server. Tools outside it aren't registered, so they can't be listed or called. */
  policy?: ToolPolicy;
  /** Share one context between servers on the same vault (the HTTP endpoint makes one server per request). */
  context?: McpContext;
  /**
   * How request_unlock asks for the passphrase. Default: the passphrase page on the PC. The web
   * app's conversations show their own unlock dialog instead.
   */
  unlock?: UnlockRequester;
  /** Told about every tool call once it has finished (the web app reports what tools did). */
  onResult?: (tool: string, args: any, outcome: { ok: true; result: unknown } | { ok: false; error: string }) => void;
}

/** Asks the user to unlock and waits briefly. UnlockPrompt is one. */
export interface UnlockRequester {
  request(): Promise<{ status: "unlocked" | "pending"; url?: string; private_entries?: number; advice?: string }>;
  readonly pending: boolean;
}

export function createMcpServer(vault: Vault, opts: McpServerOptions = {}): McpServer {
  const ctx = opts.context ?? new McpContext(vault);
  const policy = opts.policy ?? {};
  const { research, geocoder } = ctx;
  const unlock: UnlockRequester = opts.unlock ?? ctx.unlock;
  const todos = vault.todos;
  const ready = () => ctx.ready();

  const server = new McpServer({ name: "llacer", version: "0.1.0" }, { instructions: instructions(vault.root) });

  const json = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] });

  function tool<S extends z.ZodRawShape>(name: string, description: string, shape: S, handler: (args: z.infer<z.ZodObject<S>>) => Promise<unknown> | unknown) {
    if (!permits(policy, name)) return;
    server.registerTool(name, { description, inputSchema: shape } as any, (async (args: any) => {
      let result: unknown;
      try {
        result = await handler(args);
      } catch (err: any) {
        opts.onResult?.(name, args, { ok: false, error: err.message });
        return { isError: true, content: [{ type: "text" as const, text: `Error: ${err.message}` }] };
      }
      opts.onResult?.(name, args, { ok: true, result });
      return json(result);
    }) as any);
  }

  // --- Shared schemas -----------------------------------------------------------
  const precision = z.enum(PRECISIONS as [string, ...string[]]);
  const coords = z.object({ lat: z.number(), lon: z.number() });
  const placeRef = z.object({
    place: z.string().optional().describe("Place topic slug"),
    as: z.string().optional().describe('Role or name used, e.g. "home", "mom\'s". Resolved at the entry date when place is omitted.'),
    address: z.string().optional(),
    city: z.string().optional(),
    coords: coords.optional(),
    how: z.enum(["device", "stated", "default", "assumed", "photo"]).optional(),
  });
  const stop = placeRef.extend({
    from: z.string().optional().describe("HH:mm"),
    to: z.string().optional().describe("HH:mm"),
    arrived: z.string().optional().describe("HH:mm"),
    activity: z.string().optional(),
    estimated: z.boolean().optional(),
  });
  const event = z.object({
    date: z.string().describe("YYYY, YYYY-MM, YYYY-MM-DD or ISO timestamp — the date the fact happened, not the entry date"),
    precision: precision.optional(),
    date_range: z.tuple([z.string(), z.string()]).optional().describe("Uncertainty window, e.g. last week → [2026-09-24, 2026-09-30]"),
    estimated: z.boolean().optional(),
    time_of_day: z.string().optional(),
    kind: z.string().optional().describe("birth | death | marriage | move | incident | milestone | trip | purchase | diagnosis | ..."),
    people: z.array(z.string()).optional().describe("Person topic slugs"),
    place: z.string().optional().describe("Place topic slug"),
    summary: z.string(),
    source: z.object({ said_by: z.string().optional(), ref: z.string().optional() }).optional().describe("said_by: person slug when this is hearsay"),
    confidence: z.enum(["high", "medium", "low"]).optional(),
  });
  const source = z.object({ type: z.string().describe("file | email | calendar | drive | url | photo | git"), ref: z.string(), title: z.string().optional() });
  const relation = z.object({
    kind: z.string().describe("spouse | parent | child | sibling | friend | manager | member-of | works-at | pet-of | lives-at | ..."),
    with: z.string().describe("Slug of the other topic"),
    label: z.string().optional().describe("The source's wording, or for works-at the job title during that stint"),
    from: z.string().optional(), to: z.string().optional(),
  });
  const entryFields = {
    title: z.string(),
    body: z.string().optional().describe("Markdown in the user's voice. Use [[slug]] wikilinks for topics. Wrap parts to keep private in <private>…</private> (words in a sentence or whole paragraphs): they're encrypted, and the rest stays public."),
    occurred: z.string().optional().describe("When it happened (defaults to now). ISO timestamp or date."),
    occurred_precision: precision.optional(),
    end: z.string().optional(),
    type: z.string().optional().describe("event | meeting | 1:1 | standup | decision | milestone | reflection | idea | learning | health | fitness | travel | media | purchase | finance | hobby | pet | conversation"),
    project: z.string().optional().describe("Work entries: the project topic slug (type projects) it belongs to. One per entry; \"\" clears it."),
    tags: z.array(z.string()).optional().describe("Tag slugs or names; unknown tags are auto-created"),
    topics: z.array(z.string()).optional(),
    people: z.array(z.string()).optional(),
    written_at: placeRef.optional(),
    itinerary: z.array(stop).optional(),
    events: z.array(event).optional(),
    sources: z.array(source).optional(),
    importance: z.number().int().min(1).max(5).optional(),
    mood: z.number().int().min(1).max(5).optional(),
    energy: z.number().int().min(1).max(5).optional(),
    author: z.enum(["me", "agent"]).optional(),
    confidence: z.enum(["high", "medium", "low"]).optional(),
    review: z.enum(["pending", "approved"]).optional(),
    research_run: z.string().optional(),
    follow_ups: z.array(z.string()).optional().describe("Shortcut: each becomes a To Do task linked to this entry (see todos_created). Use add_todo for gaps, questions or due dates."),
  };

  // --- Context ------------------------------------------------------------------
  tool("get_context", "Current local time, vault status, lock state and research summary. Call first in a session.", {}, async () => {
    const v = await ready();
    return {
      now: localIso(),
      vault: v.root,
      private_tier: v.config.recipient ? (v.session.unlocked ? `unlocked (${v.session.remaining}s left)` : "locked") : "not set up",
      default_location_role: v.config.default_location_role,
      counts: { entries: v.allEntries(false).length, topics: v.allTopics().length, tags: Object.keys(v.tags.tags).length },
      pending_review: v.listEntries({ review: "pending", limit: 1000 }).length,
      todos: await todos.counts(),
      role_conflicts: v.roleConflicts(),
    };
  });

  // --- Journal --------------------------------------------------------------------
  tool("create_entry", "Create a journal entry. Put dated facts mentioned in the text into `events`; places visited into `itinerary`. `private: true` encrypts it (works while locked).", { ...entryFields, private: z.boolean().optional().describe("Encrypt: the user's own health or finances, or sensitive matters about others they chose to keep private") }, async ({ private: isPrivate, ...args }) => {
    const v = await ready();
    if (isPrivate) return v.createEntry(args as any, { private: true });
    return v.createEntry(args as any);
  });

  tool("read_entry", "Read one entry (private entries and private parts need unlock).", { id: z.string() }, async ({ id }) => {
    const v = await ready();
    const e = await v.loadEntry(id);
    const { body, hidden } = await v.revealBody(e);
    return {
      meta: publicMeta(e.meta), body, path: e.path, open_todos: await todos.about(id),
      ...(hidden ? { private_parts_hidden: hidden, advice: "Each <private id=\"…\"/> is a private part, hidden while locked (request_unlock to read it). Keep the placeholders as they are when you edit the text." } : {}),
    };
  });

  tool(
    "edit_entry",
    "Rewrite an entry's text (and/or title) when the user asks to change or correct it. The previous text is kept (entry_history), encrypted for a private entry. Prefer append_to_entry for new information.",
    { id: z.string(), body: z.string().optional().describe("The whole new Markdown text. Keep <private> parts and <private id=\"…\"/> placeholders as read_entry returned them unless asked to change them; wrap new private parts in <private>…</private>; unwrap one to make it public."), title: z.string().optional() },
    async ({ id, ...patch }) => (await ready()).editEntry(id, patch),
  );

  tool(
    "entry_history",
    "Earlier versions of an entry's text, newest first; with `file`, that version's text (private ones need unlock).",
    { id: z.string(), file: z.string().optional().describe("A version's file, from the list") },
    async ({ id, file }) => {
      const v = await ready();
      return file ? v.entryVersion(id, file) : { versions: await v.entryHistory(id) };
    },
  );

  tool("append_to_entry", "Append a timestamped addendum to an entry.", { id: z.string(), text: z.string() }, async ({ id, text }) => {
    const v = await ready();
    const e = await v.appendToEntry(id, text);
    return { id, path: e.path, topics: e.meta.topics };
  });

  tool(
    "update_entry_meta",
    "Change an entry's metadata (tags, review status, itinerary, events, people...). Does not change the body.",
    { id: z.string(), ...Object.fromEntries(Object.entries(entryFields).filter(([k]) => k !== "body").map(([k, s]) => [k, (s as any).optional()])), add_tags: z.array(z.string()).optional(), remove_tags: z.array(z.string()).optional() },
    async ({ id, ...patch }: any) => {
      const v = await ready();
      return v.updateEntryMeta(id, patch);
    },
  );

  tool("add_event", "Add a dated fact to an existing entry.", { entry_id: z.string(), event }, async ({ entry_id, event: ev }) => {
    const v = await ready();
    return v.addEvent(entry_id, ev as any);
  });

  tool("update_event", "Correct an event, addressed as <entry-id>#e1.", { event_id: z.string(), patch: event.partial() }, async ({ event_id, patch }) => {
    const v = await ready();
    return v.updateEvent(event_id, patch as any);
  });

  tool(
    "list_entries",
    "List entry metadata, newest first. Private entries are included while unlocked (locked: `private_hidden` counts them). Tag filters include descendant tags.",
    {
      from: z.string().optional(), to: z.string().optional(), tags: z.array(z.string()).optional(), topic: z.string().optional(),
      type: z.string().optional(), review: z.enum(["pending", "approved"]).optional(), author: z.enum(["me", "agent"]).optional(),
      research_run: z.string().optional(), limit: z.number().int().optional(), offset: z.number().int().optional(),
    },
    async (q) => {
      const v = await ready();
      const entries = v.listEntries(q).map((m) => ({ id: m.id, occurred: m.occurred, title: m.title, type: m.type, tags: m.tags, topics: m.topics, private: m.private, review: m.review, author: m.author, path: (m as any).path }));
      if (v.session.unlocked || !v.config.recipient) return { entries };
      const hidden = (await v.listPrivateStubs(q.from, q.to)).length;
      return hidden ? { entries, private_hidden: hidden, advice: "Unlock (request_unlock) to include private entries." } : { entries };
    },
  );

  tool(
    "timeline",
    "Chronological merge of entries AND events (facts dated inside entries), e.g. everything in June 2000 even if written in 2026. Filters by people, tags (hierarchical), kinds, place, city, state, country or radius. Returns up to `limit` items (default 200); page with `offset`/next_offset or narrow the dates.",
    {
      from: z.string().optional(), to: z.string().optional(), people: z.array(z.string()).optional(), tags: z.array(z.string()).optional(),
      kinds: z.array(z.string()).optional(), topic: z.string().optional(), place: z.string().optional(), city: z.string().optional(),
      state: z.string().optional(), country: z.string().optional(),
      near: z.object({ lat: z.number(), lon: z.number(), km: z.number() }).optional(),
      limit: z.number().int().max(1000).optional(), offset: z.number().int().optional(), order: z.enum(["asc", "desc"]).optional(),
    },
    async (q) => (await ready()).timelinePage(q),
  );

  tool("search", "Full-text search over entries and topics, including contact details. While unlocked, also private entries and topics' private notes and ID numbers (kind \"contact\", with the topic's slug).", { query: z.string(), from: z.string().optional(), to: z.string().optional(), kind: z.enum(["journal", "topic", "private", "contact"]).optional(), limit: z.number().int().optional() }, async ({ query, ...q }) => (await ready()).search(query, q));

  tool("find_by_source", "Find entries already linked to a source ref (dedupe before writing research entries).", { ref: z.string() }, async ({ ref }) => (await ready()).findBySource(ref));

  tool("reject_entry", "Move an entry to .brain/trash (recoverable), e.g. a rejected research draft. Optionally teach the research rules why.", { id: z.string(), reason: z.string().optional() }, async ({ id, reason }) => {
    const v = await ready();
    const e = v.getEntry(id);
    const moved = await v.trashEntry(id);
    if (reason && e) await research.addRejectionExample(`"${e.meta.title}" — ${reason}`);
    return { trashed: moved };
  });

  // --- Topics ---------------------------------------------------------------------
  tool(
    "list_topics",
    "List topic notes, optionally by type (people, places, projects, orgs, ideas, pets, hobbies, media) and/or tag: `tags` (or `tag`) keeps topics carrying any of them, descendants included (e.g. people tagged developers). Paged (default 200).",
    { type: z.string().optional(), tag: z.string().optional(), tags: z.array(z.string()).optional(), limit: z.number().int().optional(), offset: z.number().int().optional() },
    async ({ type, tag, tags, limit, offset }) => (await ready()).listTopics(type, limit, offset, [...(tags ?? []), ...(tag ? [tag] : [])]),
  );

  tool("read_topic", "The whole record for a topic: every field (for contacts: names, emails, phones, addresses, dates, relations...), its public notes (summary), derived facts (born/died... with conflicts), open to-dos and a chronological timeline of entries and events about it (latest 100 by default). For contacts, `private` holds ID numbers and private notes while unlocked; locked, it says whether there are any.", { slug: z.string(), timeline_limit: z.number().int().optional() }, async ({ slug, timeline_limit }) => ({ ...(await ready()).readTopic(slug, timeline_limit), open_todos: await todos.about(slug) }));

  tool("find_topic", "Fuzzy-find topics by name/alias/role before creating one (avoid duplicates). With at_date, also resolves time-bound roles.", { name: z.string(), type: z.string().optional(), at_date: z.string().optional() }, async ({ name, type, at_date }) => (await ready()).findTopic(name, type, at_date));

  tool(
    "upsert_topic",
    "Create or update a topic note. `summary` (the public notes) replaces the body, or appends with append_summary. `fields` holds type-specific data: contact records (people, orgs, pets) {relationship, met, birthday (YYYY-MM-DD or --MM-DD), gender (female|male; null clears), pronouns, name: {prefix, given, middle, family, suffix, phonetic_given, phonetic_family, file_as}, emails/phones/websites/handles/custom: [{value, label?}], addresses: [{label?, street, po_box?, extended?, city, region, postal, country}], dates: [{label, date}] (anniversary, death, graduation...; shown on the timeline), job_title, department, photo, starred, relations: [{kind: spouse|parent|child|sibling|relative|friend|ex-spouse|manager|member-of|works-at|pet-of (a pet's owner)|lives-at (a place, with from/to)|..., with: <slug>, label?, from?, to?}] (kind is what `with` is to this record: {kind: parent, with: x} means x is their parent)} (a list replaces the whole list, so to change one relation use add_relations / remove_relations instead; store each relation on one side only, the other side is derived). Employment: one works-at relation per stint, {kind: works-at, with: <org>, label: <title then>, from, to}; job_title is the current title only; pets also {species, breed, vet, trainer}; orgs also {role, start, end, company_type (public|private|nonprofit|government|subsidiary|...), ticker ('NASDAQ: MDB'), size (employees), industry, headquarters, founded, parent (org slug)}, with websites labeled 'website' and 'jobs'; any contact record may carry researched (YYYY-MM-DD, when the research-contact / research-company skill last looked it up); projects {status: idea|active|paused|done|dropped, start, end}; media {status, rating}. `private` (any topic type, encrypted): {notes: text to append, replace_notes (unlocked only), ids: [{kind: ssn|passport|license|ktn|..., value, issued?, expires?, note?}], remove_ids: [value]}; works while locked (queued until the next unlock).",
    {
      type: z.string(), slug: z.string().optional(), title: z.string(), summary: z.string().optional(), append_summary: z.boolean().optional(),
      aliases: z.array(z.string()).optional(), tags: z.array(z.string()).optional().describe("Tags to add (any topic type, people too)"),
      remove_tags: z.array(z.string()).optional().describe("Tags to take off"),
      fields: z.record(z.string(), z.any()).optional(),
      add_relations: z.array(relation).optional().describe("Relations to add without resending the list. One with the same kind, with, label and from as an existing relation updates it (e.g. to close a stint with `to`)."),
      remove_relations: z.array(relation.partial()).optional().describe("Relations to take off: each removes every relation matching all the keys it gives, e.g. {kind: member-of, with: developers}"),
      private: z.object({
        notes: z.string().optional(), replace_notes: z.string().optional(),
        ids: z.array(z.object({ kind: z.string(), value: z.string(), issued: z.string().optional(), expires: z.string().optional(), note: z.string().optional() })).optional(),
        remove_ids: z.array(z.string()).optional(),
      }).optional(),
    },
    async (args) => (await ready()).upsertTopic(args),
  );

  tool(
    "merge_topics",
    "Merge topic `from` into `into` when they are the same thing under different names (e.g. \"acme-corp\" and \"acme\", or a nickname topic for a person). `from`'s fields, notes and names (as aliases) fold into `into`; where both have a different value `into`'s is kept and reported in `conflicts`. Every entry (metadata and [[wikilinks]] in the body), topic relation, to-do and tag that pointed at `from` is re-pointed to `into`, their private notes and ID numbers are combined, and `from` moves to .brain/trash. While locked, private entries and private data are re-pointed at the next unlock. Run with dry_run first to see what would change.",
    { from: z.string().describe("Slug of the duplicate topic, removed after the merge"), into: z.string().describe("Slug of the topic to keep"), dry_run: z.boolean().optional() },
    async ({ from, into, dry_run }) => (await ready()).mergeTopics(from, into, { dry_run }),
  );

  tool(
    "retype_topic",
    "Change a topic's type in place, e.g. an orgs topic that is really a contact label for a kind of person, or a people record for something that isn't a person (a business, an alert sender, a fake identity). Keeps its slug, id, fields, relations, tags, notes and every reference to it; its private notes and ID numbers move with it. A gender is dropped unless the new type is people or pets. dry_run shows what would change.",
    { slug: z.string(), type: z.string().describe("The new type: people, places, projects, orgs, ideas, pets, hobbies, media, events…"), dry_run: z.boolean().optional() },
    async ({ slug, type, dry_run }) => (await ready()).retypeTopic(slug, type, { dry_run }),
  );

  tool(
    "delete_topic",
    "Delete a topic that should not exist (a mistake, or not worth tracking), moving it and any private sidecar to .brain/trash. If anything still refers to it, nothing is deleted and the references are returned: use merge_topics when it is another name for an existing topic, or pass force to delete it anyway (leaving those references pointing at nothing). dry_run lists the references.",
    { slug: z.string(), force: z.boolean().optional(), dry_run: z.boolean().optional() },
    async ({ slug, ...opts }) => (await ready()).deleteTopic(slug, opts),
  );

  // --- Places ----------------------------------------------------------------------
  tool("current_location", "Where the user is now: Windows Location only when they are at the PC (recent input); otherwise says to ask them (they are likely on their phone).", {}, async () => currentLocation(await ready()));

  tool("resolve_place", "Resolve place text at a date: time-bound roles (\"home\" in 2023 vs 2026), then names/aliases, then fuzzy candidates.", { text: z.string(), at_date: z.string().optional(), near: coords.optional() }, async ({ text, at_date, near }) => (await ready()).resolvePlace(text, at_date ?? localIso(), near));

  tool(
    "upsert_place",
    "Create/update a place topic (a physical location). Slug defaults to the address. Put time-bound names (home, mom's) in set_role, permanent ones in aliases.",
    {
      slug: z.string().optional(), title: z.string(), place_kind: z.string().optional(),
      address: z.object({ street: z.string().optional(), city: z.string().optional(), state: z.string().optional(), postal: z.string().optional(), country: z.string().optional() }).optional(),
      coords: coords.optional(), aliases: z.array(z.string()).optional(), people: z.array(z.string()).optional(),
      precision: z.enum(["coords", "address", "city", "region", "country"]).optional(), summary: z.string().optional(), tags: z.array(z.string()).optional(),
    },
    async (args) => (await ready()).upsertPlace(args as any),
  );

  tool(
    "set_role",
    "Give a topic a time-bound role, e.g. a move (\"home\" from 2024-01-01) or employer (\"work\"). Closes the previous holder the day before; reports entries that may need re-pointing. Never rewrites entries.",
    {
      slug: z.string(), name: z.string(), aliases: z.array(z.string()).optional(), from: z.string().optional(), to: z.string().optional(),
      from_precision: precision.optional(), to_precision: precision.optional(), multi: z.boolean().optional().describe("Allow overlap (e.g. second home)"),
    },
    async ({ slug, ...role }) => (await ready()).setRole(slug, role as any),
  );

  tool("list_places", "List place topics, filtered by city/state/country or radius. Paged (default 200).", { city: z.string().optional(), state: z.string().optional(), country: z.string().optional(), near: z.object({ lat: z.number(), lon: z.number(), km: z.number() }).optional(), limit: z.number().int().optional(), offset: z.number().int().optional() }, async (q) => (await ready()).listPlaces(q));

  tool("geocode_place", "Look up an address via OpenStreetMap (sends only the query text). Confirm with the user, then upsert_place.", { query: z.string(), limit: z.number().int().optional() }, async ({ query, limit }) => geocoder.search(query, limit));

  tool("reverse_geocode", "City-level (default) or street-level (zoom 18) name for coordinates via OpenStreetMap. Cached.", { lat: z.number(), lon: z.number(), zoom: z.number().int().optional() }, async ({ lat, lon, zoom }) => geocoder.reverse(lat, lon, zoom));

  // --- Tags ------------------------------------------------------------------------
  tool("list_tags", "The tag registry, as a tree (default) or flat map.", { tree: z.boolean().optional() }, async ({ tree }) => {
    const v = await ready();
    return tree === false ? v.tags.tags : v.tags.tree();
  });

  tool(
    "upsert_tag",
    "Create/update a tag: display name, parents (hierarchy), aliases, kind=event with start/end dates (trips), linked topic.",
    { slug: z.string(), name: z.string().optional(), parents: z.array(z.string()).optional(), aliases: z.array(z.string()).optional(), kind: z.enum(["category", "event"]).optional(), start: z.string().optional(), end: z.string().optional(), topic: z.string().optional() },
    async ({ slug, ...patch }) => (await ready()).upsertTag(slug, patch as any),
  );

  tool("resolve_tags", "Map names/aliases to tag slugs, show implied parent categories, event tags covering a date, and known tags mentioned in text.", { names: z.array(z.string()).optional(), occurred: z.string().optional(), text: z.string().optional() }, async ({ names, occurred, text }) => (await ready()).resolveTags(names ?? [], occurred, text));

  tool("tag_entries", "Bulk add/remove tags on entries (new tags auto-register).", { ids: z.array(z.string()), add: z.array(z.string()).optional(), remove: z.array(z.string()).optional() }, async ({ ids, add, remove }) => (await ready()).tagEntries(ids, add, remove));

  tool("merge_tags", "Merge tag `from` into `into`: rewrites entries; `from` becomes an alias. While locked, private entries are retagged at the next unlock.", { from: z.string(), into: z.string() }, async ({ from, into }) => (await ready()).mergeTags(from, into));

  // --- Private tier ------------------------------------------------------------------
  tool("request_unlock", "Ask the user to unlock and wait briefly: a passphrase page opens on the PC (127.0.0.1), or, in llacer's web app, its unlock dialog. The passphrase never goes through chat.", {}, async () => {
    const v = await ready();
    if (!existsSync(v.identityPath)) throw new Error("Private tier not set up. Run `brain init`.");
    const res = await unlock.request();
    return res.status === "unlocked"
      ? { ...res, ttl_seconds: v.session.remaining }
      : { advice: "Prompt is open on the PC. Ask the user to enter the passphrase there, then call unlock_status.", ...res };
  });

  tool("unlock_status", "Whether private data is readable, and seconds until auto-lock.", {}, async () => {
    const v = await ready();
    if (v.session.unlocked && v.allEntries(true).length === v.allEntries(false).length) await v.loadPrivate();
    return { unlocked: v.session.unlocked, seconds_left: v.session.remaining, prompt_open: unlock.pending };
  });

  tool("lock", "Lock private data now (drops decrypted data from memory).", {}, async () => {
    (await ready()).session.lock();
    return { unlocked: false };
  });

  // --- To Do ---------------------------------------------------------------------------
  const todoType = z.enum(TODO_TYPES);
  const todoFields = {
    title: z.string().describe("The question, task or gap, phrased so it makes sense on its own months later"),
    details: z.string().optional().describe("Markdown context: what is known, what is uncertain, what will change once answered"),
    due: z.string().optional().describe("Date or timestamp"),
    priority: z.union([z.enum([...PRIORITIES, "none"]), z.number().int().min(1).max(5)]).optional().describe("P1 (most urgent), P2, P3, or none (the default). The old 1–5 scale is accepted (4–5 → P1, 1–2 → P3)."),
    about_entries: z.array(z.string()).optional().describe("Entry ids this is about"),
    about_events: z.array(z.string()).optional().describe("Event ids, <entry-id>#e1"),
    about_topics: z.array(z.string()).optional().describe("Topic slugs"),
    gap_from: z.string().optional().describe("gap: start of the missing period"),
    gap_to: z.string().optional().describe("gap: end of the missing period"),
    options: z.array(z.string()).optional().describe("question: likely answers to choose from"),
    tags: z.array(z.string()).optional(),
    repeat: z.string().optional().describe("Recurring reminder, e.g. \"6 months\", \"1 year\", \"monthly\" (needs `due`). Resolving it opens the next one, due one interval later. Empty string stops repeating."),
  };

  tool(
    "add_todo",
    "Add a To Do item: `question` (llacer needs the user's answer; link what it's about so the answer can be applied later), `task` (something the user needs to do) or `gap` (a missing part of the journal story to fill in). An identical open item is returned instead of duplicated.",
    {
      todo_type: todoType, ...todoFields,
      author: z.enum(["me", "agent"]).optional().describe("me = the user asked for it; agent = llacer raised it"),
      origin: z.string().optional().describe("research | journal | manual | ..."),
      research_run: z.string().optional(),
    },
    async (args) => {
      await ready();
      return todos.add(args as any);
    },
  );

  tool(
    "list_todos",
    "List To Do items (open by default), due first, then priority, then oldest (`sort`: order = the user's own order, priority, due). `about` filters by entry id, event id or topic slug (a project's to-dos: about = its slug).",
    {
      status: z.enum([...TODO_STATUSES, "all"]).optional(), todo_type: todoType.optional(), about: z.string().optional(), sort: z.enum(TODO_SORTS).optional(),
      research_run: z.string().optional(), author: z.enum(["me", "agent"]).optional(), due_before: z.string().optional(),
      limit: z.number().int().optional(), offset: z.number().int().optional(),
    },
    async (q) => {
      await ready();
      return todos.list(q as any);
    },
  );

  tool("reorder_todos", "Set the user's own order: these items first, in this order (list_todos sort: order).", { ids: z.array(z.string()) }, async ({ ids }) => {
    await ready();
    return todos.reorder(ids);
  });

  tool("read_todo", "Read one To Do item with its context and resolution history.", { id: z.string() }, async ({ id }) => {
    await ready();
    const t = await todos.get(id);
    return { meta: t.meta, body: t.body, path: t.path };
  });

  tool(
    "update_todo",
    "Edit a To Do item: retitle, re-prioritize, snooze (due), relink, reopen (status: open), replace `details` or add to them with `append_details`.",
    { id: z.string(), todo_type: todoType.optional(), ...Object.fromEntries(Object.entries(todoFields).map(([k, s]) => [k, (s as any).optional()])), status: z.enum(TODO_STATUSES).optional(), append_details: z.string().optional() },
    async ({ id, ...patch }: any) => {
      await ready();
      return todos.update(id, patch);
    },
  );

  tool(
    "resolve_todo",
    "Close a To Do item. For a question, first apply the answer to the data it is about (update_entry_meta, update_event, append_to_entry, upsert_topic, set_role...), then record `answer`, a one-line `resolution` and the ids/slugs `changed`. A repeating item opens its next occurrence (returned as `next`) unless `stop_repeating`.",
    { id: z.string(), status: z.enum(["done", "dismissed"]).optional(), answer: z.string().optional(), resolution: z.string().optional(), changed: z.array(z.string()).optional(), stop_repeating: z.boolean().optional() },
    async ({ id, ...r }) => {
      await ready();
      return todos.resolve(id, r);
    },
  );

  tool(
    "interview_agenda",
    "Everything worth asking the user about, for an interview: due tasks, open questions, gaps and tasks from the To Do list, plus months with no journal entries, frequently mentioned people with no relationship, low-confidence entries, pending drafts and role conflicts. Each section is {items, total}.",
    { limit: z.number().int().optional().describe("Items per section (default 10)"), min_gap_months: z.number().int().optional().describe("Shortest run of empty months to report (default 2)") },
    async (opts) => interviewAgenda(await ready(), opts),
  );

  // --- Projects and templates -------------------------------------------------------------
  tool("list_project_pages", "A project's own pages (Goals, Diagram, Decision log…), in the user's order.", { project: z.string().describe("Project topic slug") }, async ({ project }) => {
    const v = await ready();
    return { project, pages: await v.pages.list(project) };
  });

  tool("read_project_page", "Read one project page (Markdown; ```mermaid blocks are diagrams).", { project: z.string(), page: z.string().describe("Page slug from list_project_pages") }, async ({ project, page }) => (await ready()).pages.get(project, page));

  tool(
    "write_project_page",
    "Create a project page (omit `page`) or change one: its title and/or whole Markdown text. The previous text is kept in history. Use ```mermaid blocks for diagrams.",
    { project: z.string(), page: z.string().optional().describe("Slug of an existing page; omit to create"), title: z.string().optional(), body: z.string().optional() },
    async ({ project, page, title, body }) => {
      const v = await ready();
      if (!page) {
        if (!title) throw new Error("A new page needs a title.");
        return v.pages.create(project, { title, body });
      }
      return v.pages.save(project, page, { title, body });
    },
  );

  tool("delete_project_page", "Move a project page to .brain/trash (recoverable).", { project: z.string(), page: z.string() }, async ({ project, page }) => (await ready()).pages.remove(project, page));

  tool("list_templates", "Entry templates (Meeting, 1:1, Standup, Decision record and the user's own): name, entry type, default project and Markdown body with {{date}}, {{time}}, {{project}}.", {}, async () => ({ templates: await (await ready()).templates.list() }));

  // --- Research -------------------------------------------------------------------------
  tool("research_begin", "Start a research run: takes the lock, returns per-source windows (forward: new since the last run; backfill: walks from the most recent to the oldest, with no lower limit), rules.md and source settings.", { mode: z.enum(["interactive", "unattended"]).optional(), force: z.boolean().optional() }, async (opts) => {
    await ready();
    return research.begin(opts);
  });

  tool("research_status", "Cursors, reviewed counts, recent runs, lock and pending-review count.", {}, async () => {
    await ready();
    return { ...(await research.status()), open_questions: (await todos.list({ todo_type: "question", author: "agent", limit: 1 })).total };
  });

  tool(
    "scan_local",
    "Scan a local source (git | photos | files | contacts) and return compact, not-yet-reviewed candidates plus the checkpoint to save after recording them. forward: new since the last run. backfill: every unreviewed item older than that, newest first, with no lower date limit; `done` is true when this batch is the last. contacts ignores direction: it rereads the vCard exports and offers new or changed contacts, most significant first.",
    { source: z.enum(LOCAL_SOURCES), direction: z.enum(["forward", "backfill"]).optional(), budget: z.number().int().optional() },
    async ({ source, ...opts }) => {
      await ready();
      return research.scan(source, opts);
    },
  );

  tool(
    "import_contacts",
    "Import vCard exports (contacts.paths in sources.yaml, or `paths`) into contact records: one record per person or organization with every field (names, emails, phones, addresses, dates, organization, labels, relationships). Merges field by field: values changed in the record since the last import (by hand or research) are kept, and real disagreements become To Do questions (`conflicts`). The address book's notes are appended to the encrypted private notes (queued while locked). Use dry_run first to check how contacts match existing records; pass `links` {contact_ref: slug | \"new\"} to fix matches. Not everything becomes a person or an org: a label for a kind of person (Developers) and an organization value that is a trade (Plumber) become tags on the contact, alert senders become orgs, nameless contacts are skipped, unclear labels become To Do questions (`labels.unclear`); `classify` records the answers (kept in .brain/research/contacts-map.yaml). What the user removed since the last import (relations, tags, deleted records and orgs) stays removed (`suppressed`). Also reports `reclassify` (records of the wrong type: retype_topic) and `orphaned_orgs` (import-made orgs nothing points at). Returns notes_with_dates (IDs masked) for dates written only in notes.",
    {
      paths: z.array(z.string()).optional(), links: z.record(z.string(), z.string()).optional(), run_id: z.string().optional(), dry_run: z.boolean().optional(),
      classify: z.object({
        labels: z.record(z.string(), z.string()).optional().describe("Google Contacts label → org | tag | tag:<slug> | ignore"),
        organizations: z.record(z.string(), z.string()).optional().describe("A contact's organization value → org | tag | tag:<slug> | ignore"),
        contacts: z.record(z.string(), z.string()).optional().describe("contact_ref or name → people | orgs | skip"),
      }).optional().describe("Answers about what labels, organization values and contacts are; saved before importing (a dry run only tries them)"),
    },
    async ({ paths, ...opts }) => {
      const v = await ready();
      return importContacts(v, research, { ...opts, paths: paths ?? (await research.sources()).contacts.paths ?? [] });
    },
  );

  tool(
    "migrate_contact_cards",
    "One-time move from the old encrypted contact cards (private/contacts) to contact records: merges each card's fields into its record, appends card notes to the private notes, and moves the cards and the old \"Dates from Google Contacts\" entries to .brain/trash. Needs unlock. Run with dry_run first.",
    { dry_run: z.boolean().optional() },
    async ({ dry_run }) => migrateContactCards(await ready(), research, { dry_run }),
  );

  tool(
    "connections",
    "How a person (or org) connects to others: stored relationships, shared groups/organizations, and who they appear with in entries (count, first, last). With `other`, how two topics connect: direct relations, shared connections, entries where both appear, and the shortest paths between them.",
    { slug: z.string(), other: z.string().optional(), limit: z.number().int().optional(), max_depth: z.number().int().optional() },
    async (q) => connections(await ready(), q),
  );

  tool(
    "genders",
    "Whether people are female or male. `set` records genders ([{slug, gender: female|male|null}], null clears); then lists the people records with none (paged, default 200) with clues: given name, name prefix (Mr/Mrs), relationship, and `guess` from family relations (\"Mother\", \"brother\"). Set a gender only when it's clear (a guess, a prefix, an unambiguous given name, or what the user said); leave unsure ones or ask the user. Gender names relatives (\"mother\", not \"parent\"). People records that don't look like people (a phone number, an alert sender) are left out of `missing` and listed in `not_people`, and non-person records that carry a gender in `misfiled`: never give those a gender; retype_topic them instead.",
    {
      set: z.array(z.object({ slug: z.string(), gender: z.enum(["female", "male"]).nullable() })).optional(),
      limit: z.number().int().optional(),
      offset: z.number().int().optional(),
    },
    async (args) => genders(await ready(), args),
  );

  tool(
    "family",
    "A person's relatives, every generation up and down (or only within `depth` generations): parents, grandparents, aunts and uncles, cousins, in-laws, step-family…, each named (\"grandmother\", \"first cousin once removed\", \"sister-in-law\") with the people the relation goes through. Worked out from family relations (parent, child, spouse, sibling…) on people records and their `relationship` to the vault owner; record a missing link with upsert_topic relations to fill the tree in.",
    { slug: z.string(), depth: z.number().int().min(1).optional() },
    async ({ slug, depth }) => {
      const v = await ready();
      const t = v.getTopic(slug);
      if (!t || t.meta.type !== "people") throw new Error(`"${slug}" isn't a person.`);
      return { person: { slug, title: t.meta.title }, relatives: new FamilyGraph(v.allTopics()).kin(slug, depth).map(({ steps, direct, ...k }) => ({ ...k, direct: direct || undefined })) };
    },
  );

  tool("research_seen", "Filter refs (e.g. gmail message ids, calendar event ids) to those not yet reviewed.", { source: z.string(), refs: z.array(z.string()) }, async ({ source, refs }) => research.seen(source, refs));

  tool(
    "research_record",
    "Record reviewed items in the ledger so they are never reviewed again.",
    { run_id: z.string(), source: z.string(), items: z.array(z.object({ ref: z.string(), outcome: z.enum(["recorded", "skipped", "deferred"]), entry_id: z.string().optional(), note: z.string().optional() })) },
    async ({ run_id, source, items }) => ({ recorded: await research.record(run_id, source, items) }),
  );

  tool("research_checkpoint", "Advance a source's cursor after its items are recorded (forward and/or backfill timestamps). For gmail/calendar, set backfill_done once a backfill query finds nothing older.", { source: z.string(), forward: z.string().optional(), backfill: z.string().optional(), backfill_done: z.boolean().optional() }, async ({ source, ...patch }) => research.checkpoint(source, patch));

  tool("research_end", "Finish a run: writes the run summary and releases the lock.", { run_id: z.string(), summary: z.record(z.string(), z.any()).optional() }, async ({ run_id, summary }) => research.end(run_id, summary ?? {}));


  return server;
}
