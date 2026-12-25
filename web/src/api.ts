// The browser side of the llacer API (src/server/server.ts).
import {
  CSRF_HEADER, FIX_CLAUDE_CODE, type AuthState, type VaultsResponse, type LinkCreated, type LinksResponse, type UnlockResponse, type ContextResponse, type ConversationDoc, type ConversationInfo, type DateResponse, type EntryRecord, type FamilyTreeResponse, type GraphResponse, type JobCreated, type JobEvent, type JobState,
  type JobRequest, type PasskeyLink, type PathResponse, type PeopleResponse, type Peek, type PlacesResponse, type TagMerge, type TagsResponse, type TimelineResponse, type RefsResponse, type RiverResponse, type RiverYearResponse, type SearchResponse, type SpineResponse, type Suggestion, type TopicRecord,
  type ProjectHub, type ProjectPageDoc, type PageInfo, type TemplateInfo, type TodayResponse, type VersionInfo, type WorkDraft, type WorkEntry, type WorkProject, type WorkTodo,
  type ContactPatch, type ContactUpdate, type PasskeySetupStep, type PasskeyUnlockState,
  type FoodDetailResponse, type FoodListItem, type FoodPatch, type HealthDayResponse, type HealthGoalsResponse, type HealthTrendsResponse,
} from "../../src/shared/api.ts";
import type { LoggedDraft, LoggedPreview } from "../../src/shared/logged.ts";
import { startAuthentication, startRegistration } from "@simplewebauthn/browser";

export type { ContactAddress, ContactCard, ContactDate, ContactIdNumber, ContactPatch, ContactRelation, ContactUpdate, ContactValue, Employment } from "../../src/shared/api.ts";
export type {
  Access, AuthState, EntryFacts, RefsResponse, VaultStatus, VaultsResponse, LinkCreated, LinkInfo, LinksResponse, ContextResponse, ConversationDoc, ConversationInfo, ConversationTurn, DateResponse, EntryRecord, ExploreItem, FamilyLinkView, FamilyPerson, FamilyTreeResponse, ExploreStream, GraphEdge, GraphNode, GraphResponse, JobEvent, PathResponse,
  Opening, Peek, PeopleCircle, PeopleEntry, PeoplePerson, PeopleResponse, RiverGapTodo, RiverMilestone, RiverResponse, RiverSpan, RiverYearResponse, SearchHit, SearchResponse, SpineResponse, SpineYear, StreamCounts, Suggestion, TopicRecord, TurnUsage, UnlockResponse, VaultRef,
  MapTiles, PasskeyUnlockState, PlaceInfo, PlacesResponse, RoleHistory, TagMerge, TagNode, TagsResponse, TimelineFacet, TimelineLensItem, TimelineResponse,
} from "../../src/shared/api.ts";
export { EXPLORE_STREAMS, PEOPLE_CIRCLES, PRIORITIES } from "../../src/shared/api.ts";
export type { FoodDetailResponse, FoodListItem, FoodPatch, HealthActivity, HealthDayResponse, HealthGoal, HealthGoalsResponse, HealthItem, HealthPhoto, HealthPlan, HealthPlansResponse, HealthTarget, HealthTrendsResponse, HealthWater, PhotoUploaded, PlanCheckBody, PlanDueItem, PlanDueResponse, PlanInputBody, PlanKind, PlanWeekday } from "../../src/shared/api.ts";
import type { HealthPlan, HealthPlansResponse, HealthWater, PlanCheckBody, PlanDueResponse, PlanInputBody } from "../../src/shared/api.ts";
import type { AboutResponse, AiSettings, AiSettingsPatch, DevicesResponse, ReminderSettings, StartupSettings, VoiceSettings } from "../../src/shared/api.ts";
export type { VoiceModel, VoiceSettings } from "../../src/shared/api.ts";
export type { AboutResponse, AiField, AiSetting, AiSettings, AiSettingsPatch, DevicesResponse, ReminderSettings, StartupSettings } from "../../src/shared/api.ts";
import type { AccountCheck, AccountConnectBody, AccountDisconnected, AccountProvider, AccountsResponse, CaptureResponse, ResearchGitChoices, ResearchGitRepos, ResearchPatch, ResearchView } from "../../src/shared/api.ts";
export type { AccountCheck, AccountDisconnected, AccountInfo, AccountSourceId, AccountsResponse, SignInState } from "../../src/shared/api.ts";
export type { GitChoice, ResearchFinding, ResearchGitAccount, ResearchGitChoices, ResearchGitRepos, ResearchPatch, ResearchRunSummary, ResearchSchedule, ResearchSource, ResearchSourceId, ResearchView } from "../../src/shared/api.ts";
export type {
  CaptureResponse, DayMoment, Priority, ProjectHub, ProjectPageDoc, PageInfo, Reminder, TemplateInfo, TodayResponse, UnsplitEntry, VersionInfo, WorkDraft, WorkEntry, WorkProject, WorkTodo,
} from "../../src/shared/api.ts";

