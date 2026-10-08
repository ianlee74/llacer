// The browser side of the llacer API (src/server/server.ts).
import {
  CSRF_HEADER, FIX_CLAUDE_CODE, type AuthState, type ContextResponse, type DateResponse, type EntryRecord, type GraphResponse, type JobCreated, type JobEvent,
  type JobRequest, type PathResponse, type Peek, type RefsResponse, type RiverResponse, type RiverYearResponse, type SearchResponse, type Suggestion, type TopicRecord,
} from "../../src/shared/api.ts";
import { startAuthentication, startRegistration } from "@simplewebauthn/browser";

export type {
  Access, AuthState, ContextResponse, DateResponse, EntryRecord, ExploreItem, ExploreStream, GraphEdge, GraphNode, GraphResponse, JobEvent, JobMode, PathResponse,
  Peek, RiverResponse, RiverYearResponse, SearchHit, SearchResponse, StreamCounts, Suggestion, TopicRecord, TurnUsage, VaultRef,
} from "../../src/shared/api.ts";
export { EXPLORE_STREAMS } from "../../src/shared/api.ts";

export { FIX_CLAUDE_CODE };

export class NotSignedIn extends Error {}
/** A remote unlock needs a passkey check from the last minute first. */
export class PasskeyNeeded extends Error {}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    ...init,
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...(init.method && init.method !== "GET" ? { [CSRF_HEADER]: "1" } : {}) },
  });
  if (res.status === 401) throw new NotSignedIn();
  const data = await res.json().catch(() => ({}));
  if (data.passkey_needed) throw new PasskeyNeeded(data.error);
  if (!res.ok) throw new Error(data.error ?? `llacer answered ${res.status}`);
  return data as T;
}

export const api = {
  context: () => call<ContextResponse>("/api/context"),
  /** Unlocks with the vault passphrase typed into the web app. */
  unlock: (passphrase: string) => call<{ status: "unlocked"; ttl_minutes: number }>("/api/unlock", { method: "POST", body: JSON.stringify({ passphrase }) }),
  lock: () => call<{ unlocked: false }>("/api/lock", { method: "POST" }),
  send: (req: JobRequest) => call<JobCreated>("/api/jobs", { method: "POST", body: JSON.stringify(req) }),
  suggestions: () => call<{ items: Suggestion[] }>("/api/suggestions"),
  refs: (topics: string[], entries: string[]) =>
    call<RefsResponse>(`/api/refs?topics=${topics.map(encodeURIComponent).join(",")}&entries=${entries.map(encodeURIComponent).join(",")}`),
  peek: (ref: string) => call<Peek>(`/api/peek?ref=${encodeURIComponent(ref)}`),
  auth: () => call<AuthState>("/api/auth"),
  explore: {
    river: () => call<RiverResponse>("/api/explore/river"),
    year: (year: number) => call<RiverYearResponse>(`/api/explore/river/${year}`),
    date: (d: string) => call<DateResponse>(`/api/explore/date?d=${encodeURIComponent(d)}`),
    graph: () => call<GraphResponse>("/api/explore/graph"),
    path: (from: string, to: string) => call<PathResponse>(`/api/explore/path?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
    topic: (slug: string) => call<TopicRecord>(`/api/explore/topic/${encodeURIComponent(slug)}`),
    entry: (id: string) => call<EntryRecord>(`/api/explore/entry/${encodeURIComponent(id)}`),
    search: (q: string) => call<SearchResponse>(`/api/explore/search?q=${encodeURIComponent(q)}`),
  },
  signOut: () => call<{ ok: true }>("/api/auth/signout", { method: "POST" }),
};

const post = <T>(path: string, data: unknown = {}) => call<T>(path, { method: "POST", body: JSON.stringify(data) });

/** Turns the browser's passkey errors into something to show. */
function passkeyError(err: unknown): Error {
  const e = err as Error;
  if (e.name === "NotAllowedError") return new Error("The passkey check was cancelled or timed out. Try again.");
  if (e.name === "InvalidStateError") return new Error("This device already has a passkey for llacer. Sign in with it instead.");
  return e;
}

/**
 * Passkey ceremonies. The options are fetched ahead (`prepare*`) so the browser's passkey sheet
 * opens straight from the tap: some browsers refuse it after a network wait.
 */
export const passkeys = {
  supported: () => typeof window !== "undefined" && "PublicKeyCredential" in window,
  prepareSignIn: () => post<Parameters<typeof startAuthentication>[0]["optionsJSON"]>("/api/auth/signin/options"),
  /** Signs in, or (signed in already) renews the check a remote unlock needs. */
  async signIn(optionsJSON: Parameters<typeof startAuthentication>[0]["optionsJSON"]): Promise<void> {
    let response;
    try {
      response = await startAuthentication({ optionsJSON });
    } catch (err) {
      throw passkeyError(err);
    }
    await post("/api/auth/signin/verify", { response });
  },
  /** The options, and the name `brain passkey add --name` gave, if any. */
  prepareEnroll: (token: string) => post<{ options: Parameters<typeof startRegistration>[0]["optionsJSON"]; name?: string }>("/api/auth/enroll/options", { token }),
  async enroll(token: string, optionsJSON: Parameters<typeof startRegistration>[0]["optionsJSON"], name: string): Promise<void> {
    let response;
    try {
      response = await startRegistration({ optionsJSON });
    } catch (err) {
      throw passkeyError(err);
    }
    await post("/api/auth/enroll/verify", { token, response, name });
  },
};

/** Follows a job's events until it ends. Returns a function that stops listening. */
export function follow(jobId: string, onEvent: (e: JobEvent) => void, onEnd: () => void): () => void {
  const source = new EventSource(`/api/jobs/${encodeURIComponent(jobId)}/stream`);
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    source.close();
    onEnd();
  };
  source.onmessage = (m) => onEvent(JSON.parse(m.data) as JobEvent);
  source.addEventListener("end", end);
  source.onerror = end;
  return end;
}
