// Types shared by the server (src/server), the engines (src/agent) and the web app (web/).
// Type-only plus a few constants, so the web app can import it without pulling in Node code.

/** Something a tool touched, as the UI links it (`llacer:entry/<id>`, `llacer:topic/<slug>`) or lists it (a to-do). */
export interface VaultRef {
  kind: "entry" | "topic" | "todo";
  id: string;
  title?: string;
  /** Topic type (people, places…) or to-do type (question, task, gap). */
  type?: string;
  private?: boolean;
  /** An entry's facts for its card in the chat. Absent in turns from before cards (GET /api/refs has them). */
  card?: EntryFacts;
}

/** What an entry's card in the chat shows besides its title. */
export interface EntryFacts {
  /** The entry's type (event, idea, reflection…); none for a plain note. */
  type?: string;
  /** When it happened, and when it was written. */
  occurred: string;
  precision?: string;
  created: string;
  /** Titles of the people and things it's linked to. */
  links?: string[];
  /** How many parts of its text are private. */
  parts?: number;
  /** This call added to an entry that was already there: the addendum, and how it starts. */
  added?: { at: string; text?: string };
}

/**
 * What happens while Claude works; the browser renders these. The engine reports text, tool
 * calls, status and the result. The server's /mcp endpoint adds what llacer's tools did
 * (`tool_result`), when private data was left out or an unlock was asked for (`unlock_needed`), and
 * when a result held private data (`private_read`). Web calls (`web_search`, `web_fetch`) don't go
 * through /mcp, so the engine reports their `tool_result` too; their `summary` is the plain query or URL.
 */
export type JobEvent =
  | { t: "text"; text: string }
  | { t: "tool"; name: string; summary?: string }
  | { t: "tool_result"; name: string; ok: boolean; ref?: VaultRef; change?: "created" | "updated" | "resolved"; ms?: number }
  /** `waiting`: a tool is waiting for the unlock right now (request_unlock). Otherwise a result left private data out. */
  | { t: "unlock_needed"; tool: string; waiting?: boolean }
  /**
   * A tool result in this turn held decrypted private data (or the turn went out with a private
   * conversation's earlier turns, `tool: "history"`). The web app doesn't read anything after it
   * aloud unless the user allowed it.
   */
  | { t: "private_read"; tool: string }
  | { t: "status"; text: string }
  /**
   * From the router: Claude Code isn't available, and the API key may only be used once the user
   * says so for this conversation. The turn didn't run; sending it again with `approve_api` does.
   */
  | { t: "approval_needed"; engine: "api"; reason: string; model: string }
  /** From the API engine, once per turn: what the turn used and roughly what it cost. */
  | { t: "usage"; usage: TurnUsage }
  | { t: "result"; ok: boolean; turns?: number; duration_ms?: number; error?: string; timing?: TurnTiming };

/** One model request of a Claude Code turn, and the tool calls that followed it. */
export interface TurnRound {
  model_ms: number;
  /** From the end of the request to the start of the next (absent on the last): its tool calls. */
  tools_ms?: number;
  tools: string[];
  input: number;
  cache_read: number;
  cache_write: number;
  output: number;
}

/** Where a Claude Code turn's time went (src/agent/timing.ts). */
export interface TurnTiming {
  model?: string;
  total_ms: number;
  /** Until the first model request (starting Claude Code, for a conversation's first message). */
  start_ms: number;
  first_text_ms?: number;
  model_ms: number;
  tools_ms: number;
  rounds: TurnRound[];
}

/** Tokens one turn used through the API key, and an estimate of their price. */
export interface TurnUsage {
  /** The model that answered (a refusal fallback can differ from the configured one). */
  model: string;
  /** Model requests in the turn (one per tool round). */
  requests: number;
  /** Uncached input. */
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  /** Web searches, each with a fee on top of the tokens. Absent when there were none. */
  web_searches?: number;
  /** Estimated US dollars at list prices; absent for a model without a known price. */
  cost_usd?: number;
}

export type EngineId = "claude-code" | "api";

export interface Availability {
  ok: boolean;
  reason?: string;
  /**
   * An API-key fallback is ready. It's only used while Claude Code is unavailable, and only after
   * the user approves it for the conversation.
   */
  api?: ApiFallback;
}

export interface ApiFallback {
  model: string;
  effort: string;
}

/** What the server knows about the engine: the worker's last report, and whether it's polling. */
export interface EngineStatus extends Availability {
  id: EngineId | null;
  online: boolean;
}

/** A registered vault (personal, work, demo…) as the web app sees it. */
export interface VaultStatus {
  id: string;
  name: string;
  color?: string;
  /** In the default set of vaults reads span. */
  enabled: boolean;
  /** Where new entries, to-dos and topics go. */
  default: boolean;
  /** Part of what this request read (the selection, else the enabled vaults). */
  selected: boolean;
  /** Its vault is open in this server (it was enabled or selected). */
  open: boolean;
  private_tier: "unlocked" | "locked" | "not set up";
  unlock_seconds_left: number;
  /** Open vaults only. */
  counts?: { entries: number; topics: number; tags: number };
  /** The folder (this PC only); none for a vault on another computer. */
  path?: string;
  /** False when the folder holds no llacer vault (moved, or a drive that isn't there), or a remote vault's catalogue was never fetched. */
  exists?: boolean;
  /** Served by another computer's llacer: its address and whether it can be reached. */
  remote?: {
    url: string;
    state: "connecting" | "connected" | "offline" | "refused";
    /** When its catalogue (what lists here are made from) was last fetched. */
    as_of?: string;
    error?: string;
  };
  /** Why it couldn't be opened. */
  problem?: string;
  /** Its passphrase is remembered here, under the default vault's key (this PC only). */
  remembered?: boolean;
}

/** POST /api/unlock. */
export interface UnlockResponse {
  status: "unlocked";
  private_entries?: number;
  ttl_minutes: number;
  /** Vaults this passphrase (or a remembered one) opened; several vaults only. */
  unlocked?: string[];
  /** Vaults still locked (another passphrase): the dialog asks for them one by one. */
  still_locked?: string[];
  /** Vaults on other computers that couldn't be reached. */
  unreachable?: string[];
  /** Vaults whose remembered passphrase no longer works. */
  forgotten?: string[];
  /** The passphrase just typed for `vault` was remembered (or couldn't be). */
  remembered?: boolean;
  /** Passphrases can be remembered here (the default vault is on this PC with a private tier). */
  can_remember?: boolean;
}

/** A connection code made here, for another computer to reach one of this computer's vaults. */
export interface LinkInfo {
  id: string;
  name: string;
  vault: string;
  created: string;
  last_used?: string;
}

/** GET /api/links (this PC only). */
export interface LinksResponse {
  links: LinkInfo[];
  /** Where other computers can reach this server (each makes a different code). */
  addresses: { label: string; url: string }[];
}

/** POST /api/links: the new link, and its connection code for each address (shown once). */
export interface LinkCreated {
  link: LinkInfo;
  codes: { label: string; code: string }[];
}

/** GET /api/vaults. */
export interface VaultsResponse {
  vaults: VaultStatus[];
  default_vault: string;
  /** Started with --vault (or LLACER_VAULT): one vault, and the registry can't be changed here. */
  pinned: boolean;
  /** Creating a vault: its generated recovery passphrase, shown once. */
  recovery_phrase?: string;
  /** …and passkey + PIN unlock opens it too. */
  passkey_unlock?: boolean;
  /** …and its passphrase was remembered under the default vault's key. */
  remembered?: boolean;
}

/** One AI setting: its value, and what set it. "env" and "flag" win over Settings, so it's fixed there. */
export interface AiSetting { value: string; source: "env" | "flag" | "saved" | "default"; default: string; variable: string }
export type AiField = "claude_model" | "claude_effort" | "api_model" | "api_effort" | "web";
export interface AiSettings extends Record<AiField, AiSetting> {
  /** Whether there's an API key, and from where. The key itself is never sent. */
  api_key: "env" | "saved" | "none";
  /** This PC only. */
  editable: boolean;
}
/** null: back to the default (or, for the key, forget it). */
export type AiSettingsPatch = Partial<Record<AiField | "api_key", string | null>>;

