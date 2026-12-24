// The Projects view across several vaults: each /api/work/* request goes to the vaults it concerns
// and their answers are combined. Lists (today's log, projects, drafts, templates, to-dos) come
// from every selected vault, each item saying which vault it's in; a project, entry, draft or
// to-do is opened and changed in the vault that has it; something new goes to the vault of its
// project, else the one named (`vault`), else the default vault.
//
// Each vault answers with handleWork (work.ts), unchanged: a folder on this computer directly; a
// vault on another computer through its server (every request, as nothing of it is kept here).
// With one vault read, requests pass straight through and answers are exactly as before.
import { VaultSet, type Vault } from "../core/vaults.ts";
import { compareTodos, TODO_SORTS, type TodoSort } from "../core/todos.ts";
import { byDayTime, byMoment, byWhen, handleWork, type WorkReply, type WorkRequest } from "./work.ts";
import type { Reminder, TemplateInfo, TodayResponse, WorkDraft, WorkProject, WorkTodo } from "../shared/api.ts";
import { addDays } from "../core/time.ts";
import type { Calendar } from "./calendar.ts";

const ok = (data: unknown): WorkReply => ({ status: 200, data });
const fail = (status: number, error: string): WorkReply => ({ status, data: { error } });

export async function handleWorkAcross(vaults: VaultSet, selection: string[] | undefined, req: WorkRequest, calendar?: Calendar): Promise<WorkReply> {
  const picked = vaults.select(selection).filter((b) => vaults.isOpen(b.def.id))
    .sort((a, b) => Number(b.def.id === vaults.defaultId) - Number(a.def.id === vaults.defaultId));
  if (!picked.length) picked.push(vaults.default());
  // The body can be read once; every vault asked gets the same.
  let body: Promise<any> | null = null;
  const readBody = () => (body ??= req.body());
  const one = picked.length === 1;
  const r = await new Across(vaults, picked, { ...req, body: readBody }, one).route();
  // Calendar events belong to this server, not a vault: added once, after the vaults' answers are
  // merged (a vault on another computer never adds its server's).
  const p = req.path.split("/").filter(Boolean);
  if (calendar?.enabled && req.method === "GET" && p[0] === "today" && p.length === 1 && r.status === 200) {
    await withEvents(r.data as TodayResponse, calendar, req.query.get("scope") === "all" ? "all" : "work");
  }
  return r;
}

/**
 * Adds the calendar's events to a day's reminders, with the same days as to-do reminders: Work,
 * that day; Today (scope=all), that day through two days ahead. A calendar that can't be read
 * leaves the reminders as they were.
 */
async function withEvents(day: TodayResponse, calendar: Calendar, scope: "work" | "all"): Promise<void> {
  const to = scope === "all" ? addDays(day.date, 2) : day.date;
  const events = await calendar.events(day.date, to).catch(() => []);
  day.reminders.push(...events.map((e): Reminder => ({
    kind: "event", id: `event:${e.uid}:${e.start}:${e.day}`, title: e.title, due: e.day, time: e.time, end: e.end, location: e.location,
  })));
  day.reminders.sort(byWhen);
}

/** Tags an item with its vault (only when several are read). */
type Tagged<T> = T & { vault?: string };

class Across {
  private vaults: VaultSet;
  private picked: Vault[];
  private req: WorkRequest;
  private one: boolean;

  constructor(vaults: VaultSet, picked: Vault[], req: WorkRequest, one: boolean) {
    this.vaults = vaults;
    this.picked = picked;
    this.req = req;
    this.one = one;
  }

  /** One vault's answer to a request (default: this one). */
  private async ask(b: Vault, over: Partial<WorkRequest> = {}): Promise<WorkReply> {
    const given = { ...this.req, ...over };
    // `vault` picks where a request goes; the vault itself never sees it.
    const r: WorkRequest = { ...given, body: async () => { const b = await given.body(); if (b && typeof b === "object" && "vault" in b) { const { vault: _, ...rest } = b; return rest; } return b; } };
    if (!this.vaults.isRemote(b.def.id)) return handleWork(b.local, r);
    try {
      return await this.vaults.remote(b.def.id).forward<WorkReply>("work", { method: r.method, path: r.path, query: r.query.toString(), body: r.method === "GET" || r.method === "DELETE" ? undefined : await r.body() });
    } catch (err: any) {
      return fail(err.status ?? 502, err.message);
    }
  }

