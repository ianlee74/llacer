// llacer's MCP tools, registered on a fresh McpServer. Used by the stdio server (server.ts) for
// Claude Desktop and Claude Code, and by `llacer serve`'s /mcp endpoint for the web UI's engines.
// A thin adapter over src/core.
import { FamilyGraph, genders } from "../core/family.ts";
import { existsSync } from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { publicMeta, LocalVault } from "../core/vault.ts";
import { VaultSet, RemoteCall, type Vault } from "../core/vaults.ts";
import { cacheDir } from "../core/app-config.ts";
import type { VaultReader } from "../core/union.ts";
import { Research, LOCAL_SOURCES } from "../core/research.ts";
import { PRIORITIES, TODO_SORTS, TODO_STATUSES, TODO_TYPES, aboutTodos, countTodos, listTodos, type Todo } from "../core/todos.ts";
import { interviewAgenda } from "../core/interview.ts";
import { UnlockPrompt } from "../core/unlock.ts";
import { currentLocation } from "../core/location.ts";
import { Geocoder } from "../core/geocode.ts";
import { localIso, normalizeDate, today } from "../core/time.ts";
import { importContacts, migrateContactCards } from "../core/contacts-import.ts";
import { connections } from "../core/connections.ts";
import { PRECISIONS } from "../core/time.ts";
import { permits, type ToolPolicy } from "./policy.ts";
import { FoodLookup } from "../core/food-lookup.ts";
import { FOOD_KINDS, SOURCE_TYPES } from "../core/foods.ts";
import { daySoFar, healthBackfill, healthSummary, healthUnits } from "../core/health.ts";
import { EXERCISE_METRICS, GOAL_KINDS, GOAL_STATUSES, fileProposal, goalProgress, settleReached } from "../core/goals.ts";
import { PLAN_KINDS, PLAN_STATUSES } from "../core/plans.ts";
import { MEALS } from "../core/types.ts";
import { NUTRIENT_IDS } from "../shared/nutrients.ts";
import { PHOTO_ID } from "../core/photos.ts";
import { importWorkouts, workoutFiles } from "../core/workouts.ts";
import { captureEntry, ConflictError, type Draft } from "../core/work.ts";

/** A tool result that isn't JSON: an image (photo_view) with a line of text. */
class ToolContent {
  readonly content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[];
  constructor(content: ToolContent["content"]) {
    this.content = content;
  }
}

/**
 * What every MCP server on the same vaults shares: the vaults themselves (so unlock state, caches
 * and indexes exist once), each vault's research ledger and geocoder cache, and the unlock prompt.
 */
export class McpContext {
  readonly vaults: VaultSet;
  readonly unlock: UnlockPrompt;
  private researchers = new Map<string, Research>();
  private geocoders = new Map<string, Geocoder>();

  /** `target`: the vaults, or one LocalVault (`opened`: the caller already opened it; otherwise the first tool call does). */
  constructor(target: LocalVault | VaultSet, opts: { opened?: boolean; unlock?: UnlockPrompt } = {}) {
    this.vaults = target instanceof VaultSet ? target : VaultSet.fromVault(target, {}, { opened: !!opts.opened });
    this.unlock = opts.unlock ?? new UnlockPrompt(() => this.vaults.unlockTargets(), { defaultId: () => this.vaults.defaultId });
  }

  /** The default vault's LocalVault: where writes go unless they name another vault. */
  get vault(): LocalVault {
    return this.vaults.default().local;
  }

  get research(): Research {
    return this.researchFor(this.vaults.defaultId);
  }

  get geocoder(): Geocoder {
    return this.geocoderFor(this.vaults.defaultId);
  }

  researchFor(id: string): Research {
    let r = this.researchers.get(id);
    if (!r) this.researchers.set(id, (r = new Research(this.vaults.vault(id)))); // RemoteCall for a vault on another computer: research runs there
    return r;
  }

  geocoderFor(id: string): Geocoder {
    let g = this.geocoders.get(id);
    // A vault on another computer has no folder here: its lookups are cached in the cache folder instead.
    const root = this.vaults.isRemote(id) ? path.join(cacheDir(), "geocode", id) : this.vaults.vault(id).root;
    if (!g) this.geocoders.set(id, (g = new Geocoder(root)));
    return g;
  }

  /** The enabled vaults and the default one, open and current; returns the default vault's LocalVault. */
  async ready(): Promise<LocalVault> {
    await this.vaults.open();
    await this.vault.refresh();
    return this.vault;
  }

  /** The selected vaults (default: the enabled ones) to read: one vault's LocalVault, or several read as one. */
  async view(selection?: string[]): Promise<VaultReader> {
    const picked = this.vaults.select(selection);
    await this.vaults.open(picked);
    if (picked.length === 1) {
      await picked[0].local.refresh();
      return picked[0].local;
    }
    const u = this.vaults.view(selection);
    await u.refresh();
    return u;
  }

  /**
   * The vault a write goes to (VaultSet.writeTarget), open and current. `runId`: a research run's
   * entries go to the vault the run was started in. An entry id unknown to the open vaults opens
   * the rest to look.
   */
  async target(o: { vault?: string; entryId?: string; slug?: string; runId?: string; selection?: string[] } = {}): Promise<Vault> {
    const b = await this.owner(o);
    if (this.vaults.isRemote(b.def.id)) throw new RemoteCall(b.def.id);
    await b.local.refresh();
    return b;
  }

  /** Like target, but a vault on another computer is returned (to read, through its catalogue and link) rather than forwarded. */
  async owner(o: { vault?: string; entryId?: string; slug?: string; runId?: string; selection?: string[] } = {}): Promise<Vault> {
    await this.vaults.open([...this.vaults.select(o.selection), this.vaults.default()]);
    let vault = o.vault;
    if (!vault && o.runId) vault = this.vaults.defs.find((d) => !d.url && this.researchFor(d.id).hasRun(o.runId!))?.id;
    if (!vault && o.entryId && !this.vaults.openVaults().some((b) => b.reader.getEntry(o.entryId!.split("#")[0]))) {
      await this.vaults.open(this.vaults.defs.map((d) => this.vaults.get(d.id)));
    }
    const b = this.vaults.writeTarget({ ...o, vault });
    await this.vaults.open([b]);
    return b;
  }

  /** The vault a to-do is in (the open vaults are searched; then the rest). One on another computer is forwarded (RemoteCall). */
  async vaultOfTodo(id: string): Promise<Vault> {
    await this.vaults.open();
    for (const pass of [this.vaults.openVaults(), this.vaults.defs.map((d) => this.vaults.get(d.id))]) {
      for (const b of pass) {
        await this.vaults.open([b]);
        if (!this.vaults.isOpen(b.def.id)) continue;
        if ((await b.reader.todos.all()).some((t) => t.meta.id === id)) {
          if (this.vaults.isRemote(b.def.id)) throw new RemoteCall(b.def.id);
          return b;
        }
      }
    }
    const d = this.vaults.default();
    if (this.vaults.isRemote(d.def.id)) throw new RemoteCall(d.def.id);
    return d; // its own "not found" error says the rest
  }

  /**
   * The vault a draft is in (the open vaults are searched; then the rest). Only vaults on this
   * computer are searched: a remote vault's catalogue holds no drafts (name `vault` for those).
   * Falls back to the default vault, forwarded if it's remote, whose own "not found" says the rest.
   */
  async vaultOfDraft(id: string): Promise<Vault> {
    await this.vaults.open();
    for (const pass of [this.vaults.openVaults(), this.vaults.defs.map((d) => this.vaults.get(d.id))]) {
      for (const b of pass) {
        if (this.vaults.isRemote(b.def.id)) continue;
        await this.vaults.open([b]);
        if (!this.vaults.isOpen(b.def.id)) continue;
        if (await b.local.drafts.get(id).then(() => true, () => false)) {
          await b.local.refresh();
          return b;
        }
      }
    }
    const d = this.vaults.default();
    if (this.vaults.isRemote(d.def.id)) throw new RemoteCall(d.def.id);
    await d.local.refresh();
    return d;
  }

  /**
   * Runs a tool on the server of a vault another computer serves (its single-vault tools there, so
   * without `vault`/`vaults`); its catalogue here is brought up to date before the answer returns.
   */
  async forward(vault: string, tool: string, args: Record<string, unknown>): Promise<unknown> {
    const { vault: _b, vaults: _s, ...rest } = args;
    return this.vaults.remote(vault).forward("tool", { name: tool, args: rest });
  }

  /** Every to-do in the selected vaults, and which vault each is in. */
  async todosOf(selection?: string[]): Promise<{ items: Todo[]; vaultOf: Map<string, string> }> {
    const picked = this.vaults.select(selection);
    await this.vaults.open(picked);
    const items: Todo[] = [];
    const vaultOf = new Map<string, string>();
    for (const b of picked) {
      if (!this.vaults.isOpen(b.def.id)) continue;
      for (const t of await b.reader.todos.all()) {
        items.push(t);
        vaultOf.set(t.meta.id, b.def.id);
      }
    }
    return { items, vaultOf };
  }
}

