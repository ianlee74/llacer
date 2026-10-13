// The Projects view across several brains: each /api/work/* request goes to the brains it concerns
// and their answers are combined. Lists (today's log, projects, drafts, templates, to-dos) come
// from every selected brain, each item saying which brain it's in; a project, entry, draft or
// to-do is opened and changed in the brain that has it; something new goes to the brain of its
// project, else the one named (`brain`), else the default brain.
//
// Each brain answers with handleWork (work.ts), unchanged: a folder on this computer directly; a
// brain on another computer through its server (every request, as nothing of it is kept here).
// With one brain read, requests pass straight through and answers are exactly as before.
import { BrainSet, type Brain } from "../core/brains.ts";
import { compareTodos, TODO_SORTS, type TodoSort } from "../core/todos.ts";
import { byWhen, handleWork, type WorkReply, type WorkRequest } from "./work.ts";
import type { TemplateInfo, TodayResponse, WorkDraft, WorkEntry, WorkProject, WorkTodo } from "../shared/api.ts";

const ok = (data: unknown): WorkReply => ({ status: 200, data });
const fail = (status: number, error: string): WorkReply => ({ status, data: { error } });

export async function handleWorkAcross(brains: BrainSet, selection: string[] | undefined, req: WorkRequest): Promise<WorkReply> {
  const picked = brains.select(selection).filter((b) => brains.isOpen(b.def.id))
    .sort((a, b) => Number(b.def.id === brains.defaultId) - Number(a.def.id === brains.defaultId));
  if (!picked.length) picked.push(brains.default());
  // The body can be read once; every brain asked gets the same.
  let body: Promise<any> | null = null;
  const readBody = () => (body ??= req.body());
  const one = picked.length === 1;
  return new Across(brains, picked, { ...req, body: readBody }, one).route();
}

/** Tags an item with its brain (only when several are read). */
type Tagged<T> = T & { brain?: string };

class Across {
  private brains: BrainSet;
  private picked: Brain[];
  private req: WorkRequest;
  private one: boolean;

  constructor(brains: BrainSet, picked: Brain[], req: WorkRequest, one: boolean) {
    this.brains = brains;
    this.picked = picked;
    this.req = req;
    this.one = one;
  }

  /** One brain's answer to a request (default: this one). */
  private async ask(b: Brain, over: Partial<WorkRequest> = {}): Promise<WorkReply> {
    const given = { ...this.req, ...over };
    // `brain` picks where a request goes; the brain itself never sees it.
    const r: WorkRequest = { ...given, body: async () => { const b = await given.body(); if (b && typeof b === "object" && "brain" in b) { const { brain: _, ...rest } = b; return rest; } return b; } };
    if (!this.brains.isRemote(b.def.id)) return handleWork(b.vault, r);
    try {
      return await this.brains.remote(b.def.id).forward<WorkReply>("work", { method: r.method, path: r.path, query: r.query.toString(), body: r.method === "GET" || r.method === "DELETE" ? undefined : await r.body() });
    } catch (err: any) {
      return fail(err.status ?? 502, err.message);
    }
  }

  private tag<T extends object>(b: Brain, x: T): Tagged<T> {
    return this.one ? x : { ...x, brain: b.def.id };
  }

  private async all(over: Partial<WorkRequest> = {}): Promise<{ brain: Brain; reply: WorkReply }[]> {
    return Promise.all(this.picked.map(async (brain) => ({ brain, reply: await this.ask(brain, over) })));
  }

  /** The brain a write names (`brain` in the body or the query), if any. */
  private async named(): Promise<Brain | undefined> {
    const id = this.req.query.get("brain") ?? (["POST", "PUT", "PATCH"].includes(this.req.method) ? (await this.req.body())?.brain : undefined);
    if (typeof id !== "string" || !id) return undefined;
    if (!this.brains.has(id)) throw new RouteError(400, `No brain "${id}".`);
    await this.brains.open([this.brains.get(id)]);
    return this.brains.get(id);
  }

  /** The brain with a project (a selected one first, the default brain first among them). */
  private projectBrain(slug: string | undefined): Brain | undefined {
    if (!slug) return undefined;
    const isProject = (b: Brain) => this.brains.isOpen(b.def.id) && b.reader.getTopic(slug)?.meta.type === "projects";
    return this.picked.find(isProject) ?? this.brains.openBrains().find(isProject);
  }