/** GET /api/settings/reminders: when the journal nudge comes (src/server/nudges.ts). */
export interface ReminderSettings {
  /** Hours without an entry; null: never. */
  hours: number | null;
  /** "env" wins over Settings, so it's fixed there. */
  source: "env" | "saved" | "default";
  variable: string;
  /** This PC only. */
  editable: boolean;
}

/** GET /api/startup (this PC only): whether llacer starts when the user signs in to the computer. */
export interface StartupSettings {
  /** Only the installed desktop app can. */
  available: boolean;
  on: boolean;
}

/** GET /api/passkeys (this PC only): the devices that can sign in, by their passkeys' names. */
export interface DevicesResponse { devices: { name: string; created: string; last_used?: string }[] }

/** This copy of llacer and its updates (src/server/updates.ts). */
export interface AboutResponse {
  /** "0.2.0"; for a copy run from source, what git describes ("0.1.9-3-g5178729"), when it can. */
  version?: string;
  /** "app": the installed desktop app. "source": a checkout or a container. */
  build: "app" | "source";
  /** The last release found. */
  latest?: { version: string; published?: string; url: string };
  /** `latest` is newer than this copy. */
  newer: boolean;
  /** This copy can update itself. */
  can_install: boolean;
  phase: "idle" | "checking" | "downloading" | "installing";
  /** Of the download, 0 to 1. */
  progress?: number;
  checked_at?: string;
  error?: string;
  /** Looks once a day (the installed app). */
  auto_check: boolean;
  editable: boolean;
}

/** Settings → Voice: transcribing on the PC llacer runs on, with Whisper (src/server/voice.ts). */
export interface VoiceSettings {
  /** This PC can run it. */
  supported: boolean;
  /** Downloaded, and ready for speech. */
  ready: boolean;
  /** The model in use. */
  model: string | null;
  models: VoiceModel[];
  /** The program that runs the models. */
  engine: { version: string; bytes: number; source: string; installed: boolean };
  /** `progress`: 0 to 1. `checking`: it's here, and being started for the first time. */
  downloading?: { model: string; progress: number; checking: boolean };
  error?: string;
  /** This browser is on that PC, so it may change these. */
  editable: boolean;
}

export interface VoiceModel { id: string; name: string; note: string; bytes: number; english: boolean; installed: boolean; recommended: boolean; source: string }

export interface ContextResponse {
  /** A newer version of llacer is out (this PC only). */
  update?: string;
  now: string;
  /** Across the vaults read: "locked" while any of them is. */
  private_tier: "unlocked" | "locked" | "not set up";
  unlock_seconds_left: number;
  counts: { entries: number; topics: number; tags: number };
  todos: Record<string, number>;
  engine: EngineStatus;
  access: Access;
  /** Active nudges (src/server/nudges.ts): at most one of each kind. */
  nudges: Nudge[];
  /** On the PC itself: how many of research's finds wait for the user (private ones only while unlocked). */
  research?: { waiting: number };
  /** Every registered vault; counts and topics above are across the selected ones. */
  vaults?: VaultStatus[];
  default_vault?: string;
  /** The vaults this request read. */
  selection?: string[];
}

/** A reminder `llacer serve` raised by itself, e.g. no journal entry for a few hours. */
export interface Nudge {
  kind: "journal";
  title: string;
  message: string;
  /** The last entry it's counting from (null: there's none yet). */
  since: string | null;
  raised_at: string;
}

/**
 * How this browser reaches llacer: on the PC itself (launch-link cookie), or from another
 * device through the public host name, signed in with a passkey.
 */
export type Access =
  | { where: "local" }
  | {
    where: "remote";
    /** The passkey this browser signed in with. */
    passkey: string;
    /** How long a remote unlock lasts. */
    unlock_minutes: number;
    /** Seconds left in which the last passkey check still counts for unlocking (0: check again first). */
    passkey_fresh_seconds: number;
  };

/** GET /api/unlock/passkeys: passkey + PIN unlock (src/core/passkey-unlock.ts). */
export interface PasskeyUnlockState {
  /** Every passkey set up to unlock; `here`: it can be used on this page's host name. */
  passkeys: { id: string; name: string; rp_id: string; created: string; last_used?: string; here: boolean;
    /** It has a llacer PIN (typed with it), besides the device's own check. */
    pin: boolean }[];
  /** Passkeys work on this page: the PC's web app at localhost, or the public host name. */
  available: boolean;
  /** On the PC at 127.0.0.1: the same web app at localhost, where passkeys work. */
  localhost_url?: string;
}

/** POST /api/unlock/passkeys/new and …/created: the next WebAuthn ceremony of setting one up. */
export interface PasskeySetupStep {
  /** Make a new passkey (on the PC): registration options. */
  create?: unknown;
  /** Ask the passkey for its PRF secret: sign-in options with the PRF extension (salts base64url). */
  get?: unknown;
}

/** GET /api/auth, which answers without signing in. */
export interface AuthState {
  where: "local" | "remote";
  signed_in: boolean;
  /** Remote only: enrolled passkeys (none yet: `llacer passkey add` on the PC). */
  passkeys?: number;
  /** The public origin, when remote access is set up. */
  remote_origin?: string;
}

/** POST /api/passkeys/link (this PC only): a one-time `/enroll#…` link, as `llacer passkey add` prints. */
export interface PasskeyLink {
  url: string;
  /** ISO time it stops working. */
  expires: string;
  minutes: number;
}

/**
 * llacer spoke first: an idea from the rail opens a new conversation with a question of
 * llacer's own, shown as its bubble before anything is sent. The user's answer is the first
 * message, and goes to Claude with the question and what it's about.
 */
export interface Opening {
  /** The question, as shown and as Claude sees it. */
  ask: string;
  /** What the question is about, for Claude only (a to-do id, a gap, a person). */
  context: string;
}

export interface JobRequest {
  conversation?: string;
  text: string;
  /** The first message of a conversation llacer opened (see Opening). */
  opening?: Opening;
  /** Spoken, and the reply will be read aloud, so Claude answers briefly, for the ear. */
  voice?: boolean;
  /**
   * The user agreed to use API credits for this conversation (asked by an `approval_needed`
   * event). Kept in the server's memory for this conversation only.
   */
  approve_api?: boolean;
  /** The vaults the turn's tools read (the web app's selection); absent: the enabled ones. */
  vaults?: string[];
  /** Sent again after the server lost the turn mid-answer (it restarted): Claude checks what already ran. */
  interrupted?: boolean;
  /** Sent again after losing the server: if the conversation has a turn queued or running, that's the answer. */
  resend?: boolean;
  /** Photos sent with the message (ids from POST /api/uploads), at most 4. */
  photos?: string[];
}

/** POST /api/uploads (the photo's bytes as the body): a photo waiting to be sent with a message. */
export interface PhotoUploaded {
  id: string;
  type: string;
  bytes: number;
}

/** GET /api/jobs/:id: a turn the server still knows. */
export interface JobState {
  id: string;
  conversation: string;
  status: "queued" | "running" | "done" | "error";
  created: number;
  /** Which attempt is streaming: it goes up when a stopped worker hands the turn back to start over. */
  attempt: number;
}

/** A suggested prompt for Converse, from the To Do list and the interview agenda. */
export interface Suggestion {
  /** A small label, e.g. "Question · to-do". */
  label: string;
  /** What the card shows. */
  title: string;
  /**
   * llacer's question: tapping the card opens a new conversation with it as llacer's bubble, and
   * nothing goes to Claude until the user answers. Without it, `text` is sent as the user's message.
   */
  ask?: string;
  /** With `ask`: what the question is about, for Claude (Opening.context). Without: what's sent when tapped. */
  text: string;
}

