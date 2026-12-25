// Stands in for Google in tests: a `fetch` that signs people in and answers what src/server/google.ts
// asks, from invented mail, events and people. Nothing here touches the network.
import type { SecretBox } from "../../src/core/secret-box.ts";
import { SCOPES } from "../../src/server/account-api.ts";

export const CLIENT = { id: "1234-maya.apps.googleusercontent.com", secret: "GOCSPX-invented" };
/** Quick, and a sealed value never shows what's in it. */
export const box: SecretBox = { encrypted: true, seal: async (t) => `box:${Buffer.from(t).toString("base64")}`, open: async (s) => Buffer.from(s.slice(4), "base64").toString() };

export interface Mail { id: string; at: number; subject: string; from?: string; snippet?: string; text?: string; labels?: string[] }

const b64 = (v: string) => Buffer.from(v).toString("base64url");

export class FakeGoogle {
  /** Who signs in. */
  sub = "1001";
  email = "maya@example.com";
  /** What they allow (null: all that's asked). */
  granted: string[] | null = null;
  mail: Mail[] = [];
  events: any[] = [];
  people: any[] = [];
  /** Everything asked, tokens left out. */
  asked: { method: string; url: URL; form?: URLSearchParams }[] = [];
  /** Refuses the token requests with this error. */
  tokenError: string | null = null;
  /** Answers a read with this status instead. */
  fail: (url: URL) => number | undefined = () => undefined;
  private count = 0;
  /** The codes a browser would come back with, and the challenge and scopes that go with each. */
  private codes = new Map<string, { challenge: string; scope: string; client: string; redirect: string }>();

  /** What the user does in the browser: signs in at the address llacer gave, and comes back. */
  signIn(address: string): URL {
    const q = new URL(address).searchParams;
    const code = `code-${++this.count}`;
    this.codes.set(code, { challenge: q.get("code_challenge")!, scope: this.granted ? ["openid", "email", ...this.granted].join(" ") : q.get("scope")!, client: q.get("client_id")!, redirect: q.get("redirect_uri")! });
    const back = new URL(q.get("redirect_uri")!);
    back.search = String(new URLSearchParams({ state: q.get("state")!, code }));
    return back;
  }

  fetch = (async (address: string, init: RequestInit = {}) => {
    const url = new URL(address), method = init.method ?? "GET";
    const form = init.body ? new URLSearchParams(String(init.body)) : undefined;
    this.asked.push({ method, url, form });
    const reply = (status: number, data: unknown) => new Response(JSON.stringify(data), { status });
    if (url.pathname === "/revoke") return reply(200, {});
    if (url.pathname === "/token") return this.tokenError ? reply(400, { error: this.tokenError }) : reply(...await this.token(form!));
    if (!/^Bearer access-\d+$/.test(new Headers(init.headers).get("authorization") ?? "")) return reply(401, {});
    const status = this.fail(url);
    return status ? reply(status, {}) : reply(...this.read(url));
  }) as typeof fetch;

  private async token(form: URLSearchParams): Promise<[number, unknown]> {
    const access_token = `access-${++this.count}`;
    if (form.get("grant_type") === "refresh_token") return [200, { access_token, expires_in: 3600 }];
    const c = this.codes.get(form.get("code")!);
    this.codes.delete(form.get("code")!);
    const challenge = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(form.get("code_verifier") ?? ""))).toString("base64url");
    if (!c || c.challenge !== challenge || c.client !== form.get("client_id") || c.redirect !== form.get("redirect_uri")) return [400, { error: "invalid_grant" }];
    const claims = { iss: "https://accounts.google.com", aud: c.client, sub: this.sub, email: this.email };
    return [200, { access_token, expires_in: 3600, refresh_token: `refresh-${this.count}`, scope: c.scope, id_token: `${b64("{}")}.${b64(JSON.stringify(claims))}.sig` }];
  }

  private read(url: URL): [number, unknown] {
    const q = url.searchParams, p = url.pathname;
    /** A page of a list, two at most whatever is asked for, so everything has to follow the pages. */
    const page = (list: string, all: unknown[], size = 2): [number, unknown] => {
      const at = Number(q.get("pageToken") ?? 0);
      return [200, { [list]: all.slice(at, at + size), ...(at + size < all.length ? { nextPageToken: String(at + size) } : {}) }];
    };
    if (p === "/gmail/v1/users/me/threads") {
      const after = Number(/after:(\d+)/.exec(q.get("q") ?? "")?.[1] ?? 0) * 1000, before = Number(/before:(\d+)/.exec(q.get("q") ?? "")?.[1] ?? Infinity) * 1000;
      return page("threads", this.mail.filter((m) => m.at >= after && m.at < before).sort((a, b) => b.at - a.at).map(({ id }) => ({ id })), 25);
    }
    if (p.startsWith("/gmail/")) {
      const m = this.mail.find((x) => p.endsWith(`/threads/${x.id}`));
      if (!m) return [404, {}];
      const headers = [{ name: "Subject", value: m.subject }, { name: "From", value: m.from ?? "Theo Marsh <theo@example.com>" }, { name: "To", value: "maya@example.com" }];
      const body = q.get("format") === "full" ? { mimeType: "text/plain", body: { data: b64(m.text ?? "") } } : {};
      return [200, { id: m.id, messages: [{ id: `${m.id}-1`, internalDate: String(m.at), labelIds: m.labels ?? ["INBOX"], snippet: m.snippet ?? "", payload: { headers, ...body } }] }];
    }
    if (p === "/calendar/v3/users/me/calendarList") return page("items", [{ id: "maya@example.com", accessRole: "owner" }, { id: "holidays", accessRole: "reader" }, { id: "club", accessRole: "owner" }]);
    if (p.startsWith("/calendar/")) {
      const [, calendar, , id] = /\/calendars\/([^/]+)(\/events)\/?(.*)$/.exec(p)!;
      const mine = this.events.filter((e) => (e.calendar ?? "maya@example.com") === decodeURIComponent(calendar));
      if (id) return mine.some((e) => e.id === id || e.recurringEventId === id) ? [200, { id }] : [404, {}];
      const start = (e: any) => Date.parse(e.start.dateTime ?? `${e.start.date}T00:00:00`), end = (e: any) => (e.end ? Date.parse(e.end.dateTime ?? e.end.date) : start(e) + 1);
      return page("items", mine.filter((e) => end(e) > Date.parse(q.get("timeMin") ?? "1970-01-01") && start(e) < Date.parse(q.get("timeMax")!)).sort((a, b) => start(a) - start(b)));
    }
    if (p === "/v1/contactGroups") return page("contactGroups", [{ resourceName: "contactGroups/myContacts", name: "myContacts" }, { resourceName: "contactGroups/book", name: "Book Club" }, { resourceName: "contactGroups/x", name: "Chess Club" }]);
    if (p === "/v1/people/me/connections") return page("connections", this.people);
    return [404, {}];
  }

  /** The reads of one kind, by a part of the path. */
  reads(part: string): URL[] {
    return this.asked.filter((a) => a.method === "GET" && a.url.pathname.includes(part)).map((a) => a.url);
  }
}

export const ALL = Object.values(SCOPES.google.services) as string[];