  private tag<T extends object>(b: Vault, x: T): Tagged<T> {
    return this.one ? x : { ...x, vault: b.def.id };
  }

  private async all(over: Partial<WorkRequest> = {}): Promise<{ vault: Vault; reply: WorkReply }[]> {
    return Promise.all(this.picked.map(async (vault) => ({ vault, reply: await this.ask(vault, over) })));
  }

  /** The vault a write names (`vault` in the body or the query), if any. */
  private async named(): Promise<Vault | undefined> {
    const id = this.req.query.get("vault") ?? (["POST", "PUT", "PATCH"].includes(this.req.method) ? (await this.req.body())?.vault : undefined);
    if (typeof id !== "string" || !id) return undefined;
    if (!this.vaults.has(id)) throw new RouteError(400, `No vault "${id}".`);
    await this.vaults.open([this.vaults.get(id)]);
    return this.vaults.get(id);
  }

  /** The vault with a project (a selected one first, the default vault first among them). */
  private projectVault(slug: string | undefined): Vault | undefined {
    if (!slug) return undefined;
    const isProject = (b: Vault) => this.vaults.isOpen(b.def.id) && b.reader.getTopic(slug)?.meta.type === "projects";
    return this.picked.find(isProject) ?? this.vaults.openVaults().find(isProject);
  }

  private async entryVault(id: string): Promise<Vault | undefined> {
    const all = [...this.picked, ...this.vaults.openVaults().filter((b) => !this.picked.includes(b))];
    return all.find((b) => b.reader.getEntry(id))
      ?? (await firstAsync(all, async (b) => (await b.reader.listPrivateStubs().catch(() => [])).some((x) => x.id === id)));
  }

  /** A vault's own list of something (drafts, templates): asked the way the view asks it. */
  private async listed<T>(b: Vault, path: string): Promise<T[]> {
    const r = await this.ask(b, { method: "GET", path, query: new URLSearchParams(), body: async () => ({}) });
    return r.status === 200 ? ((r.data as { items: T[] }).items ?? []) : [];
  }

  private async draftVault(id: string): Promise<Vault | undefined> {
    return firstAsync(this.picked, async (b) => (await this.listed<WorkDraft>(b, "/drafts")).some((d) => d.id === id));
  }

  private async todoVault(id: string): Promise<Vault | undefined> {
    return firstAsync(this.picked, async (b) => (await b.reader.todos.all()).some((t) => t.meta.id === id));
  }

  private async templateVault(slug: string): Promise<Vault | undefined> {
    return firstAsync(this.picked, async (b) => (await this.listed<TemplateInfo>(b, "/templates")).some((t) => t.slug === slug && !t.builtin));
  }

  /** Something new: the vault named, else its project's, else the default vault. */
  private async newIn(project?: unknown): Promise<Vault> {
    return (await this.named()) ?? this.projectVault(typeof project === "string" ? project : undefined) ?? this.picked[0];
  }

  /** Passes a request to one vault, tagging the item it answers with. */
  private async to(b: Vault | undefined, over: Partial<WorkRequest> = {}): Promise<WorkReply> {
    const r = await this.ask(b ?? this.picked[0], over);
    return r.status < 300 && r.data && typeof r.data === "object" && !Array.isArray(r.data) && !("items" in (r.data as object))
      ? { ...r, data: this.tag(b ?? this.picked[0], r.data as object) } : r;
  }

  async route(): Promise<WorkReply> {
    try {
      return await this.dispatch();
    } catch (err) {
      if (err instanceof RouteError) return fail(err.status, err.message);
      throw err;
    }
  }