/** Titles and types for `llacer:` links, so chips get their topic type's color. */
export interface RefsResponse {
  topics: Record<string, { title: string; type: string }>;
  entries: Record<string, { title: string; occurred: string; private?: boolean; card?: EntryFacts; /** Its addenda still there. */ addenda?: string[] }>;
  /** The entries asked for that aren't in any vault (any more). */
  gone?: string[];
}

/** A quick look at what a chip points to. */
export interface Peek {
  kind: "topic" | "entry";
  id: string;
  title: string;
  type?: string;
  /** Dates, tags or aliases, on one line. */
  meta?: string;
  text?: string;
  private?: boolean;
  /** A private entry while the private tier is locked. */
  locked?: boolean;
}

export interface UnlockRequest {
  /** The vault passphrase, typed into the web app's unlock dialog. Without it, the passphrase page opens on the PC. */
  passphrase?: string;
}

/**
 * What a turn waits behind: the worker runs each lane's turns separately (LANES in
 * src/agent/worker.ts says how many at once), so none holds up another. `chat`: a conversation the
 * user is having. `background`: llacer's own reviews of what was just saved (src/server/tagging.ts).
 * `research`: going through the user's sources (src/server/research.ts).
 */
export const LANE_NAMES = ["chat", "background", "research"] as const;
export type Lane = (typeof LANE_NAMES)[number];

export interface JobCreated {
  id: string;
  conversation: string;
  engine: EngineStatus;
  /** When it was queued (ms): its turn in the history is stored `at` this time. */
  created: number;
  /** See JobState. */
  attempt: number;
}

/** A conversation in the history list. */
export interface ConversationInfo {
  id: string;
  /** From the first message. Null for a private conversation while locked. */
  title: string | null;
  created: string;
  updated: string;
  turns: number;
  archived?: boolean;
  /**
   * Touched private data (ran while unlocked, or wrote something private): its transcript is
   * encrypted, and reading it needs an unlock.
   */
  private?: boolean;
  /** A turn is queued or running. */
  running?: boolean;
}

/** One stored turn: what the user said and the events of llacer's reply (text merged). */
export interface ConversationTurn {
  /** When the message was sent. */
  at: string;
  /** When llacer's reply finished (turns stored before this was kept don't have it). */
  answered?: string;
  text: string;
  voice?: boolean;
  /** llacer's question that opened the conversation (the first turn only). */
  opening?: Opening;
  /** Photos sent with it (upload ids; GET /api/uploads/<id> while they're kept). */
  photos?: string[];
  events: JobEvent[];
}

export interface ConversationDoc {
  info: ConversationInfo;
  turns: ConversationTurn[];
  /** The turn in progress, to follow (GET /api/jobs/:id/stream). */
  pending?: { job: string; text: string; voice?: boolean; opening?: Opening; photos?: string[]; created: number; attempt: number };
}

/** What to do when Claude Code isn't available (the router's error, and the chat after a "no" to API credits). */
export const FIX_CLAUDE_CODE = [
  "To use your Claude subscription, install Claude Code (https://claude.com/claude-code), run `claude` in a terminal and sign in with /login, then send the message again. If it's installed somewhere else, start `llacer serve --claude <path>`.",
  "Or add an API key in Settings → AI (or set ANTHROPIC_API_KEY before starting llacer) to use API credits instead; llacer asks before using them.",
].join("\n\n");

/** State-changing API calls must carry this header (on top of the SameSite cookie). */
export const CSRF_HEADER = "x-llacer";

// --- Explore (read-only) -----------------------------------------------------------------
// Nothing private leaves the server while the private tier is locked: private entries are
// left out of every count, node, edge, title and search result, and only their number shows
// (`hidden_private`). Once unlocked they're included and marked `private`.

/** The river's streams, in their drawing order. "other" is any other topic type, or none. */
export const EXPLORE_STREAMS = ["people", "orgs", "places", "projects", "pets", "other"] as const;
export type ExploreStream = (typeof EXPLORE_STREAMS)[number];
export type StreamCounts = Partial<Record<ExploreStream, number>>;

/** An entry, or a dated event inside one (or on a contact record), placed in time. */
export interface ExploreItem {
  kind: "entry" | "event";
  id: string;
  /** The entry to open (absent for a contact record's own dates). */
  entry_id?: string;
  /** For a contact record's dates (birthday…): the topic. */
  topic?: string;
  title: string;
  date: string;
  /** The date is coarser than a day (month, year, decade…). */
  fuzzy?: boolean;
  /** Event kind (birth, move…) or entry type. */
  what?: string;
  streams: ExploreStream[];
  private?: boolean;
  /** Which vault it's from (when several are read). */
  vault?: string;
}

export interface RiverYear {
  year: number;
  /** Each item counts once per stream it involves, so these add up to more than `items`. */
  counts: StreamCounts;
  items: number;
}

/** A key dated moment for the owner or their immediate family, drawn as a pin. */
export interface RiverMilestone extends ExploreItem {
  /** birth | death | marriage | divorce | adoption | graduation | move | job */
  what: string;
  /** Day keys (YYYY-MM-DD) of the interval the date can mean; equal for a day-precise date. */
  start: string;
  end: string;
  /** Whose it is, when it isn't the owner's ("Maya Ortiz"). */
  who?: string;
}

/** An item dated coarser than a month (year, decade, approx), drawn as a blurred bar. */
export interface RiverSpan extends ExploreItem {
  /** Day keys (YYYY-MM-DD) of the interval the date can mean. */
  start: string;
  end: string;
  precision: string;
}

/** An open gap to-do, so a gap it covers shows that it has one. */
export interface RiverGapTodo { id: string; title: string; from: number; to: number }

/** GET /api/explore/river: every year from the first item to the last, empty years included. */
export interface RiverResponse {
  years: RiverYear[];
  /** Key dated moments (owner and immediate family), sorted by start; may fall outside `years`. */
  milestones: RiverMilestone[];
  /** Items with a rough date (year, decade, approx, or across years), sorted by start. */
  spans: RiverSpan[];
  /** Open gap to-dos, by year range. */
  gap_todos: RiverGapTodo[];
  /** Private entries left out because the private tier is locked. */
  hidden_private: number;
}

/** GET /api/explore/river/<year>: the year by month, and its items. */
export interface RiverYearResponse {
  year: number;
  /** Twelve months, January first. */
  months: { month: number; counts: StreamCounts; items: number }[];
  /** Items dated only to the year (or coarser). */
  undated: { counts: StreamCounts; items: number };
  items: ExploreItem[];
  /** All the year's items (`items` is capped). */
  total: number;
  hidden_private: number;
}

/** A year of the time spine: how many entries each month has (January first), and the ones known only to the year or coarser. */
export interface SpineYear { year: number; months: number[]; undated: number }

/** GET /api/explore/spine: entries per month over the whole timeline, through this year; empty with no entries. */
export interface SpineResponse {
  years: SpineYear[];
  /** Private entries left out because the private tier is locked. */
  hidden_private: number;
}

/** GET /api/explore/date?d=<YYYY[-MM[-DD]]>: what happened then. */
export interface DateResponse {
  date: string;
  items: ExploreItem[];
  total: number;
}

export interface GraphNode {
  slug: string;
  title: string;
  type: string;
  /** Entries that mention it. */
  entries: number;
  /** Edges in the full graph (some may be cut by the node limit). */
  degree: number;
  /** Edges to topics the node limit left off the graph. */
  hidden?: number;
  /** The vaults it's in (when several are read). */
  vaults?: string[];
}

export interface GraphEdge {
  a: string;
  b: string;
  /** A recorded relation (`a`'s record names `b`), or "together": they share entries. */
  via: "relation" | "together";
  /** The relation's kind (spouse, works-at…), as `a`'s record states it. */
  kind?: string;
  label?: string;
  /** A relation no record states, that follows from other facts (a pet's home, who lived at a place). */
  derived?: boolean;
  /** Together: how many entries they share. */
  count?: number;
}

/** GET /api/explore/graph: topics as nodes, relations and shared entries as edges. */
export interface GraphResponse {
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** Topics left out by the node limit (the least connected go first). */
  omitted: number;
  hidden_private: number;
}

