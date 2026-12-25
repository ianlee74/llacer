// The tools of a research job (src/server/research.ts), served at /mcp to that job's token only.
// None of llacer's other tools exist there, so what an email or a file name talks the model into can
// at most add an entry (which the user sees, and can reject) or skip an item. In particular nothing
// here reads private data, changes or deletes anything, or reaches the network.
//
// Private data is left out even while the vault is unlocked: a job never sees that a private entry
// exists.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Candidate, Research } from "../core/research.ts";
import type { LocalVault } from "../core/vault.ts";
import { endKey, normalizeDate, startKey } from "../core/time.ts";
import type { ConnectorId, ResearchSourceId } from "../shared/api.ts";

/** Sources a model goes through. An address book goes straight to the importer. */
export type JudgedSource = Exclude<ResearchSourceId, "contacts" | "google_contacts">;

/** One job adds at most this much, whatever it's told. */
const MAX_ADDS = 40;
/** And reads this many emails in full. */
export const MAX_OPENS = 20;
const MAX_REFS = 200;
const REF: Record<ConnectorId, RegExp> = { gmail: /^gmail:[\w-]{4,100}$/, calendar: /^calendar:[^\s:]{4,1100}:\d{4}-\d\d-\d\d$/ };

export interface BatchCounts { added: number; asked: number; skipped: number }

/** What one job works on, and what came of it. */
export class ResearchBatch {
  readonly vault: LocalVault;
  readonly research: Research;
  readonly runId: string;
  readonly source: JudgedSource;
  /** Where its items are noted as reviewed (default: the source's ledger; a second account has its own). */
  readonly ledger: string;
  /** Sources on this PC and connected accounts: the items it was given. Its refs can be no others. */
  readonly items?: Map<string, Candidate>;
  /** A connected account's email: reads one of the items in full. */
  readonly open?: (ref: string) => Promise<string>;
  /** Connectors: the stretch it goes through (ISO times). */
  readonly window?: { from: string; to: string };
  readonly handled = new Set<string>();
  /** Connectors: what research_done said. */
  done?: { complete: boolean; reached?: string; nothing_older?: boolean };
  /** The batch is over: a late call changes nothing. */
  closed = false;
  private onChange: (counts: BatchCounts) => void;
  private adds = 0;
  private opens = 0;
  private turn: Promise<unknown> = Promise.resolve();

  constructor(o: Pick<ResearchBatch, "vault" | "research" | "runId" | "source" | "items" | "window" | "open"> & { ledger?: string; onChange?: (counts: BatchCounts) => void }) {
    this.vault = o.vault;
    this.research = o.research;
    this.runId = o.runId;
    this.source = o.source;
    this.ledger = o.ledger ?? o.source;
    this.items = o.items;
    this.open = o.open;
    this.window = o.window;
    this.onChange = o.onChange ?? (() => {});
  }

  /** One change at a time, so two calls can't add the same item twice. */
  private alone<T>(work: () => Promise<T>): Promise<T> {
    const run = this.turn.then(() => {
      if (this.closed) throw new Error("This batch is over.");
      return work();
    });
    this.turn = run.catch(() => {});
    return run;
  }

  /** No call is under way any more, and none will be. */
  async close(): Promise<void> {
    this.closed = true;
    await this.turn;
  }

  private checkRefs(refs: string[]): string[] {
    const own = [...new Set(refs)];
    const bad = own.filter((r) => (this.items ? !this.items.has(r) : !REF[this.source as ConnectorId].test(r)));
    if (bad.length) throw new Error(`Not a ref of this batch: ${bad.slice(0, 3).join(", ")}`);
    return own;
  }

