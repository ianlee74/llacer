// Builders for the API's shapes, with invented data only (no real people, places or vault content).
// Typed against src/shared/api.ts, so a change there breaks the typecheck, not the tests silently.
import type { JobCreated, ProjectHub, UnlockResponse, WorkDraft, WorkEntry, WorkProject, WorkTodo } from "../../src/shared/api.ts";

export const entry = (o: Partial<WorkEntry> = {}): WorkEntry => ({
  id: "2026-03-04-kickoff",
  title: "Kickoff with Maya Ortiz",
  occurred: "2026-03-04T09:30",
  project: "northwind-labs",
  type: "meeting",
  tags: ["planning"],
  body: "Met **Maya Ortiz** about the Northwind Labs roadmap.",
  updated: "2026-03-04T10:00:00.000Z",
  rev: "rev-1",
  ...o,
});

export const todo = (o: Partial<WorkTodo> = {}): WorkTodo => ({
  id: "todo-1",
  todo_type: "task",
  status: "open",
  title: "Send the roadmap to Priya Raman",
  created: "2026-03-04T10:00:00.000Z",
  ...o,
});

export const project = (o: Partial<WorkProject> = {}): WorkProject => ({
  slug: "northwind-labs",
  title: "Northwind Labs",
  status: "active",
  entries: 12,
  last: "2026-03-04",
  open_todos: 3,
  ...o,
});

export const projects = (): WorkProject[] => [
  project(),
  project({ slug: "garden-shed", title: "Garden shed", entries: 4, open_todos: 1 }),
];

export const hub = (o: Partial<ProjectHub> = {}): ProjectHub => ({
  slug: "northwind-labs",
  title: "Northwind Labs",
  status: "active",
  summary: "Building the **Northwind Labs** field app with Maya Ortiz.",
  started: "2026-01-12",
  last: "2026-03-04",
  entries: 12,
  weeks: [
    { week: "2026-02-16", count: 1 },
    { week: "2026-02-23", count: 0 },
    { week: "2026-03-02", count: 3 },
  ],
  recent: [entry({ id: "2026-03-04-kickoff", excerpt: "Roadmap agreed." })],
  decisions: [entry({ id: "2026-02-20-stack", title: "Pick the app stack", type: "decision" })],
  open_todos: 3,
  people: [{ slug: "maya-ortiz", title: "Maya Ortiz", count: 5 }],
  related: [{ slug: "garden-shed", title: "Garden shed", type: "projects", count: 1 }],
  pages: [
    { slug: "goals", title: "Goals", order: 0, created: "2026-01-12", updated: "2026-02-01" },
    { slug: "risks", title: "Risks", order: 1, created: "2026-01-15", updated: "2026-02-10" },
  ],
  locked: false,
  ...o,
});

export const draft = (o: Partial<WorkDraft> = {}): WorkDraft => ({
  id: "draft-1",
  title: "Standup notes",
  type: "standup",
  project: "northwind-labs",
  started: "2026-03-05T09:00",
  saved: "2026-03-05T09:05",
  body: "Theo finished the login screen.",
  rev: "draft-rev-1",
  ...o,
});

export const unlocked = (o: Partial<UnlockResponse> = {}): UnlockResponse => ({
  status: "unlocked",
  ttl_minutes: 30,
  ...o,
});

export const jobCreated = (o: Partial<JobCreated> = {}): JobCreated => ({
  id: "job-1",
  conversation: "conv-1",
  engine: { ok: true, id: "claude-code", online: true },
  created: Date.parse("2026-03-05T12:00:00.000Z"),
  attempt: 1,
  ...o,
});