/** Who someone is to the vault owner, roughly: Explore's People lens groups and colors by it. */
export type PeopleCircle = "family" | "friends" | "work" | "other";
export const PEOPLE_CIRCLES: PeopleCircle[] = ["family", "friends", "work", "other"];

export interface PeoplePerson {
  slug: string;
  title: string;
  circle: PeopleCircle;
  /** What they are to the owner, when known ("sister", "friend", "manager", "coworker at Acme"). */
  relation?: string;
  /** Entries they're in. */
  entries: number;
  /** Their first and last entry (YYYY-MM-DD). */
  first: string;
  last: string;
  vaults?: string[];
}

export interface PeopleEntry {
  id: string;
  title: string;
  /** When it starts (YYYY-MM-DD). */
  date: string;
  /** Dated more loosely than a day: `end` is the last day it could mean. */
  fuzzy?: true;
  end?: string;
  /** The people in it (only those in `people`). */
  people: string[];
  /** Where it happened, when the entry says. */
  place?: string;
  place_slug?: string;
  /** Looks like a call, video call or message rather than meeting in person (from its title and tags). */
  remote?: true;
  private?: true;
  vault?: string;
}

/**
 * GET /api/explore/people?limit=: the people in the journal and every entry they're in, oldest
 * first. The vault owner (relationship: self) is left out, since every entry is theirs.
 */
export interface PeopleResponse {
  people: PeoplePerson[];
  entries: PeopleEntry[];
  /** People left out by the limit (those in the fewest entries). */
  omitted: number;
  hidden_private: number;
}

export interface PathStep { slug: string; title: string; type?: string; /** How it connects to the previous step. */ kind?: string }

/** GET /api/explore/path?from=&to=: the shortest ways from one topic to another. */
export interface PathResponse {
  from: string;
  to: string;
  paths: { hops: number; path: PathStep[] }[];
  hidden_private: number;
}

/** GET /api/explore/topic/<slug>: a topic's full record. */
export interface TopicRecord {
  slug: string;
  title: string;
  type: string;
  /** The vaults it's in (when several are read); the first one's record is the primary. */
  vaults?: string[];
  /** In more than one vault: each vault's own text. */
  records?: { vault: string; summary: string }[];
  aliases?: string[];
  roles?: { name: string; from?: string; to?: string }[];
  status?: string;
  place?: string;
  tags?: string[];
  /** The record's own text (Markdown). */
  summary: string;
  /** Births, moves… gathered from entries and the record ("conflict": sources disagree). */
  facts: { kind: string; value?: string; conflict?: boolean }[];
  relations: { kind: string; with: string; title: string; type?: string; label?: string; /** A family relation (shown under Family). */ family?: true }[];
  /** People only: "female" or "male", recorded or (`gender_guessed`) inferred from a prefix or family relation. */
  gender?: "female" | "male";
  gender_guessed?: true;
  /** People only: every relative, nearest first (see FamilyPerson). */
  family?: { slug: string; title: string; relation: string; generation: number; via?: string[] }[];
  /** People it shares the most entries with. */
  together: { with: string; title: string; type?: string; count: number; last?: string }[];
  /** Newest first. */
  timeline: ExploreItem[];
  timeline_total: number;
  last_mentioned?: { id: string; date: string; title: string };
  /** Contact records' ID numbers and private notes: shown unlocked, only "there are some" locked. */
  private?: { locked: true } | { ids: ContactIdNumber[]; notes: string };
  /** The private tier is set up and unlocked, so ID numbers and private notes can be edited now. */
  private_editable?: true;
  /** Contact records (people, orgs, pets): the address-book data the card shows and edits. */
  contact?: ContactCard;
  hidden_private: number;
}

/** An ID number in a contact's encrypted sidecar (SSN, passport, license, KTN…). */
export interface ContactIdNumber {
  kind: string;
  value: string;
  issued?: string;
  expires?: string;
  note?: string;
}

/** A dated event on a contact record (anniversary, death, graduation…); shown on the timeline. */
export interface ContactDate {
  label: string;
  /** YYYY, YYYY-MM, YYYY-MM-DD, or --MM-DD without the year. */
  date: string;
}

/** A relation the card edits: anything but family (the Family lens) and works-at (the employer). */
export interface ContactRelation {
  kind: string;
  /** The other record's slug. */
  with: string;
  /** The other record's title (read-only; filled in by the server). */
  title?: string;
  type?: string;
  label?: string;
  from?: string;
  to?: string;
}

/** A value with its address-book label ("home", "work", "mobile"…). */
export interface ContactValue { value: string; label?: string }

export interface ContactAddress {
  label?: string;
  street?: string;
  extended?: string;
  po_box?: string;
  city?: string;
  region?: string;
  postal?: string;
  country?: string;
}

/** An employer: one works-at stint on a person's record. */
export interface Employment {
  slug: string;
  title: string;
  /** The job title during this stint. */
  job_title?: string;
  from?: string;
  to?: string;
}

/**
 * A contact record's address-book data, public like the rest of the record (ID numbers and
 * private notes stay in `TopicRecord.private`). Which scalars apply depends on the type: people
 * have the job and personal fields, pets species and breed, organizations only the lists.
 */
export interface ContactCard {
  emails: ContactValue[];
  phones: ContactValue[];
  websites: ContactValue[];
  /** Social media and messaging handles; `label` names the network. */
  handles: ContactValue[];
  addresses: ContactAddress[];
  /** Anything else the address book had, label: value. */
  custom: ContactValue[];
  /** YYYY-MM-DD, or --MM-DD without the year. */
  birthday?: string;
  pronouns?: string;
  /** What they are to the vault owner ("sister", "colleague"). */
  relationship?: string;
  /** How or when they met. */
  met?: string;
  /** The current title. */
  job_title?: string;
  department?: string;
  species?: string;
  breed?: string;
  /** Pets. */
  vet?: string;
  trainer?: string;
  /** Organizations: the vault owner's role there, and when. */
  role?: string;
  start?: string;
  end?: string;
  /** Dated events on the record (anniversary, death…). */
  dates: ContactDate[];
  /** The relations the card edits: not family, not works-at. */
  others: ContactRelation[];
  /** People: the open works-at stint (its `job_title` is the title recorded on it). */
  employer?: Employment;
  /** Closed works-at stints, latest first. */
  past_employers?: Employment[];
}

/**
 * PUT /api/contacts/<slug>: changes a contact record's card. Every key given replaces that field:
 * a list replaces the whole list, a scalar is set by a string and cleared by null or "". Keys left
 * out are untouched. Values are trimmed; emails, websites and dates are checked.
 */
export interface ContactPatch {
  emails?: ContactValue[];
  phones?: ContactValue[];
  websites?: ContactValue[];
  handles?: ContactValue[];
  addresses?: ContactAddress[];
  custom?: ContactValue[];
  birthday?: string | null;
  pronouns?: string | null;
  relationship?: string | null;
  met?: string | null;
  job_title?: string | null;
  department?: string | null;
  species?: string | null;
  breed?: string | null;
  vet?: string | null;
  trainer?: string | null;
  role?: string | null;
  start?: string | null;
  end?: string | null;
  /** The record's name (its title; the slug doesn't change). */
  title?: string;
  /** Other names, replacing the list. */
  aliases?: string[];
  /** The public notes (the record's Markdown text), replacing them. */
  summary?: string;
  dates?: ContactDate[];
  /** Replaces the relations the card edits; family and works-at relations are kept as they are. */
  relations?: ContactRelation[];
  /**
   * People: the current employer. An existing organization by slug (`org`) or a new one by name
   * (`new_org`); null ends the current stint. A changed employer closes the previous stint today
   * and opens a new one from `since`; the same one keeps its stint (and takes `since` if given).
   */
  employer?: { org?: string; new_org?: string; since?: string } | null;
  /**
   * ID numbers and private notes (the encrypted sidecar), each replacing what's there. Needs the
   * private tier unlocked: 423 while locked, 400 without a private tier.
   */
  private?: { ids?: ContactIdNumber[]; notes?: string };
}

