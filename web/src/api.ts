// The browser side of the llacer API (src/server/server.ts).
import {
  CSRF_HEADER, FIX_CLAUDE_CODE, type ContextResponse, type JobCreated, type JobEvent, type JobRequest, type Peek, type RefsResponse, type Suggestion,
} from "../../src/shared/api.ts";

export type { ContextResponse, JobEvent, JobMode, Peek, Suggestion, TurnUsage, VaultRef } from "../../src/shared/api.ts";

export { FIX_CLAUDE_CODE };

export class NotSignedIn extends Error {}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    ...init,
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...(init.method && init.method !== "GET" ? { [CSRF_HEADER]: "1" } : {}) },
  });
  if (res.status === 401) throw new NotSignedIn();
  const data = await res.json().catch(() => ({}));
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