export { FIX_CLAUDE_CODE };

export class NotSignedIn extends Error {}
/** A remote unlock needs a passkey check from the last minute first. */
export class PasskeyNeeded extends Error {}
/** A save lost a race: the text changed elsewhere since it was read. `rev` is the current version. */
export class Conflict extends Error {
  rev?: string;
  constructor(message: string, rev?: string) {
    super(message);
    this.rev = rev;
  }
}
/** It's private and the private tier is locked. */
export class Locked extends Error {}
/** llacer's server didn't answer: it's down, restarting, or the network dropped. Worth trying again. */
export class Unreachable extends Error {}
/** The server doesn't have it (404). */
export class NotFound extends Error {}

// The vaults this tab reads (null: the enabled ones), sent with every request. Kept for the tab only.
const VAULTS_KEY = "llacer.vaults";
let vaultSelection: string[] | null = (() => {
  try {
    const saved = JSON.parse(sessionStorage.getItem(VAULTS_KEY) ?? "null");
    return Array.isArray(saved) && saved.length ? saved.map(String) : null;
  } catch {
    return null;
  }
})();

export const getVaultSelection = () => vaultSelection;
export function setVaultSelection(ids: string[] | null): void {
  vaultSelection = ids?.length ? ids : null;
  try {
    if (vaultSelection) sessionStorage.setItem(VAULTS_KEY, JSON.stringify(vaultSelection));
    else sessionStorage.removeItem(VAULTS_KEY);
  } catch {
    // Storage blocked: the selection lasts until the page reloads.
  }
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      ...init,
      credentials: "same-origin",
      headers: {
        "Content-Type": init.body instanceof Int16Array ? "application/octet-stream" : "application/json",
        ...(init.method && init.method !== "GET" ? { [CSRF_HEADER]: "1" } : {}),
        ...(vaultSelection ? { "x-llacer-vaults": vaultSelection.join(",") } : {}),
      },
    });
  } catch {
    throw new Unreachable("Can't reach llacer.");
  }
  if (res.status === 401) throw new NotSignedIn();
  // A proxy in front of llacer answers for it while it's down.
  if (res.status === 502 || res.status === 503 || res.status === 504) throw new Unreachable("Can't reach llacer.");
  const data = await res.json().catch(() => ({}));
  // A vault this tab chose was removed (on the PC, or in another tab): go back to the enabled ones.
  if (res.status === 400 && vaultSelection && /^No vault /.test(data.error ?? "")) {
    setVaultSelection(null);
    return call<T>(path, init);
  }
  if (data.passkey_needed) throw new PasskeyNeeded(data.error);
  if (res.status === 409 && data.conflict) throw new Conflict(data.error, data.rev);
  if (res.status === 423) throw new Locked(data.error);
  if (res.status === 404) throw new NotFound(data.error ?? "Not found.");
  if (!res.ok) throw new Error(data.error ?? `llacer answered ${res.status}`);
  return data as T;
}