/** The answer to PUT /api/contacts/<slug>. */
export interface ContactUpdate {
  slug: string;
  contact: ContactCard;
  /** A new organization's slug, when `new_org` created one. */
  created_org?: string;
}

/** GET /api/explore/entry/<id>: a whole entry. A private one while locked is only `locked`. */
export interface EntryRecord {
  id: string;
  title: string;
  occurred?: string;
  fuzzy?: boolean;
  type?: string;
  tags?: string[];
  topics?: { slug: string; title: string; type: string }[];
  events?: { id: string; date: string; summary?: string; kind?: string }[];
  body?: string;
  private?: boolean;
  locked?: boolean;
  /** Private parts of a public entry left out (as placeholders) because the private tier is locked. */
  private_parts_hidden?: number;
  /** Which vault it's in (when several are read). */
  vault?: string;
}

/** An item on the zoomable timeline: an ExploreItem with the interval its date can mean. */
export interface TimelineLensItem extends ExploreItem {
  /** Wall-clock keys ("YYYY-MM-DDTHH:mm:ss"): a day for a dated entry, a whole year for "2025"… */
  start: string;
  end: string;
  /** exact, day, week, month, year, decade or approx (absent: exact). */
  precision?: string;
}

export interface TimelineFacet { slug: string; title: string; count: number }

/**
 * GET /api/explore/timeline?from=&to=&people=&tags=&places=: the items in a window of time,
 * filtered (AND across people, tags and places; OR within each).
 */
export interface TimelineResponse {
  /** Items overlapping the window, oldest first. An even sample when there are more than `limit`. */
  items: TimelineLensItem[];
  /** Items in the window (`items` may be a sample of them). */
  total: number;
  sampled?: boolean;
  /** The filtered set's first start and last end (YYYY-MM-DD), whatever the window. */
  first?: string;
  last?: string;
  /** The filtered set by year, first to last, empty years included (gaps). An item counts in each year its date could mean. */
  years: { year: number; items: number }[];
  /** What the filters can choose from (over the whole timeline, unfiltered), busiest first. */
  facets: { people: TimelineFacet[]; tags: TimelineFacet[]; places: TimelineFacet[] };
  hidden_private: number;
}

/** Map tiles from an external server: off unless `map_tiles` / LLACER_MAP_TILES is set. */
export interface MapTiles {
  /** https://…/{z}/{x}/{y}.png */
  url: string;
  attribution: string;
  max_zoom: number;
}

export interface PlaceInfo {
  slug: string;
  title: string;
  kind?: string;
  /** City, state, country. */
  address?: string;
  coords?: { lat: number; lon: number };
  /** Entries that involve it (written there, a stop, or a topic). */
  entries: number;
  first?: string;
  last?: string;
  roles?: { name: string; from?: string; to?: string }[];
}

/** Who held a role ("home", "work"…) and when, oldest first. */
export interface RoleHistory {
  role: string;
  spans: { slug: string; title: string; type: string; from?: string; to?: string; from_fuzzy?: boolean; to_fuzzy?: boolean }[];
  /** The topic holding it today (resolveRole), when that's unambiguous. */
  now?: string;
}

/** GET /api/explore/places: place topics, their coordinates, and role history. */
export interface PlacesResponse {
  places: PlaceInfo[];
  roles: RoleHistory[];
  tiles: MapTiles | null;
  hidden_private: number;
}

export interface TagNode {
  slug: string;
  name: string;
  kind?: "category" | "event";
  /** An event tag's own dates (a trip…). */
  start?: string;
  end?: string;
  aliases?: string[];
  /** Entries tagged with exactly this tag. */
  count: number;
  /** Entries tagged with it or anything under it (each counted once). */
  total: number;
  /** The first and last of those entries (YYYY-MM-DD). */
  first?: string;
  last?: string;
  children: TagNode[];
}

/** GET /api/explore/tags: the tag hierarchy with entry counts. A tag with two parents shows under both. */
export interface TagsResponse {
  roots: TagNode[];
  /** Entries without any tag. */
  untagged: number;
  hidden_private: number;
}

/** POST /api/explore/tags/merge {from, into}: `from`'s entries now carry `into`; `from` became its alias. */
export interface TagMerge {
  merged: string;
  into: string;
  entries_updated: number;
  /** Set while locked: private entries pick up the merge at the next unlock. */
  warnings?: string[];
}

export interface SearchHit {
  kind: "topic" | "entry" | "date";
  /** Topic slug, entry id, or the date. */
  id: string;
  title: string;
  /** Topic type. */
  type?: string;
  date?: string;
  snippet?: string;
  private?: boolean;
  /** The vaults it's in (when several are read). */
  vaults?: string[];
}

/**
 * GET /api/explore/search?q=: topics and entries (the vault's search), and a date if it reads as one.
 * GET /api/explore/mentions?q=: the topics and dates a sentence names (the ask box's jump-to list).
 */
export interface SearchResponse {
  q: string;
  hits: SearchHit[];
  /** Locked: private entries weren't searched. */
  private_skipped: boolean;
}

// --- Work ------------------------------------------------------------------------------------
// The workday view: today's log (entries you can edit in place, and drafts until they're
// appended), project hubs, templates and to-dos. Private entries show only while unlocked;
// drafts are never private.

/** P0 is "!!!" (do today): first, whatever the due date. */
export const PRIORITIES = ["P0", "P1", "P2", "P3"] as const;
export type Priority = (typeof PRIORITIES)[number];

/** An entry as the Projects view shows and edits it. */
export interface WorkEntry {
  id: string;
  title: string;
  occurred: string;
  /** When it was written (absent from an older server). */
  created?: string;
  end?: string;
  type?: string;
  project?: string;
  tags: string[];
  /** The Markdown text (absent in lists that only need a line). */
  body?: string;
  /** A short line from the text, for lists. */
  excerpt?: string;
  private?: boolean;
  /** When the text was last rewritten. */
  edited?: string;
  updated: string;
  /** The content fingerprint to send back as `expected_rev` when saving. */
  rev?: string;
  /** The vault it's in (when the Projects view reads several). */
  vault?: string;
  /** llacer's questions or suggestions about it, to talk through (⚑). */
  flags?: string[];
  /** llacer is reviewing it in the background (Today, after "Append as written"), or couldn't (why). */
  tagging?: { going?: true; error?: string };
  /** Private parts of its text hidden while locked (each a `<private id="…"/>` placeholder in `body`). */
  hidden_parts?: number;
}

export interface WorkDraft {
  id: string;
  title: string;
  type?: string;
  project?: string;
  template?: string;
  started: string;
  saved: string;
  view?: "inline" | "panel" | "full";
  /** The conversation reviewing it with llacer (Today). */
  conversation?: string;
  body: string;
  rev: string;
  vault?: string;
  /** Saved with a project in another vault: the draft moved there, with a new id (this was its old one). */
  moved_from?: string;
}

export interface WorkTodo {
  id: string;
  todo_type: "question" | "task" | "gap";
  status: "open" | "done" | "dismissed";
  title: string;
  created: string;
  due?: string;
  priority?: Priority;
  order?: number;
  /** The project it's about, when it's about one. */
  project?: string;
  about_entries?: string[];
  tags?: string[];
  /** Its details (Markdown): only when one to-do is fetched (GET /api/work/todos/<id>). */
  notes?: string;
  /** llacer's questions about it (a red ⚑), from its look over the new to-do; they're in its notes too. Saving it in the editor clears them. */
  flags?: string[];
  /** llacer is looking it over in the background, just after it was added (or couldn't). */
  review?: { going?: true; error?: string };
  /** Only in the answer to adding it: it's new (not an identical open one already there). */
  added?: true;
  /** A gap to-do's missing period (date text). */
  gap_from?: string;
  gap_to?: string;
  vault?: string;
}

/**
 * A to-do with a due date: on Work, due that day; on Today (scope=all), a task overdue, due that
 * day or within two days. Or (kind "event") a calendar event from the server's opt-in calendar
 * (`calendar_ics`, docs/configuration.md) on the same days.
 */