  private async dispatch(): Promise<WorkReply> {
    const { method, path: p, query } = this.req;
    const GET = method === "GET", POST = method === "POST";
    if (this.one && !(await this.named())) return this.ask(this.picked[0]);
    const seg = p.split("/").filter(Boolean).map((s) => decodeURIComponent(s));
    const [a, b, c] = seg;

    if (GET && a === "today" && !b) return this.today();

    if (a === "projects") {
      if (GET && !b) {
        const lists = await this.all();
        const items = lists.flatMap(({ vault, reply }) => reply.status === 200 ? (reply.data as { items: WorkProject[] }).items.map((x) => this.tag(vault, x)) : []);
        items.sort((x, y) => Number(y.status === "active") - Number(x.status === "active") || (y.last ?? "").localeCompare(x.last ?? "") || x.title.localeCompare(y.title));
        return ok({ items });
      }
      if (POST && !b) return this.to(await this.newIn());
      if (b) return this.to((await this.named()) ?? this.projectVault(b));
    }

    // One in the trash is in no vault's list: the vault that has it there takes it back.
    if (a === "entries" && b && c === "restore" && !(await this.named()) && !(await this.entryVault(b))) {
      let r: WorkReply = fail(404, "Not found.");
      for (const vault of this.picked) {
        r = await this.to(vault);
        if (r.status !== 404 && r.status !== 423) return r;
      }
      return r;
    }
    if (a === "entries" && b) return this.to((await this.named()) ?? (await this.entryVault(b)));

    if (a === "drafts") {
      if (GET && !b) {
        const items = (await this.all()).flatMap(({ vault, reply }) => reply.status === 200 ? (reply.data as { items: WorkDraft[] }).items.map((d) => this.tag(vault, d)) : []);
        return ok({ items: items.sort((x, y) => x.started.localeCompare(y.started)) });
      }
      if (POST && !b) return this.to(await this.newIn((await this.req.body())?.project));
      if (b) {
        const from = await this.draftVault(b);
        if (!from) return fail(404, "Not found.");
        // A project in another vault: the draft moves there (it becomes that vault's entry).
        if (method === "PUT" && !c) {
          const patch = await this.req.body();
          const to = this.projectVault(typeof patch?.project === "string" && patch.project ? patch.project : undefined);
          if (to && to.def.id !== from.def.id) return this.moveDraft(b, from, to, patch);
        }
        return this.to(from);
      }
    }

    if (a === "templates") {
      if (GET && !b) {
        const seen = new Set<string>();
        const items: Tagged<TemplateInfo>[] = [];
        for (const { vault, reply } of await this.all()) {
          if (reply.status !== 200) continue;
          for (const t of (reply.data as { items: TemplateInfo[] }).items) {
            if (seen.has(t.slug)) continue; // the default vault's own wins, then built-ins
            seen.add(t.slug);
            items.push(t.builtin ? t : this.tag(vault, t));
          }
        }
        return ok({ items: items.sort((x, y) => x.name.localeCompare(y.name)) });
      }
      if (POST && !b) return this.to(await this.newIn((await this.req.body())?.project));
      if (b) return this.to((await this.named()) ?? (await this.templateVault(b)));
    }

    if (a === "todos") {
      if (GET && !b) return this.todos();
      if (POST && !b) return this.to(await this.newIn((await this.req.body())?.project));
      if (POST && b === "order") {
        // The user's order is kept per vault: each vault orders its own.
        const body = await this.req.body();
        const ids: string[] = (body?.ids ?? []).map(String);
        const groups = new Map<Vault, string[]>();
        for (const id of ids) {
          const owner = await this.todoVault(id);
          if (owner) groups.set(owner, [...(groups.get(owner) ?? []), id]);
        }
        for (const [owner, list] of groups) {
          const r = await this.ask(owner, { body: async () => ({ ids: list, in_place: !!body?.in_place }) });
          if (r.status >= 300) return r;
        }
        return ok({ ids });
      }
      if (b) {
        const owner = await this.todoVault(b);
        if (!owner) return fail(404, "Not found.");
        return this.to(owner);
      }
    }
    return fail(404, "Not found.");
  }