export const api = {
  context: () => call<ContextResponse>("/api/context"),
  /**
   * Unlocks with the vault passphrase typed into the web app: every locked vault it opens (or just
   * `vault`), then the vaults whose passphrases are remembered. `still_locked`: vaults with another
   * passphrase; with `remember`, the one typed for `vault` is kept for next time.
   */
  unlock: (passphrase: string, vault?: string, remember?: boolean) =>
    call<UnlockResponse>("/api/unlock", { method: "POST", body: JSON.stringify({ passphrase, vault, remember }) }),
  lock: (vault?: string) => call<{ unlocked: false }>("/api/lock", { method: "POST", body: JSON.stringify({ vault }) }),
  pushKey: () => call<{ public_key: string }>("/api/push"),
  pushSubscribe: (subscription: PushSubscriptionJSON) => call<{ subscribed: true }>("/api/push/subscribe", { method: "POST", body: JSON.stringify({ subscription }) }),
  pushUnsubscribe: (endpoint: string) => call<{ subscribed: false }>("/api/push/unsubscribe", { method: "POST", body: JSON.stringify({ endpoint }) }),
  pushTest: (endpoint: string) => call<{ sent: number }>("/api/push/test", { method: "POST", body: JSON.stringify({ endpoint }) }),
  /** The user is doing something: an unlock about to run out stays open. Use noteActivity(). */
  activity: () => call<{ ok: true }>("/api/activity", { method: "POST", body: "{}" }),
  vaults: {
    list: () => call<VaultsResponse>("/api/vaults"),
    /** Registers a vault folder (create: a new, empty vault there), or another computer's vault by its connection code (its passphrase, checked there, is remembered). This PC only. */
    add: (b: { path: string; name?: string; color?: string; create?: boolean; private?: boolean } | { code: string; name?: string; color?: string; passphrase?: string }) => send<VaultsResponse>("POST", "/api/vaults", b),
    /** Remembers a vault's passphrase (checked first) under the default vault's key, or forgets it. This PC only. */
    rememberPassphrase: (id: string, passphrase: string) => send<VaultsResponse>("POST", `/api/vaults/${enc(id)}/passphrase`, { passphrase }),
    forgetPassphrase: (id: string) => send<VaultsResponse>("DELETE", `/api/vaults/${enc(id)}/passphrase`),
    update: (id: string, patch: { name?: string; color?: string; enabled?: boolean }) => send<VaultsResponse>("PATCH", `/api/vaults/${enc(id)}`, patch),
    setDefault: (id: string) => send<VaultsResponse>("POST", `/api/vaults/${enc(id)}/default`, {}),
    /** Unregisters it; its files stay where they are. */
    remove: (id: string) => send<VaultsResponse>("DELETE", `/api/vaults/${enc(id)}`),
  },
  /** Connection codes for other computers' llacer to use this computer's vaults. This PC only. */
  links: {
    list: () => call<LinksResponse>("/api/links"),
    create: (b: { name: string; vault: string }) => send<LinkCreated>("POST", "/api/links", b),
    remove: (id: string) => send<LinksResponse>("DELETE", `/api/links/${enc(id)}`),
  },
  send: (req: JobRequest) => call<JobCreated>("/api/jobs", { method: "POST", body: JSON.stringify(req) }),
  /** A turn the server still has; null when it doesn't (it restarted, or the turn ended over an hour ago). */
  job: (id: string) => call<JobState>(`/api/jobs/${enc(id)}`).catch((err) => (err instanceof NotFound ? null : Promise.reject(err))),
  suggestions: () => call<{ items: Suggestion[] }>("/api/suggestions"),
  /** The Assistant's history (archived ones included; the list filters). */
  conversations: () => call<{ items: ConversationInfo[] }>("/api/conversations"),
  /** One conversation's turns. Throws Locked for a private one while locked. */
  conversation: (id: string) => call<ConversationDoc>(`/api/conversations/${encodeURIComponent(id)}`),
  archiveConversation: (id: string, archived: boolean) =>
    call<{ id: string; archived: boolean }>(`/api/conversations/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ archived }) }),
  /** Encrypts the conversation's history from now on (before its first message too). One way. */
  makeConversationPrivate: (id: string) =>
    call<{ id: string; private: true }>(`/api/conversations/${encodeURIComponent(id)}/private`, { method: "POST" }),
  deleteConversation: (id: string) => call<{ deleted: string }>(`/api/conversations/${encodeURIComponent(id)}`, { method: "DELETE" }),
  refs: (topics: string[], entries: string[]) =>
    call<RefsResponse>(`/api/refs?topics=${topics.map(encodeURIComponent).join(",")}&entries=${entries.map(encodeURIComponent).join(",")}`),
  peek: (ref: string) => call<Peek>(`/api/peek?ref=${encodeURIComponent(ref)}`),
  auth: () => call<AuthState>("/api/auth"),
  /** On the PC: a one-time link (and QR code) that adds a passkey on another device. Replaces the last one. */
  passkeyLink: (name?: string) => call<PasskeyLink>("/api/passkeys/link", { method: "POST", body: JSON.stringify({ name }) }),
  health: {
    day: (date: string) => call<HealthDayResponse>(`/api/health/day?d=${date}`),
    trends: (from: string, to: string) => call<HealthTrendsResponse>(`/api/health/trends?from=${from}&to=${to}`),
    goals: (date?: string) => call<HealthGoalsResponse>(`/api/health/goals${date ? `?d=${date}` : ""}`),
    foods: (q = "", filter = "") => call<{ items: FoodListItem[] }>(`/api/health/foods?q=${encodeURIComponent(q)}&filter=${filter}`),
    food: (slug: string) => call<FoodDetailResponse>(`/api/health/foods/${enc(slug)}`),
    /** A correction typed in the Health view: every entry that logged the food updates. */
    saveFood: (slug: string, patch: FoodPatch) => send<FoodDetailResponse>("PUT", `/api/health/foods/${enc(slug)}`, patch),
    /** A draft card's Logged block, priced from the library, with the day it lands on. */
    preview: (draft: LoggedDraft) => send<LoggedPreview>("POST", "/api/health/preview", draft),
    mergeFoods: (from: string, into: string, dryRun: boolean) =>
      send<{ dry_run: boolean; from: string; into: string; entries: number; recipes: string[]; added_aliases: string[] }>("POST", "/api/health/foods/merge", { from, into, dry_run: dryRun }),
    /** Plans: meals, supplements, medications and workouts on a schedule. */
    plans: () => call<HealthPlansResponse>("/api/health/plans"),
    /** The times plans are due on a day, with their check-offs (Today's list). */
    planDue: (date: string) => call<PlanDueResponse>(`/api/health/plans/due?d=${date}`),
    addPlan: (plan: PlanInputBody) => send<{ plan: HealthPlan; created: boolean }>("POST", "/api/health/plans", plan),
    savePlan: (slug: string, plan: PlanInputBody) => send<{ plan: HealthPlan; created: boolean }>("PUT", `/api/health/plans/${enc(slug)}`, plan),
    removePlan: (slug: string) => send<{ removed: string }>("DELETE", `/api/health/plans/${enc(slug)}`),
    /** Adds a drink of water ("16 oz", "500 ml"; a bare number is in the user's units) to a day (default today). */
    addWater: (amount: string | number, day?: string) => send<HealthWater>("POST", "/api/health/water", { amount, day }),
    removeWater: (id: string, day?: string) => send<{ removed: boolean; day?: string }>("DELETE", `/api/health/water/${enc(id)}${day ? `?d=${day}` : ""}`),
    /** Checks a plan's time off (done or skipped), or undoes it (null). */
    checkPlan: (c: PlanCheckBody) => send<{ check?: unknown; undone?: boolean }>("POST", "/api/health/plans/check", c),
  },
  work: {
    /** A day: `scope` "work" (the Projects view) has work to-dos only; "all" (the Today view), every one. */
    today: (date?: string, scope: "work" | "all" = "work") =>
      call<TodayResponse>(`/api/work/today?${new URLSearchParams({ ...(date ? { date } : {}), scope })}`),
    projects: () => call<{ items: WorkProject[] }>("/api/work/projects"),
    /** `vault`: where it goes, when several are read (default: the default vault). */
    newProject: (title: string, vault?: string) => send<WorkProject>("POST", "/api/work/projects", { title, vault }),
    hub: (slug: string) => call<ProjectHub>(`/api/work/projects/${enc(slug)}`),
    /** `week`: any day of it; the reply's `week` is its Monday (absent from an older llacer, which ignores it). */
    history: (slug: string, q: { q?: string; type?: string; week?: string; offset?: number } = {}) =>
      call<{ items: WorkEntry[]; total: number; types: string[]; week?: string; locked: boolean }>(`/api/work/projects/${enc(slug)}/entries?${new URLSearchParams(Object.entries(q).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => [k, String(v)]))}`),
    entry: (id: string) => call<WorkEntry>(`/api/work/entries/${enc(id)}`),
    /** `occurred`/`end` as wall-clock "YYYY-MM-DDTHH:mm" (or a date); `end: ""` clears the end. */
    editEntry: (id: string, patch: { body?: string; title?: string; project?: string; type?: string; occurred?: string; end?: string; expected_rev?: string }) =>
      send<WorkEntry>("PATCH", `/api/work/entries/${enc(id)}`, patch),
    /** Starts (over) llacer's background review of it (as "Review with llacer" would): links what it mentions, closes done to-dos, flags (⚑) the rest. `what: "moments"` only picks it apart into moments. */
    tag: (id: string, vault?: string, what?: "moments") => send<{ tagging: WorkEntry["tagging"] | null }>("POST", `/api/work/entries/${enc(id)}/tagging`, { ...(vault ? { vault } : {}), ...(what ? { what } : {}) }),
    /** Stops that review (it was going: `stopped`). */
    stopTagging: (id: string) => send<{ stopped: boolean }>("DELETE", `/api/work/entries/${enc(id)}/tagging`),
    /** Moves it to the vault's trash (recoverable). */
    deleteEntry: (id: string) => send<{ trashed: string }>("DELETE", `/api/work/entries/${enc(id)}`),
    /** Brings a deleted entry back from the trash; with `file` (and `rev`), undoes removeAddendum. */
    restoreEntry: (id: string, version?: { file: string; rev?: string }) => send<unknown>("POST", `/api/work/entries/${enc(id)}/restore`, version ? { file: version.file, expected_rev: version.rev } : {}),
    /** Takes one addendum (named by when it was added) back out of an entry. `undo`: the version restoreEntry puts back. */
    removeAddendum: (id: string, at: string) => send<{ entry: WorkEntry; undo: string }>("DELETE", `/api/work/entries/${enc(id)}/addenda/${enc(at)}`),
    entryHistory: (id: string) => call<{ versions: VersionInfo[] }>(`/api/work/entries/${enc(id)}/history`),
    drafts: () => call<{ items: WorkDraft[] }>("/api/work/drafts"),
    newDraft: (d: { template?: string; project?: string; type?: string; title?: string; view?: WorkDraft["view"] }) => send<WorkDraft>("POST", "/api/work/drafts", d),
    saveDraft: (id: string, patch: Partial<Pick<WorkDraft, "title" | "type" | "project" | "view" | "body" | "conversation" | "started">> & { expected_rev?: string }) => send<WorkDraft>("PUT", `/api/work/drafts/${enc(id)}`, patch),
    discardDraft: (id: string) => send<{ discarded: string }>("DELETE", `/api/work/drafts/${enc(id)}`),
    /** `reminders_created` and `capture_warnings` (an unreadable /remind) are absent from an older llacer. */
    appendDraft: (id: string) => send<{ entry: WorkEntry; todos_created: string[]; reminders_created?: string[]; warnings: string[]; capture_warnings?: string[] }>("POST", `/api/work/drafts/${enc(id)}/append`, {}),
    /**
     * The editor's Done: new `- [ ]` items and /remind lines become to-dos. Null when the entry's
     * server is an older llacer without it (404: nothing is captured, as before).
     */
    captureEntry: (id: string) => send<CaptureResponse>("POST", `/api/work/entries/${enc(id)}/capture`, {}).catch((err) => {
      if (err instanceof NotFound) return null;
      throw err;
    }),
    templates: () => call<{ items: TemplateInfo[] }>("/api/work/templates"),
    saveTemplate: (t: Omit<TemplateInfo, "builtin" | "slug"> & { slug?: string }) => (t.slug ? send<TemplateInfo>("PUT", `/api/work/templates/${enc(t.slug)}`, t) : send<TemplateInfo>("POST", "/api/work/templates", t)),
    deleteTemplate: (slug: string) => send<{ removed: boolean; builtin_restored: boolean }>("DELETE", `/api/work/templates/${enc(slug)}`),
    page: (project: string, page: string) => call<ProjectPageDoc>(`/api/work/projects/${enc(project)}/pages/${enc(page)}`),
    newPage: (project: string, title: string, body = "") => send<ProjectPageDoc>("POST", `/api/work/projects/${enc(project)}/pages`, { title, body }),
    savePage: (project: string, page: string, patch: { title?: string; body?: string; expected_rev?: string }) => send<ProjectPageDoc>("PUT", `/api/work/projects/${enc(project)}/pages/${enc(page)}`, patch),
    deletePage: (project: string, page: string) => send<{ trashed: string }>("DELETE", `/api/work/projects/${enc(project)}/pages/${enc(page)}`),
    orderPages: (project: string, slugs: string[]) => send<{ pages: PageInfo[] }>("POST", `/api/work/projects/${enc(project)}/pages/order`, { slugs }),
    /** `scope: "today"`: every open to-do but llacer's questions that can wait (Today's list); `offset`/`limit` page it. */
    todos: (q: { project?: string; sort?: string; status?: string; scope?: "today"; offset?: number; limit?: number } = {}) =>
      call<{ items: WorkTodo[]; total: number }>(`/api/work/todos?${new URLSearchParams(Object.entries(q).filter(([, v]) => v).map(([k, v]) => [k, String(v)]))}`),
    /** Without a project or `tags`, it's tagged work; `tags: []` keeps it personal. */
    addTodo: (t: { title: string; project?: string; priority?: string; due?: string; todo_type?: string; tags?: string[]; gap_from?: string; gap_to?: string }) => send<WorkTodo>("POST", "/api/work/todos", t),
    todo: (id: string) => call<WorkTodo>(`/api/work/todos/${enc(id)}`),
    /** `flags: []` clears llacer's questions (⚑) once they're dealt with. */
    patchTodo: (id: string, patch: { title?: string; priority?: string; due?: string | null; status?: string; notes?: string; project?: string; flags?: string[] }) =>
      send<WorkTodo>("PATCH", `/api/work/todos/${enc(id)}`, patch),
    /** Stops llacer's look over a new to-do (opening it to edit does). */
    stopReview: (id: string) => send<{ stopped: boolean }>("DELETE", `/api/work/todos/${enc(id)}/review`),
    deleteTodo: (id: string) => send<{ removed: string; trashed: string }>("DELETE", `/api/work/todos/${enc(id)}`),
    /** Puts these first in your order; `inPlace` only swaps them among themselves (everything else keeps its place). */
    orderTodos: (ids: string[], inPlace = false) => send<{ ids: string[] }>("POST", "/api/work/todos/order", { ids, ...(inPlace ? { in_place: true } : {}) }),
  },
  explore: {
    river: () => call<RiverResponse>("/api/explore/river"),
    year: (year: number) => call<RiverYearResponse>(`/api/explore/river/${year}`),
    /** Entries per month, for the strip along the foot of the window. */
    spine: () => call<SpineResponse>("/api/explore/spine"),
    date: (d: string) => call<DateResponse>(`/api/explore/date?d=${encodeURIComponent(d)}`),
    graph: (focus?: string) => call<GraphResponse>(`/api/explore/graph${focus ? `?focus=${encodeURIComponent(focus)}` : ""}`),
    path: (from: string, to: string) => call<PathResponse>(`/api/explore/path?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
    topic: (slug: string) => call<TopicRecord>(`/api/explore/topic/${encodeURIComponent(slug)}`),
    entry: (id: string) => call<EntryRecord>(`/api/explore/entry/${encodeURIComponent(id)}`),
    search: (q: string) => call<SearchResponse>(`/api/explore/search?q=${encodeURIComponent(q)}`),
    mentions: (q: string) => call<SearchResponse>(`/api/explore/mentions?q=${encodeURIComponent(q)}`),
    timeline: (q: { from?: string; to?: string; people?: string[]; tags?: string[]; places?: string[]; limit?: number }) =>
      call<TimelineResponse>(`/api/explore/timeline?${new URLSearchParams(Object.entries(q).flatMap(([k, v]) =>
        v === undefined || (Array.isArray(v) && !v.length) || v === "" ? [] : [[k, Array.isArray(v) ? v.join(",") : String(v)]]))}`),
    places: () => call<PlacesResponse>("/api/explore/places"),
    tags: () => call<TagsResponse>("/api/explore/tags"),
    people: () => call<PeopleResponse>("/api/explore/people"),
    /** Merges tag `from` into `into`. */
    mergeTags: (from: string, into: string) => post<TagMerge>("/api/explore/tags/merge", { from, into }),
  },
  family: {
    /** A person's whole family tree; with no slug, the vault owner's. */
    tree: (slug?: string) => call<FamilyTreeResponse>(`/api/family${slug ? `/${enc(slug)}` : ""}`),
    /** Records that `other` (or a new person) is `person`'s <kind>, on `person`'s record. */
    link: (l: { person: string; kind: string; other?: string; new_person?: { title: string; gender?: string } }) =>
      send<{ person: string; kind: string; other: string; created: boolean }>("POST", "/api/family/links", l),
    unlink: (l: { on: string; kind: string; with: string }) => send<{ removed: number }>("DELETE", "/api/family/links", l),
    setGender: (slug: string, gender: "female" | "male" | null) => send<{ gender: string | null }>("PUT", `/api/family/${enc(slug)}/gender`, { gender }),
  },
  contact: {
    /** Changes a contact record's card: each key given replaces that field. */
    update: (slug: string, patch: ContactPatch) => send<ContactUpdate>("PUT", `/api/contacts/${enc(slug)}`, patch),
  },
  ai: {
    get: () => call<AiSettings>("/api/settings/ai"),
    /** This PC only. null puts a setting back to its default. */
    save: (patch: AiSettingsPatch) => send<AiSettings>("PATCH", "/api/settings/ai", patch),
  },
  /** When the journal nudge comes (null: never). */
  reminders: {
    get: () => call<ReminderSettings>("/api/settings/reminders"),
    /** This PC only. */
    save: (hours: number | null) => send<ReminderSettings>("PATCH", "/api/settings/reminders", { hours }),
  },
  /** This PC only. Each answers with how things stand after it. */
  /** Accounts connected in llacer (Settings → Research), on the PC itself. */
  accounts: {
    get: () => call<AccountsResponse>("/api/accounts"),
    /** The user's own app registration. It's never given back. */
    saveClient: (provider: AccountProvider, client: { id: string; secret: string }) => send<AccountsResponse>("PUT", `/api/accounts/client/${provider}`, client),
    /** The address to sign in at, for the system browser. */
    connect: (body: AccountConnectBody) => send<{ url: string }>("POST", "/api/accounts/connect", body),
    check: (id: string) => send<AccountCheck>("POST", `/api/accounts/${enc(id)}/check`, {}),
    disconnect: (id: string) => send<AccountDisconnected>("DELETE", `/api/accounts/${enc(id)}`, {}),
  },
  research: {
    get: () => call<ResearchView>("/api/research"),
    save: (patch: ResearchPatch) => send<ResearchView>("PATCH", "/api/research", patch),
    run: () => send<ResearchView>("POST", "/api/research/run", {}),
    pause: () => send<ResearchView>("POST", "/api/research/pause", {}),
    resume: () => send<ResearchView>("POST", "/api/research/resume", {}),
    stop: () => send<ResearchView>("POST", "/api/research/stop", {}),
    keep: (id: string) => send<ResearchView>("POST", `/api/research/entries/${enc(id)}/keep`, {}),
    reject: (id: string) => send<ResearchView>("POST", `/api/research/entries/${enc(id)}/reject`, {}),
    undo: (id: string) => send<ResearchView>("POST", `/api/research/entries/${enc(id)}/undo`, {}),
    /** Why it was rejected, for research to remember. */
    why: (id: string, reason: string) => send<ResearchView>("POST", `/api/research/entries/${enc(id)}/why`, { reason }),
    /** The system's folder picker (the desktop app). Null: cancelled. */
    pickFolder: () => send<{ folder: string | null }>("POST", "/api/research/pick-folder", {}),
    /** The GitHub accounts it reads commits through. */
    git: {
      connect: (token: string) => send<ResearchView>("POST", "/api/research/git/accounts", { token }),
      reconnect: (id: string, token: string) => send<ResearchView>("PUT", `/api/research/git/accounts/${enc(id)}/token`, { token }),
      disconnect: (id: string) => send<ResearchView>("DELETE", `/api/research/git/accounts/${enc(id)}`, {}),
      repos: (id: string) => call<ResearchGitRepos>(`/api/research/git/accounts/${enc(id)}/repos`),
      choose: (id: string, choices: ResearchGitChoices) => send<ResearchView>("PATCH", `/api/research/git/accounts/${enc(id)}`, choices),
    },
  },
  /** Starting at sign-in to the computer. This PC only. */
  startup: {
    get: () => call<StartupSettings>("/api/startup"),
    save: (on: boolean) => send<StartupSettings>("PATCH", "/api/startup", { on }),
  },
  /** The devices that can sign in. This PC only. */
  devices: () => call<DevicesResponse>("/api/passkeys"),
  about: {
    get: () => call<AboutResponse>("/api/about"),
    check: () => send<AboutResponse>("POST", "/api/about/check", {}),
    install: () => send<AboutResponse>("POST", "/api/about/install", {}),
    autoCheck: (auto_check: boolean) => send<AboutResponse>("PATCH", "/api/about", { auto_check }),
  },
  /** Speech to text on the PC (speech.ts, voiceSetup.ts). */
  voice: {
    get: () => call<VoiceSettings>("/api/voice"),
    /** Gets Whisper going before the first words. */
    warm: () => post<{ ok: true }>("/api/voice/warm"),
    /** 16 kHz, 16-bit, mono sound to words. */
    transcribe: (pcm: Int16Array<ArrayBuffer>, lang: string, signal: AbortSignal) =>
      call<{ text: string }>(`/api/voice/transcribe?lang=${lang}`, { method: "POST", body: pcm, signal }).then((r) => r.text),
    // Setting it up: this PC only.
    download: (model: string) => post<VoiceSettings>("/api/voice/download", { model }),
    cancel: () => post<VoiceSettings>("/api/voice/cancel"),
    use: (model: string) => post<VoiceSettings>("/api/voice/use", { model }),
    remove: (model: string) => post<VoiceSettings>("/api/voice/delete", { model }),
  },
  signOut: () => call<{ ok: true }>("/api/auth/signout", { method: "POST" }),
};