export interface Reminder {
  /** Absent (from an older server) means "todo". */
  kind?: "todo" | "event";
  /** A stable key: `todo:<id>`, or `event:<uid>:<start>:<day>` (absent from an older server). */
  id?: string;
  /** The to-do's id (kind "todo" only). */
  todo?: string;
  title: string;
  /** Its due day, or the day the event shows on (YYYY-MM-DD). */
  due: string;
  /** "HH:mm", or absent for all day. */
  time?: string;
  /** A timed event's end ("HH:mm"), on the same day. */
  end?: string;
  /** An event's location. */
  location?: string;
  project?: string;
  vault?: string;
}

/** POST /api/work/entries/<id>/capture: the editor's Done turns new `- [ ]` items and /remind lines into to-dos. */
export interface CaptureResponse {
  /** The entry as now stored (a /remind line rewritten into its note), with its new rev. */
  entry: WorkEntry;
  todos_created: string[];
  reminders_created: string[];
  warnings: string[];
  vault?: string;
}

/**
 * Something that happened on the day, picked out of an entry written then or later (Today's "By
 * when it happened"): one of the entry's moments, or for an entry not picked apart yet, one of its
 * events dated that day, or the entry itself.
 */
export interface DayMoment {
  /** A local ISO timestamp, or the date when there's no time. */
  at: string;
  approx?: boolean;
  end?: string;
  /** For a date alone: morning | afternoon | evening | night. */
  time_of_day?: string;
  summary: string;
  people?: string[];
  /** Where it came from: a moment, an event, or the whole entry (not picked apart yet). */
  from: "moment" | "event" | "entry";
  /** The entry it's in. */
  entry: { id: string; title: string; occurred: string; /** When it was written (absent from an older server). */ created?: string; private?: boolean; /** Its private parts hidden while locked. */ hidden_parts?: number };
  vault?: string;
}

/** An entry that may tell of the day but hasn't been picked apart into moments yet. */
export interface UnsplitEntry {
  id: string;
  title: string;
  occurred: string;
  vault?: string;
  /** llacer is picking it apart (or reviewing it), or couldn't. */
  tagging?: { going?: true; error?: string };
}

/** GET /api/work/today?date=&scope=work|all (Work: work to-dos only; Today: all of them) */
export interface TodayResponse {
  date: string;
  /**
   * That day's entries, oldest first, with their text. scope=all: also the ones the user wrote
   * that day about another day (their `occurred`).
   */
  entries: WorkEntry[];
  drafts: WorkDraft[];
  reminders: Reminder[];
  /** To-dos that matter today: P1s, due within two days, questions, and anything added today (scope=all: questions only when P1 or due). */
  todos: WorkTodo[];
  /** Open to-dos in scope not shown above, per project ("+6 more"). */
  more: { project?: string; title?: string; count: number; vault?: string }[];
  /** The open to-dos with no project that aren't shown above (the "+N more (no project)" list), in your order. */
  later: WorkTodo[];
  /** The private tier is locked: private entries aren't shown. */
  locked: boolean;
  /**
   * While locked: the day has private entries. Only ever yes or no, never how many, when or what
   * (the one exception in CONTRIBUTING.md's rule). False while unlocked: they're in `entries`.
   */
  has_private: boolean;
  /** What happened that day, from entries written then or later, in time order. */
  moments: DayMoment[];
  /** Entries that may tell of the day but aren't picked apart yet (their moments above are a stand-in). */
  unsplit: UnsplitEntry[];
}

export interface WorkProject {
  slug: string;
  title: string;
  status?: string;
  entries: number;
  last?: string;
  open_todos: number;
  vault?: string;
}

export interface PageInfo { slug: string; title: string; order: number; created: string; updated: string }
export interface ProjectPageDoc extends PageInfo { body: string; rev: string }

/** GET /api/work/projects/<slug>: everything llacer knows about a project. */
export interface ProjectHub {
  slug: string;
  title: string;
  status?: string;
  summary: string;
  /** The record's start, else the first entry. */
  started?: string;
  last?: string;
  entries: number;
  /** Entries per week, the last 26 weeks (oldest first). */
  weeks: { week: string; count: number }[];
  recent: WorkEntry[];
  /** Entries of type decision, newest first. */
  decisions: WorkEntry[];
  open_todos: number;
  /** The first five open to-dos about it, in the user's order (the To-dos tab's first rows). Absent from an older llacer. */
  todos?: WorkTodo[];
  /**
   * Its goal: the record's `goal` field, else the opening section of its Goals page (capped at
   * about 600 characters; `truncated` when cut). Absent when there's neither.
   */
  goal?: { text: string; source: "field" | "page"; page?: string; truncated?: boolean };
  people: { slug: string; title: string; count: number }[];
  related: { slug: string; title: string; type: string; count: number }[];
  pages: PageInfo[];
  locked: boolean;
  vault?: string;
}

export interface TemplateInfo {
  slug: string;
  name: string;
  type?: string;
  project?: string;
  panel?: boolean;
  body: string;
  builtin?: boolean;
  /** The vault a template of the user's own is in (built-ins are in every vault). */
  vault?: string;
}

export interface VersionInfo { at: string; file: string; encrypted?: boolean }

/** A person on a family tree. */
export interface FamilyPerson {
  slug: string;
  title: string;
  /** How they're related to the tree's focus: "grandmother", "first cousin", "self"… */
  relation: string;
  /** Generations above the focus (negative: below). */
  generation: number;
  gender?: "female" | "male";
  born?: string;
  died?: string;
  focus?: boolean;
  /** The people the relation goes through, nearest first. */
  via?: string[];
}

/** A link on a family tree. `parent`/`grandparent`: a is the elder. */
export interface FamilyLinkView {
  a: string;
  b: string;
  type: "parent" | "grandparent" | "spouse" | "ex-spouse" | "sibling";
  /** The record that states it (removing it edits that record). */
  on?: string;
  /** The kind as `on`'s record states it. */
  kind: string;
  /** Follows from a person's `relationship` to the vault owner; edit that field to change it. */
  derived?: boolean;
  mod?: "step" | "half";
}

/** GET /api/family/<slug>: a person's whole family tree (every generation). */
export interface FamilyTreeResponse {
  focus: string;
  /** The vault owner (relationship: self), if any. */
  self?: string;
  people: FamilyPerson[];
  links: FamilyLinkView[];
  /** The kinds the editor can record. */
  kinds: string[];
}

// --- Health (/api/health/*) ------------------------------------------------------------------

export type HealthUnits = "us" | "metric";
export type HealthMeal = "breakfast" | "lunch" | "dinner" | "snack" | "drink";

/** A food eaten on a day, from an entry's intake. */
export interface HealthItem {
  entry: string;
  entry_title: string;
  /** The food's slug (`slug@N` for a recipe's version). */
  food: string;
  name: string;
  brand?: string;
  qty: number;
  unit?: string;
  meal?: HealthMeal;
  at: string;
  kcal: number;
  protein: number;
  /** The food or the amount rests on an estimate. */
  estimated: boolean;
  /** Waiting for a web lookup. */
  pending: boolean;
  /** Why it couldn't be counted. */
  problem?: string;
}

export interface HealthActivity {
  entry: string;
  entry_title: string;
  name: string;
  minutes?: number;
  kcal?: number;
  kcal_basis?: "met" | "device" | "user";
  met?: number;
  at: string;
}

/** GET /api/health/day?d=YYYY-MM-DD */
export interface HealthDayResponse {
  day: string;
  units: HealthUnits;
  calories_in: number;
  exercise_kcal: number;
  exercise_minutes: number;
  net: number;
  /** The share of calories resting on an estimate, 0..1. */
  estimated_share: number;
  pending: number;
  /** Totals by nutrient id (src/shared/nutrients.ts). */
  nutrients: Record<string, number>;
  items: HealthItem[];
  activity: HealthActivity[];
  weigh_ins: { at: string; kg: number; entry: string }[];
  weight_kg?: number;
  trend_kg?: number;
  /** Water drunk that day (the water log), and each drink. */
  water_ml: number;
  water: HealthWater[];
  /** Goals' targets that day, by nutrient id ("water" in ml). */
  targets?: Record<string, HealthTarget>;
  /** Meal photos on the day's entries (shown with GET /api/health/photo?path=). */
  photos?: HealthPhoto[];
}