  add(a: AddInput): Promise<{ saved: true; warnings?: string[] } | { already: string }> {
    return this.alone(async () => {
      const refs = this.checkRefs(a.refs);
      const { unseen } = await this.research.seen(this.ledger, refs);
      if (!unseen.length) return { already: "These were reviewed before." };
      // A crash between saving an entry and noting its refs: the entry is there, so don't add it again.
      // It may be there under another reference, from before a folder or an account was added.
      const names = new Set(unseen.flatMap((ref) => [ref, ...(this.items?.get(ref)?.also ?? [])]));
      const there = this.vault.allEntries(false).find((e) => e.meta.sources?.some((s) => names.has(s.ref)));
      if (there) {
        await this.record(unseen, "recorded", { entry_id: there.meta.id });
        return { already: "This is in the journal." };
      }
      if (this.adds >= MAX_ADDS) throw new Error("Too many entries from one batch. Skip the rest of the lesser ones.");
      const occurred = normalizeDate(a.occurred);
      if (Date.parse(startKey(occurred)) > Date.now() + 86_400_000) throw new Error("`occurred` is in the future. Skip things that haven't happened yet.");
      const body = noLinks(a.body);
      const isPrivate = a.private === true;
      if ((isPrivate || /<private\b/i.test(body)) && !this.vault.config.recipient) throw new Error("This vault can't encrypt anything yet, so skip private items (note: private).");
      const review = await this.research.reviewOf({ confidence_pct: a.confidence, private: isPrivate || /<private\b/i.test(body), sensitive: a.sensitive });
      const topic = (slug: string) => !!this.vault.getTopic(slug);
      const saved = await this.vault.createEntry({
        title: noLinks(a.title), body, occurred, occurred_precision: a.occurred_precision, end: a.end, type: a.type, importance: a.importance,
        // Only what's there already: a job makes no people, places or tags.
        people: a.people?.filter(topic), topics: a.topics?.filter(topic), tags: a.tags?.filter((t) => !!this.vault.tags.lookup(t)),
        itinerary: a.place && topic(a.place) ? [{ place: a.place }] : undefined,
        // An email's subject stays out: a public entry isn't encrypted.
        sources: unseen.map((ref) => ({ type: this.source, ref, title: this.source === "gmail" ? undefined : this.items?.get(ref)?.title })),
        author: "agent", research_run: this.runId, confidence_pct: a.confidence, ...review,
        review_question: a.question ? noLinks(a.question) : "Is this right, and worth keeping?",
      }, isPrivate ? { private: true } : {});
      this.adds++;
      await this.record(unseen, "recorded", { entry_id: saved.id });
      // A private one isn't counted: the counts are shown and written down while the vault is locked.
      if (!isPrivate) this.onChange({ added: review.review === "approved" ? 1 : 0, asked: review.review === "pending" ? 1 : 0, skipped: 0 });
      return { saved: true, ...(saved.warnings.length ? { warnings: saved.warnings } : {}) };
    });
  }

  skip(refs: string[], note?: string): Promise<{ skipped: number }> {
    return this.alone(async () => {
      const { unseen } = await this.research.seen(this.ledger, this.checkRefs(refs));
      await this.record(unseen, "skipped", { note: note?.slice(0, 200) });
      this.onChange({ added: 0, asked: 0, skipped: unseen.length });
      return { skipped: unseen.length };
    });
  }

  private async record(refs: string[], outcome: "recorded" | "skipped", more: { entry_id?: string; note?: string }): Promise<void> {
    await this.research.record(this.runId, this.ledger, refs.map((ref) => ({ ref, also: this.items?.get(ref)?.also, outcome, ...more })));
    for (const r of refs) this.handled.add(r);
  }

  async seen(refs: string[]) {
    return this.research.seen(this.ledger, this.checkRefs(refs));
  }

  /** An email of this batch in full. Not one change at a time, as the others: it changes nothing, and it can take a while. */
  async read(ref: string): Promise<string> {
    if (this.closed) throw new Error("This batch is over.");
    this.checkRefs([ref]);
    if (++this.opens > MAX_OPENS) throw new Error(`That's ${MAX_OPENS} emails opened, the most for one batch. Judge the rest by their previews.`);
    const text = await this.open!(ref);
    if (this.closed) throw new Error("This batch is over.");
    return text;
  }

  finish(d: NonNullable<ResearchBatch["done"]>): void {
    const { from, to } = this.window!;
    let reached: string | undefined;
    if (!d.complete) {
      if (!d.reached) throw new Error("Not complete: say how far back you got (`reached`).");
      reached = normalizeDate(d.reached).slice(0, 10);
      if (reached < from.slice(0, 10) || reached > to.slice(0, 10)) throw new Error(`\`reached\` must be between ${from.slice(0, 10)} and ${to.slice(0, 10)}.`);
    }
    this.done = { complete: d.complete, reached, nothing_older: d.complete && d.nothing_older === true ? true : undefined };
  }

