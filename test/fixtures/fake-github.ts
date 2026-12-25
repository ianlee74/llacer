// A stand-in for api.github.com on 127.0.0.1: /user, /user/repos and a repository's commits, in small
// pages, for invented people. It writes down what's asked, and can be told to fail.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { GitHub, type GitHubOptions } from "../../src/core/git-hosts.ts";

export interface FakeCommit { sha: string; date: string; message: string; author?: string | null; parents?: number; noAuthor?: boolean; /** When it was committed; default: `date`. */ committed?: string }
export interface FakeRepo { id: number; owner: string; name: string; private?: boolean; fork?: boolean; archived?: boolean; pushed?: string; branch?: string; commits: FakeCommit[]; empty?: boolean }
export interface Fault { path: RegExp; status: number; headers?: Record<string, string>; /** Answers normally after this many. */ times?: number; /** Never answers. */ hang?: boolean }

let made = 0;
/** A token as GitHub makes them, but not one of GitHub's. */
export const fakeToken = (label: string) => `github_pat_${label}_${"0".repeat(20)}${++made}`;
export const sha = (n: number | string) => String(n).padStart(40, "a");

export class FakeGitHub {
  repos: FakeRepo[] = [];
  /** Token → who has it, and which repositories it reaches (default: all). */
  tokens = new Map<string, { login: string; repos?: number[] }>();
  faults: Fault[] = [];
  expires: string | undefined;
  pageSize = 2;
  /** "GET /user/repos?…", in order. */
  asked: string[] = [];
  /** The Authorization headers that came in. */
  auth = new Set<string>();
  origin = "";
  private server = createServer((req, res) => this.answer(req, res));

  async start(): Promise<this> {
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", r));
    this.origin = `http://127.0.0.1:${(this.server.address() as any).port}`;
    return this;
  }
  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((r) => this.server.close(r));
  }

  host = (token: string, o: GitHubOptions = {}) => new GitHub(token, { base: this.origin, retryMs: 1, ...o });
  /** The commit lists asked for, as "owner/name" (or the id, after a redirect), since the last call. */
  commitsAsked(): string[] {
    const out = this.asked.flatMap((a) => /^GET \/(?:repos|repositories)\/(.+?)\/commits/.exec(a)?.[1] ?? []);
    this.asked = [];
    return out;
  }

  private answer(req: IncomingMessage, res: ServerResponse): void {
    this.asked.push(`${req.method} ${req.url}`);
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1] ?? "";
    this.auth.add(token);
    const url = new URL(req.url!, this.origin);
    const send = (status: number, data: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { "Content-Type": "application/json", ...(this.expires ? { "github-authentication-token-expiration": this.expires } : {}), ...headers });
      res.end(JSON.stringify(data));
    };
    const fault = this.faults.find((f) => f.path.test(req.url!) && (f.times === undefined || f.times-- > 0));
    if (fault?.hang) return;
    if (fault) return send(fault.status, { message: `fault, asked with ${token}` }, fault.headers);
    const who = this.tokens.get(token);
    if (!who) return send(401, { message: "Bad credentials" });
    const list = (items: unknown[]) => {
      const page = Number(url.searchParams.get("page") ?? 1);
      const next = new URL(url);
      next.searchParams.set("page", String(page + 1));
      send(200, items.slice((page - 1) * this.pageSize, page * this.pageSize), page * this.pageSize < items.length ? { link: `<${next.href}>; rel="next"` } : {});
    };
    if (url.pathname === "/user") return send(200, { login: who.login, email: "maya@example.com" });
    const reach = this.repos.filter((r) => !who.repos || who.repos.includes(r.id));
    if (url.pathname === "/user/repos") {
      return list(reach.map((r) => ({
        id: r.id, name: r.name, owner: { login: r.owner }, private: !!r.private, fork: !!r.fork, archived: !!r.archived, pushed_at: r.pushed ?? "2026-01-01T00:00:00Z", default_branch: r.branch ?? "main", description: "not kept",
      })));
    }
    const m = /^\/(?:repos\/([^/]+)\/([^/]+)|repositories\/(\d+))\/commits$/.exec(url.pathname);
    const repo = m && reach.find((r) => (m[3] ? r.id === Number(m[3]) : r.owner === m[1] && r.name === m[2]));
    if (!repo) return send(404, { message: "Not Found" });
    if (repo.empty) return send(409, { message: "Git Repository is empty." });
    const since = url.searchParams.get("since"), author = url.searchParams.get("author");
    list(repo.commits.filter((c) => (c.author === undefined ? who.login : c.author) === author && (!since || (c.committed ?? c.date) >= since)).map((c) => ({
      sha: c.sha, html_url: "https://example.com/not-kept", author: c.author === null ? null : { login: author }, parents: Array.from({ length: c.parents ?? 1 }, () => ({})),
      commit: { message: c.message, author: c.noAuthor ? null : { name: "Maya Ortiz", email: "maya@example.com", date: c.date }, committer: { date: c.committed ?? c.date } }, files: [{ patch: "not kept" }],
    })));
  }
}