/** A drink of water (POST /api/health/water adds one; DELETE /api/health/water/:id takes it off). */
export interface HealthWater { id: string; at: string; ml: number; entered?: string }

export interface HealthPhoto {
  /** Vault path, under media/. */
  path: string;
  meal?: "breakfast" | "lunch" | "dinner" | "snack" | "drink";
  caption?: string;
  entry: string;
  entry_title: string;
  at: string;
}

/** A nutrient goal's target on a day (in the nutrient's unit). */
export interface HealthTarget { min?: number; max?: number; goal: string }

export interface HealthTrendDay {
  day: string;
  calories_in: number;
  exercise_kcal: number;
  exercise_minutes: number;
  estimated_share: number;
  items: number;
  nutrients: Record<string, number>;
  water_ml: number;
  targets?: Record<string, HealthTarget>;
}

/** GET /api/health/trends?from=&to= */
export interface HealthTrendsResponse {
  from: string;
  to: string;
  units: HealthUnits;
  /** Days with anything logged. */
  days: HealthTrendDay[];
  /** Every day from the first weigh-in in range (or the trend coming into it) to `to`. */
  weight: { day: string; kg?: number; trend: number }[];
  /** water_ml: the average over the days_water days with water logged. */
  averages: { days_logged: number; calories_in: number; exercise_kcal: number; exercise_minutes: number; nutrients: Record<string, number>; water_ml: number; days_water: number };
  weight_change_kg?: number;
  /** The active weight goal, for the target line and the projected path. */
  weight_goal?: { slug: string; name: string; target_kg: number; by?: string; projected?: string; trend_kg?: number; pace_kg_week?: number };
}

/** A goal's progress (src/core/goals.ts GoalProgress). */
export interface HealthGoal {
  slug: string;
  name: string;
  kind: "weight" | "nutrient" | "exercise";
  status: "active" | "paused" | "achieved" | "dropped";
  started: string;
  ended?: string;
  derived_from?: string;
  basis?: { tdee: number; source: "formula" | "measured"; deficit?: number; declined?: number };
  weight?: {
    target_kg: number; start_kg: number; trend_kg?: number; by?: string; progress: number; moved_kg: number; to_go_kg: number;
    pace_kg_week?: number; needed_kg_week?: number; projected?: string; pace: "ahead" | "on-track" | "behind" | "reached" | "unknown"; reached?: string;
    trend: { day: string; kg?: number; trend: number }[];
  };
  nutrient?: {
    nutrient: string; unit: string; min?: number; max?: number;
    today?: { value: number; left?: number; hit: boolean | null };
    recent: { day: string; value?: number; hit: boolean | null; logged: boolean }[];
    streak: number; hits_7: [number, number]; hits_30: [number, number]; avg_7?: number;
  };
  exercise?: {
    metric: "minutes" | "sessions" | "kcal"; min?: number; week_start: string; days: { day: string; value: number }[];
    total: number; left: number; days_left: number; weeks_met: [number, number];
  };
}

/** GET /api/health/goals?d= */
export interface HealthGoalsResponse {
  date: string;
  units: HealthUnits;
  goals: HealthGoal[];
  /** Reached and dropped goals, newest first. */
  past: { slug: string; name: string; kind: HealthGoal["kind"]; status: "achieved" | "dropped"; ended?: string }[];
  tdee: { formula?: number; bmr?: number; measured?: number; days_logged: number; reason?: string };
  /** A measured burn far from the one a budget was set against: a question for the user. */
  proposal?: { goal: string; current: number; proposed: number; current_tdee: number; measured_tdee: number; text: string; todo?: string };
  /** Profile fields a burn estimate still needs. */
  missing: string[];
}

/** GET /api/health/foods */
export interface FoodListItem {
  slug: string;
  name: string;
  brand?: string;
  kind: "branded" | "generic" | "composite" | "supplement";
  basis: "exact" | "estimated";
  pending?: boolean;
  pending_note?: string;
  uses: number;
  serving: string;
  calories?: number;
  protein?: number;
  updated: string;
}

export interface FoodPortionView { label: string; g?: number; ml?: number; servings?: number }
export interface FoodSourceView { key: string; type: string; ref?: string; title?: string; retrieved?: string; note?: string }

/** GET /api/health/foods/<slug> */
export interface FoodDetailResponse {
  food: {
    slug: string; name: string; brand?: string; kind: FoodListItem["kind"]; aliases?: string[];
    serving: FoodPortionView; portions?: FoodPortionView[];
    components?: { food: string; qty: number; unit?: string }[];
    sources?: FoodSourceView[];
    version?: number; revision: number; pending?: "web-lookup"; pending_note?: string; created: string; updated: string;
  };
  notes?: string;
  basis: "exact" | "estimated";
  /** Per serving (a recipe's: from its parts). */
  nutrients: Record<string, number>;
  /** Each nutrient's source key ("components" for a recipe's). */
  nutrient_sources: Record<string, string>;
  revisions: { at: string; file: string }[];
  uses: { id: string; occurred: string; title: string }[];
  /** Label photos the values were read from (vault paths under media/), newest first. */
  photos?: string[];
}

/** PUT /api/health/foods/<slug>: a correction typed in the Health view (its values count as the user's). */
export interface FoodPatch {
  name?: string;
  brand?: string;
  aliases?: string[];
  serving?: FoodPortionView;
  nutrients?: Record<string, number | null>;
  notes?: string;
  /** null: stop waiting for a web lookup. */
  pending?: null;
}

// --- Health plans (/api/health/plans/*) -----------------------------------------------------

export type PlanKind = "meal" | "supplement" | "medication" | "exercise";
export type PlanWeekday = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";

/** A time a plan is due, on some days (every day without `days`). */
export interface PlanTimeView { at: string; days?: PlanWeekday[] }

/** A plan: a meal, supplement, medication or workout on a schedule. */
export interface HealthPlan {
  id: string;
  slug: string;
  kind: PlanKind;
  /** A medication's is "Private medication" while locked. */
  name: string;
  status: "active" | "paused";
  times: PlanTimeView[];
  meal?: HealthMeal;
  intake?: { food: string; qty: number; unit?: string }[];
  dose?: string;
  activity?: { name: string; minutes?: number; kcal?: number; met?: number };
  from?: string;
  until?: string;
  notes?: string;
  /** A medication's name, dose and notes are hidden while locked. */
  locked?: boolean;
}

/** GET /api/health/plans */
export interface HealthPlansResponse {
  units: HealthUnits;
  plans: HealthPlan[];
  /** Food names for the plans' intake, by slug. */
  foods: Record<string, { name: string; brand?: string; kcal?: number }>;
  /** This week (Monday to Sunday), each day's times due and how many were done. */
  week: { day: string; due: number; done: number; skipped: number }[];
}

/** One time a plan is due on a day, and its check-off. */
export interface PlanDueItem {
  plan: string;
  kind: PlanKind;
  /** Left out for a medication while locked. */
  name?: string;
  detail?: string;
  meal?: HealthMeal;
  slot: string;
  locked?: boolean;
  status?: "done" | "skipped";
  checked_at?: string;
}

/** GET /api/health/plans/due?d=YYYY-MM-DD */
export interface PlanDueResponse { day: string; items: PlanDueItem[] }

/** POST /api/health/plans (create) or PUT /api/health/plans/<slug> (change). */
export interface PlanInputBody {
  kind?: PlanKind;
  name?: string;
  status?: "active" | "paused";
  times?: (string | { at: string; days?: PlanWeekday[] })[];
  meal?: HealthMeal | null;
  intake?: { food: string; qty?: number; unit?: string }[] | null;
  dose?: string | null;
  activity?: { name: string; minutes?: number; kcal?: number } | null;
  from?: string | null;
  until?: string | null;
  notes?: string;
}

