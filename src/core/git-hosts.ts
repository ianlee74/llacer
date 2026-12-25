// Reading the user's own commits from a hosting account, for research. GitHub.com is the only host now;
// another one is another GitHost.
//
// This is the only code that gets the token. It goes to one origin, with GET, to the few paths below,
// and redirects are followed only to those. What GitHub answers is cut down here to dates and first
// message lines, and nothing `fetch` says about a failure is passed on: errors have llacer's own words.

export interface HostRepo {
  id: number;
  owner: string;
  name: string;
  private: boolean;
  fork: boolean;
  archived: boolean;
  /** When something was last pushed to it. */
  pushed?: string;
  /** Its default branch. */
  branch?: string;
}

export interface HostCommit {
  sha: string;
  /** The author's date (ISO). */
  date: string;
  /** The message's first line. */
  subject: string;
}

/**
 * refused: the token isn't accepted. limited: too many requests, until `until`. unreachable: no answer
 * worth anything. denied: not this one thing. empty: a repository without a commit.
 */
export type HostProblem = "refused" | "limited" | "unreachable" | "denied" | "empty";

export class HostError extends Error {
  kind: HostProblem;
  /** limited: when to try again (ms). */
  until?: number;
  constructor(kind: HostProblem, message: string, until?: number) {
    super(message);
    this.kind = kind;
    this.until = until;
  }
}

/** One token's view of a host. */
export interface GitHost {
  /** The account's login. */
  whoAmI(signal?: AbortSignal): Promise<string>;
  /** Every repository the token reaches. */
  repos(signal?: AbortSignal): Promise<HostRepo[]>;
  /** The commits by `login` on a repository's default branch, without merges. */
  commits(repo: Pick<HostRepo, "owner" | "name">, login: string, since?: Date, signal?: AbortSignal): Promise<HostCommit[]>;
  /** When the token stops working (ISO), if an answer said so. */
  readonly expires?: string;
}

const API = "https://api.github.com";
/** All that's ever asked for. The last one is where GitHub sends a renamed repository's requests, and its further pages. */
const PATHS = [/^\/user$/, /^\/user\/repos$/, /^\/repos\/[^/]+\/[^/]+\/commits$/, /^\/repositories\/\d+\/commits$/];
const TIMEOUT_MS = 30_000;
const MAX_PAGES = 5_000;

export interface GitHubOptions {
  /** Tests only: a stand-in for api.github.com. */
  base?: string;
  timeoutMs?: number;
  retryMs?: number;
  now?: () => number;
}

export class GitHub implements GitHost {
  #token: string; // not a plain field: nothing that prints or serializes this shows it
  #o: GitHubOptions;
  #origin: string;
  expires?: string;

  constructor(token: string, o: GitHubOptions = {}) {
    this.#token = token;
    this.#o = o;
    this.#origin = new URL(o.base ?? API).origin;
  }

  async whoAmI(signal?: AbortSignal): Promise<string> {
    const { data } = await this.#get("/user", signal);
    if (typeof data?.login !== "string" || !data.login) throw unreadable();
    return data.login;
  }

  async repos(signal?: AbortSignal): Promise<HostRepo[]> {
    const out = new Map<number, HostRepo>();
    for await (const r of this.#pages("/user/repos?per_page=100&sort=full_name", signal)) {
      if (!Number.isSafeInteger(r?.id) || typeof r.name !== "string" || typeof r.owner?.login !== "string") continue;
      out.set(r.id, {
        id: r.id, owner: r.owner.login, name: r.name, private: !!r.private, fork: !!r.fork, archived: !!r.archived,
        pushed: text(r.pushed_at), branch: text(r.default_branch),
      });
    }
    return [...out.values()];
  }

  async commits(repo: Pick<HostRepo, "owner" | "name">, login: string, since?: Date, signal?: AbortSignal): Promise<HostCommit[]> {
    const q = new URLSearchParams({ author: login, per_page: "100", ...(since ? { since: since.toISOString() } : {}) });
    const out: HostCommit[] = [];
    try {
      for await (const c of this.#pages(`/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/commits?${q}`, signal)) {
        const date = c?.commit?.author?.date;
        if (typeof c?.sha !== "string" || typeof date !== "string" || isNaN(Date.parse(date)) || (Array.isArray(c.parents) && c.parents.length > 1)) continue;
        out.push({ sha: c.sha, date, subject: String(c.commit.message ?? "").split(/\r?\n/, 1)[0].trim() });
      }
    } catch (err) {
      if (!(err instanceof HostError && err.kind === "empty")) throw err;
    }
    return out;
  }