  private async entryBrain(id: string): Promise<Brain | undefined> {
    const all = [...this.picked, ...this.brains.openBrains().filter((b) => !this.picked.includes(b))];
    return all.find((b) => b.reader.getEntry(id))
      ?? (await firstAsync(all, async (b) => (await b.reader.listPrivateStubs().catch(() => [])).some((x) => x.id === id)));
  }

  /** A brain's own list of something (drafts, templates): asked the way the view asks it. */
  private async listed<T>(b: Brain, path: string): Promise<T[]> {
    const r = await this.ask(b, { method: "GET", path, query: new URLSearchParams(), body: async () => ({}) });
    return r.status === 200 ? ((r.data as { items: T[] }).items ?? []) : [];
  }

  private async draftBrain(id: string): Promise<Brain | undefined> {
    return firstAsync(this.picked, async (b) => (await this.listed<WorkDraft>(b, "/drafts")).some((d) => d.id === id));
  }

  private async todoBrain(id: string): Promise<Brain | undefined> {
    return firstAsync(this.picked, async (b) => (await b.reader.todos.all()).some((t) => t.meta.id === id));
  }

  private async templateBrain(slug: string): Promise<Brain | undefined> {
    return firstAsync(this.picked, async (b) => (await this.listed<TemplateInfo>(b, "/templates")).some((t) => t.slug === slug && !t.builtin));
  }

  /** Something new: the brain named, else its project's, else the default brain. */
  private async newIn(project?: unknown): Promise<Brain> {
    return (await this.named()) ?? this.projectBrain(typeof project === "string" ? project : undefined) ?? this.picked[0];
  }

