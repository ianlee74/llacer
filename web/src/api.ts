// The browser side of the llacer API (src/server/server.ts).
import { CSRF_HEADER, type ContextResponse, type JobCreated, type JobEvent, type JobRequest } from "../../src/shared/api.ts";

export type { ContextResponse, JobEvent, JobMode } from "../../src/shared/api.ts";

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
  unlock: () => call<{ status: "unlocked" | "pending" }>("/api/unlock", { method: "POST" }),
  lock: () => call<{ unlocked: false }>("/api/lock", { method: "POST" }),
  send: (req: JobRequest) => call<JobCreated>("/api/jobs", { method: "POST", body: JSON.stringify(req) }),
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