const post = <T>(path: string, data: unknown = {}) => call<T>(path, { method: "POST", body: JSON.stringify(data) });
function send<T>(method: string, path: string, data?: unknown) {
  return call<T>(path, { method, body: data === undefined ? undefined : JSON.stringify(data) });
}
const enc = encodeURIComponent;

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
  /** The options, and the name `llacer passkey add --name` gave, if any. */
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

const fromB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=")), (c) => c.charCodeAt(0));
const toB64url = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/**
 * A passkey check that also asks for the passkey's PRF secret (the salts come base64url, per
 * credential). The secret is taken out of the answer and sent beside it.
 */
async function prfAssert(optionsJSON: any): Promise<{ response: unknown; prf: string }> {
  const salts: Record<string, { first: string }> = optionsJSON?.extensions?.prf?.evalByCredential ?? {};
  const evalByCredential = Object.fromEntries(Object.entries(salts).map(([id, v]) => [id, { first: fromB64url(v.first) }]));
  let response;
  try {
    response = await startAuthentication({ optionsJSON: { ...optionsJSON, extensions: { ...optionsJSON.extensions, prf: { evalByCredential } } } });
  } catch (err) {
    throw passkeyError(err);
  }
  const first = (response.clientExtensionResults as any)?.prf?.results?.first as ArrayBuffer | undefined;
  if (!first) throw new Error("This passkey can't unlock llacer: its authenticator doesn't support the PRF extension. Use another one (a current phone, Windows Hello, or a security key), or the passphrase.");
  return { response: { ...response, clientExtensionResults: {} }, prf: toB64url(first) };
}