  /** Passes a request to one brain, tagging the item it answers with. */
  private async to(b: Brain | undefined, over: Partial<WorkRequest> = {}): Promise<WorkReply> {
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
        const items = lists.flatMap(({ brain, reply }) => reply.status === 200 ? (reply.data as { items: WorkProject[] }).items.map((x) => this.tag(brain, x)) : []);
        items.sort((x, y) => Number(y.status === "active") - Number(x.status === "active") || (y.last ?? "").localeCompare(x.last ?? "") || x.title.localeCompare(y.title));
        return ok({ items });
      }
      if (POST && !b) return this.to(await this.newIn());
      if (b) return this.to((await this.named()) ?? this.projectBrain(b));
    }

    if (a === "entries" && b) return this.to((await this.named()) ?? (await this.entryBrain(b)));

    if (a === "drafts") {
      if (GET && !b) {
        const items = (await this.all()).flatMap(({ brain, reply }) => reply.status === 200 ? (reply.data as { items: WorkDraft[] }).items.map((d) => this.tag(brain, d)) : []);
        return ok({ items: items.sort((x, y) => x.started.localeCompare(y.started)) });
      }
      if (POST && !b) return this.to(await this.newIn((await this.req.body())?.project));
      if (b) {
        const from = await this.draftBrain(b);
        if (!from) return fail(404, "Not found.");
        // A project in another brain: the draft moves there (it becomes that brain's entry).
        if (method === "PUT" && !c) {
          const patch = await this.req.body();
          const to = this.projectBrain(typeof patch?.project === "string" && patch.project ? patch.project : undefined);
          if (to && to.def.id !== from.def.id) return this.moveDraft(b, from, to, patch);
        }
        return this.to(from);
      }
    }

    if (a === "templates") {
      if (GET && !b) {
        const seen = new Set<string>();
        const items: Tagged<TemplateInfo>[] = [];
        for (const { brain, reply } of await this.all()) {
          if (reply.status !== 200) continue;
          for (const t of (reply.data as { items: TemplateInfo[] }).items) {
            if (seen.has(t.slug)) continue; // the default brain's own wins, then built-ins
            seen.add(t.slug);
            items.push(t.builtin ? t : this.tag(brain, t));
          }
        }
        return ok({ items: items.sort((x, y) => x.name.localeCompare(y.name)) });
      }
      if (POST && !b) return this.to(await this.newIn((await this.req.body())?.project));
      if (b) return this.to((await this.named()) ?? (await this.templateBrain(b)));
    }

    if (a === "todos") {
      if (GET && !b) return this.todos();
      if (POST && !b) return this.to(await this.newIn((await this.req.body())?.project));
      if (POST && b === "order") {
        // The user's order is kept per brain: each brain orders its own.
        const ids: string[] = ((await this.req.body())?.ids ?? []).map(String);
        const groups = new Map<Brain, string[]>();
        for (const id of ids) {
          const owner = await this.todoBrain(id);
          if (owner) groups.set(owner, [...(groups.get(owner) ?? []), id]);
        }
        for (const [owner, list] of groups) {
          const r = await this.ask(owner, { body: async () => ({ ids: list }) });
          if (r.status >= 300) return r;
        }
        return ok({ ids });
      }
      if (b) {
        const owner = await this.todoBrain(b);
        if (!owner) return fail(404, "Not found.");
        return this.to(owner);
      }
    }
    return fail(404, "Not found.");
  }

  /** Today across the brains: one log in time order, with each brain's drafts, reminders and to-dos. */
  private async today(): Promise<WorkReply> {
    const days = await this.all();
    const good = days.filter((d) => d.reply.status === 200);
    if (!good.length) return days[0].reply;
    const first = good[0].reply.data as TodayResponse;
    const merged: TodayResponse = { date: first.date, entries: [], drafts: [], reminders: [], todos: [], more: [], later: [], locked: false };
    for (const { brain, reply } of good) {
      const d = reply.data as TodayResponse;
      merged.entries.push(...d.entries.map((e) => this.tag(brain, e)));
      merged.drafts.push(...d.drafts.map((x) => this.tag(brain, x)));
      merged.reminders.push(...d.reminders.map((r) => this.tag(brain, r)));
      merged.todos.push(...d.todos.map((t) => this.tag(brain, t)));
      merged.more.push(...d.more.map((m) => this.tag(brain, m)));
      merged.later.push(...(d.later ?? []).map((t) => this.tag(brain, t)));
      merged.locked ||= d.locked;
    }
    merged.entries.sort((x: WorkEntry, y: WorkEntry) => x.occurred.localeCompare(y.occurred));
    merged.drafts.sort((x, y) => x.started.localeCompare(y.started));
    merged.reminders.sort(byWhen);
    merged.more.sort((x, y) => y.count - x.count);
    return ok(merged);
  }

  /** To-dos across the brains: the user's order per brain (default brain first), otherwise one list in the sort's order. */
  private async todos(): Promise<WorkReply> {
    const project = this.req.query.get("project") || undefined;
    const sort = (this.req.query.get("sort") ?? "order") as TodoSort;
    if (!(TODO_SORTS as readonly string[]).includes(sort)) return fail(400, "Bad sort.");
    const asked = project ? this.picked.filter((b) => b.vault.getTopic(project)?.meta.type === "projects") : this.picked;
    if (!asked.length) return fail(404, `No project "${project}".`);
    const replies = await Promise.all(asked.map(async (brain) => ({ brain, reply: await this.ask(brain) })));
    const bad = replies.find((r) => r.reply.status >= 300);
    if (bad && replies.length === 1) return bad.reply;
    let items: Tagged<WorkTodo>[] = [];
    let total = 0;
    for (const { brain, reply } of replies) {
      if (reply.status >= 300) continue;
      const d = reply.data as { items: WorkTodo[]; total: number };
      items.push(...d.items.map((t) => this.tag(brain, t)));
      total += d.total;
    }
    if (sort !== "order") items = items.sort(compareTodos(sort));
    const limit = Math.min(500, Number(this.req.query.get("limit")) || 200);
    return ok({ items: items.slice(0, limit), total });
  }

  /** Moves a draft to another brain (its project's): a new draft there with the same text, then the old one goes. */
  private async moveDraft(id: string, from: Brain, to: Brain, patch: any): Promise<WorkReply> {
    const cur = await this.ask(from, { method: "GET", path: `/drafts/${encodeURIComponent(id)}` });
    if (cur.status !== 200) return cur;
    const d = cur.data as WorkDraft;
    const made = await this.ask(to, { method: "POST", path: "/drafts", body: async () => ({ title: d.title, type: d.type, project: patch.project, view: d.view }) });
    if (made.status !== 200) return made;
    const next = made.data as WorkDraft;
    const saved = await this.ask(to, {
      method: "PUT", path: `/drafts/${encodeURIComponent(next.id)}`,
      body: async () => ({ title: patch.title ?? d.title, type: patch.type ?? d.type, view: patch.view ?? d.view, conversation: patch.conversation ?? d.conversation, body: patch.body ?? d.body, expected_rev: next.rev }),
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