  /** Today across the vaults: one log in time order, with each vault's drafts, reminders and to-dos. */
  private async today(): Promise<WorkReply> {
    const days = await this.all();
    const good = days.filter((d) => d.reply.status === 200);
    if (!good.length) return days[0].reply;
    const first = good[0].reply.data as TodayResponse;
    const merged: TodayResponse = { date: first.date, entries: [], drafts: [], reminders: [], todos: [], more: [], later: [], locked: false, has_private: false, moments: [], unsplit: [] };
    for (const { vault, reply } of good) {
      const d = reply.data as TodayResponse;
      merged.entries.push(...d.entries.map((e) => this.tag(vault, e)));
      merged.drafts.push(...d.drafts.map((x) => this.tag(vault, x)));
      merged.reminders.push(...d.reminders.map((r) => this.tag(vault, r)));
      merged.todos.push(...d.todos.map((t) => this.tag(vault, t)));
      merged.more.push(...d.more.map((m) => this.tag(vault, m)));
      merged.later.push(...(d.later ?? []).map((t) => this.tag(vault, t)));
      merged.locked ||= d.locked;
      merged.has_private ||= d.has_private === true; // yes or no for all of them, not whose (an older llacer elsewhere doesn't say)
      merged.moments.push(...(d.moments ?? []).map((x) => this.tag(vault, x)));
      merged.unsplit.push(...(d.unsplit ?? []).map((x) => this.tag(vault, x)));
    }
    merged.moments.sort(byMoment);
    merged.unsplit.sort((x, y) => x.occurred.localeCompare(y.occurred));
    merged.entries.sort(byDayTime(merged.date));
    merged.drafts.sort((x, y) => x.started.localeCompare(y.started));
    merged.reminders.sort(byWhen);
    merged.more.sort((x, y) => y.count - x.count);
    return ok(merged);
  }

  /** To-dos across the vaults: the user's order per vault (default vault first), otherwise one list in the sort's order. */
  private async todos(): Promise<WorkReply> {
    const project = this.req.query.get("project") || undefined;
    const sort = (this.req.query.get("sort") ?? "order") as TodoSort;
    if (!(TODO_SORTS as readonly string[]).includes(sort)) return fail(400, "Bad sort.");
    const asked = project ? this.picked.filter((b) => b.local.getTopic(project)?.meta.type === "projects") : this.picked;
    if (!asked.length) return fail(404, `No project "${project}".`);
    // A page from several vaults: each one's first offset+limit, merged, then the page cut from that.
    const limit = Math.min(500, Number(this.req.query.get("limit")) || 200), offset = Math.max(0, Number(this.req.query.get("offset")) || 0);
    const query = new URLSearchParams(this.req.query);
    query.set("limit", String(offset + limit));
    query.delete("offset");
    const replies = await Promise.all(asked.map(async (vault) => ({ vault, reply: await this.ask(vault, this.one ? {} : { query }) })));
    const bad = replies.find((r) => r.reply.status >= 300);
    if (bad && replies.length === 1) return bad.reply;
    let items: Tagged<WorkTodo>[] = [];
    let total = 0;
    for (const { vault, reply } of replies) {
      if (reply.status >= 300) continue;
      const d = reply.data as { items: WorkTodo[]; total: number };
      items.push(...d.items.map((t) => this.tag(vault, t)));
      total += d.total;
    }
    if (sort !== "order") items = items.sort(compareTodos(sort));
    if (this.one) return ok({ items, total });
    return ok({ items: items.slice(offset, offset + limit), total });
  }

  /** Moves a draft to another vault (its project's): a new draft there with the same text, then the old one goes. */
  private async moveDraft(id: string, from: Vault, to: Vault, patch: any): Promise<WorkReply> {
    const cur = await this.ask(from, { method: "GET", path: `/drafts/${encodeURIComponent(id)}` });
    if (cur.status !== 200) return cur;
    const d = cur.data as WorkDraft;
    const made = await this.ask(to, { method: "POST", path: "/drafts", body: async () => ({ title: d.title, type: d.type, project: patch.project, view: d.view }) });
    if (made.status !== 200) return made;
    const next = made.data as WorkDraft;
    const saved = await this.ask(to, {
      method: "PUT", path: `/drafts/${encodeURIComponent(next.id)}`,
      body: async () => ({ title: patch.title ?? d.title, type: patch.type ?? d.type, view: patch.view ?? d.view, conversation: patch.conversation ?? d.conversation, body: patch.body ?? d.body, started: patch.started ?? d.started, expected_rev: next.rev }),
    });
    if (saved.status !== 200) return saved;
    await this.ask(from, { method: "DELETE", path: `/drafts/${encodeURIComponent(id)}` });
    return ok({ ...this.tag(to, saved.data as WorkDraft), moved_from: id });
  }
}

class RouteError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function firstAsync<T>(items: T[], test: (x: T) => Promise<boolean>): Promise<T | undefined> {
  for (const x of items) if (await test(x).catch(() => false)) return x;
  return undefined;
}