  /** Every item of a list, following GitHub's own links to the next page: a page may hold fewer than asked for. */
  async *#pages(first: string, signal?: AbortSignal): AsyncGenerator<any> {
    let at: string | undefined = first;
    for (let n = 0; at; n++) {
      if (n >= MAX_PAGES) throw unreadable();
      const got: { data: any; next?: string } = await this.#get(at, signal);
      if (!Array.isArray(got.data)) throw unreadable();
      yield* got.data;
      at = got.next;
    }
  }

  /** One retry when there's no usable answer; then it's given up. */
  async #get(where: string, signal?: AbortSignal): Promise<{ data: any; next?: string }> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.#ask(where, signal);
      } catch (err) {
        if (signal?.aborted) throw new HostError("unreachable", "Stopped.");
        if (!(err instanceof HostError)) throw unreachable();
        if (err.kind !== "unreachable" || attempt > 1) throw err;
      }
      await new Promise((r) => setTimeout(r, this.#o.retryMs ?? 1_000));
    }
  }

  async #ask(where: string, signal?: AbortSignal): Promise<{ data: any; next?: string }> {
    const time = AbortSignal.timeout(this.#o.timeoutMs ?? TIMEOUT_MS);
    const both = signal ? AbortSignal.any([signal, time]) : time;
    let url = this.#allowed(where);
    for (let hops = 0; hops < 4; hops++) {
      let res: Response;
      let data: any;
      try {
        res = await fetch(url, {
          method: "GET", redirect: "manual", signal: both,
          headers: { Authorization: `Bearer ${this.#token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "llacer" },
        });
        if (res.ok) data = await res.json();
        else await res.body?.cancel();
      } catch {
        throw unreachable(); // fetch's own words could name the address or a header
      }
      this.expires = expiry(res.headers.get("github-authentication-token-expiration")) ?? this.expires;
      if (res.ok) return { data, next: /<([^>]+)>;\s*rel="next"/.exec(res.headers.get("link") ?? "")?.[1] };
      if ([301, 302, 307, 308].includes(res.status)) {
        url = this.#allowed(res.headers.get("location") ?? "", url);
        continue;
      }
      throw this.#problem(res);
    }
    throw unreadable();
  }

  /** The address, when it's one llacer may send the token to. */
  #allowed(where: string, from: string = this.#origin): string {
    let url: URL;
    try { url = new URL(where, from); } catch { throw unreadable(); }
    if (url.origin !== this.#origin || url.username || url.password || !PATHS.some((p) => p.test(url.pathname))) {
      throw new HostError("denied", "GitHub pointed llacer to an address it doesn't use.");
    }
    return url.href;
  }

  #problem(res: Response): HostError {
    const { status, headers } = res;
    if (status === 401) return new HostError("refused", "GitHub doesn't accept this token.");
    const now = (this.#o.now ?? Date.now)();
    const wait = Number(headers.get("retry-after")), reset = Number(headers.get("x-ratelimit-reset"));
    if (status === 429 || (status === 403 && (headers.has("retry-after") || headers.get("x-ratelimit-remaining") === "0"))) {
      return new HostError("limited", "GitHub asked llacer to wait.", wait > 0 ? now + wait * 1_000 : reset * 1_000 > now ? reset * 1_000 : now + 60_000);
    }
    if (status === 409) return new HostError("empty", "This repository is empty.");
    if (status >= 500) return unreachable();
    return new HostError("denied", `GitHub answered ${status}.`);
  }
}

/** "2027-03-12 14:20:00 UTC", or with "-0500", as ISO. */
function expiry(header: string | null): string | undefined {
  const m = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) (?:UTC|([+-]\d\d):?(\d\d))$/.exec(header?.trim() ?? "");
  const at = m ? Date.parse(`${m[1]}T${m[2]}${m[3] ? `${m[3]}:${m[4]}` : "Z"}`) : NaN;
  return isNaN(at) ? undefined : new Date(at).toISOString();
}

const text = (v: unknown) => (typeof v === "string" && v ? v : undefined);
const unreachable = () => new HostError("unreachable", "Couldn't reach GitHub.");
const unreadable = () => new HostError("unreachable", "llacer couldn't read GitHub's answer.");