function instructions(root: string, vaults?: { list: string; default: string; remote?: string }): string {
  return `llacer is the user's second brain: a chronological markdown vault (Obsidian-compatible) at ${root}.${vaults ? `
- Vaults: the user keeps separate vaults — ${vaults.list}. Reads span the enabled ones unless \`vaults\` names some; results say which vault each item is from. Writes go to ${vaults.default} (the default vault) unless \`vault\` names another; changes to an existing entry, to-do or topic stay in its own vault, and a research run's entries go to the vault the run started in. A topic with the same slug in several vaults is one topic when read together (each vault keeps its own record: read_topic \`records\`); to change it, say which \`vault\`. Keep work and personal matters in their own vaults.${vaults.remote ? ` ${vaults.remote} ${vaults.remote.includes(",") ? "are vaults" : "is a vault"} on another computer: lists come from its catalogue here, texts and searches from that computer, and changes go to its llacer (reads of texts and changes fail while it's off; say so rather than writing them elsewhere).` : ""}` : ""}
- Journal entries: one file per entry, dated by \`occurred\` (when it happened). Add to the text with append_to_entry; rewrite it with edit_entry only when the user asks for a change (the previous text is kept in history: entry_history). A work entry has one \`project\` (a projects topic).
- Projects: a projects topic can own ordered pages (Goals, a Mermaid diagram, a decision log…): list_project_pages / read_project_page / write_project_page. Drafts (list_drafts / create_draft / update_draft / append_draft / discard_draft) are entries still being written in the web app's Today and Projects views: append_draft makes the entry, and its \`- [ ]\` items become to-dos. Drafts are plain text, so never put private material in one. Templates (list_templates / save_template / delete_template) give meeting notes and other repeated entries their shape.
- Dated facts mentioned inside an entry ("grandma died 2009-11-02") go in \`events\`, each with its own date/precision, so they land in the right place on the timeline. Resolve relative dates ("last week") against the entry's occurred date.
- People, places, projects, orgs, pets, hobbies, media, ideas are topic notes (slugs are unique). Link them via people/topics/[[wikilinks]].
- Places: a place topic is a physical location. Names like "home"/"mom's" are time-bound roles resolved at the entry's date (resolve_place / set_role).
- Tags are ad hoc and hierarchical (filtering by "work" includes "acme"). Unknown tags are auto-registered; heed near-duplicate warnings.
- Private data is age-encrypted: private entries, private parts of public entries (<private>…</private> in the text), and any topic's ID numbers and private notes (a contact's, or a place's, a project's…). Writing needs no unlock. Reads use the same tools as public data and include private data only while unlocked; locked results say when something is hidden. Unlocking takes request_unlock (the user types the passphrase on the PC, never in chat).
- Contacts: every person, organization and pet has one contact record (its topic), the starting point for everything about them: names, emails, phones, addresses, dates, organization, relations and public notes (the body). Only ID numbers and private notes are encrypted (upsert_topic \`private\`, which any topic can have, not just contacts). read_topic returns the whole record plus its timeline. Never put ID numbers or private-note content in public fields, entries or titles.
- Connections: topics carry \`relations\` [{kind, with}] (spouse, parent, member-of, works-at...). \`connections\` answers how people relate and when they were together; \`family\` names a person's relatives a few generations out.
- Never copy source files into the vault; link them in \`sources\`.
- Food, exercise and weight go on the entry that mentions them: \`intake\` (foods from the food library), \`activity\`, \`weight\`. Each food is looked up once and reused: food_find first; if it's new, food_lookup (USDA, Open Food Facts) and save the best match with food_upsert, estimating only what no source has. Results then include \`day_so_far\`: pass that line on.
- Water drunk goes in the water log (water_log), not on an entry: "three glasses of water today" is three drinks (or one of 3 glasses). A daily water goal is a nutrient goal on \`water\`, in ml.
- Food photos: a nutrition label is read into the food library (food_upsert, source type label with the photo as ref; % Daily Values go in percent_dv); a plate becomes estimated intake on an entry, with the photo in its \`photos\`. Photos come from the chat (an attachment you can see; one sent from llacer's web app is marked [photo p_…]) or the vault's inbox/ folder (photo_inbox, photo_view). Only photos given as p_… or inbox/… can be kept. A workout app's export (a Caliber CSV) in inbox/ is imported with workout_import.
- Goals (weight, a daily nutrient, weekly exercise) are set by saying them: goal_set, then confirm any suggested calorie/protein goals before saving them. "How am I doing?": goal_progress. Coaching tips only in the evening check-in.
- Plans: meals, vitamins/supplements, medications and workouts the user means to have on a schedule (plan_set / plan_list), checked off in Today or with plan_check. Today lists a plan's doses under Plan, so don't also add a to-do for them. A plan checked off as done already counts its foods or exercise toward the day, so don't log it again on an entry; when the user says they had a planned meal or did a planned workout, check it off instead. A medication's name and dose are private (sealed in the plan).
- To Do list (add_todo / list_todos / resolve_todo): questions llacer needs the user to answer, tasks for the user, and gaps in the journal story. When unsure during research, file a question linked to what it's about and keep going instead of waiting or guessing. interview_agenda gathers everything worth asking the user.
- Current local time: call get_context.`;
}

/** Tools that change nothing, so several can run at once. Geocoding isn't here: OpenStreetMap allows one request a second. */
const READ_ONLY = new Set([
  "get_context", "prepare_entry", "read_guide", "read_entry", "entry_history", "list_entries", "timeline", "search", "find_by_source",
  "list_topics", "read_topic", "find_topic", "resolve_place", "list_places", "list_tags", "resolve_tags", "current_location",
  "unlock_status", "list_todos", "read_todo", "list_project_pages", "read_project_page", "list_templates", "list_drafts", "food_find", "food_lookup",
  "food_read", "food_queue", "health_summary", "goal_list", "goal_progress", "plan_list", "connections", "family", "photo_view",
]);

export interface McpServerOptions {
  /** Which tools exist on this server. Tools outside it aren't registered, so they can't be listed or called. */
  policy?: ToolPolicy;
  /** Food lookups (USDA, Open Food Facts); tests pass one with a fake fetch. */
  foodLookup?: FoodLookup;
  /** Share one context between servers on the same vault (the HTTP endpoint makes one server per request). */
  context?: McpContext;
  /**
   * How request_unlock asks for the passphrase. Default: the passphrase page on the PC. The web
   * app's conversations show their own unlock dialog instead.
   */
  unlock?: UnlockRequester;
  /**
   * Told about every tool call once it has finished (the web app reports what tools did). The
   * result waits for it, so what it reports comes before anything Claude does with the result.
   */
  onResult?: (tool: string, args: any, outcome: { ok: true; result: unknown } | { ok: false; error: string }, ms: number) => unknown;
  /** Longer instructions the chat reads only when it needs them (read_guide), by name. */
  guides?: Record<string, () => string>;
  /** The vaults reads span when a tool call doesn't name any (the web app's selection); default: the enabled ones. */
  selection?: string[];
  /** Also collects each tool's handler here, by name, with its input checked (a link's tool calls: src/server/links.ts). */
  collect?: Map<string, (args: unknown) => Promise<unknown>>;
}

/** Asks the user to unlock and waits briefly. UnlockPrompt is one. */
export interface UnlockRequester {
  request(): Promise<{ status: "unlocked" | "pending"; url?: string; private_entries?: number; advice?: string }>;
  readonly pending: boolean;
}

export function createMcpServer(target: LocalVault | VaultSet, opts: McpServerOptions = {}): McpServer {
  const ctx = opts.context ?? new McpContext(target);
  const policy = opts.policy ?? {};
  const unlock: UnlockRequester = opts.unlock ?? ctx.unlock;
  const ready = () => ctx.ready();
  const vaultSet = ctx.vaults;
  // With several vaults, tools take `vaults` (reads) and `vault` (writes) and results say which
  // vault they're from; with one, everything reads exactly as before.
  const multi = vaultSet.defs.length > 1;
  const ids = vaultSet.defs.map((d) => `${d.id} (${d.name})`).join(", ");
  const readVaults = (multi
    ? { vaults: z.array(z.string()).optional().describe(`Vaults to read: ${vaultSet.defs.map((d) => d.id).join(", ")}. Default: ${opts.selection?.join(", ") || "the enabled ones"}.`) }
    : {}) as { vaults: z.ZodOptional<z.ZodArray<z.ZodString>> }; // absent with one vault
  const writeVault = (multi
    ? { vault: z.string().optional().describe(`Vault to write to: ${vaultSet.defs.map((d) => d.id).join(", ")}. Default: ${vaultSet.defaultId}, or the vault the entry, topic or research run is already in.`) }
    : {}) as { vault: z.ZodOptional<z.ZodString> }; // absent with one vault
  const view = (sel?: string[]) => ctx.view(sel?.length ? sel : opts.selection);
  /** For tools that work within one vault without writing (resolving a place or tags): which vault. */
  const oneVault = (multi
    ? { vault: z.string().optional().describe(`Vault to use: ${vaultSet.defs.map((d) => d.id).join(", ")}. Default: ${vaultSet.defaultId}.`) }
    : {}) as { vault: z.ZodOptional<z.ZodString> };
  const targetOf = (o: { vault?: string; entryId?: string; slug?: string; runId?: string }) => ctx.target({ ...o, selection: opts.selection });
  /** For reading by id: the vault it's in (one on another computer reads through its link; nothing is forwarded). */
  const readerOf = async (o: { entryId?: string }) => {
    const b = await ctx.owner({ ...o, selection: opts.selection });
    await b.reader.refresh();
    return b;
  };
  /** A write's result, saying which vault it went to (several vaults only). */
  const tagged = <T>(b: Vault, result: T): T =>
    multi && result && typeof result === "object" && !Array.isArray(result) ? { ...result, vault: b.def.id } : result;

  const defaultVault = vaultSet.default().local;
  const server = new McpServer({ name: "llacer", version: "0.1.0" }, {
    instructions: instructions(defaultVault.root, multi ? { list: ids, default: vaultSet.defaultId, remote: vaultSet.defs.filter((d) => d.url).map((d) => d.id).join(", ") || undefined } : undefined),
  });

  const json = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] });

  function tool<S extends z.ZodRawShape>(name: string, description: string, shape: S, handler: (args: z.infer<z.ZodObject<S>>) => Promise<unknown> | unknown) {
    if (!permits(policy, name)) return;
    // A change for a vault on another computer runs there instead (RemoteCall), saying which vault.
    const run = async (args: any) => {
      try {
        return await handler(args);
      } catch (err) {
        if (!(err instanceof RemoteCall)) throw err;
        const result = await ctx.forward(err.vault, name, args);
        return multi && result && typeof result === "object" && !Array.isArray(result) ? { ...result, vault: err.vault } : result;
      }
    };
    if (opts.collect) {
      const input = z.object(shape);
      opts.collect.set(name, async (args) => run(input.parse(args ?? {})));
    }
    // Read-only tools say so: Claude Code runs only those side by side.
    const annotations = READ_ONLY.has(name) ? { annotations: { readOnlyHint: true } } : {};
    server.registerTool(name, { description, inputSchema: shape, ...annotations } as any, (async (args: any) => {
      let result: unknown;
      const started = performance.now();
      const ms = () => Math.round(performance.now() - started);
      try {
        result = await run(args);
      } catch (err: any) {
        await opts.onResult?.(name, args, { ok: false, error: err.message }, ms());
        return { isError: true, content: [{ type: "text" as const, text: `Error: ${err.message}` }] };
      }
      await opts.onResult?.(name, args, { ok: true, result }, ms());
      return result instanceof ToolContent ? { content: result.content } : json(result);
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
  const moment = z.object({
    at: z.string().describe("When it happened: a local ISO timestamp (2026-10-14T18:30), or the date (YYYY-MM-DD) when there's no telling the time"),
    approx: z.boolean().optional().describe("The time is a guess: \"about 8\", or worked out (\"then I worked for about an hour\" after a 6:30 dinner → ~7:00)"),
    end: z.string().optional(),
    time_of_day: z.string().optional().describe("For a date with no time: morning | afternoon | evening | night"),
    summary: z.string().describe("One short line, past tense, in the user's voice: \"Had two brats on potato buns for dinner\""),
    people: z.array(z.string()).optional().describe("Person topic slugs"),
    place: z.string().optional().describe("Place topic slug"),
  });
  const source = z.object({ type: z.string().describe("file | email | calendar | drive | url | photo | git"), ref: z.string(), title: z.string().optional() });
  const intakeItem = z.object({
    food: z.string().describe("Food library slug (food_find / food_upsert). A recipe is pinned to its current version."),
    qty: z.number().optional().describe("How much (default 1)"),
    unit: z.string().optional().describe('Default: servings. Or a portion of the food ("medium", "slice", "scoop"), or g, oz, lb, ml, fl oz, cup, tbsp, tsp'),
    meal: z.enum(MEALS).optional(),
    at: z.string().optional().describe("When it was eaten, if not the entry's time (\"last night's dinner\" in a morning entry)"),
    estimated: z.boolean().optional().describe("The amount is a guess (\"about 6 oz\")"),
  });
  const activityItem = z.object({
    name: z.string().describe('What they did, as they said it ("hilly bike ride")'),
    minutes: z.number().optional(),
    kcal: z.number().optional().describe("Only when the user (or their watch) gave it; otherwise it's worked out from METs and their weight"),
    kcal_basis: z.enum(["device", "user"]).optional(),
    met: z.number().optional().describe("How hard it was in METs, when the table's guess wouldn't fit"),
    at: z.string().optional(),
  });
  const weightField = z.union([z.string(), z.number(), z.object({ value: z.number().optional(), unit: z.string().optional(), kg: z.number().optional(), at: z.string().optional() })])
    .describe(`A weigh-in: "182.4 lb", "82.7 kg", or {value, unit}. A bare number is in ${healthUnits() === "metric" ? "kg" : "lb"}.`);
  const photoItem = z.object({
    photo: z.string().describe("An upload's id from the chat ([photo p_…]), a path from photo_inbox (inbox/…), or a kept media/… path"),
    meal: z.enum(MEALS).optional(),
    caption: z.string().optional(),
  });
  const portion = z.object({ label: z.string().describe('"1 sandwich", "1 cup", "medium"'), g: z.number().optional(), ml: z.number().optional(), servings: z.number().optional().describe("Servings in this portion, when it has no weight") });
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
    moments: z.array(moment).optional().describe("The entry picked apart into what happened when, for Today's \"by when it happened\" view: one per thing it says happened (meals, what they did, who they were with, going to bed), each at its own time, including what happened at the entry's own time. Resolve \"last night\", \"then\", \"after an hour\" against the entry's occurred date and each other. Never put a private part's content in one. Replaces the list; [] when there's nothing to pick apart."),
    sources: z.array(source).optional(),
    importance: z.number().int().min(1).max(5).optional(),
    mood: z.number().int().min(1).max(5).optional(),
    energy: z.number().int().min(1).max(5).optional(),
    author: z.enum(["me", "agent"]).optional(),
    confidence: z.enum(["high", "medium", "low"]).optional(),
    confidence_pct: z.number().min(0).max(100).optional().describe("Research only: how sure you are, 0-100. llacer then sets `review` itself: at or above research_begin's review.auto_add_at it's approved, below it (or private) it's pending. \"pending\" still holds it back."),
    review: z.enum(["pending", "approved"]).optional(),
    review_question: z.string().optional().describe("With confidence_pct, when it will be pending: the one question the user answers"),
    research_run: z.string().optional(),
    follow_ups: z.array(z.string()).optional().describe("Shortcut: each becomes a To Do task linked to this entry (see todos_created). Use add_todo for gaps, questions or due dates."),
    flags: z.array(z.string()).optional().describe("Flags the entry for the user to talk through with you: one short line per question or suggestion (a person or place not in the vault yet, something unclear). Shown as ⚑ on Today; replaces the list, [] clears it once discussed."),
    intake: z.array(intakeItem).optional().describe("What was eaten or drunk (replaces the list on update_entry_meta; [] clears it)"),
    activity: z.array(activityItem).optional().describe("Exercise (replaces the list on update_entry_meta)"),
    weight: weightField.nullable().optional(),
    photos: z.array(photoItem).optional().describe("Photos of the meal, kept public in the vault's media/ folder (replaces the list on update_entry_meta). Never on a private entry, and never a photo of medication."),
  };

  // --- Context ------------------------------------------------------------------
  if (opts.guides) {
    const names = Object.keys(opts.guides) as [string, ...string[]];
    tool("read_guide", "The full instructions for a part of the job that aren't in your prompt.", { name: z.enum(names) }, async ({ name }) => ({ guide: opts.guides![name]() }));
  }

  tool("get_context", "Current local time, vault status, lock state and research summary. Call first in a session.", { ...readVaults }, async ({ vaults: sel }) => {
    const v = await ready();
    const r = await view(sel);
    const tier = (x: LocalVault) => (x.config.recipient ? (x.session.unlocked ? `unlocked (${x.session.remaining}s left)` : "locked") : "not set up");
    const read = (r as { vaultIds?(): string[] }).vaultIds?.() ?? [vaultSet.select(sel?.length ? sel : opts.selection)[0].def.id];
    return {
      now: localIso(),
      vault: v.root,
      private_tier: multi ? (r.session.unlocked ? "unlocked" : r.config.recipient ? "locked" : "not set up") : tier(v),
      default_location_role: v.config.default_location_role,
      counts: { entries: r.allEntries(false).length, topics: r.allTopics().length, tags: Object.keys(r.tags.tags).length },
      pending_review: r.listEntries({ review: "pending", limit: 1000 }).length,
      todos: countTodos((await ctx.todosOf(read)).items),
      role_conflicts: r.roleConflicts(),
      ...(multi
        ? {
          vaults: vaultSet.defs.map((d) => ({
            id: d.id, name: d.name, enabled: d.enabled, default: d.id === vaultSet.defaultId || undefined, read: read.includes(d.id),
            private_tier: vaultSet.isOpen(d.id) ? tier(vaultSet.vault(d.id)) : "not open",
          })),
        }
        : {}),
    };
  });

  // --- Journal --------------------------------------------------------------------
  tool("create_entry", "Create a journal entry. Put dated facts mentioned in the text into `events`; places visited into `itinerary`. `private: true` encrypts it (works while locked).", { ...entryFields, private: z.boolean().optional().describe("Encrypt: the user's own health or finances, or sensitive matters about others they chose to keep private"), ...writeVault }, async ({ private: isPrivate, vault, ...args }) => {
    const b = await targetOf({ vault, runId: args.research_run });
    // Research's own number decides whether it's added by itself (review-line.ts).
    const review = args.research_run && args.confidence_pct !== undefined
      ? await ctx.researchFor(b.def.id).reviewOf({ confidence_pct: args.confidence_pct, private: isPrivate || /<private\b/i.test(args.body ?? ""), review: args.review }) : {};
    const saved = await b.local.createEntry({ ...args, ...review } as any, isPrivate ? { private: true } : {});
    return tagged(b, { ...saved, ...("review" in review ? { review: review.review } : {}) });
  });

  tool("read_entry", "Read one entry (private entries and private parts need unlock).", { id: z.string() }, async ({ id }) => {
    const b = await readerOf({ entryId: id });
    const v = b.reader;
    const e = await v.loadEntry(id);
    const { body, hidden } = await v.revealBody(e);
    return {
      meta: publicMeta(e.meta), body, path: e.path, open_todos: await v.todos.about(id), ...(multi ? { vault: b.def.id } : {}),
      ...(hidden ? { private_parts_hidden: hidden, advice: "Each <private id=\"…\"/> is a private part, hidden while locked (request_unlock to read it). Keep the placeholders as they are when you edit the text." } : {}),
    };
  });

  tool(
    "edit_entry",
    "Rewrite an entry's text (and/or title) when the user asks to change or correct it. The previous text is kept (entry_history), encrypted for a private entry. Prefer append_to_entry for new information. Afterwards, new unchecked `- [ ] …` items in a public entry become To Do tasks linked to it (not ones it already made, whatever their status), and a line starting `/remind <when> <text>` (when: 15:00, 3pm, tomorrow 9am, fri 10:00, 2027-01-04, in 2h) becomes a task due then, the line rewritten to `⏰ <date> <time> — <text>`. Returned as todos_created, reminders_created and warnings. Nothing is taken from private entries or <private> parts.",
    { id: z.string(), body: z.string().optional().describe("The whole new Markdown text. Keep <private> parts and <private id=\"…\"/> placeholders as read_entry returned them unless asked to change them; wrap new private parts in <private>…</private>; unwrap one to make it public."), title: z.string().optional() },
    async ({ id, ...patch }) => {
      const v = (await targetOf({ entryId: id })).local;
      const res = await v.editEntry(id, patch);
      const cap = await captureEntry(v, id);
      const rev = cap.body_changed ? v.entryRev(await v.loadEntry(id)) : res.rev;
      return { ...res, rev, todos_created: cap.todos_created, reminders_created: cap.reminders_created, warnings: [...res.warnings, ...cap.warnings] };
    },
  );

  tool(
    "entry_history",
    "Earlier versions of an entry's text, newest first; with `file`, that version's text (private ones need unlock).",
    { id: z.string(), file: z.string().optional().describe("A version's file, from the list") },
    async ({ id, file }) => {
      const v = (await readerOf({ entryId: id })).reader;
      return file ? v.entryVersion(id, file) : { versions: await v.entryHistory(id) };
    },
  );

  tool("append_to_entry", "Append a timestamped addendum to an entry. New unchecked `- [ ] …` items in it become To Do tasks linked to the entry, and `/remind <when> <text>` lines become tasks due then (the line rewritten to a `⏰` note), as with edit_entry: returned as todos_created, reminders_created and warnings. Not for private entries or <private> parts.", { id: z.string(), text: z.string() }, async ({ id, text }) => {
    const v = (await targetOf({ entryId: id })).local;
    await v.appendToEntry(id, text);
    const cap = await captureEntry(v, id);
    const e = await v.loadEntry(id);
    return { id, path: e.path, appended: e.meta.appended, topics: e.meta.topics, todos_created: cap.todos_created, reminders_created: cap.reminders_created, warnings: cap.warnings };
  });

  tool(
    "update_entry_meta",
    "Change an entry's metadata (tags, review status, itinerary, events, people...). Does not change the body. A new occurred/end is refused if the end comes before the start (send both to move an entry); end \"\" clears the end. A time change keeps the earlier version in the entry's history.",
    { id: z.string(), ...Object.fromEntries(Object.entries(entryFields).filter(([k]) => k !== "body").map(([k, s]) => [k, (s as any).optional()])), add_tags: z.array(z.string()).optional(), remove_tags: z.array(z.string()).optional(), add_intake: z.array(intakeItem).optional().describe("Foods to add to the entry's intake"), add_activity: z.array(activityItem).optional(), add_photos: z.array(photoItem).optional().describe("Meal photos to add") },
    async ({ id, ...patch }: any) => {
      const b = await targetOf({ entryId: id });
      const before = b.local.getEntry(id)?.meta;
      const was = before && patch.review === "approved" ? structuredClone(before) : undefined;
      const saved = await b.local.updateEntryMeta(id, patch);
      if (was) await ctx.researchFor(b.def.id).answered(was, "keep");
      return saved;
    },
  );

  tool("add_event", "Add a dated fact to an existing entry.", { entry_id: z.string(), event }, async ({ entry_id, event: ev }) => (await targetOf({ entryId: entry_id })).local.addEvent(entry_id, ev as any));

  tool("update_event", "Correct an event, addressed as <entry-id>#e1.", { event_id: z.string(), patch: event.partial() }, async ({ event_id, patch }) => (await targetOf({ entryId: event_id })).local.updateEvent(event_id, patch as any));

  tool(
    "list_entries",
    "List entry metadata, newest first. Private entries are included while unlocked (locked: `private_hidden` counts them). Tag filters include descendant tags.",
    {
      from: z.string().optional(), to: z.string().optional(), tags: z.array(z.string()).optional(), topic: z.string().optional(),
      type: z.string().optional(), review: z.enum(["pending", "approved"]).optional(), author: z.enum(["me", "agent"]).optional(),
      research_run: z.string().optional(), limit: z.number().int().optional(), offset: z.number().int().optional(), ...readVaults,
    },
    async ({ vaults: sel, ...q }) => {
      const v = await view(sel);
      const entries = v.listEntries(q).map((m) => ({ id: m.id, occurred: m.occurred, title: m.title, type: m.type, tags: m.tags, topics: m.topics, private: m.private, review: m.review, author: m.author, path: (m as any).path, vault: m.vault }));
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
      limit: z.number().int().max(1000).optional(), offset: z.number().int().optional(), order: z.enum(["asc", "desc"]).optional(), ...readVaults,
    },
    async ({ vaults: sel, ...q }) => (await view(sel)).timelinePage(q),
  );

  tool("search", "Full-text search over entries and topics, including contact details. While unlocked, also private entries and topics' private notes and ID numbers (kind \"contact\", with the topic's slug).", { query: z.string(), from: z.string().optional(), to: z.string().optional(), kind: z.enum(["journal", "topic", "private", "contact"]).optional(), limit: z.number().int().optional(), ...readVaults }, async ({ query, vaults: sel, ...q }) => (await view(sel)).search(query, q));

  tool("find_by_source", "Find entries already linked to a source ref (dedupe before writing research entries).", { ref: z.string(), ...readVaults }, async ({ ref, vaults: sel }) => (await view(sel)).findBySource(ref));

  tool("reject_entry", "Move an entry to .llacer/trash (recoverable), e.g. a rejected research draft. Optionally teach the research rules why.", { id: z.string(), reason: z.string().optional() }, async ({ id, reason }) => {
    const b = await targetOf({ entryId: id });
    const v = b.local;
    const e = v.getEntry(id);
    const moved = await v.trashEntry(id); // a private one too, while locked: it's moved unread
    if (e) await ctx.researchFor(b.def.id).answered(e.meta, "reject", reason);
    return { trashed: moved };
  });

  // --- Topics ---------------------------------------------------------------------
  tool(
    "list_topics",
    "List topic notes, optionally by type (people, places, projects, orgs, ideas, pets, hobbies, media) and/or tag: `tags` (or `tag`) keeps topics carrying any of them, descendants included (e.g. people tagged developers). Paged (default 200).",
    { type: z.string().optional(), tag: z.string().optional(), tags: z.array(z.string()).optional(), limit: z.number().int().optional(), offset: z.number().int().optional(), ...readVaults },
    async ({ type, tag, tags, limit, offset, vaults: sel }) => (await view(sel)).listTopics(type, limit, offset, [...(tags ?? []), ...(tag ? [tag] : [])]),
  );

  tool("read_topic", "The whole record for a topic: every field (for contacts: names, emails, phones, addresses, dates, relations...), its public notes (summary), derived facts (born/died... with conflicts), open to-dos and a chronological timeline of entries and events about it (latest 100 by default). For contacts, `private` holds ID numbers and private notes while unlocked; locked, it says whether there are any.", { slug: z.string(), timeline_limit: z.number().int().optional(), ...readVaults }, async ({ slug, timeline_limit, vaults: sel }) => {
    const v = await view(sel);
    const t = await v.readTopic(slug, timeline_limit);
    return { ...t, open_todos: aboutTodos((await ctx.todosOf(t.vaults ?? (sel?.length ? sel : opts.selection))).items, slug) };
  });

  tool("find_topic", "Fuzzy-find topics by name/alias/role before creating one (avoid duplicates). With at_date, also resolves time-bound roles.", { name: z.string(), type: z.string().optional(), at_date: z.string().optional(), ...readVaults }, async ({ name, type, at_date, vaults: sel }) => (await view(sel)).findTopic(name, type, at_date));

  tool(
    "upsert_topic",
    "Create or update a topic note. Top-level `summary` is the public NOTES (the body): it replaces them, or appends with append_summary. It is not the one-line summary, which is fields.summary. `fields` holds type-specific data. Any topic: summary (ONE line saying who or what this is, e.g. 'College roommate, now a nurse in Denver' or 'Electronics distributor; Ian worked there 2015-2019': the line the folder's index shows; set it whenever you learn enough to write one). Contact records (people, orgs, pets) {relationship, met, birthday (YYYY-MM-DD or --MM-DD), gender (female|male; null clears), pronouns, name: {prefix, given, middle, family, suffix, phonetic_given, phonetic_family, file_as}, emails/phones/websites/handles/custom: [{value, label?}], addresses: [{label?, street, po_box?, extended?, city, region, postal, country}], dates: [{label, date}] (anniversary, death, graduation...; shown on the timeline), job_title, department, photo, starred, relations: [{kind: spouse|parent|child|sibling|relative|friend|ex-spouse|manager|member-of|works-at|pet-of (a pet's owner)|lives-at (a place, with from/to)|..., with: <slug>, label?, from?, to?}] (kind is what `with` is to this record: {kind: parent, with: x} means x is their parent)} (a list replaces the whole list, so to change one relation use add_relations / remove_relations instead; store each relation on one side only, the other side is derived). Employment: one works-at relation per stint, {kind: works-at, with: <org>, label: <title then>, from, to}; job_title is the current title only; the user's own people record (relationship: self) also {height (cm), activity: sedentary|light|moderate|active|very-active}, for health goals; pets also {species, breed, vet, trainer}; orgs also {role, start, end, company_type (public|private|nonprofit|government|subsidiary|...), ticker ('NASDAQ: MDB'), size (employees), industry, headquarters, founded, parent (org slug)}, with websites labeled 'website' and 'jobs'; any contact record may carry researched (YYYY-MM-DD, when the research-contact / research-company skill last looked it up); projects {status: idea|active|paused|done|dropped, start, end}; media {status, rating}. `private` (any topic type, encrypted): {notes: text to append, replace_notes (unlocked only), ids: [{kind: ssn|passport|license|ktn|..., value, issued?, expires?, note?}], remove_ids: [value]}; works while locked (queued until the next unlock).",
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
      ...writeVault,
    },
    async ({ vault, ...args }) => {
      const b = await targetOf({ vault, slug: args.slug });
      return tagged(b, await b.local.upsertTopic(args));
    },
  );

  tool(
    "merge_topics",
    "Merge topic `from` into `into` when they are the same thing under different names (e.g. \"acme-corp\" and \"acme\", or a nickname topic for a person). `from`'s fields, notes and names (as aliases) fold into `into`; where both have a different value `into`'s is kept and reported in `conflicts`. Every entry (metadata and [[wikilinks]] in the body), topic relation, to-do and tag that pointed at `from` is re-pointed to `into`, their private notes and ID numbers are combined, and `from` moves to .llacer/trash. A project's pages (topics/projects/<from>/) move to `into` with their history. A clashing page name gets -2, reported in `pages` and `warnings`. A topic with pages can only be merged into a project. While locked, private entries and private data are re-pointed at the next unlock. If an entry file can't be read, nothing is merged and the error names it (dry_run lists them in `unreadable`). Run with dry_run first to see what would change.",
    { from: z.string().describe("Slug of the duplicate topic, removed after the merge"), into: z.string().describe("Slug of the topic to keep"), dry_run: z.boolean().optional(), ...writeVault },
    async ({ from, into, dry_run, vault }) => {
      const b = await targetOf({ vault, slug: into }); // both topics must be in this vault
      return tagged(b, await b.local.mergeTopics(from, into, { dry_run }));
    },
  );

  tool(
    "retype_topic",
    "Change a topic's type in place, e.g. an orgs topic that is really a contact label for a kind of person, or a people record for something that isn't a person (a business, an alert sender, a fake identity). Keeps its slug, id, fields, relations, tags, notes and every reference to it; its private notes and ID numbers move with it. A gender is dropped unless the new type is people or pets. dry_run shows what would change.",
    { slug: z.string(), type: z.string().describe("The new type: people, places, projects, orgs, ideas, pets, hobbies, media, events…"), dry_run: z.boolean().optional(), ...writeVault },
    async ({ slug, type, dry_run, vault }) => {
      const b = await targetOf({ vault, slug });
      return tagged(b, await b.local.retypeTopic(slug, type, { dry_run }));
    },
  );

  tool(
    "delete_topic",
    "Delete a topic that should not exist (a mistake, or not worth tracking), moving it and any private sidecar to .llacer/trash. If anything still refers to it, nothing is deleted and the references are returned: use merge_topics when it is another name for an existing topic, or pass force to delete it anyway (leaving those references pointing at nothing). A project's pages count as references (listed in `pages`). With force they go to the trash too. If an entry file can't be read, nothing is deleted, even with force, and the error names it. dry_run lists the references, and unreadable entry files in `unreadable`.",
    { slug: z.string(), force: z.boolean().optional(), dry_run: z.boolean().optional(), ...writeVault },
    async ({ slug, vault, ...o }) => {
      const b = await targetOf({ vault, slug });
      return tagged(b, await b.local.deleteTopic(slug, o));
    },
  );

  // --- Places ----------------------------------------------------------------------
  tool("current_location", "Where the user is now: Windows Location only when they are at the PC (recent input); otherwise says to ask them (they are likely on their phone).", {}, async () => currentLocation(await ready()));

  tool("resolve_place", "Resolve place text at a date: time-bound roles (\"home\" in 2023 vs 2026), then names/aliases, then fuzzy candidates.", { text: z.string(), at_date: z.string().optional(), near: coords.optional(), ...oneVault }, async ({ text, at_date, near, vault }) => (await targetOf({ vault })).local.resolvePlace(text, at_date ?? localIso(), near));

  tool(
    "upsert_place",
    "Create/update a place topic (a physical location). Slug defaults to the address. Put time-bound names (home, mom's) in set_role, permanent ones in aliases.",
    {
      slug: z.string().optional(), title: z.string(), place_kind: z.string().optional(),
      address: z.object({ street: z.string().optional(), city: z.string().optional(), state: z.string().optional(), postal: z.string().optional(), country: z.string().optional() }).optional(),
      coords: coords.optional(), aliases: z.array(z.string()).optional(), people: z.array(z.string()).optional(),
      precision: z.enum(["coords", "address", "city", "region", "country"]).optional(), summary: z.string().optional(), tags: z.array(z.string()).optional(),
      ...writeVault,
    },
    async ({ vault, ...args }) => {
      const b = await targetOf({ vault, slug: args.slug });
      return tagged(b, await b.local.upsertPlace(args as any));
    },
  );

  tool(
    "set_role",
    "Give a topic a time-bound role, e.g. a move (\"home\" from 2024-01-01) or employer (\"work\"). Closes the previous holder the day before; reports entries that may need re-pointing. Never rewrites entries.",
    {
      slug: z.string(), name: z.string(), aliases: z.array(z.string()).optional(), from: z.string().optional(), to: z.string().optional(),
      from_precision: precision.optional(), to_precision: precision.optional(), multi: z.boolean().optional().describe("Allow overlap (e.g. second home)"),
      ...writeVault,
    },
    async ({ slug, vault, ...role }) => {
      const b = await targetOf({ vault, slug });
      return tagged(b, await b.local.setRole(slug, role as any));
    },
  );

  tool("list_places", "List place topics, filtered by city/state/country or radius. Paged (default 200).", { city: z.string().optional(), state: z.string().optional(), country: z.string().optional(), near: z.object({ lat: z.number(), lon: z.number(), km: z.number() }).optional(), limit: z.number().int().optional(), offset: z.number().int().optional(), ...readVaults }, async ({ vaults: sel, ...q }) => (await view(sel)).listPlaces(q));

  tool("geocode_place", "Look up an address via OpenStreetMap (sends only the query text). Confirm with the user, then upsert_place.", { query: z.string(), limit: z.number().int().optional() }, async ({ query, limit }) => ctx.geocoder.search(query, limit));

  tool("reverse_geocode", "City-level (default) or street-level (zoom 18) name for coordinates via OpenStreetMap. Cached.", { lat: z.number(), lon: z.number(), zoom: z.number().int().optional() }, async ({ lat, lon, zoom }) => ctx.geocoder.reverse(lat, lon, zoom));

  // --- Tags ------------------------------------------------------------------------
  tool("list_tags", "The tag registry, as a tree (default) or flat map.", { tree: z.boolean().optional(), ...readVaults }, async ({ tree, vaults: sel }) => {
    const v = await view(sel);
    return tree === false ? v.tags.tags : v.tags.tree();
  });

  tool(
    "upsert_tag",
    "Create/update a tag: display name, parents (hierarchy), aliases, kind=event with start/end dates (trips), linked topic.",
    { slug: z.string(), name: z.string().optional(), parents: z.array(z.string()).optional(), aliases: z.array(z.string()).optional(), kind: z.enum(["category", "event"]).optional(), start: z.string().optional(), end: z.string().optional(), topic: z.string().optional(), ...writeVault },
    async ({ slug, vault, ...patch }) => {
      const b = await targetOf({ vault });
      return tagged(b, await b.local.upsertTag(slug, patch as any));
    },
  );

  tool("resolve_tags", "Map names/aliases to tag slugs, show implied parent categories, event tags covering a date, and known tags mentioned in text.", { names: z.array(z.string()).optional(), occurred: z.string().optional(), text: z.string().optional(), ...oneVault }, async ({ names, occurred, text, vault }) => (await targetOf({ vault })).local.resolveTags(names ?? [], occurred, text));

  tool("tag_entries", "Bulk add/remove tags on entries (new tags auto-register).", { ids: z.array(z.string()), add: z.array(z.string()).optional(), remove: z.array(z.string()).optional() }, async ({ ids, add, remove }) => {
    if (!multi) return (await targetOf({})).local.tagEntries(ids, add, remove);
    // Entries in several vaults: each vault tags its own (and registers new tags in its own registry).
    const groups = new Map<string, { vault: Vault; ids: string[] }>();
    for (const id of ids) {
      const b = await ctx.owner({ entryId: id, selection: opts.selection });
      if (!groups.has(b.def.id)) groups.set(b.def.id, { vault: b, ids: [] });
      groups.get(b.def.id)!.ids.push(id);
    }
    const results = [];
    for (const g of groups.values()) {
      const r = vaultSet.isRemote(g.vault.def.id)
        ? await ctx.forward(g.vault.def.id, "tag_entries", { ids: g.ids, add, remove })
        : await g.vault.local.tagEntries(g.ids, add, remove);
      results.push(tagged(g.vault, r));
    }
    return results.length === 1 ? results[0] : { by_vault: results };
  });

  tool("merge_tags", "Merge tag `from` into `into`: rewrites entries; `from` becomes an alias. While locked, private entries are retagged at the next unlock.", { from: z.string(), into: z.string(), ...writeVault }, async ({ from, into, vault }) => {
    const b = await targetOf({ vault });
    return tagged(b, await b.local.mergeTags(from, into));
  });

  // --- Private tier ------------------------------------------------------------------
  tool("request_unlock", "Ask the user to unlock and wait briefly: a passphrase page opens on the PC (127.0.0.1), or, in llacer's web app, its unlock dialog. The passphrase never goes through chat.", {}, async () => {
    const v = await ready();
    if (!vaultSet.openVaults().some((b) => (b.remote ? !!b.reader.config.recipient : existsSync(b.local.identityPath)))) throw new Error("Private tier not set up. Run `llacer init`.");
    const res = await unlock.request();
    return res.status === "unlocked"
      ? { ...res, ttl_seconds: v.session.remaining }
      : { advice: "Prompt is open on the PC. Ask the user to enter the passphrase there, then call unlock_status.", ...res };
  });

  tool("unlock_status", "Whether private data is readable, and seconds until auto-lock.", {}, async () => {
    const v = await ready();
    for (const b of vaultSet.openVaults()) {
      if (b.remote) continue; // its private data is read on its own computer
      const x = b.local;
      if (x.session.unlocked && x.allEntries(true).length === x.allEntries(false).length) await x.loadPrivate();
    }
    if (!multi) return { unlocked: v.session.unlocked, seconds_left: v.session.remaining, prompt_open: unlock.pending };
    const tiers = vaultSet.openVaults().filter((b) => b.reader.config.recipient);
    return {
      unlocked: tiers.every((b) => b.reader.session.unlocked),
      prompt_open: unlock.pending,
      vaults: tiers.map((b) => ({ id: b.def.id, unlocked: b.reader.session.unlocked, seconds_left: b.reader.session.remaining })),
    };
  });

  tool("lock", "Lock private data now (drops decrypted data from memory).", { ...writeVault }, async ({ vault }) => {
    await ready();
    for (const b of vaultSet.openVaults()) if (!vault || b.def.id === vault) b.reader.session.lock();
    return { unlocked: false };
  });

  // --- To Do ---------------------------------------------------------------------------
  const todoType = z.enum(TODO_TYPES);
  const todoFields = {
    title: z.string().describe("The question, task or gap, phrased so it makes sense on its own months later"),
    details: z.string().optional().describe("Markdown context: what is known, what is uncertain, what will change once answered"),
    due: z.string().optional().describe("Date or timestamp"),
    priority: z.union([z.enum([...PRIORITIES, "!!!", "none"]), z.number().int().min(1).max(5)]).optional().describe("P0 (\"!!!\": do today, listed before everything whatever the due date), P1 (urgent), P2, P3, or none (the default). \"!!!\" is accepted for P0. The old 1–5 scale is accepted (4–5 → P1, 1–2 → P3)."),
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
      ...writeVault,
    },
    async ({ vault, ...args }) => {
      const b = await targetOf({ vault, runId: args.research_run });
      return tagged(b, await b.local.todos.add(args as any));
    },
  );

  tool(
    "list_todos",
    "List To Do items (open by default), due first, then priority, then oldest (`sort`: order = the user's own order, priority, due). `about` filters by entry id, event id or topic slug (a project's to-dos: about = its slug).",
    {
      status: z.enum([...TODO_STATUSES, "all"]).optional(), todo_type: todoType.optional(), about: z.string().optional(), sort: z.enum(TODO_SORTS).optional(),
      research_run: z.string().optional(), author: z.enum(["me", "agent"]).optional(), due_before: z.string().optional(),
      limit: z.number().int().optional(), offset: z.number().int().optional(), ...readVaults,
    },
    async ({ vaults: sel, ...q }) => {
      const { items, vaultOf } = await ctx.todosOf(sel?.length ? sel : opts.selection);
      const res = listTodos(items, q as any);
      return multi ? { ...res, items: res.items.map((t) => ({ ...t, vault: vaultOf.get(t.id) })) } : res;
    },
  );

  tool("reorder_todos", "Set the user's own order: these items first, in this order (list_todos sort: order).", { ids: z.array(z.string()) }, async ({ ids }) => {
    if (!ids.length) return (await targetOf({})).local.todos.reorder(ids);
    const b = await ctx.vaultOfTodo(ids[0]); // the user's order is kept per vault
    return b.local.todos.reorder(ids);
  });

  tool("read_todo", "Read one To Do item with its context and resolution history.", { id: z.string() }, async ({ id }) => {
    const b = await ctx.vaultOfTodo(id);
    const t = await b.local.todos.get(id);
    return tagged(b, { meta: t.meta, body: t.body, path: t.path });
  });

  tool(
    "update_todo",
    "Edit a To Do item: retitle, re-prioritize, snooze (due), relink, reopen (status: open), replace `details` or add to them with `append_details`.",
    {
      id: z.string(), todo_type: todoType.optional(), ...Object.fromEntries(Object.entries(todoFields).map(([k, s]) => [k, (s as any).optional()])), status: z.enum(TODO_STATUSES).optional(), append_details: z.string().optional(),
      flags: z.array(z.string()).optional().describe("Questions for the user to fix by editing it: one short line each. Shown as a red ⚑ on the to-do, and each new one is added to its notes; replaces the list, [] clears it once they're dealt with."),
    },
    async ({ id, ...patch }: any) => (await ctx.vaultOfTodo(id)).local.todos.update(id, patch),
  );

  tool(
    "resolve_todo",
    "Close a To Do item. For a question, first apply the answer to the data it is about (update_entry_meta, update_event, append_to_entry, upsert_topic, set_role...), then record `answer`, a one-line `resolution` and the ids/slugs `changed`. A repeating item opens its next occurrence (returned as `next`) unless `stop_repeating`.",
    { id: z.string(), status: z.enum(["done", "dismissed"]).optional(), answer: z.string().optional(), resolution: z.string().optional(), changed: z.array(z.string()).optional(), stop_repeating: z.boolean().optional() },
    async ({ id, ...r }) => (await ctx.vaultOfTodo(id)).local.todos.resolve(id, r),
  );

  tool(
    "interview_agenda",
    "Everything worth asking the user about, for an interview: due tasks, open questions, gaps and tasks from the To Do list, plus months with no journal entries, frequently mentioned people with no relationship, low-confidence entries, research entries waiting for review and role conflicts. Each section is {items, total}.",
    { limit: z.number().int().optional().describe("Items per section (default 10)"), min_gap_months: z.number().int().optional().describe("Shortest run of empty months to report (default 2)"), ...writeVault },
    async ({ vault, ...o }) => {
      const b = await targetOf({ vault });
      return tagged(b, await interviewAgenda(b.local, o));
    },
  );

  // --- Projects and templates -------------------------------------------------------------
  tool("list_project_pages", "A project's own pages (Goals, Diagram, Decision log…), in the user's order.", { project: z.string().describe("Project topic slug"), ...writeVault }, async ({ project, vault }) => {
    const b = await targetOf({ vault, slug: project });
    return tagged(b, { project, pages: await b.local.pages.list(project) });
  });

  tool("read_project_page", "Read one project page (Markdown; ```mermaid blocks are diagrams).", { project: z.string(), page: z.string().describe("Page slug from list_project_pages"), ...writeVault }, async ({ project, page, vault }) => (await targetOf({ vault, slug: project })).local.pages.get(project, page));

  tool(
    "write_project_page",
    "Create a project page (omit `page`) or change one: its title and/or whole Markdown text. The previous text is kept in history. Use ```mermaid blocks for diagrams.",
    { project: z.string(), page: z.string().optional().describe("Slug of an existing page; omit to create"), title: z.string().optional(), body: z.string().optional(), ...writeVault },
    async ({ project, page, title, body, vault }) => {
      const v = (await targetOf({ vault, slug: project })).local;
      if (!page) {
        if (!title) throw new Error("A new page needs a title.");
        return v.pages.create(project, { title, body });
      }
      return v.pages.save(project, page, { title, body });
    },
  );

  tool("delete_project_page", "Move a project page to .llacer/trash (recoverable).", { project: z.string(), page: z.string(), ...writeVault }, async ({ project, page, vault }) => (await targetOf({ vault, slug: project })).local.pages.remove(project, page));

  tool("list_templates", "Entry templates (Meeting, 1:1, Standup, Decision record and the user's own): name, entry type, default project and Markdown body with {{date}}, {{time}}, {{project}}.", { ...writeVault }, async ({ vault }) => ({ templates: await (await targetOf({ vault })).local.templates.list() }));

  tool(
    "save_template",
    "Create or change an entry template (Markdown body; {{date}}, {{time}} and {{project}} are filled in when a draft starts from it). An existing template with the same slug is replaced. To change a built-in (meeting, one-on-one, standup, decision-record), save with its slug: that saves the user's own copy.",
    {
      slug: z.string().optional().describe("Template slug; default: from the name"),
      name: z.string().describe("Its name, shown in the web app's template menu"),
      type: z.string().optional().describe("Entry type it sets (meeting, 1:1…)"),
      project: z.string().optional().describe("Default project topic slug"),
      panel: z.boolean().optional().describe("Open drafts from it in the Projects view's side panel"),
      body: z.string().describe("The whole Markdown text"),
      ...writeVault,
    },
    async ({ vault, ...input }) => {
      const b = await targetOf({ vault });
      return tagged(b, await b.local.templates.save(input));
    },
  );

  tool(
    "delete_template",
    "Delete one of the user's templates (it goes to .llacer/trash). Deleting the user's copy of a built-in brings the built-in back (builtin_restored); an unchanged built-in can't be deleted. Confirm with the user first.",
    { slug: z.string(), ...writeVault },
    async ({ slug, vault }) => {
      const b = await targetOf({ vault });
      return tagged(b, await b.local.templates.remove(slug));
    },
  );

  // Drafts: entries still being written in the web app's Today and Projects views. Plain text, so public only.
  const draftView = (d: Draft) => {
    const { kind: _kind, ...meta } = d.meta;
    return { ...meta, body: d.body, rev: d.rev };
  };
  const findHint = multi ? " Name `vault` for a draft in a vault on another computer." : "";
  const draftVault = (id: string, vault?: string) => (vault ? targetOf({ vault }) : ctx.vaultOfDraft(id));
  const publicOnly = "Drafts are plain text and public: never put private material in one (<private> parts, ID numbers, anything the user wants kept private); that goes through create_entry with `private: true` or <private> parts.";
  const viewArg = z.enum(["inline", "panel", "full"]).optional().describe("Where the Projects view shows it: in the log, the side panel, or full width");

  tool(
    "list_drafts",
    "Drafts being written in the web app's Today and Projects views (autosaved; they become journal entries on append_draft): title, type, project, the whole text and `rev`. A draft with `conversation` is being reviewed in Today.",
    { ...writeVault },
    async ({ vault }) => {
      const b = await targetOf({ vault });
      return tagged(b, { drafts: (await b.local.drafts.list()).map(draftView) });
    },
  );

  tool(
    "create_draft",
    `Start a draft: an entry still being written, which the user (or you) adds to and later appends to the journal with append_draft. Blank, or from a template (its body with {{date}}, {{time}} and {{project}} filled; its type, project and name apply where you leave them out). ${publicOnly}`,
    {
      title: z.string().optional(),
      type: z.string().optional().describe("Entry type (meeting, 1:1…)"),
      project: z.string().optional().describe("Project topic slug"),
      template: z.string().optional().describe("Template slug from list_templates"),
      body: z.string().optional().describe("Markdown text (instead of the template's)"),
      view: viewArg,
      ...writeVault,
    },
    async ({ vault, ...input }) => {
      const b = await targetOf({ vault });
      return tagged(b, draftView(await b.local.drafts.create(input)));
    },
  );

  tool(
    "update_draft",
    `Change a draft: its title, type, project, view and/or whole text (\`body\` replaces it). Fields left out stay; "" clears title, type or project. Pass the \`rev\` you last read as \`expected_rev\` whenever the user might be typing in the web app at the same time: a draft changed since is then left alone. ${publicOnly}${findHint}`,
    {
      id: z.string(),
      title: z.string().optional(),
      type: z.string().optional(),
      project: z.string().optional().describe("Project topic slug"),
      view: viewArg,
      body: z.string().optional().describe("The whole new Markdown text"),
      expected_rev: z.string().optional().describe("The draft's `rev` when you read it"),
      ...writeVault,
    },
    async ({ id, vault, ...patch }) => {
      const b = await draftVault(id, vault);
      try {
        return tagged(b, draftView(await b.local.drafts.save(id, patch)));
      } catch (err) {
        if (err instanceof ConflictError) throw new Error(`${err.message} Its rev is now ${err.current}; read it again with list_drafts before changing it.`);
        throw err;
      }
    },
  );

  tool(
    "append_draft",
    `Append a draft to the journal: it becomes an entry (from when the draft was started to \`end\` or now) and is removed. Its unchecked \`- [ ]\` items become to-dos linked to the entry, so don't also add them with add_todo; remove empty \`- [ ]\` lines first.${findHint}`,
    { id: z.string(), end: z.string().optional().describe("When it ended (local ISO); default now"), ...writeVault },
    async ({ id, end, vault }) => {
      const b = await draftVault(id, vault);
      return tagged(b, await b.local.drafts.append(id, { end }));
    },
  );

  tool(
    "discard_draft",
    `Throw a draft away. It is deleted, not moved to the trash, so confirm with the user first.${findHint}`,
    { id: z.string(), ...writeVault },
    async ({ id, vault }) => {
      const b = await draftVault(id, vault);
      await b.local.drafts.discard(id);
      return tagged(b, { discarded: id });
    },
  );

  // --- Food and health ---------------------------------------------------------------------
  const lookup = opts.foodLookup ?? new FoodLookup();
  const brief = (f: any, extra: Record<string, unknown> = {}) => ({
    slug: f.slug, name: f.name, brand: f.brand, kind: f.kind, serving: f.serving, portions: f.portions?.map((p: any) => p.label),
    version: f.kind === "composite" ? f.version ?? 1 : undefined, pending: f.pending, ...extra,
  });

  /** Foods in the library matching a query, with what a pick needs. */
  const findFoods = async (v: LocalVault, query: string, limit: number) =>
    Promise.all((await v.foods.find(query, limit)).map(async ({ food, score }) => {
      const n = await v.foods.nutrientsOf(food.meta.slug).catch(() => undefined);
      return brief(food.meta, { score, basis: await v.foods.basis(food.meta), per_serving: n ? { calories: Math.round(n.nutrients.calories ?? 0), protein: n.nutrients.protein } : undefined });
    }));

  tool(
    "prepare_entry",
    "Everything a journal draft needs looked up, in one call: the current time, each food in the library (food_find), each person/org/other name (find_topic), each place (resolve_place), the tags (resolve_tags), the entries already on that day, and the plans active then. Names go in as the user said them. Use it first, instead of those tools one by one.",
    {
      occurred: z.string().optional().describe("When it happened (default: now). Dates resolve relative to it."),
      foods: z.array(z.string()).max(40).optional().describe("Each food or drink, separately"),
      names: z.array(z.object({ name: z.string(), type: z.string().optional().describe("people, orgs, pets, media, projects…") })).max(40).optional(),
      places: z.array(z.string()).max(20).optional(),
      tags: z.array(z.string()).optional(), text: z.string().optional().describe("The entry's text, to spot known tags"),
      plans: z.boolean().optional().describe("Also list the plans (meals, medications, vitamins, workouts): when the entry mentions one"),
      ...readVaults, ...oneVault,
    },
    async ({ occurred, foods, names, places, tags, text, plans, vaults: sel, vault }) => {
      const reader = await view(sel);
      const v = (await targetOf({ vault })).local;
      const now = localIso();
      const at = occurred ? normalizeDate(occurred) : now;
      const day = at.slice(0, 10);
      const entries = reader.listEntries({ from: day, to: day, limit: 20 }).map((m) => ({ id: m.id, occurred: m.occurred, title: m.title, type: m.type, author: m.author, private: m.private, vault: m.vault }));
      const hidden = reader.session.unlocked || !reader.config.recipient ? 0 : (await reader.listPrivateStubs(day, day)).length;
      return {
        now, occurred: at,
        foods: await Promise.all((foods ?? []).map(async (query) => ({ query, matches: await findFoods(v, query, 4) }))),
        names: (names ?? []).map(({ name, type }) => ({ name, matches: reader.findTopic(name, type, at).matches.slice(0, 4) })),
        places: (places ?? []).map((p) => ({ text: p, ...v.resolvePlace(p, at) })),
        ...(tags?.length || text ? { tags: v.resolveTags(tags ?? [], at, text) } : {}),
        same_day_entries: entries,
        ...(plans ? { plans: await v.plans.list({}) } : {}),
        ...(hidden ? { private_hidden: hidden } : {}),
      };
    },
  );

  tool(
    "food_find",
    "Search the food library (foods already looked up) by name, brand or alias. Use it before food_lookup: a food found here needs no lookup.",
    { query: z.string(), limit: z.number().int().optional(), ...oneVault },
    async ({ query, limit, vault }) => {
      const v = (await targetOf({ vault })).local;
      return { matches: await findFoods(v, query, limit ?? 8) };
    },
  );

  tool(
    "food_lookup",
    "Look a food up in USDA FoodData Central and Open Food Facts (a name, optionally its brand, or a barcode). Returns candidates mapped to llacer's nutrients, per serving, best first; saves nothing. Save the right one with food_upsert, passing its name, brand, kind, serving, portions, nutrients and source.",
    { query: z.string().optional(), brand: z.string().optional(), barcode: z.string().optional(), limit: z.number().int().optional() },
    async (q) => {
      const r = await lookup.lookup(q);
      return {
        ...r,
        advice: r.candidates.length
          ? "Pick the candidate that is the food the user ate (brand and preparation matter); avoid ones with problems. Save it with food_upsert, then fill in any label nutrient none had with your estimate (estimated: [ids]). If none is right and you can't search the web, save your best estimate with pending: \"web-lookup\" and a pending_note saying what's missing."
          : "Nothing found. If you can search the web, look for the official nutrition facts; otherwise save your best estimate with food_upsert (estimated: every nutrient, pending: \"web-lookup\").",
      };
    },
  );

  tool(
    "food_upsert",
    `Create a food in the library, or correct one (a correction updates every entry that logged it). Nutrients are per serving, keyed by id: ${NUTRIENT_IDS.join(", ")}. \`source\` says where this call's values came from (usda-fdc, off, label, web, user); list AI-estimated ones in \`estimated\`. A recipe or usual meal is a composite: give \`components\` instead of nutrients; when the recipe itself changes, pass new_version (earlier entries keep the old one). Values that can't be right (calories that don't match the macros, a nutrient heavier than the serving) are refused unless accept_check_failures says why they are.`,
    {
      slug: z.string().optional().describe("To update an existing food; omit to create (made from brand + name)"),
      name: z.string().optional(), brand: z.string().optional(), kind: z.enum(FOOD_KINDS).optional(),
      aliases: z.array(z.string()).optional().describe("Other names people use (\"bigmac\", \"my shake\")"), remove_aliases: z.array(z.string()).optional(),
      serving: portion.optional().describe("What the nutrients are per, with its weight (g) or volume (ml) when known"),
      portions: z.array(portion).optional().describe("Other amounts (sizes, scoops, slices); added to or replacing ones with the same label"),
      nutrients: z.record(z.string(), z.number().nullable()).optional().describe("Per serving; merged into what the food has (null removes one)"),
      percent_dv: z.record(z.string(), z.number()).optional().describe("Per serving, as a label's % Daily Value (e.g. {calcium: 10} for \"Calcium 10%\"); converted with the FDA Daily Values. Use it instead of working out amounts yourself."),
      replace_serving: z.boolean().optional().describe("Only when the user says every past serving of this food meant the new serving. Default: a food already logged keeps its serving, and values for a new serving are scaled to it by weight"),
      source: z.object({ type: z.enum(SOURCE_TYPES), ref: z.string().optional().describe("fdc:<id>, off:<barcode>, a URL… For a label read from a photo: the photo (p_… or inbox/…), which is then kept in media/"), title: z.string().optional(), note: z.string().optional() }).optional(),
      estimated: z.array(z.string()).optional().describe("Ids among `nutrients` that are your estimates"),
      components: z.array(z.object({ food: z.string(), qty: z.number(), unit: z.string().optional() })).optional(),
      notes: z.string().optional(), append_notes: z.boolean().optional(),
      pending: z.enum(["web-lookup"]).nullable().optional().describe("web-lookup: better data needs the web (research looks it up later); null clears it"),
      pending_note: z.string().nullable().optional(),
      new_version: z.boolean().optional(),
      accept_check_failures: z.string().optional(),
      ...writeVault,
    },
    async ({ vault, ...input }) => {
      const b = await targetOf({ vault });
      const res = await b.local.foods.upsert(input as any);
      return tagged(b, { ...res, food: brief(res.food, { revision: res.food.revision }), uses: b.local.foods.usesOf(res.food.slug).length });
    },
  );

  tool(
    "photo_view",
    "Look at a food photo: an upload's id from the chat ([photo p_…], kept 7 days), a photo in the vault's inbox (photo_inbox), or a kept one (media/…, from an entry's photos or a food's label source). Returns the image.",
    { photo: z.string(), ...oneVault },
    async ({ photo, vault }) => {
      const v = PHOTO_ID.test(photo) ? defaultVault : (await targetOf({ vault })).local;
      const p = await v.photos.read(photo);
      const when = p.taken ? `, taken ${localIso(new Date(p.taken)).slice(0, 16).replace("T", " ")}` : "";
      return new ToolContent([
        { type: "text", text: `Photo ${p.ref}${when}.` },
        { type: "image", data: p.data.toString("base64"), mimeType: p.type },
      ]);
    },
  );

  tool(
    "photo_inbox",
    "Photos the user dropped in the vault's inbox/ folder (newest first), to read a nutrition label or log a meal from: photo_view one, then use its path as a photo (entries' photos, or food_upsert's label source), which moves it into media/. Photos the user doesn't want kept stay in the inbox.",
    { ...oneVault },
    async ({ vault }) => ({ photos: await (await targetOf({ vault })).local.photos.inbox() }),
  );

  tool(
    "workout_import",
    "Import workouts from a Caliber export (the CSV Caliber emails from Menu > My Account) saved in the vault's inbox/ folder: each workout becomes an entry with its exercises and sets, logging its minutes and Caliber's calories, or, on a day an exercise plan is due, checks that plan off with what was done instead. Workouts imported before are skipped, so a newer export only adds what's new. action list: the CSVs in the inbox. A first import can add years of workouts: dry_run first (or limit with from/to) and say how many before importing.",
    {
      action: z.enum(["list", "import"]).optional(),
      file: z.string().optional().describe("inbox/<name>.csv (default: the newest CSV in the inbox)"),
      from: z.string().optional().describe("YYYY-MM-DD: only workouts on or after"),
      to: z.string().optional().describe("YYYY-MM-DD: only workouts on or before"),
      dry_run: z.boolean().optional(),
      tags: z.array(z.string()).optional().describe("Tags for the entries (default: fitness)"),
      ...writeVault,
    },
    async ({ vault, action, ...q }) => {
      const b = await targetOf({ vault });
      if (action === "list") return { files: await workoutFiles(b.local) };
      return tagged(b, await importWorkouts(b.local, q));
    },
  );

  tool(
    "food_read",
    "One food: its serving and portions, every nutrient with where its value came from, its revisions and the entries that log it. With `revision` (a file from revisions), that earlier revision.",
    { slug: z.string(), revision: z.string().optional(), ...oneVault },
    async ({ slug, revision, vault }) => {
      const foods = (await targetOf({ vault })).local.foods;
      return revision ? { revision: await foods.revision(slug, revision) } : foods.read(slug);
    },
  );

  tool(
    "food_merge",
    "Fold a duplicate food into another: its name becomes an alias, entries and recipes that log it are re-pointed, and its file goes to .llacer/trash. Can't be undone: dry_run first, say what will happen and get a yes.",
    { from: z.string(), into: z.string(), dry_run: z.boolean().optional(), ...writeVault },
    async ({ from, into, dry_run, vault }) => {
      const b = await targetOf({ vault });
      return tagged(b, await b.local.foods.merge(from, into, { dry_run }));
    },
  );

  tool(
    "food_queue",
    "Foods waiting for a web lookup (saved from a database or an estimate with pending: web-lookup), most used first. Resolve one by saving the better values with food_upsert (source web, pending: null): every entry that logged it updates. `drop` clears the flag and keeps the values.",
    { action: z.enum(["list", "drop"]).optional(), slug: z.string().optional(), ...writeVault },
    async ({ action, slug, vault }) => {
      const b = await targetOf({ vault });
      if (action === "drop") {
        if (!slug) throw new Error("drop needs the food's slug");
        await b.local.foods.upsert({ slug, pending: null });
      }
      return tagged(b, { pending: await b.local.foods.pending() });
    },
  );

  tool(
    "health_summary",
    "What was eaten, burned and weighed, by day, from entries' intake, activity and weight: every nutrient's total, calories in and out, the share that's estimated, the weight and its smoothed trend, and averages over the range. `items`: also each day's foods and activities.",
    { from: z.string().describe("YYYY-MM-DD"), to: z.string().describe("YYYY-MM-DD"), items: z.boolean().optional(), ...oneVault },
    async ({ from, to, items, vault }) => healthSummary((await targetOf({ vault })).local, { from, to, items }),
  );

  tool(
    "water_log",
    `Water drunk, by day (shown in Health and day_so_far). add: each amount as said ("16 oz", "500 ml", "a glass", "2 cups"; a bare number is in ${healthUnits() === "metric" ? "ml" : "fl oz"}), on \`date\` (default today) or at \`at\`. remove: take drinks off by id. list: the day's drinks.`,
    {
      action: z.enum(["add", "remove", "list"]).optional(),
      amounts: z.array(z.union([z.string(), z.number()])).optional().describe("add: one per drink"),
      ids: z.array(z.string()).optional().describe("remove: the drinks' ids"),
      date: z.string().optional().describe("YYYY-MM-DD"),
      at: z.string().optional().describe("add: when it was drunk, if not now"),
      ...writeVault,
    },
    async ({ action = "add", amounts, ids, date, at, vault }) => {
      const b = await targetOf({ vault });
      const day = (at ?? date)?.slice(0, 10) ?? today();
      const out: { added?: unknown[]; removed?: number } = {};
      if (action === "add") {
        if (!amounts?.length) throw new Error("add needs amounts");
        out.added = [];
        for (const amount of amounts) out.added.push(await b.local.water.add({ amount, day: date, at, defaultUnit: healthUnits() === "metric" ? "ml" : "fl oz" }));
      }
      if (action === "remove") {
        out.removed = 0;
        for (const id of ids ?? []) if ((await b.local.water.remove(id)).removed) out.removed++;
      }
      return tagged(b, { ...out, day, drinks: b.local.water.on(day), day_so_far: (await daySoFar(b.local, day, healthUnits())).line });
    },
  );

  tool(
    "health_backfill",
    "Log food, exercise and weight on past entries that describe them in text (daily check-ins' Meals and Exercise sections, health and fitness entries), a batch at a time; resumable. next: entries to read, newest first, with their food/exercise/weight sections. done: record the ones you finished (logged or nothing to log). status: how many remain.",
    { action: z.enum(["next", "done", "status"]), limit: z.number().int().optional(), ids: z.array(z.string()).optional(), from: z.string().optional(), to: z.string().optional(), ...writeVault },
    async ({ vault, ...q }) => {
      const b = await targetOf({ vault });
      return tagged(b, await healthBackfill(b.local, q));
    },
  );

  tool(
    "goal_set",
    "Create or change a health goal. weight: target_weight (\"168 lb\") with by (YYYY-MM-DD) or rate_per_week (\"1 lb\"); returns suggested calorie and protein goals (NOT saved: say them and save the ones the user agrees to with goal_set, passing derived_from and basis as given), warnings, and `needs` (profile fields missing on the user's own people record, relationship: self: gender, birthday, height in cm, activity sedentary|light|moderate|active|very-active; ask once and save with upsert_topic). nutrient: a catalog nutrient with min and/or max a day (or per_lb_min / per_kg_min… scaling with the weight trend). exercise: minutes | sessions | kcal with min a week. Changing a target (slug + min/max) takes effect from `from` (default today); earlier days keep the old one. declined_tdee: the user said no to a proposal. dry_run previews.",
    {
      slug: z.string().optional().describe("An existing goal to change (goal_list)"),
      kind: z.enum(GOAL_KINDS).optional().describe("Required to create"),
      name: z.string().optional(),
      note: z.string().optional().describe("The user's own words for the goal (the goal's text)"),
      status: z.enum(GOAL_STATUSES).optional(),
      from: z.string().optional().describe("YYYY-MM-DD: when a new goal starts or a changed target applies"),
      target_weight: z.union([z.string(), z.number()]).optional(),
      by: z.string().nullable().optional(),
      rate_per_week: z.union([z.string(), z.number()]).nullable().optional(),
      nutrient: z.enum(NUTRIENT_IDS as [string, ...string[]]).optional(),
      exercise: z.enum(EXERCISE_METRICS).optional(),
      min: z.number().nullable().optional(), max: z.number().nullable().optional(),
      per_kg_min: z.number().nullable().optional(), per_kg_max: z.number().nullable().optional(),
      per_lb_min: z.number().nullable().optional(), per_lb_max: z.number().nullable().optional(),
      derived_from: z.string().optional(),
      basis: z.object({ tdee: z.number(), source: z.enum(["formula", "measured"]).optional(), deficit: z.number().optional() }).nullable().optional(),
      declined_tdee: z.number().optional(),
      dry_run: z.boolean().optional(),
      ...writeVault,
    },
    async ({ vault, ...input }) => {
      const b = await targetOf({ vault });
      return tagged(b, await b.local.goals.set(input));
    },
  );

  tool(
    "goal_list",
    "Health goals with their current targets (default: active ones).",
    { status: z.enum([...GOAL_STATUSES, "all"] as [string, ...string[]]).optional(), ...oneVault },
    async ({ status, vault }) => {
      const b = await targetOf({ vault });
      return b.local.goals.list((status as any) ?? "active").map((g) => ({ ...g.meta, text: g.body || undefined }));
    },
  );

  tool(
    "goal_progress",
    "How the goals are going on a day (default today): weight trend, pace (ahead | on-track | behind) and projected date; each nutrient goal's value today, what's left, the last 7 days, streak and hits; this week's exercise. Also the burn estimates (formula and measured) and a `proposal` when the measured burn has moved more than 150 kcal from the one the calorie budget was set against: it's filed as a question to-do; mention it, and change nothing until the user says yes. Weight goals the trend has reached are marked achieved.",
    { date: z.string().optional(), slugs: z.array(z.string()).optional(), status: z.enum([...GOAL_STATUSES, "all"] as [string, ...string[]]).optional(), ...writeVault },
    async ({ vault, date, slugs, status }) => {
      const b = await targetOf({ vault });
      const r = await goalProgress(b.local, { date, slugs, status: status as any });
      const reached = await settleReached(b.local, r.goals);
      if (r.proposal) r.proposal.todo = await fileProposal(b.local, r.proposal);
      return tagged(b, { ...r, reached: reached.length ? reached : undefined });
    },
  );

  tool(
    "goal_close",
    "Mark a goal achieved, dropped or paused (or active again), with an optional note. Reached and dropped goals stay on the timeline.",
    { slug: z.string(), status: z.enum(GOAL_STATUSES), note: z.string().optional(), on: z.string().optional().describe("YYYY-MM-DD (default today)"), ...writeVault },
    async ({ vault, slug, status, note, on }) => {
      const b = await targetOf({ vault });
      return tagged(b, await b.local.goals.close(slug, status, { note, on }));
    },
  );

  tool(
    "plan_set",
    "Create or change a health plan: something the user means to eat, take or do at set times, which shows in Today to check off. kind: meal (foods from the library, under a meal slot), supplement (vitamins: optional supplement foods, and a dose), medication (name, dose and notes are sealed: private) or exercise (an activity; a weekly workout plan is one exercise plan per workout, each on its days). times: \"08:00\" for every day, or {at, days} with days mon…sun, \"weekdays\" or \"weekends\". Foods must be in the library first (food_find; food_lookup + food_upsert). Change one with slug and just what changes; status paused stops it showing.",
    {
      slug: z.string().optional().describe("An existing plan to change (plan_list)"),
      kind: z.enum(PLAN_KINDS).optional().describe("Required to create"),
      name: z.string().optional(),
      status: z.enum(PLAN_STATUSES).optional(),
      times: z.array(z.union([z.string(), z.object({ at: z.string().describe("HH:MM, 24-hour"), days: z.union([z.array(z.string()), z.string()]).optional() })])).optional().describe("Replaces the plan's times"),
      meal: z.enum(MEALS).nullable().optional().describe("A meal's slot (default from its first time)"),
      intake: z.array(intakeItem.pick({ food: true, qty: true, unit: true })).nullable().optional().describe("A meal's (or supplement's) foods; replaces the list"),
      dose: z.string().nullable().optional().describe('"1 tablet", "2 capsules", "500 mg"'),
      activity: activityItem.pick({ name: true, minutes: true, kcal: true, met: true }).nullable().optional().describe("Exercise: what's logged when it's done"),
      from: z.string().nullable().optional().describe("YYYY-MM-DD: the first day it's due"),
      until: z.string().nullable().optional().describe("YYYY-MM-DD: the last day it's due (a course of antibiotics)"),
      notes: z.string().optional().describe("The workout's sets and reps, how to take it…"),
      ...writeVault,
    },
    async ({ vault, ...input }) => {
      const b = await targetOf({ vault });
      return tagged(b, await b.local.plans.set(input));
    },
  );

  tool(
    "plan_list",
    "Health plans (default: active ones), or with `date`, the times plans are due that day and which are checked off.",
    { kind: z.enum(PLAN_KINDS).optional(), status: z.enum([...PLAN_STATUSES, "all"] as [string, ...string[]]).optional(), date: z.string().optional().describe("YYYY-MM-DD, or \"today\""), ...oneVault },
    async ({ vault, kind, status, date }) => {
      const b = await targetOf({ vault });
      if (date) return { day: date === "today" ? today() : date, due: await b.local.plans.due(date === "today" ? today() : date) };
      return b.local.plans.list({ kind, status: status as any });
    },
  );

  tool(
    "plan_check",
    "Check off a plan's time on a day (default: today, its next time not checked off yet) as done or skipped, or undo it (status null). Done logs the plan's foods or exercise for the day (shown in Health and day_so_far).",
    { plan: z.string().describe("The plan's slug"), date: z.string().optional(), slot: z.string().optional().describe("Which of its times (HH:MM)"), status: z.enum(["done", "skipped"]).nullable().optional(), ...writeVault },
    async ({ vault, plan, date, slot, status }) => {
      const b = await targetOf({ vault });
      const r = await b.local.plans.check({ plan, day: date, slot, status: status === undefined ? "done" : status });
      const day = date ? date.slice(0, 10) : today();
      return tagged(b, { ...r, day_so_far: r.check?.intake || r.check?.activity ? (await daySoFar(b.local, day, healthUnits())).line : undefined });
    },
  );

  // --- Research -------------------------------------------------------------------------
  tool("research_begin", "Start a research run: takes the lock, returns per-source windows (forward: new since the last run; backfill: walks from the most recent to the oldest, with no lower limit), rules.md and source settings.", { mode: z.enum(["interactive", "unattended"]).optional(), force: z.boolean().optional(), ...writeVault }, async ({ vault, ...o }) => {
    const b = await targetOf({ vault });
    return tagged(b, await ctx.researchFor(b.def.id).begin(o));
  });

  tool("research_status", "Cursors, reviewed counts, recent runs, lock and pending-review count, and how many foods wait for a web lookup (food_queue).", { ...writeVault }, async ({ vault }) => {
    const b = await targetOf({ vault });
    return tagged(b, {
      ...(await ctx.researchFor(b.def.id).status()),
      open_questions: (await b.local.todos.list({ todo_type: "question", author: "agent", limit: 1 })).total,
      foods_waiting: (await b.local.foods.pending()).length,
    });
  });

  tool(
    "scan_local",
    "Scan a local source (git | photos | files | contacts) and return compact, not-yet-reviewed candidates plus the checkpoint to save after recording them. forward: new since the last run. backfill: every unreviewed item older than that, newest first, with no lower date limit; `done` is true when this batch is the last. contacts ignores direction: it rereads the vCard exports and offers new or changed contacts, most significant first.",
    { source: z.enum(LOCAL_SOURCES), direction: z.enum(["forward", "backfill"]).optional(), budget: z.number().int().optional(), ...writeVault },
    async ({ source, vault, ...o }) => {
      const b = await targetOf({ vault });
      const found = await ctx.researchFor(b.def.id).scan(source, o);
      // An item's other references are for the ledger, which gets them from the scan.
      return { ...found, candidates: (found.candidates as { also?: string[] }[]).map(({ also: _, ...c }) => c) };
    },
  );

  tool(
    "import_contacts",
    "Import vCard exports (contacts.paths in sources.yaml, or `paths`) into contact records: one record per person or organization with every field (names, emails, phones, addresses, dates, organization, labels, relationships). Merges field by field: values changed in the record since the last import (by hand or research) are kept, and real disagreements become To Do questions (`conflicts`). The address book's notes are appended to the encrypted private notes (queued while locked). Use dry_run first to check how contacts match existing records; pass `links` {contact_ref: slug | \"new\"} to fix matches. Not everything becomes a person or an org: a label for a kind of person (Developers) and an organization value that is a trade (Plumber) become tags on the contact, alert senders become orgs, nameless contacts are skipped, unclear labels become To Do questions (`labels.unclear`); `classify` records the answers (kept in .llacer/research/contacts-map.yaml). What the user removed since the last import (relations, tags, deleted records and orgs) stays removed (`suppressed`). Also reports `reclassify` (records of the wrong type: retype_topic) and `orphaned_orgs` (import-made orgs nothing points at). Returns notes_with_dates (IDs masked) for dates written only in notes.",
    {
      paths: z.array(z.string()).optional(), links: z.record(z.string(), z.string()).optional(), run_id: z.string().optional(), dry_run: z.boolean().optional(),
      append_only: z.boolean().optional().describe("For an older or secondary address book: existing records only gain values (empty fields filled, new emails/phones/addresses, relations, tags); nothing is replaced or removed, and disagreements become To Do questions"),
      classify: z.object({
        labels: z.record(z.string(), z.string()).optional().describe("Google Contacts label → org | tag | tag:<slug> | ignore"),
        organizations: z.record(z.string(), z.string()).optional().describe("A contact's organization value → org | tag | tag:<slug> | ignore"),
        contacts: z.record(z.string(), z.string()).optional().describe("contact_ref or name → people | orgs | skip"),
      }).optional().describe("Answers about what labels, organization values and contacts are; saved before importing (a dry run only tries them)"),
      ...writeVault,
    },
    async ({ paths, vault, ...o }) => {
      const b = await targetOf({ vault, runId: o.run_id });
      const research = ctx.researchFor(b.def.id);
      return tagged(b, await importContacts(b.local, research, { ...o, paths: paths ?? (await research.sources()).contacts.paths ?? [] }));
    },
  );

  tool(
    "migrate_contact_cards",
    "One-time move from the old encrypted contact cards (private/contacts) to contact records: merges each card's fields into its record, appends card notes to the private notes, and moves the cards and the old \"Dates from Google Contacts\" entries to .llacer/trash. Needs unlock. Run with dry_run first.",
    { dry_run: z.boolean().optional(), ...writeVault },
    async ({ dry_run, vault }) => {
      const b = await targetOf({ vault });
      return tagged(b, await migrateContactCards(b.local, ctx.researchFor(b.def.id), { dry_run }));
    },
  );

  tool(
    "connections",
    "How a person (or org) connects to others: stored relationships, shared groups/organizations, and who they appear with in entries (count, first, last). With `other`, how two topics connect: direct relations, shared connections, entries where both appear, and the shortest paths between them.",
    { slug: z.string(), other: z.string().optional(), limit: z.number().int().optional(), max_depth: z.number().int().optional(), ...readVaults },
    async ({ vaults: sel, ...q }) => connections(await view(sel), q),
  );

  tool(
    "genders",
    "Whether people are female or male. `set` records genders ([{slug, gender: female|male|null}], null clears); then lists the people records with none (paged, default 200) with clues: given name, name prefix (Mr/Mrs), relationship, and `guess` from family relations (\"Mother\", \"brother\"). Set a gender only when it's clear (a guess, a prefix, an unambiguous given name, or what the user said); leave unsure ones or ask the user. Gender names relatives (\"mother\", not \"parent\"). People records that don't look like people (a phone number, an alert sender) are left out of `missing` and listed in `not_people`, and non-person records that carry a gender in `misfiled`: never give those a gender; retype_topic them instead.",
    {
      set: z.array(z.object({ slug: z.string(), gender: z.enum(["female", "male"]).nullable() })).optional(),
      limit: z.number().int().optional(),
      offset: z.number().int().optional(),
      ...writeVault,
    },
    async ({ vault, ...args }) => {
      const b = await targetOf({ vault });
      return tagged(b, await genders(b.local, args));
    },
  );

  tool(
    "family",
    "A person's relatives, every generation up and down (or only within `depth` generations): parents, grandparents, aunts and uncles, cousins, in-laws, step-family…, each named (\"grandmother\", \"first cousin once removed\", \"sister-in-law\") with the people the relation goes through. Worked out from family relations (parent, child, spouse, sibling…) on people records and their `relationship` to the vault owner; record a missing link with upsert_topic relations to fill the tree in.",
    { slug: z.string(), depth: z.number().int().min(1).optional(), ...readVaults },
    async ({ slug, depth, vaults: sel }) => {
      const v = await view(sel);
      const t = v.getTopic(slug);
      if (!t || t.meta.type !== "people") throw new Error(`"${slug}" isn't a person.`);
      return { person: { slug, title: t.meta.title }, relatives: new FamilyGraph(v.allTopics()).kin(slug, depth).map(({ steps, direct, ...k }) => ({ ...k, direct: direct || undefined })) };
    },
  );

  tool("research_seen", "Filter refs (e.g. gmail message ids, calendar event ids) to those not yet reviewed.", { source: z.string(), refs: z.array(z.string()), ...writeVault }, async ({ source, refs, vault }) => ctx.researchFor((await targetOf({ vault })).def.id).seen(source, refs));

  tool(
    "research_record",
    "Record reviewed items in the ledger so they are never reviewed again.",
    { run_id: z.string(), source: z.string(), items: z.array(z.object({ ref: z.string(), outcome: z.enum(["recorded", "skipped", "deferred"]), entry_id: z.string().optional(), note: z.string().optional() })) },
    async ({ run_id, source, items }) => ({ recorded: await ctx.researchFor((await targetOf({ runId: run_id })).def.id).record(run_id, source, items) }),
  );

  tool("research_checkpoint", "Advance a source's cursor after its items are recorded (forward and/or backfill timestamps). For gmail/calendar, set backfill_done once a backfill query finds nothing older.", { source: z.string(), forward: z.string().optional(), backfill: z.string().optional(), backfill_done: z.boolean().optional(), ...writeVault }, async ({ source, vault, ...patch }) => ctx.researchFor((await targetOf({ vault })).def.id).checkpoint(source, patch));

  tool("research_end", "Finish a run: writes the run summary and releases the lock.", { run_id: z.string(), summary: z.record(z.string(), z.any()).optional() }, async ({ run_id, summary }) => ctx.researchFor((await targetOf({ runId: run_id })).def.id).end(run_id, summary ?? {}));


  return server;
}
