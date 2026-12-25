// Research inside llacer: goes through the sources the user turned on (their folders on this PC, and
// Gmail and Google Calendar through the signed-in Claude) and adds what's worth remembering to the
// default vault. See docs/decisions/design-d4-research.md.
//
// The server does everything but the judging: it scans, keeps the lock, the ledger and the cursors,
// and decides what may be added without asking. Claude gets one small batch at a time, as a job on
// the `research` lane with its own prompt and tools (research-mcp.ts). Each item is noted in the
// ledger as it's dealt with, so a run that's stopped, or a computer that's switched off, loses at
// most the item in hand; the run's own state is on disk and goes on at the next start.
//
// The ledger, cursors, rules and answers are the vault's (.llacer/research), shared with the
// `research` skill in sessions outside llacer; one lock keeps the two apart. The sources, folders and
// schedule belong to this computer: they're in the app folder's research.json, by vault. The
// vault's own sources.yaml only says how to read a source, never which folders: its defaults cover
// a whole home folder, and nobody agreed to that here.
//
// Git is read from folders, from GitHub accounts (git-accounts.ts), or both: the accounts are brought
// up to date once a run, before the first look at git, and the scan puts the two together.
import { existsSync } from "node:fs";
import { mkdir, readFile, realpath, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { appDataDir } from "../core/app-config.ts";
import { ResearchBusy, type Candidate, type Research, type SourcesConfig } from "../core/research.ts";
import { importContacts } from "../core/contacts-import.ts";
import { confidencePct, HELD_REASON } from "../core/review-line.ts";
import { configDir, fetchUsage, lastSessionActivity, parseUsage, researchGate, type Usage } from "../core/claude-usage.ts";
import { atomicWrite } from "../core/util.ts";
import { localIso } from "../core/time.ts";
import type { LocalVault } from "../core/vault.ts";
import type { VaultSet } from "../core/vaults.ts";
import type { EntryMeta } from "../core/types.ts";
import type { ConnectorPlan } from "../agent/connectors.ts";
import type { EngineJob } from "../agent/engine.ts";
import { batchMessage, researchPrompt, windowMessage } from "../agent/research-prompt.ts";
import { CLAUDE_EFFORTS } from "../agent/claude-code.ts";
import {
  CONNECTOR_IDS, RESEARCH_SCHEDULES, RESEARCH_SOURCES,
  type ConnectorId, type ResearchFinding, type ResearchGitChoices, type ResearchGitRepos, type ResearchRunSummary, type ResearchSchedule, type ResearchSource, type ResearchSourceId, type ResearchView,
} from "../shared/api.ts";
import { CREDENTIALS_SEALED } from "../core/credentials.ts";
import { type GitHost } from "../core/git-hosts.ts";
import { remoteOf } from "../core/git-remotes.ts";
import { entryFacts } from "./entry-facts.ts";
import { GitAccountError, GitAccounts, type GitConnection, type Store } from "./git-accounts.ts";
import type { JobQueue } from "./jobs.ts";
import { logger, type Log } from "./log.ts";
import { ResearchBatch, type BatchCounts } from "./research-mcp.ts";

/** Items in one job. */
const BATCH = 12;
/** Jobs in one run; the rest waits for the next. */
const JOBS_PER_RUN = 24;
/** One job for a connector goes through this many days, and at most this many threads or events. */
const WINDOW_DAYS = 7;
const WINDOW_ITEMS = 40;
const JOB_TIMEOUT_MS = 15 * 60_000;
/** A nightly run that couldn't start on time still may, this long. */
const NIGHT_MS = 4 * 3_600_000;
const HOUR_MS = 3_600_000;
const USAGE_TTL_MS = 60_000;
const DAY_MS = 86_400_000;
/** Findings shown at once. */
const SHOWN = 100;

const isConnector = (s: ResearchSourceId): s is ConnectorId => (CONNECTOR_IDS as readonly string[]).includes(s);
const NAMES: Record<ResearchSourceId, string> = { gmail: "Gmail", calendar: "Google Calendar", git: "your repositories", photos: "your photos", files: "your documents", contacts: "your contacts" };
const UNITS: Record<ResearchSourceId, string> = { gmail: "emails", calendar: "events", git: "days of commits", photos: "days of photos", files: "documents", contacts: "contacts" };

type Phase = "forward" | "backfill" | "done";

interface SavedRun {
  id: string;
  started: string;
  /** The user pressed Run now. */
  asked: boolean;
  jobs: number;
  added: number;
  asked_about: number;
  skipped: number;
  phase: Partial<Record<ResearchSourceId, Phase>>;
}

/** One vault's part of research.json. */
interface Saved {
  schedule?: ResearchSchedule;
  at?: string;
  model?: string;
  effort?: string;
  use_api?: boolean;
  /** `accounts`: git only. Their tokens are in files of their own (core/credentials.ts). */
  sources?: Partial<Record<ResearchSourceId, { on?: boolean; folders?: string[]; accounts?: GitConnection[] }>>;
  paused?: boolean;
  /** Going, paused, or cut off (llacer stopped). */
  run?: SavedRun;
  last?: ResearchRunSummary & { id: string };
  /** The date of the last nightly run. */
  night?: string;
  problems?: Partial<Record<ResearchSourceId, string>>;
  /** Git: what of it couldn't be read, while the rest was. */
  partly?: string;
}

export class ResearchError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Why a run ends early: a reason to show, not a failure of llacer's. */
class StopRun extends Error {
  failed: boolean;
  constructor(message: string, failed = false) {
    super(message);
    this.failed = failed;
  }
}

export interface ResearchRunnerOptions {
  vaults: VaultSet;
  jobs: JobQueue;
  researchFor: (vaultId: string) => Research;
  /** A job is over: its token stops working. */
  revoke: (conversation: string) => void;
  /** When the user last did something in llacer (ms). */
  lastActive?: () => number;
  /** Looks at a connector without a model call (ClaudeCodeEngine.checkConnector); default: can't. */
  checkConnector?: (id: ConnectorId) => Promise<ConnectorPlan>;
  /** The folder picker (the desktop app's). */
  pickFolder?: () => Promise<string | null>;
  /** How much of Claude's limits is used; null: can't tell. */
  usage?: () => Promise<Usage | null>;
  /** When Claude Code was last used on this PC, outside llacer (ms). */
  lastSession?: () => number | null;
  statePath?: string;
  /** Tests: a stand-in for GitHub. */
  gitHost?: (token: string) => GitHost;
  intervalMs?: number;
  now?: () => number;
  log?: Log;
}

export class ResearchRunner {
  private o: ResearchRunnerOptions;
  private log: Log;
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  private batches = new Map<string, { batch: ResearchBatch; job: NonNullable<EngineJob["research"]> }>();
  private going: Promise<void> | null = null;
  /** Set to end the run in progress; `keep`: it goes on later (paused, or llacer is stopping). */
  private halt: { keep: boolean; why?: string } | null = null;
  private current: string | null = null;
  private scanning: ResearchSourceId | null = null;
  private progress: ResearchView["progress"];
  private waitingFor: string | undefined;
  private ticking = false;
  private usageRead: { at: number; usage: Usage | null } | null = null;
  private changes: Promise<unknown> = Promise.resolve();
  private counter = 0;
  /** Titles of what was rejected since the start, for a reason given afterwards. */
  private rejected = new Map<string, string>();
  readonly git: GitAccounts;
  /** Stops requests to GitHub with the run. */
  private abort = new AbortController();
  /** The run whose accounts are up to date, and what was wrong with them. */
  private synced: { run: string; problems: string[] } | null = null;

  constructor(o: ResearchRunnerOptions) {
    this.o = o;
    this.log = o.log ?? logger("research");
    this.git = new GitAccounts({ dir: () => path.join(path.dirname(this.file), "research-git"), host: o.gitHost, now: () => this.now() });
  }

  // --- The vault and what's saved about it ---------------------------------------------------
  /** Why there's nothing to research into, or null. Only a vault on this computer: its files are read and written here. */
  private unavailable(): string | null {
    const { vaults } = this.o;
    if (vaults.isRemote(vaults.defaultId)) return "Your default vault is on another computer. Research runs on the computer that has it.";
    if (!vaults.isOpen(vaults.defaultId)) return "Your default vault isn't open.";
    return null;
  }

  private get vault(): LocalVault { return this.o.vaults.default().local; }
  private get research(): Research { return this.o.researchFor(this.o.vaults.defaultId); }
  private get file(): string { return this.o.statePath ?? path.join(appDataDir(), "research.json"); }
  private now(): number { return (this.o.now ?? Date.now)(); }

  private async all(): Promise<Record<string, Saved>> {
    const text = await readFile(this.file, "utf8").catch((err) => { if (err.code === "ENOENT") return "{}"; throw err; });
    try {
      const v = JSON.parse(text);
      return v && typeof v === "object" ? v : {};
    } catch {
      return {};
    }
  }

  private key(vault: LocalVault): string {
    const p = path.resolve(vault.root);
    return process.platform === "win32" ? p.toLowerCase() : p;
  }

  private async saved(vault = this.vault): Promise<Saved> {
    return (await this.all())[this.key(vault)] ?? {};
  }

  /** Changes what's saved, one change at a time. */
  private change(edit: (s: Saved) => void, vault = this.vault): Promise<void> {
    const run = this.changes.then(async () => {
      const all = await this.all();
      const s = all[this.key(vault)] ??= {};
      edit(s);
      await mkdir(path.dirname(this.file), { recursive: true });
      await atomicWrite(this.file, JSON.stringify(all, null, 2) + "\n");
    });
    this.changes = run.catch(() => {});
    return run;
  }

  /** A vault's connected accounts. */
  private accounts(vault: LocalVault): Store {
    return {
      read: async () => (await this.saved(vault)).sources?.git?.accounts ?? [],
      edit: (change) => this.change((s) => {
        const git = (s.sources ??= {}).git ??= {};
        const before = git.accounts?.length ?? 0;
        git.accounts ??= [];
        git.accounts = change(git.accounts) ?? git.accounts;
        // Connecting one turns git on, and taking out the last turns it off when there's no folder either.
        if (git.accounts.length > before) git.on = true;
        else if (before && !git.accounts.length && !git.folders?.length) git.on = false;
        if (git.accounts.length < before) delete s.partly;
      }, vault),
    };
  }

  // --- Starting and stopping ------------------------------------------------------------------
  start(): void {
    const look = () => void this.tick().catch((err) => this.log(`llacer: the research check failed (${err.message}).`, { level: "warn" }));
    look();
    this.timer = setInterval(look, this.o.intervalMs ?? 60_000);
    this.timer.unref();
  }

  /** llacer is stopping: the run in progress goes on at the next start. */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.end({ keep: true });
    await this.going;
    await this.changes;
  }

  /** The run in progress, for tests. */
  get idle(): Promise<void> { return this.going ?? Promise.resolve(); }

  /** Looks once: goes on with a run that was cut off, or starts one that's due. */
  async tick(): Promise<void> {
    if (this.ticking || this.going || this.stopped || this.unavailable()) return;
    this.ticking = true;
    try {
      const s = await this.saved();
      if (s.paused) { this.waitingFor = undefined; return; }
      if (s.run) {
        if (this.o.jobs.workerOnline) this.launch(s.run);
        return;
      }
      const night = this.due(s);
      if (night === null || !this.sourcesOn(s).length) { this.waitingFor = undefined; return; }
      const gate = await this.gate(false, s);
      const ready = gate.go ? await this.ready(s) : null;
      this.waitingFor = gate.go ? ready ?? undefined : gate.reason;
      if (!gate.go || ready || this.going || this.stopped) return;
      await this.begin(false, night || undefined);
    } catch (err) {
      if (!(err instanceof ResearchBusy)) throw err;
      this.waitingFor = "research is running in a Claude session outside llacer";
    } finally {
      this.ticking = false;
    }
  }

  /** Whether a scheduled run is due: the night it's for, "" for an hourly one, null when none is. */
  private due(s: Saved): string | null {
    const now = this.now();
    if (s.schedule === "idle") return !s.last || now - Date.parse(s.last.ended) >= HOUR_MS ? "" : null;
    if (s.schedule !== "nightly") return null;
    const [h, m] = (s.at ?? "02:00").split(":").map(Number);
    for (const back of [0, 1]) { // one due at 23:30 may start after midnight
      const at = new Date(now);
      at.setDate(at.getDate() - back);
      at.setHours(h, m, 0, 0);
      const night = localIso(at).slice(0, 10);
      if (now >= +at && now - +at < NIGHT_MS) return s.night === night ? null : night;
    }
    return null;
  }

  private sourcesOn(s: Saved): ResearchSourceId[] {
    return RESEARCH_SOURCES.filter((id) => s.sources?.[id]?.on && (isConnector(id) || s.sources[id]!.folders?.length || s.sources[id]!.accounts?.length));
  }

  /** What Claude would run on: null when it can't, with the reason. */
  private engine(s: Saved): { api: boolean } | { reason: string } {
    const e = this.o.jobs.engine;
    if (e.ok) return { api: false };
    if (!e.online || !e.api) return { reason: e.reason ?? "Claude Code isn't available." };
    if (!s.use_api) return { reason: `Claude Code isn't available (${e.reason ?? "no reason given"}). To let research use API credits instead, turn that on in Settings → AI.` };
    return { api: true };
  }

  private async ready(s: Saved): Promise<string | null> {
    const e = this.engine(s);
    return "reason" in e ? e.reason : null;
  }

  private async usage(): Promise<Usage | null> {
    if (this.usageRead && this.now() - this.usageRead.at < USAGE_TTL_MS) return this.usageRead.usage;
    const usage = await (this.o.usage ?? (async () => parseUsage(await fetchUsage())))().catch(() => null);
    this.usageRead = { at: this.now(), usage };
    return usage;
  }

  private async gate(asked: boolean, s: Saved) {
    const session = (this.o.lastSession ?? (() => lastSessionActivity(path.join(configDir(), "projects"), [path.join(appDataDir(), "worker")])))();
    const lastActivity = Math.max(session ?? 0, this.o.lastActive?.() ?? 0, this.o.jobs.active ? this.now() : 0) || null;
    const e = this.engine(s);
    // API credits have no such limits; being in the way still counts.
    const usage = "api" in e && e.api ? { fiveHour: { usedPercent: 0, resetsAt: Infinity }, sevenDay: { usedPercent: 0, resetsAt: Infinity } } : await this.usage();
    return researchGate({ usage, now: this.now(), lastActivity, asked });
  }

  /** Run now. */
  async runNow(): Promise<void> {
    const no = this.unavailable();
    if (no) throw new ResearchError(409, no);
    if (this.going) return;
    const s = await this.saved();
    if (!s.run && !this.sourcesOn(s).length) throw new ResearchError(400, "Turn on a source first.");
    const e = this.engine(s);
    if ("reason" in e) throw new ResearchError(409, e.reason);
    this.usageRead = null;
    const gate = await this.gate(true, s);
    if (!gate.go) throw new ResearchError(409, `Not now: ${gate.reason}.`);
    if (s.paused) await this.change((x) => { delete x.paused; });
    if (s.run) {
      s.run.asked = true;
      return this.launch(s.run);
    }
    try {
      await this.begin(true);
    } catch (err) {
      if (err instanceof ResearchBusy) throw new ResearchError(409, "Research is running in a Claude session outside llacer. Try again when it's done.");
      throw err;
    }
  }

  private async begin(asked: boolean, night?: string): Promise<void> {
    if (this.going || this.stopped) return;
    const vault = this.vault;
    const { run_id, started } = await this.research.begin({ mode: "unattended", owner: "app" });
    const run: SavedRun = { id: run_id, started, asked, jobs: 0, added: 0, asked_about: 0, skipped: 0, phase: {} };
    await this.change((s) => { s.run = run; s.problems = {}; delete s.partly; if (night) s.night = night; }, vault);
    this.launch(run);
  }

  private launch(run: SavedRun): void {
    if (this.going || this.stopped) return;
    this.halt = null;
    this.abort = new AbortController();
    this.synced = null;
    this.waitingFor = undefined;
    const vault = this.vault, research = this.research;
    this.going = this.go(run, vault, research)
      .catch((err) => this.log(`llacer: research stopped (${err.message}).`, { level: "warn" }))
      .finally(() => { this.git.rest(); this.going = this.current = this.scanning = null; this.progress = undefined; });
  }

  /** Stops the job in hand, and the run with it. */
  private end(how: { keep: boolean; why?: string }): void {
    if (!this.going) return;
    this.halt = how;
    this.abort.abort();
    if (this.current) this.o.jobs.cancel(this.current);
  }

  /** Stops until Resume; scheduled runs wait too. The lock goes, so a session outside llacer can research meanwhile. */
  async pause(): Promise<void> {
    await this.change((s) => { s.paused = true; });
    this.end({ keep: true });
    await this.going;
  }

  async resume(): Promise<void> {
    await this.change((s) => { delete s.paused; });
    const s = await this.saved();
    if (s.run) await this.runNow();
  }

  /** Ends the run. What it hasn't got to waits for the next. */
  async cancel(): Promise<void> {
    if (this.going) {
      this.end({ keep: false, why: "you stopped it" });
      await this.going;
    } else {
      const s = await this.saved();
      if (s.run) await this.finish(s.run, this.vault, this.research, "you stopped it");
    }
    await this.change((s) => { delete s.paused; });
  }

  // --- A run -----------------------------------------------------------------------------------
  private async go(run: SavedRun, vault: LocalVault, research: Research): Promise<void> {
    try {
      // Its own lock from before a restart or a pause is taken over; anyone else's is left alone.
      const now = localIso();
      await research.take({ run_id: run.id, started: run.started, pid: process.pid, owner: "app", host: os.hostname(), beat: now });
    } catch (err) {
      if (!(err instanceof ResearchBusy)) throw err;
      this.waitingFor = "research is running in a Claude session outside llacer";
      return; // it goes on once that's over
    }
    let why: string | undefined;
    let failed = false;
    try {
      await this.sources(run, vault, research);
    } catch (err: any) {
      why = err.message;
      failed = !(err instanceof StopRun) || err.failed;
    }
    // Read through a function: `halt` changes while the run waits for its jobs.
    const halt = this.halted();
    if (halt?.keep) {
      await this.saveRun(run, vault);
      await research.release(run.id);
      return;
    }
    if (failed) this.log("llacer: research stopped on an error; the Research tab says which.", { level: "warn" });
    await this.finish(run, vault, research, halt?.why ?? why, failed && !halt);
  }

  private halted() { return this.halt; }

  private async saveRun(run: SavedRun, vault: LocalVault): Promise<void> {
    await this.change((s) => { s.run = run; }, vault);
  }

  private async finish(run: SavedRun, vault: LocalVault, research: Research, stopped?: string, failed = false): Promise<void> {
    const last = {
      id: run.id, started: run.started, ended: new Date(this.now()).toISOString(), added: run.added, asked: run.asked_about, skipped: run.skipped,
      ...(stopped ? { stopped } : {}), ...(failed ? { failed: true as const } : {}),
    };
    await research.end(run.id, { auto_saved: run.added, pending: run.asked_about, skipped: run.skipped, in_app: true, ...(stopped ? { stopped } : {}) });
    await this.change((s) => { delete s.run; s.last = last; }, vault);
  }

  /** What's new in each source first, then further back, a job at a time in turn. */
  private async sources(run: SavedRun, vault: LocalVault, research: Research): Promise<void> {
    for (;;) {
      const s = await this.saved(vault);
      const on = this.sourcesOn(s);
      const phase = (id: ResearchSourceId) => run.phase[id] ?? "forward";
      const todo = [...on.filter((id) => phase(id) === "forward"), ...on.filter((id) => phase(id) === "backfill")];
      if (!todo.length) return;
      const round = phase(todo[0]) === "forward" ? [todo[0]] : todo;
      for (const id of round) {
        await this.check(run, vault, research);
        this.scanning = id;
        this.progress = undefined;
        try {
          run.phase[id] = await this.step(id, phase(id), run, vault, research, s);
        } catch (err: any) {
          if (err instanceof StopRun || this.halted()) throw err;
          // This source can't be read now: the others still can.
          run.phase[id] = "done";
          await this.problem(id, err.message, vault);
          this.log(`llacer: research couldn't read a source (${id}).`, { level: "warn" });
        }
        await this.saveRun(run, vault);
      }
    }
  }

  private async problem(id: ResearchSourceId, why: string, vault: LocalVault): Promise<void> {
    await this.change((s) => { (s.problems ??= {})[id] = why; }, vault);
  }

  /** Between jobs: still wanted, still ours, and still within Claude's limits? */
  private async check(run: SavedRun, vault: LocalVault, research: Research): Promise<void> {
    if (this.halted()) throw new StopRun("stopped");
    if (run.jobs >= JOBS_PER_RUN) throw new StopRun("that's enough for one run; the next one goes on from here");
    if (this.o.vaults.isRemote(this.o.vaults.defaultId) || this.vault !== vault) throw new StopRun("the default vault changed");
    if (!await research.beat(run.id)) throw new StopRun("another research run took over");
    const s = await this.saved(vault);
    const e = this.engine(s);
    if ("reason" in e) throw new StopRun(e.reason, true);
    const gate = await this.gate(run.asked, s);
    if (!gate.go) throw new StopRun(gate.reason);
  }

  /** One job of a source (or none, when nothing is left): where the source is afterwards. */
  private async step(id: ResearchSourceId, phase: Phase, run: SavedRun, vault: LocalVault, research: Research, s: Saved): Promise<Phase> {
    if (id === "contacts") return this.contacts(run, vault, research, s);
    if (isConnector(id)) return this.window(id, phase, run, vault, research, s);
    const direction = phase as "forward" | "backfill";
    if (id === "git" && !await this.sync(run, vault, s)) return phase;
    await research.startCursor(id);
    const config = await this.config(id, s, research);
    const accountRepos = id === "git" && s.sources?.git?.accounts?.length ? await this.git.forScan(this.accounts(vault)) : undefined;
    const scan = await research.scan(id, { direction, budget: BATCH, config, accountRepos, photoCache: path.join(path.dirname(this.file), "research-photos.json") }) as {
      candidates: Candidate[]; indexing?: { remaining?: number; total?: number; busy?: boolean }; done?: boolean; truncated?: boolean; remaining?: number; already_reviewed?: number;
      checkpoint_after_recording?: { forward?: string; backfill?: string }; advice?: string;
    };
    if (!scan.checkpoint_after_recording) { // photos: the index is still being built, some thousands at a time
      this.progress = { done: (scan.indexing?.total ?? 0) - (scan.indexing?.remaining ?? 0), total: scan.indexing?.total, unit: "photos indexed" };
      if (scan.indexing?.busy) throw new Error("Another part of llacer is indexing photos. It's tried again next time.");
      return phase;
    }
    const remotes = id === "git" ? await this.ownRemotes(vault) : [];
    const items = scan.candidates.filter((c) => !this.isLlacers(c, vault, remotes));
    const own = scan.candidates.filter((c) => !items.includes(c));
    if (own.length) await research.record(run.id, id, own.map((c) => ({ ref: c.ref, also: c.also, outcome: "skipped", note: "llacer's own files" })));
    if (items.length) {
      const total = (scan.already_reviewed ?? 0) + scan.candidates.length + (scan.remaining ?? 0);
      this.progress = { done: scan.already_reviewed ?? 0, total, unit: UNITS[id] };
      await this.batch({ id, items, run, vault, research, s });
    }
    await research.checkpoint(id, scan.checkpoint_after_recording);
    if (scan.truncated) return phase;
    return phase === "forward" ? "backfill" : "done";
  }

  /** The vault and the app folder may be under a folder the user added; they're not the user's documents. */
  private isLlacers(c: Candidate, vault: LocalVault, remotes: string[]): boolean {
    const at = c.path ?? c.folder;
    if (typeof at === "string" && [vault.root, appDataDir()].some((dir) => within(at, dir))) return true;
    return remotes.some((name) => [c.ref, ...(c.also ?? [])].some((ref) => ref.startsWith(`git:${name}:`)));
  }

  /** Where the vault and the app folder are backed up to on GitHub, if they are: an account lists that repository too. */
  private async ownRemotes(vault: LocalVault): Promise<string[]> {
    const all = await Promise.all([vault.root, appDataDir()].map((dir) => remoteOf(dir)));
    return all.flatMap((r) => r.name ?? r.alias ?? []);
  }

  /**
   * Brings the GitHub accounts up to date, once a run and some repositories at a time: false when
   * there's more to do. Then says what of git can't be read, if anything.
   */
  private async sync(run: SavedRun, vault: LocalVault, s: Saved): Promise<boolean> {
    if (this.synced?.run !== run.id) {
      let problems: string[] = [];
      if (s.sources?.git?.accounts?.length) {
        const progress = (done: number, total: number) => { this.progress = { done, total, unit: "repositories checked" }; };
        const at = await this.git.sync(this.accounts(vault), run.id, { signal: this.abort.signal, onProgress: progress })
          .catch((err) => { throw this.halted() ? new StopRun("stopped") : err; });
        if (!at.finished) { progress(at.done, at.total); return false; }
        problems = at.problems;
      }
      this.synced = { run: run.id, problems };
      this.progress = undefined;
    }
    const { folders = [], accounts = [] } = s.sources?.git ?? {};
    const missing = folders.filter((f) => !existsSync(f));
    const partly = [
      ...this.synced.problems,
      ...(missing.length && (missing.length < folders.length || accounts.length) ? [`${missing.length === 1 ? "This folder isn't" : "These folders aren't"} there now: ${missing.join(", ")}. The rest was read.`] : []),
    ].join(" ") || undefined;
    if (partly !== s.partly) await this.change((x) => { x.partly = partly; }, vault);
    return true;
  }

  /** How to read a source: the vault's own settings for it, but only the folders added in Settings. */
  private async config(id: ResearchSourceId, s: Saved, research: Research): Promise<SourcesConfig> {
    const cfg = await research.sources();
    const only = (x: ResearchSourceId) => (x === id ? s.sources?.[x]?.folders ?? [] : []);
    // Folders to pass over (AppData, node_modules…) inside what was added, not above it: adding one is asking for it.
    const passOver = (names: string[] | undefined, roots: string[]) => (names ?? []).filter((n) => !roots.some((r) => path.resolve(r).split(path.sep).includes(n)));
    const missing = only(id).filter((f) => !existsSync(f));
    const others = id === "git" && (missing.length < only(id).length || !!s.sources?.git?.accounts?.length); // sync() says which is missing
    if (missing.length && !others) throw new Error(`This folder isn't there now: ${missing[0]}`); // a drive that's unplugged isn't an empty one
    return {
      ...cfg,
      git: { ...cfg.git, roots: only("git") },
      photos: { ...cfg.photos, roots: only("photos"), takeout_roots: [] },
      files: { ...cfg.files, roots: only("files"), exclude: passOver(cfg.files.exclude, only("files")) },
      contacts: { ...cfg.contacts, paths: only("contacts") },
    };
  }

  /** An address book needs no judging: the importer merges it, and asks through to-dos where two records disagree. */
  private async contacts(run: SavedRun, vault: LocalVault, research: Research, s: Saved): Promise<Phase> {
    const config = await this.config("contacts", s, research);
    const scan = await research.scan("contacts", { budget: 100_000, config }) as { candidates: Candidate[]; files: string[] };
    if (!scan.files.length) throw new Error("There's no vCard export (.vcf) there. In contacts.google.com, choose Export, then vCard.");
    if (!scan.candidates.length) return "done";
    await importContacts(vault, research, { paths: config.contacts.paths, run_id: run.id });
    const { unseen } = await research.seen("contacts", scan.candidates.map((c) => c.ref)); // it notes the ones it imported
    if (unseen.length) await research.record(run.id, "contacts", unseen.map((ref) => ({ ref, outcome: "recorded" })));
    await research.checkpoint("contacts", { forward: localIso() });
    return "done";
  }

  /** One stretch of Gmail or the calendar. The cursor moves only over what the job says it went through. */
  private async window(id: ConnectorId, phase: Phase, run: SavedRun, vault: LocalVault, research: Research, s: Saved): Promise<Phase> {
    const engine = this.engine(s);
    if ("api" in engine && engine.api) throw new Error(`${NAMES[id]} can only be read through Claude Code, not with an API key.`);
    const c = await research.startCursor(id);
    const now = this.now();
    let from: string, to: string;
    if (phase === "forward") {
      from = c.forward!;
      to = localIso(new Date(Math.min(now, Date.parse(from) + WINDOW_DAYS * DAY_MS)));
      if (Date.parse(to) - Date.parse(from) < HOUR_MS) return c.backfill_done ? "done" : "backfill";
    } else {
      if (c.backfill_done) return "done";
      to = c.backfill!;
      from = localIso(new Date(Date.parse(to) - WINDOW_DAYS * DAY_MS));
    }
    const batch = await this.batch({ id, window: { from, to }, run, vault, research, s, backfill: phase === "backfill" });
    const { complete, reached, nothing_older } = batch.done!;
    if (phase === "forward") {
      // Newest first: a stretch it didn't finish is gone through again, and what's in the ledger is passed over.
      if (complete) await research.checkpoint(id, { forward: to });
      else if (!batch.handled.size) throw new Error(`${NAMES[id]}: Claude couldn't get through ${from.slice(0, 10)} to ${to.slice(0, 10)}.`);
      return "forward";
    }
    if (!complete && !batch.handled.size) throw new Error(`${NAMES[id]}: Claude couldn't get through ${from.slice(0, 10)} to ${to.slice(0, 10)}.`);
    // `reached` is a day it may have only partly gone through: that day is looked at again.
    const back = complete ? from : [localIso(new Date(Date.parse(`${reached}T00:00:00`) + DAY_MS)), to].sort()[0];
    await research.checkpoint(id, { backfill: back, ...(nothing_older ? { backfill_done: true } : {}) });
    return nothing_older ? "done" : "backfill";
  }

  /** Runs a job, and again for what it left out. What's still left is set aside, and said so in the ledger. */
  private async batch(o: { id: Exclude<ResearchSourceId, "contacts">; items?: Candidate[]; window?: { from: string; to: string }; backfill?: boolean; run: SavedRun; vault: LocalVault; research: Research; s: Saved }): Promise<ResearchBatch> {
    const { id, run, vault, research, s } = o;
    let left = o.items;
    for (let attempt = 1; ; attempt++) {
      const before = this.progress?.done ?? 0;
      const batch: ResearchBatch = new ResearchBatch({
        vault, research, runId: run.id, source: id, items: left && new Map(left.map((c) => [c.ref, c])), window: o.window,
        onChange: (n: BatchCounts) => {
          run.added += n.added;
          run.asked_about += n.asked;
          run.skipped += n.skipped;
          this.progress = { ...(this.progress ?? { unit: UNITS[id] }), done: before + batch.handled.size };
          this.saveRun(run, vault).catch(() => {}); // saved again after the job
        },
      });
      const { line } = await research.reviewLine();
      const conversation = `research-${run.id}-${++this.counter}`;
      this.batches.set(conversation, {
        batch,
        job: { prompt: researchPrompt({ source: id, rules: await research.rules(), line }), connector: isConnector(id) ? id : undefined, model: s.model, effort: s.effort },
      });
      run.jobs++;
      const text = left ? batchMessage(left) : windowMessage({ ...o.window!, backfill: !!o.backfill, limit: WINDOW_ITEMS });
      const engine = this.engine(s);
      const job = this.o.jobs.add({ conversation, text, approve_api: "api" in engine && engine.api }, "research");
      this.current = job.id;
      if (this.halted()) this.o.jobs.cancel(job.id);
      const timer = setTimeout(() => this.o.jobs.cancel(job.id), JOB_TIMEOUT_MS);
      timer.unref();
      const over = await this.o.jobs.over(job.id);
      clearTimeout(timer);
      this.current = null;
      this.batches.delete(conversation);
      this.o.revoke(conversation);
      await batch.close();
      await this.saveRun(run, vault);
      if (this.halted()) throw new StopRun("stopped");
      if (over.status === "error") {
        const result = over.events.find((e) => e.t === "result");
        const why = (result?.t === "result" && result.error) || "Claude didn't finish.";
        // A connector that isn't as expected concerns that source only.
        if (isConnector(id)) throw new Error(why === "Stopped." ? "Claude took too long." : why);
        throw new StopRun(why === "Stopped." ? "Claude took too long." : why, true);
      }
      if (!left) {
        if (batch.done) return batch;
        if (attempt < 2) continue;
        throw new Error(`${NAMES[id]}: Claude stopped before it had gone through the dates.`);
      }
      left = left.filter((c) => !batch.handled.has(c.ref));
      if (!left.length) return batch;
      if (attempt >= 2) {
        await research.record(run.id, id, left.map((c) => ({ ref: c.ref, outcome: "deferred", note: "Claude passed over it twice" })));
        return batch;
      }
    }
  }

  // --- What the server asks ---------------------------------------------------------------------
  /** For /mcp: the batch a research token is for. */
  batchOf(conversation: string): ResearchBatch | undefined {
    return this.batches.get(conversation)?.batch;
  }

  /** For the worker: what makes a queued job a research job. */
  jobOf(conversation: string): EngineJob["research"] | undefined {
    return this.batches.get(conversation)?.job;
  }

  /** Changes the settings: all of the patch, or (when something is wrong) none. */
  async configure(patch: Record<string, any>): Promise<void> {
    const no = this.unavailable();
    if (no) throw new ResearchError(409, no);
    const bad = (why: string) => new ResearchError(400, why);
    const vault = this.vault;
    const next: Saved = {};
    if ("schedule" in patch) {
      if (!RESEARCH_SCHEDULES.includes(patch.schedule)) throw bad(`schedule must be ${RESEARCH_SCHEDULES.join(", ")}.`);
      next.schedule = patch.schedule;
    }
    if ("at" in patch) {
      if (typeof patch.at !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(patch.at)) throw bad("at must be a time, like 02:00.");
      next.at = patch.at;
    }
    if ("model" in patch) {
      if (patch.model !== null && !(typeof patch.model === "string" && /^[a-z0-9][\w.:@\/\[\]-]{0,99}$/i.test(patch.model))) throw bad("model must be a model id.");
      next.model = patch.model ?? undefined;
    }
    if ("effort" in patch) {
      if (patch.effort !== null && !CLAUDE_EFFORTS.includes(patch.effort)) throw bad(`effort must be ${CLAUDE_EFFORTS.join(", ")}.`);
      next.effort = patch.effort ?? undefined;
    }
    if ("use_api" in patch) {
      if (typeof patch.use_api !== "boolean") throw bad("use_api must be true or false.");
      next.use_api = patch.use_api;
    }
    const sources: NonNullable<Saved["sources"]> = {};
    if ("sources" in patch) {
      if (!patch.sources || typeof patch.sources !== "object") throw bad("sources must be an object.");
      for (const [id, v] of Object.entries(patch.sources as Record<string, any>)) {
        if (!(RESEARCH_SOURCES as readonly string[]).includes(id) || !v || typeof v !== "object") throw bad(`No source "${id}".`);
        const source: { on?: boolean; folders?: string[] } = {};
        if ("on" in v) {
          if (typeof v.on !== "boolean") throw bad("on must be true or false.");
          source.on = v.on;
        }
        if ("folders" in v) {
          if (isConnector(id as ResearchSourceId) || !Array.isArray(v.folders) || v.folders.length > 50) throw bad("folders must be a list of folders.");
          source.folders = [];
          for (const f of v.folders) source.folders.push(await this.folder(f, id as ResearchSourceId, vault));
          source.folders = [...new Set(source.folders)];
        }
        sources[id as ResearchSourceId] = source;
      }
    }
    if ("line" in patch || "tune" in patch) {
      await this.research.setReviewLine({ line: patch.line, tune: patch.tune }).catch((err) => { throw bad(err.message); });
    }
    await this.change((s) => {
      Object.assign(s, next);
      for (const [id, v] of Object.entries(sources) as [ResearchSourceId, { on?: boolean; folders?: string[] }][]) {
        const src = (s.sources ??= {})[id] = { ...s.sources?.[id], ...v };
        // The first folder turns a source on, and taking the last one out turns it off, unless git still has an account.
        if (v.folders && v.on === undefined && (v.folders.length || !src.accounts?.length)) src.on = v.folders.length > 0;
        if (!src.on || v.folders) {
          delete s.problems?.[id];
          if (id === "git") delete s.partly;
        }
      }
    }, vault);
    // Turned on: look right away whether it can be read, so Settings can say so.
    for (const id of CONNECTOR_IDS) if (sources[id]?.on) await this.lookAt(id, vault);
  }

  /** Checks a connector (no model call) and keeps what's wrong with it, if anything. */
  private async lookAt(id: ConnectorId, vault: LocalVault): Promise<void> {
    const plan = this.o.checkConnector ? await this.o.checkConnector(id) : { ok: false as const, reason: "Claude Code runs somewhere else, so llacer can't check it here." };
    await this.change((s) => {
      if (plan.ok) delete s.problems?.[id];
      else (s.problems ??= {})[id] = plan.reason;
    }, vault);
  }

  private async folder(given: unknown, id: ResearchSourceId, vault: LocalVault): Promise<string> {
    const bad = (why: string) => new ResearchError(400, why);
    if (typeof given !== "string" || !path.isAbsolute(given.trim())) throw bad("Give a folder's whole path.");
    const at = path.resolve(given.trim());
    if (/^(\\\\|\/\/)[.?]/.test(at) || at.includes("|")) throw bad(`llacer can't read ${at}.`);
    const real = await realpath(at).catch(() => null);
    const st = real ? await stat(real) : null;
    if (!st || !(st.isDirectory() || (id === "contacts" && /\.vcf$/i.test(at)))) throw bad(`There's no folder ${at}.`);
    if ([vault.root, appDataDir()].some((dir) => within(at, dir) || within(real!, dir))) throw bad("That's one of llacer's own folders.");
    return at;
  }

  // --- GitHub accounts ----------------------------------------------------------------------------
  /** Does something with the default vault's accounts; their refusals are the user's to read. */
  private async withAccounts<T>(work: (git: GitAccounts, store: Store) => Promise<T>): Promise<T> {
    const no = this.unavailable();
    if (no) throw new ResearchError(409, no);
    try {
      return await work(this.git, this.accounts(this.vault));
    } catch (err) {
      throw err instanceof GitAccountError ? new ResearchError(err.status, err.message) : err;
    }
  }

  connectGit(token: unknown): Promise<void> { return this.withAccounts((git, store) => git.connect(store, token)); }
  reconnectGit(id: string, token: unknown): Promise<void> { return this.withAccounts((git, store) => git.reconnect(store, id, token)); }
  disconnectGit(id: string): Promise<void> { return this.withAccounts((git, store) => git.disconnect(store, id)); }
  chooseGit(id: string, choices: ResearchGitChoices): Promise<void> { return this.withAccounts((git, store) => git.choose(store, id, choices)); }
  gitRepos(id: string): Promise<ResearchGitRepos> { return this.withAccounts((git, store) => git.repos(store, id)); }

  /** What the view says of git beyond the other sources. */
  private async gitView(s: Saved): Promise<Pick<ResearchSource, "accounts" | "sealed" | "partly" | "problem">> {
    const all = s.sources?.git?.accounts ?? [];
    const base = { accounts: await this.git.view(all), sealed: CREDENTIALS_SEALED };
    if (!s.sources?.git?.on || s.problems?.git) return base;
    const expired = await Promise.all(all.filter((c) => c.expired).map(async (c) => `GitHub sign-in for ${await this.git.nameOf(c, all)} has expired. Research uses only what it read before until you reconnect.`));
    const problem = [...expired, ...(s.partly ? [s.partly] : [])].join(" ");
    return { ...base, ...(problem ? { problem, partly: true as const } : {}) };
  }

  async pickFolder(): Promise<string | null> {
    if (!this.o.pickFolder) throw new ResearchError(404, "There's no folder picker here.");
    return this.o.pickFolder();
  }

  // --- What it found --------------------------------------------------------------------------------
  private async found(id: string): Promise<EntryMeta> {
    const no = this.unavailable();
    if (no) throw new ResearchError(409, no);
    const vault = this.vault;
    await vault.refresh();
    const meta = vault.getEntry(id)?.meta;
    if (meta?.author === "agent" && (meta.research_run || meta.review)) return structuredClone(meta);
    const hidden = !meta && !vault.session.unlocked && (await vault.listPrivateStubs()).some((x) => x.id === id);
    throw hidden ? new ResearchError(423, "This is private. Unlock to open it.") : new ResearchError(404, "Not found.");
  }

  /** Yes, keep. */
  async keep(id: string): Promise<void> {
    const meta = await this.found(id);
    if (meta.review !== "pending") return;
    await this.vault.updateEntryMeta(id, { review: "approved" });
    await this.research.answered(meta, "keep");
  }

  /** No, reject; or Don't journal, for one it added by itself. It goes to the vault's trash. */
  async reject(id: string, reason?: string): Promise<void> {
    const meta = await this.found(id);
    await this.vault.trashEntry(id);
    if (!meta.private) this.rejected.set(id, meta.title);
    await this.research.answered(meta, "reject", reason);
  }

  /** Takes a reject back. */
  async undo(id: string): Promise<void> {
    const no = this.unavailable();
    if (no) throw new ResearchError(409, no);
    const { vault, research } = this;
    await vault.restoreEntry(id).catch((err) => { throw new ResearchError(404, err.message); });
    const meta = vault.getEntry(id)?.meta;
    await research.unrejected(id, meta?.private ? undefined : meta?.title);
    this.rejected.delete(id);
  }

  /** Why it was rejected: a rule for next time. Not for a private one: rules.md isn't encrypted. */
  async why(id: string, reason: string): Promise<void> {
    const title = this.rejected.get(id);
    if (!title) throw new ResearchError(404, "That was too long ago. Tell llacer in a chat instead.");
    await this.research.addRejectionExample(`"${title}" — ${reason}`);
  }

  async view(): Promise<ResearchView> {
    const no = this.unavailable();
    const base = { schedule: "manual" as const, at: "02:00", use_api: false, can_pick: !!this.o.pickFolder };
    if (no) return { ...base, unavailable: no, state: "idle", line: { line: 80, tune: true, reason: "" }, ask: [], ask_total: 0, added: [], added_total: 0, locked: false, sources: [] };
    const vault = this.vault, research = this.research;
    await vault.refresh();
    const s = await this.saved(vault);
    const status = await research.status();
    const lock = status.lock as { owner?: string } | null;
    const metas = vault.allEntries().map((e) => e.meta).filter((m) => m.author === "agent" && (m.research_run || m.review));
    const newest = (a: EntryMeta, b: EntryMeta) => b.created.localeCompare(a.created);
    const ask = metas.filter((m) => m.review === "pending").sort(newest);
    const line = status.review;
    const kept = await research.keptEntries();
    // One the user said yes to was asked about, not added by itself. A day's worth, up to the
    // newest: a later run that finds nothing mustn't hide them.
    const byItself = metas.filter((m) => m.research_run && m.review === "approved" && !kept.has(m.id)).sort(newest);
    const added = byItself.filter((m) => Date.parse(m.created) > Date.parse(byItself[0].created) - DAY_MS);
    const engine = this.o.jobs.engine;
    const git = await this.gitView(s);
    return {
      ...base,
      state: this.going && !s.paused ? "running" : s.paused ? "paused" : "idle",
      ...(this.going && this.scanning ? { now: `Reading ${NAMES[this.scanning]}`, progress: this.progress } : {}),
      waiting_for: this.waitingFor ?? (!this.going && lock && lock.owner !== "app" ? "research is running in a Claude session outside llacer" : undefined),
      ...(s.run ? { run: { started: s.run.started, added: s.run.added, asked: s.run.asked_about, skipped: s.run.skipped } } : {}),
      ...(s.last ? { last: (({ id, ...l }) => l)(s.last) } : {}),
      schedule: s.schedule ?? "manual", at: s.at ?? "02:00", model: s.model, effort: s.effort, use_api: !!s.use_api,
      ...(!engine.ok && engine.api ? { api_only: true as const } : {}),
      line,
      ask: await Promise.all(ask.slice(0, SHOWN).map((m) => this.finding(vault, m))), ask_total: ask.length,
      added: await Promise.all(added.slice(0, SHOWN).map((m) => this.finding(vault, m))), added_total: added.length,
      locked: !!vault.config.recipient && !vault.session.unlocked,
      sources: RESEARCH_SOURCES.map((id): ResearchSource => {
        const src = s.sources?.[id], c = status.cursors[id];
        return {
          id, ...(isConnector(id) ? { connector: true as const } : {}), on: !!src?.on, folders: src?.folders ?? [],
          ...(this.going && this.scanning === id ? { scanning: true as const } : {}),
          problem: src?.on ? s.problems?.[id] : undefined,
          reviewed: status.reviewed_items[id] ?? 0,
          ...(status.reviewed_items[id] ? { last: c?.updated, reached: c?.backfill?.slice(0, 10) } : {}),
          ...(c?.backfill_done ? { finished: true as const } : {}),
          ...(id === "git" ? git : {}),
        };
      }),
    };
  }

  /** How many wait for the user, for the tab. Private ones only while unlocked. */
  async waiting(): Promise<number> {
    return this.unavailable() ? 0 : this.vault.allEntries().filter(({ meta: m }) => m.author === "agent" && m.review === "pending").length;
  }

  private async finding(vault: LocalVault, m: EntryMeta): Promise<ResearchFinding> {
    const body = await vault.loadEntry(m.id).then((e) => vault.revealBody(e)).then((r) => r.body, () => "");
    const waits = m.review === "pending";
    return {
      id: m.id, title: m.title, occurred: m.occurred, ...(m.private ? { private: true as const } : {}), facts: entryFacts(vault, m),
      excerpt: body.replace(/\[\[(?:[^\]|]+\|)?([^\]]+)\]\]/g, "$1").replace(/<\/?private[^>]*>/g, "").replace(/\s+/g, " ").trim().slice(0, 240) || undefined,
      from: fromWords(m), confidence: confidencePct(m),
      ...(waits ? { question: m.review_question ?? "Is this right, and worth keeping?", held: m.review_held ? HELD_REASON : undefined } : {}),
    };
  }
}

/** "3 emails", "2 days of commits": what an entry's sources are. */
export function fromWords(m: Pick<EntryMeta, "sources">): string | undefined {
  const words: Record<string, [string, string]> = {
    gmail: ["email", "emails"], email: ["email", "emails"], calendar: ["calendar event", "calendar events"], git: ["day of commits", "days of commits"],
    photos: ["day of photos", "days of photos"], files: ["document folder", "document folders"], contacts: ["contact", "contacts"],
  };
  const n = new Map<string, number>();
  for (const s of m.sources ?? []) n.set(s.type, (n.get(s.type) ?? 0) + 1);
  return [...n].map(([type, k]) => { const [one, many] = words[type] ?? ["source", "sources"]; return `${k} ${k === 1 ? one : many}`; }).join(", ") || undefined;
}

/** Whether a path is a folder or in it. */
function within(at: string, dir: string): boolean {
  const rel = path.relative(path.resolve(dir), path.resolve(at));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}