/** POST /api/health/plans/check: done, skipped, or null to undo. */
export interface PlanCheckBody { plan: string; day: string; slot: string; status: "done" | "skipped" | null }

// --- Research (src/server/research.ts): this PC only -----------------------------------------

export const CONNECTOR_IDS = ["gmail", "calendar"] as const;
/** Sources the signed-in Claude account's connectors can read, while no account is connected in llacer. */
export type ConnectorId = (typeof CONNECTOR_IDS)[number];
/** Sources read from an account connected in llacer. */
export const ACCOUNT_SOURCES = ["gmail", "calendar", "google_contacts"] as const;
export type AccountSourceId = (typeof ACCOUNT_SOURCES)[number];
export const RESEARCH_SOURCES = [...ACCOUNT_SOURCES, "git", "photos", "files", "contacts"] as const;
export type ResearchSourceId = (typeof RESEARCH_SOURCES)[number];

// Accounts connected in llacer (src/server/account-signin.ts), for research to read.
export const ACCOUNT_PROVIDERS = ["google"] as const;
export type AccountProvider = (typeof ACCOUNT_PROVIDERS)[number];
/** What each provider's account can give. */
export const PROVIDER_SOURCES: Record<AccountProvider, readonly AccountSourceId[]> = { google: ["gmail", "calendar", "google_contacts"] };

export interface AccountInfo {
  id: string;
  provider: AccountProvider;
  email: string;
  /** expired: the provider no longer accepts the sign-in. */
  state: "ok" | "expired";
  /** What the user allowed. */
  services: AccountSourceId[];
  /** It expired within days of connecting, as it does while the Google app is in "Testing". */
  soon?: true;
}

/** How the last sign-in went, for the page that's waiting for it. */
export interface SignInState {
  state: "waiting" | "connected" | "failed";
  /** Failed because: the user said no, it took over 10 minutes, the client secret is wrong, or something else. */
  reason?: "refused" | "timeout" | "secret" | "other";
  error?: string;
}

/** GET /api/accounts: this PC only. */
export interface AccountsResponse {
  accounts: AccountInfo[];
  /** `registered`: there's an app registration to sign in with. */
  providers: Record<AccountProvider, { registered: boolean; signin?: SignInState }>;
  /** Whether sign-ins are encrypted on this computer (Windows), or only in a file of the user's own. */
  encrypted: boolean;
}

/** POST /api/accounts/connect. */
export interface AccountConnectBody { provider: AccountProvider; services: AccountSourceId[]; reconnect?: string }
/** POST /api/accounts/<id>/check: by service, null when it works, else what's wrong. */
export interface AccountCheck extends AccountsResponse { check: Partial<Record<AccountSourceId, string | null>> }
/** DELETE /api/accounts/<id>. `told`: the provider ended llacer's access; if not, `manage` is where the user can. */
export interface AccountDisconnected extends AccountsResponse { told: boolean; manage: string }

/** nightly: once a night, at `at`. idle: about hourly, while nobody is using Claude or llacer. */
export const RESEARCH_SCHEDULES = ["manual", "nightly", "idle"] as const;
export type ResearchSchedule = (typeof RESEARCH_SCHEDULES)[number];

export interface ResearchSource {
  id: ResearchSourceId;
  /** Read through the signed-in Claude account's connectors. */
  connector?: true;
  /** Read by llacer itself from this account. denied: the user didn't allow this service. */
  account?: { id: string; email: string; state: "ok" | "expired" | "denied" };
  on: boolean;
  /** Folders on this PC the user added (vCard exports: files too). Nothing else is ever scanned. */
  folders: string[];
  scanning?: true;
  /** Why it isn't being read: it can't be, or the last try failed. */
  problem?: string;
  /** How many of its items have been reviewed, ever. */
  reviewed: number;
  /** The last time something of it was reviewed. */
  last?: string;
  /** How far back it has been reviewed (YYYY-MM-DD). */
  reached?: string;
  /** Nothing older is left. */
  finished?: true;
  /** `problem` is about some of it: the rest was read. */
  partly?: true;
  /** Git: the GitHub accounts it's read through. */
  accounts?: ResearchGitAccount[];
  /** Git: whether an account's token is kept encrypted on this PC. */
  sealed?: boolean;
}

/** What research reads of a repository: high: with summaries that stay high-level. */
export const GIT_CHOICES = ["include", "high", "off"] as const;
export type GitChoice = (typeof GIT_CHOICES)[number];

/** A connected GitHub account. Its token is never in an answer. */
export interface ResearchGitAccount {
  id: string;
  login: string;
  /** expired: GitHub no longer takes the token, or it can't be opened here. */
  state: "ok" | "expired";
  /** When the token stops working (ISO), if GitHub said so. */
  expires?: string;
  /** Whose repositories it lists: that tells two connections with one login apart. */
  owners: string[];
  read: number;
  left_out: number;
  /** Those left out are so only by default: the user hasn't chosen. */
  undecided?: true;
  /** Research has gone through it at least once. */
  synced?: true;
}

export interface ResearchGitRepo { id: string; name: string; private?: true; fork?: true; archived?: true; /** The user's choice; null: its owner's. */ choice: GitChoice | null }
/** GET /api/research/git/accounts/<id>/repos */
export interface ResearchGitRepos {
  login: string;
  /** `choice` is what applies, and `picked` whether the user chose it. */
  owners: { owner: string; you?: true; choice: GitChoice; picked: boolean; repos: ResearchGitRepo[] }[];
}
/** PATCH /api/research/git/accounts/<id>: by owner and by repository id; null goes back to the default. */
export interface ResearchGitChoices { owners?: Record<string, GitChoice | null>; repos?: Record<string, GitChoice | null> }

/** Something research found: an entry it made. */
export interface ResearchFinding {
  id: string;
  title: string;
  occurred: string;
  private?: true;
  facts: EntryFacts;
  excerpt?: string;
  /** "3 emails", "1 day of commits": what it comes from. */
  from?: string;
  confidence?: number;
  /** While it waits: what research asks. */
  question?: string;
  /** Why it waits whatever its confidence. */
  held?: string;
}

export interface ResearchRunSummary {
  started: string;
  ended: string;
  added: number;
  asked: number;
  skipped: number;
  /** Why it ended before going through everything. */
  stopped?: string;
  /** It ended because something went wrong. */
  failed?: true;
}

export interface ResearchView {
  /** Why research can't run at all here (the default vault is on another computer, no Claude…). */
  unavailable?: string;
  state: "running" | "paused" | "idle";
  /** What it's on now: "Reading your photos". */
  now?: string;
  progress?: { done: number; total?: number; unit: string };
  /** A scheduled run that's due but waiting: why. */
  waiting_for?: string;
  /** This run so far. */
  run?: Omit<ResearchRunSummary, "ended">;
  last?: ResearchRunSummary;
  schedule: ResearchSchedule;
  /** HH:MM, for nightly. */
  at: string;
  line: { line: number; tune: boolean; reason: string };
  /** Waiting for the user, newest first; `ask_total` counts them all. */
  ask: ResearchFinding[];
  ask_total: number;
  /** Added by itself: the newest, and what came within a day before it. */
  added: ResearchFinding[];
  added_total: number;
  /** The vault is locked, so private finds (if there are any) aren't shown. */
  locked: boolean;
  sources: ResearchSource[];
  model?: string;
  effort?: string;
  /** Use API credits when Claude Code isn't available (never for connectors). */
  use_api: boolean;
  /** Only the API key is there: Gmail and Calendar can only be read from a connected account. */
  api_only?: true;
  /** The desktop app can show a folder picker. */
  can_pick: boolean;
}

/** PATCH /api/research: what it names changes. */
export interface ResearchPatch {
  schedule?: ResearchSchedule;
  at?: string;
  line?: number;
  tune?: boolean;
  model?: string | null;
  effort?: string | null;
  use_api?: boolean;
  sources?: Partial<Record<ResearchSourceId, { on?: boolean; folders?: string[] }>>;
}
