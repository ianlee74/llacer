// The GitHub accounts research reads the user's commits through: connecting them, what of them is
// read, and a cache of the commits (dates and first message lines) in the app folder's research-git/.
//
// Which accounts there are belongs to a vault on this PC (research.json, through a Store); each has a
// random id, its token in a file of its own (credentials.ts), and its cache in a folder of its own.
// A run brings the cache up to date once, some repositories at a time, and scans read the cache.
import { randomBytes } from "node:crypto";
import { readdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { deleteCredential, readCredential, saveCredential } from "../core/credentials.ts";
import { GitHub, HostError, type GitHost, type HostRepo } from "../core/git-hosts.ts";
import type { AccountRepo } from "../core/research.ts";
import { atomicWrite } from "../core/util.ts";
import { GIT_CHOICES, type GitChoice, type ResearchGitAccount, type ResearchGitChoices, type ResearchGitRepos } from "../shared/api.ts";

const DAY_MS = 86_400_000;
/** A merge can bring in commits this much older than the last look. */
const OVERLAP_MS = 90 * DAY_MS;
/** Everything is read again this often. */
const FULL_MS = 30 * DAY_MS;
/** Repositories read before the run looks up again (Pause, Stop, its lock). */
const CHUNK = 10;

/** A connection, as research.json has it. */
export interface GitConnection {
  id: string;
  host: "github";
  login: string;
  added: string;
  expires?: string;
  expired?: true;
  /** By owner, in lower case. */
  owners?: Record<string, GitChoice>;
  /** By repository id. */
  repos?: Record<string, GitChoice>;
}

/** Where one vault's connections are kept. `edit` returns nothing when a connection is gone. */
export interface Store {
  read(): Promise<GitConnection[]>;
  edit(change: (all: GitConnection[]) => GitConnection[] | void): Promise<void>;
}

/** A repository in an account's list; `was`: its names before ("owner/name"). */
interface Listed extends HostRepo { was?: string[] }
interface List { synced?: true; repos: Listed[] }
/** One repository's commits: [sha, date, first line]. `at` and `full`: when the last look, and the last at everything, began. */
interface Cache { id: number; names: string[]; login: string; pushed?: string; branch?: string; at: number; full: number; commits: [string, string, string][] }

export class GitAccountError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

interface Job { c: GitConnection; host: GitHost; repo: Listed }
interface Sync { run: string; jobs: Job[]; done: number; total: number; problems: string[]; denied: Map<string, number>; stopped: Set<string> }
export interface SyncStep { finished: boolean; done: number; total: number; problems: string[] }

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const own = <T>(o: Record<string, T> | undefined, k: string): T | undefined => (o && Object.hasOwn(o, k) ? o[k] : undefined);
const credential = (id: string) => `github-${id}`;
const plural = (n: number) => `${n} ${n === 1 ? "repository" : "repositories"}`;
const STRICT: GitChoice[] = ["include", "high", "off"];
const strictest = (all: GitChoice[]) => STRICT[Math.max(...all.map((c) => STRICT.indexOf(c)))];

export class GitAccounts {
  private at: () => string;
  private host: (token: string) => GitHost;
  private now: () => number;
  private lists = new Map<string, List>();
  /** Disconnected: nothing more is written for them. */
  private gone = new Set<string>();
  private writes: Promise<unknown> = Promise.resolve();
  private current: Sync | null = null;
  private read: { of: string; repos: AccountRepo[] } | null = null;

  /** `dir`: the app folder's research-git. */
  constructor(o: { dir: () => string; host?: (token: string) => GitHost; now?: () => number }) {
    this.at = o.dir;
    this.host = o.host ?? ((token) => new GitHub(token));
    this.now = o.now ?? Date.now;
  }

  private get dir(): string { return this.at(); }

  // --- Connecting -------------------------------------------------------------------------------
  private async look(given: unknown): Promise<{ token: string; login: string; repos: HostRepo[]; expires?: string }> {
    const token = typeof given === "string" ? given.trim() : "";
    if (/^gh[a-z]_/i.test(token) || /^[0-9a-f]{40}$/i.test(token)) throw new GitAccountError("That token can usually change your repositories. Make a fine-grained one, which starts with github_pat_.");
    if (!/^github_pat_\w{10,400}$/.test(token)) throw new GitAccountError("That isn't a GitHub token. It starts with github_pat_.");
    const host = this.host(token);
    try {
      const login = await host.whoAmI();
      const repos = await host.repos();
      if (!repos.length) throw new GitAccountError("This token can't see any repositories. Check its repository access; an organization may have to approve it first.");
      return { token, login, repos, expires: host.expires };
    } catch (err) {
      if (!(err instanceof HostError)) throw err;
      // Not a 5xx: to the web app those say that llacer itself can't be reached.
      if (err.kind === "limited") throw new GitAccountError(`GitHub asked llacer to wait until ${clock(err.until!)}. Try again then.`, 409);
      if (err.kind === "unreachable") throw new GitAccountError("Couldn't reach GitHub. Try again.", 409);
      throw new GitAccountError("GitHub doesn't accept this token. Check that you copied all of it and that it hasn't expired.");
    }
  }

  async connect(store: Store, given: unknown): Promise<void> {
    const { token, login, repos, expires } = await this.look(given);
    const id = randomBytes(8).toString("hex");
    try {
      await saveCredential(credential(id), token);
      await this.saveList(id, { repos });
      await store.edit((all) => { all.push({ id, host: "github", login, added: new Date(this.now()).toISOString(), expires }); });
    } catch (err) {
      await deleteCredential(credential(id)).catch(() => {});
      await rm(path.join(this.dir, id), { recursive: true, force: true }).catch(() => {});
      throw err;
    }
    this.read = null;
  }

  /** A new token for a connection: the same login, and for the same owner. */
  async reconnect(store: Store, id: string, given: unknown): Promise<void> {
    const c = await this.find(store, id);
    const { token, login, repos, expires } = await this.look(given);
    if (!same(login, c.login)) throw new GitAccountError(`That's a different account: ${login}, not ${c.login}. Connect it as a new account instead.`);
    const had = new Set((await this.list(id)).repos.map((r) => r.id));
    if (had.size && !repos.some((r) => had.has(r.id))) throw new GitAccountError("This token doesn't reach the repositories read here before. Make it for the same owner, or connect it as a new account.");
    await this.write(id, () => saveCredential(credential(id), token));
    await store.edit((all) => {
      const x = all.find((y) => y.id === id);
      if (x) { delete x.expired; x.expires = expires; }
    });
  }

  async disconnect(store: Store, id: string): Promise<void> {
    await this.find(store, id);
    this.gone.add(id);
    await store.edit((all) => all.filter((c) => c.id !== id));
    await this.writes; // what was being written for it
    await deleteCredential(credential(id));
    await rm(path.join(this.dir, id), { recursive: true, force: true });
    this.lists.delete(id);
    this.read = null;
  }

  private async find(store: Store, id: string): Promise<GitConnection> {
    const c = (await store.read()).find((x) => x.id === id);
    if (!c) throw new GitAccountError("That account isn't connected.", 404);
    return c;
  }

  // --- What's kept ------------------------------------------------------------------------------
  /** One write at a time, and none for a connection that's gone. */
  private write(id: string, work: () => Promise<void>): Promise<void> {
    const run = this.writes.then(() => (this.gone.has(id) ? undefined : work()));
    this.writes = run.catch(() => {});
    return run;
  }

  private file(id: string, name: string | number) { return path.join(this.dir, id, `${name}.json`); }

  private async list(id: string): Promise<List> {
    let l = this.lists.get(id);
    if (!l) this.lists.set(id, (l = await readFile(this.file(id, "repos"), "utf8").then(JSON.parse).catch(() => ({ repos: [] })) as List));
    return l;
  }

  private saveList(id: string, l: List): Promise<void> {
    return this.write(id, async () => {
      await atomicWrite(this.file(id, "repos"), JSON.stringify(l), 0o600);
      this.lists.set(id, l);
    });
  }

  private cache(id: string, repo: number): Promise<Cache | undefined> {
    return readFile(this.file(id, repo), "utf8").then(JSON.parse).catch(() => undefined);
  }

  /** Forgets the commits of repositories that aren't read, or aren't listed any more. */
  private async prune(all: GitConnection[]): Promise<void> {
    const chosen = await this.chosen(all);
    for (const c of all) {
      const keep = new Set((await this.list(c.id)).repos.filter((r) => chosen.get(r.id)?.read !== "off").map((r) => `${r.id}.json`));
      for (const f of await readdir(path.join(this.dir, c.id)).catch(() => [])) {
        if (/^\d+\.json$/.test(f) && !keep.has(f)) await this.write(c.id, () => rm(path.join(this.dir, c.id, f), { force: true }));
      }
    }
  }

  // --- What to read -----------------------------------------------------------------------------
  private choice(c: GitConnection, r: HostRepo): { read: GitChoice; picked: boolean } {
    const picked = own(c.repos, String(r.id)) ?? own(c.owners, r.owner.toLowerCase());
    return { read: picked ?? (same(r.owner, c.login) ? "include" : "off"), picked: picked !== undefined };
  }

  /**
   * What's read of each repository, over all connections: the strictest of what the user chose, else
   * the default, which includes what's the user's own under any of their logins.
   */
  private async chosen(all: GitConnection[]): Promise<Map<number, { read: GitChoice; picked: boolean }>> {
    const by = new Map<number, { read: GitChoice; picked: boolean }[]>();
    for (const c of all) for (const r of (await this.list(c.id)).repos) by.set(r.id, [...(by.get(r.id) ?? []), this.choice(c, r)]);
    return new Map([...by].map(([id, cs]) => {
      const picks = cs.filter((x) => x.picked).map((x) => x.read);
      return [id, picks.length ? { read: strictest(picks), picked: true } : { read: cs.some((x) => x.read === "include") ? "include" : "off", picked: false }];
    }));
  }

  /** Sets choices: all of them, or (when something is wrong) none. */
  async choose(store: Store, id: string, given: ResearchGitChoices): Promise<void> {
    await this.find(store, id);
    const { repos } = await this.list(id);
    const known = { owners: new Set(repos.map((r) => r.owner.toLowerCase())), repos: new Set(repos.map((r) => String(r.id))) };
    const next: ["owners" | "repos", string, GitChoice | null][] = [];
    for (const kind of ["owners", "repos"] as const) {
      const part = given?.[kind];
      if (part === undefined) continue;
      if (!part || typeof part !== "object" || Array.isArray(part)) throw new GitAccountError(`${kind} must be an object.`);
      for (const [name, choice] of Object.entries(part)) {
        const key = name.toLowerCase();
        if (!known[kind].has(key)) throw new GitAccountError(`This account doesn't list ${name.slice(0, 100)}.`);
        if (choice !== null && !GIT_CHOICES.includes(choice)) throw new GitAccountError(`A choice is ${GIT_CHOICES.join(", ")} or null.`);
        next.push([kind, key, choice]);
      }
    }
    await store.edit((all) => {
      const c = all.find((x) => x.id === id);
      if (!c) return;
      for (const [kind, key, choice] of next) {
        if (choice === null) delete c[kind]?.[key];
        else (c[kind] ??= {})[key] = choice;
      }
    });
    this.read = null;
    await this.prune(await store.read());
  }

  /** The owners and repositories of a connection, for the page they're chosen on. */
  async repos(store: Store, id: string): Promise<ResearchGitRepos> {
    const c = await this.find(store, id);
    const owners = new Map<string, ResearchGitRepos["owners"][number]>();
    for (const r of (await this.list(id)).repos.toSorted((a, b) => a.name.localeCompare(b.name))) {
      const key = r.owner.toLowerCase(), you = same(r.owner, c.login);
      let o = owners.get(key);
      if (!o) owners.set(key, (o = { owner: r.owner, ...(you ? { you: true as const } : {}), choice: own(c.owners, key) ?? (you ? "include" : "off"), picked: own(c.owners, key) !== undefined, repos: [] }));
      o.repos.push({
        id: String(r.id), name: r.name, ...(r.private ? { private: true as const } : {}), ...(r.fork ? { fork: true as const } : {}), ...(r.archived ? { archived: true as const } : {}),
        choice: own(c.repos, String(r.id)) ?? null,
      });
    }
    return { login: c.login, owners: [...owners.values()].sort((a, b) => Number(!!b.you) - Number(!!a.you) || a.owner.localeCompare(b.owner)) };
  }

  /** The connections, as Settings and the Research tab show them. */
  async view(all: GitConnection[]): Promise<ResearchGitAccount[]> {
    const chosen = await this.chosen(all);
    return Promise.all(all.map(async (c): Promise<ResearchGitAccount> => {
      const l = await this.list(c.id);
      const out = l.repos.filter((r) => chosen.get(r.id)?.read === "off");
      const names = new Map(l.repos.map((r) => [r.owner.toLowerCase(), r.owner]));
      return {
        id: c.id, login: c.login, state: c.expired ? "expired" : "ok", ...(c.expires ? { expires: c.expires } : {}),
        owners: [...names.values()].sort((a, b) => Number(same(b, c.login)) - Number(same(a, c.login)) || a.localeCompare(b)),
        read: l.repos.length - out.length, left_out: out.length,
        ...(out.length && out.every((r) => !chosen.get(r.id)!.picked) ? { undecided: true as const } : {}), ...(l.synced ? { synced: true as const } : {}),
      };
    }));
  }

  /** What to call a connection where two have one login: "maya-ortiz · northwind-labs". */
  async nameOf(c: GitConnection, all: GitConnection[]): Promise<string> {
    if (all.filter((x) => same(x.login, c.login)).length < 2) return c.login;
    const owners = (await this.view([c]))[0].owners;
    return [c.login, owners.length > 2 ? `${owners[0]} and ${owners.length - 1} more` : owners.join(", ")].filter(Boolean).join(" · ");
  }

  // --- Reading ----------------------------------------------------------------------------------
  /**
   * Brings the cache up to date, for one run: some repositories, then it returns, to be called again
   * until it's finished. It never throws for what's wrong with an account: `problems` says it, and
   * what was read before is still used. Throws only when `signal` stops it.
   */
  async sync(store: Store, run: string, o: { signal?: AbortSignal; onProgress?: (done: number, total: number) => void } = {}): Promise<SyncStep> {
    if (this.current?.run !== run) this.current = await this.plan(store, run, o.signal);
    const s = this.current;
    for (let n = 0; n < CHUNK && s.jobs.length; n++) {
      const { c, host, repo } = s.jobs[0];
      o.signal?.throwIfAborted();
      if (!s.stopped.has(c.login.toLowerCase()) && !this.gone.has(c.id)) await this.fetch(store, s, c, host, repo, o.signal);
      s.jobs.shift();
      o.onProgress?.(++s.done, s.total);
    }
    this.read = null;
    const finished = !s.jobs.length;
    const problems = [...s.problems];
    if (finished) {
      const all = await store.read();
      for (const [id, n] of s.denied) {
        const c = all.find((x) => x.id === id);
        if (c) problems.push(`${plural(n)} couldn't be read through ${await this.nameOf(c, all)}.`);
      }
    }
    return { finished, done: s.done, total: s.total, problems: [...new Set(problems)] };
  }

  /** Lists the repositories, and says which to look at. */
  private async plan(store: Store, run: string, signal?: AbortSignal): Promise<Sync> {
    const s: Sync = { run, jobs: [], done: 0, total: 0, problems: [], denied: new Map(), stopped: new Set() };
    const hosts = new Map<string, GitHost>();
    for (const c of await store.read()) {
      signal?.throwIfAborted();
      if (c.expired || s.stopped.has(c.login.toLowerCase())) continue;
      const token = await readCredential(credential(c.id));
      if (!token) { await this.expire(store, c.id); continue; }
      const host = this.host(token);
      try {
        const repos = await host.repos(signal);
        const before = new Map((await this.list(c.id)).repos.map((r) => [r.id, r]));
        await this.saveList(c.id, { synced: true, repos: repos.map((r) => {
          const old = before.get(r.id);
          const was = old ? [...new Set([`${old.owner}/${old.name}`, ...(old.was ?? [])])].filter((n) => !same(n, `${r.owner}/${r.name}`)) : [];
          return { ...r, ...(was.length ? { was } : {}) };
        }) });
        if (host.expires && host.expires !== c.expires) await this.patch(store, c.id, { expires: host.expires });
        hosts.set(c.id, host);
      } catch (err) {
        signal?.throwIfAborted();
        await this.trouble(store, s, c, err, true);
      }
    }
    const all = await store.read();
    await this.prune(all);
    const chosen = await this.chosen(all);
    const taken = new Set<string>(); // one login reads a repository once, through whichever connection lists it first
    for (const c of all) {
      const host = hosts.get(c.id);
      for (const repo of host ? (await this.list(c.id)).repos : []) {
        const key = `${c.login.toLowerCase()} ${repo.id}`;
        if (chosen.get(repo.id)?.read === "off" || taken.has(key)) continue;
        taken.add(key);
        s.jobs.push({ c, host: host!, repo });
      }
    }
    s.total = s.jobs.length;
    return s;
  }

  /** Reads what's new in one repository, if anything may be. The cache is replaced only once all of it is read. */
  private async fetch(store: Store, s: Sync, c: GitConnection, host: GitHost, repo: Listed, signal?: AbortSignal): Promise<void> {
    const old = await this.cache(c.id, repo.id);
    const at = this.now();
    const full = !old || old.branch !== repo.branch || !same(old.login, c.login) || at - old.full > FULL_MS;
    if (!full && old.pushed === repo.pushed) return;
    try {
      const got = await host.commits(repo, c.login, full ? undefined : new Date(old.at - OVERLAP_MS), signal);
      const commits = new Map((full ? [] : old.commits).map((x) => [x[0], x]));
      for (const x of got) commits.set(x.sha, [x.sha, x.date, x.subject]);
      const next: Cache = {
        id: repo.id, names: [`${repo.owner}/${repo.name}`, ...(repo.was ?? [])], login: c.login, pushed: repo.pushed, branch: repo.branch, at, full: full ? at : old.full, commits: [...commits.values()],
      };
      await this.write(c.id, () => atomicWrite(this.file(c.id, repo.id), JSON.stringify(next), 0o600));
    } catch (err) {
      signal?.throwIfAborted();
      await this.trouble(store, s, c, err, false);
    }
  }

  private async trouble(store: Store, s: Sync, c: GitConnection, err: unknown, listing: boolean): Promise<void> {
    if (!(err instanceof HostError)) throw err;
    if (err.kind === "refused") {
      await this.expire(store, c.id);
      // Another token of the same login may still work.
      s.total -= s.jobs.length;
      s.jobs = s.jobs.filter((j, i) => i === 0 || j.c.id !== c.id);
      s.total += s.jobs.length;
    } else if (err.kind === "limited") {
      s.stopped.add(c.login.toLowerCase()); // GitHub counts by account, not by token
      s.problems.push(`GitHub asked llacer to wait until ${clock(err.until!)}. The other repositories are read next time.`);
    } else if (err.kind === "unreachable") {
      s.problems.push("Couldn't reach GitHub. What was read before is still used.");
      for (const x of await store.read()) s.stopped.add(x.login.toLowerCase());
    } else if (listing) s.problems.push(`GitHub didn't list the repositories of ${await this.nameOf(c, await store.read())}. What was read before is still used.`);
    else s.denied.set(c.id, (s.denied.get(c.id) ?? 0) + 1);
  }

  private expire(store: Store, id: string) { return this.patch(store, id, { expired: true }); }
  private patch(store: Store, id: string, p: Partial<GitConnection>): Promise<void> {
    return store.edit((all) => { const c = all.find((x) => x.id === id); if (c) Object.assign(c, p); });
  }

  /** Every listed repository, with the commits in the cache: what a scan takes. Makes no request. */
  async forScan(store: Store): Promise<AccountRepo[]> {
    const all = await store.read();
    const of = JSON.stringify(all);
    if (this.read?.of === of) return this.read.repos;
    const chosen = await this.chosen(all);
    const out = new Map<number, AccountRepo>();
    for (const c of all) {
      for (const r of (await this.list(c.id)).repos) {
        const names = [`${r.owner}/${r.name}`, ...(r.was ?? [])].map((n) => `github.com/${n}`.toLowerCase());
        let x = out.get(r.id);
        if (!x) out.set(r.id, (x = { id: `github.com#${r.id}`, names: [], name: r.name, fork: r.fork, ...chosen.get(r.id)!, commits: [] }));
        x.names = [...new Set([...x.names, ...names])];
        if (x.read === "off") continue;
        const have = new Set(x.commits.map((y) => y.sha));
        for (const [sha, date, subject] of (await this.cache(c.id, r.id))?.commits ?? []) if (!have.has(sha)) x.commits.push({ sha, date, subject });
      }
    }
    const repos = [...out.values()];
    this.read = { of, repos };
    return repos;
  }

  /** The run is over: what was read into memory can go. */
  rest(): void {
    this.read = this.current = null;
  }
}

/** "2:20 PM" */
const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