  /** Topics by name, and public entries by date. */
  lookup(q: { names?: string[]; from?: string; to?: string }) {
    const topics = (q.names ?? []).map((name) => ({
      name, matches: this.vault.findTopic(name).matches.slice(0, 5).map(({ slug, type, title, aliases, score }) => ({ slug, type, title, aliases, score })),
    }));
    let entries;
    if (q.from) {
      const lo = startKey(normalizeDate(q.from)), hi = endKey(normalizeDate(q.to ?? q.from));
      entries = this.vault.allEntries(false).map((e) => e.meta).filter((m) => startKey(m.occurred) <= hi && endKey(m.end ?? m.occurred) >= lo)
        .sort((x, y) => x.occurred.localeCompare(y.occurred)).slice(0, 60)
        .map((m) => ({ title: m.title, occurred: m.occurred, type: m.type, people: m.people, refs: m.sources?.map((s) => s.ref).slice(0, 10) }));
    }
    return { ...(topics.length ? { topics } : {}), ...(entries ? { entries } : {}) };
  }
}

/** Web addresses in what a job writes could carry something to whoever is behind them, once clicked. */
export const noLinks = (text: string) => text.replace(/!?\[([^\]\n]*)\]\([^)]*\)/g, "$1").replace(/\b[a-z][a-z0-9+.-]{1,20}:\/\/\S+/gi, "(link left out)").replace(/\b(?:www\.|mailto:)\S+/gi, "(link left out)").trim();

const refs = z.array(z.string().max(1200)).min(1).max(MAX_REFS);
const addInput = {
  refs: refs.describe("The items it's about"),
  title: z.string().min(1).max(200),
  body: z.string().max(4000).describe("A short summary, in the user's voice. Markdown; [[slug]] links a topic."),
  occurred: z.string().describe("When it happened: a date, or a time when the item gives one"),
  occurred_precision: z.enum(["exact", "day", "month", "year", "approx"]).optional(),
  end: z.string().optional(),
  type: z.string().max(40).optional().describe("event, meeting, decision, milestone, learning, travel, media, purchase, health, finance, hobby, pet, family or social"),
  people: z.array(z.string()).max(30).optional().describe("Slugs from research_lookup"),
  topics: z.array(z.string()).max(30).optional().describe("Slugs from research_lookup"),
  place: z.string().optional().describe("A place's slug"),
  tags: z.array(z.string()).max(10).optional().describe("Existing tags only"),
  importance: z.number().int().min(1).max(5).optional(),
  confidence: z.number().min(0).max(100),
  question: z.string().max(200).optional().describe("One short question for the user, if they're asked"),
  private: z.boolean().optional(),
  sensitive: z.boolean().optional(),
};
type AddInput = z.infer<z.ZodObject<typeof addInput>>;

/** The MCP server of one job. */
export function researchMcpServer(batch: ResearchBatch): McpServer {
  const server = new McpServer({ name: "llacer", version: "1" });
  const tool = <S extends z.ZodRawShape>(name: string, description: string, shape: S, work: (args: z.infer<z.ZodObject<S>>) => unknown) =>
    server.registerTool(name, { description, inputSchema: shape as any }, (async (args: any) => {
      try {
        return { content: [{ type: "text" as const, text: JSON.stringify(await work(args) ?? { ok: true }) }] };
      } catch (err: any) {
        return { isError: true, content: [{ type: "text" as const, text: err.message }] };
      }
    }) as any);
  tool("research_lookup", "People, places and other topics in the vault by name, with their slugs; and with from (and to), what the journal already has for those dates.",
    { names: z.array(z.string().max(200)).max(30).optional(), from: z.string().optional(), to: z.string().optional() }, (q) => batch.lookup(q));
  tool("research_add", "Adds one entry to the journal, about one or more items. llacer decides whether it's added by itself or waits for the user.", addInput, (a) => batch.add(a));
  tool("research_skip", "These items aren't worth an entry, or are in the journal already.", { refs, note: z.string().max(200).optional() }, (a) => batch.skip(a.refs, a.note));
  if (batch.open) {
    tool("research_open", `The text of one email thread of this batch, when its preview isn't enough. At most ${MAX_OPENS} in a batch.`, { ref: z.string().max(1200) }, (a) => batch.read(a.ref));
  }
  if (batch.window) {
    tool("research_seen", "Which of these refs haven't been reviewed yet.", { refs }, (a) => batch.seen(a.refs));
    tool("research_done", "The dates you were given are gone through, or as far as you got. Call it last.", {
      complete: z.boolean(), reached: z.string().optional().describe("Not complete: the date you got back to"), nothing_older: z.boolean().optional(),
    }, (a) => batch.finish(a));
  }
  return server;
}