/** Passkey + PIN unlock (src/core/passkey-unlock.ts). */
export const passkeyUnlock = {
  state: () => call<PasskeyUnlockState>("/api/unlock/passkeys"),
  /**
   * Sets one up: on the PC a new passkey is made (Windows Hello, a security key); elsewhere the
   * passkey this device signs in with is used. The recovery passphrase is needed once.
   */
  async setUp(o: { name?: string; pin?: string; passphrase: string }): Promise<{ name: string; vaults: string[] }> {
    let step = await post<PasskeySetupStep>("/api/unlock/passkeys/new", { name: o.name, passphrase: o.passphrase });
    if (step.create) {
      let response;
      try {
        response = await startRegistration({ optionsJSON: step.create as Parameters<typeof startRegistration>[0]["optionsJSON"] });
      } catch (err) {
        const e = err as Error;
        throw e.name === "InvalidStateError" ? new Error("This PC already has a passkey that unlocks llacer. Remove it below to set up a new one.") : passkeyError(err);
      }
      step = await post<PasskeySetupStep>("/api/unlock/passkeys/created", { response });
    }
    const { response, prf } = await prfAssert(step.get);
    return post("/api/unlock/passkeys/enroll", { response, prf, pin: o.pin, passphrase: o.passphrase, name: o.name });
  },
  /** `pin`: the llacer PIN, "" for a passkey without one. */
  async unlock(pin: string): Promise<UnlockResponse> {
    const { response, prf } = await prfAssert(await post("/api/unlock/passkey/options"));
    return post<UnlockResponse>("/api/unlock/passkey", { response, prf, pin });
  },
  remove: (id: string) => send<{ removed: string[] }>("DELETE", `/api/unlock/passkeys/${enc(id)}`),
  /** Adds, changes or removes (`newPin` "") a passkey's llacer PIN: a check with that passkey, and its current PIN. */
  async changePin(id: string, pin: string, newPin: string): Promise<{ name: string; pin: boolean }> {
    const { response, prf } = await prfAssert(await post("/api/unlock/passkeys/pin/options", { id }));
    return post("/api/unlock/passkeys/pin", { response, prf, pin, new_pin: newPin });
  },
};

/**
 * Follows a job's events until it ends. The stream starts with every event so far: the first
 * `skip` are left out (already shown). `onLost`: the stream broke before the end (the server
 * went away, or the network did). Returns a function that stops listening.
 */
export function follow(jobId: string, on: { event: (e: JobEvent) => void; end: () => void; lost: () => void }, skip = 0): () => void {
  const source = new EventSource(`/api/jobs/${encodeURIComponent(jobId)}/stream`);
  let seen = 0;
  let over = false;
  const close = (then?: () => void) => {
    if (over) return;
    over = true;
    source.close();
    then?.();
  };
  source.onmessage = (m) => {
    if (seen++ >= skip) on.event(JSON.parse(m.data) as JobEvent);
  };
  source.addEventListener("end", () => close(on.end));
  source.onerror = () => close(on.lost);
  return () => close();
}

let lastActivity = 0;
/**
 * Tells the server the user is busy (typing, tapping, talking), at most every 20 seconds. While
 * they are, an unlock that runs out is extended a few minutes at a time instead of locking.
 */
export function noteActivity(): void {
  if (Date.now() - lastActivity < 20_000) return;
  lastActivity = Date.now();
  api.activity().catch(() => { lastActivity = 0; });
}
