// Starting and stopping everything `llacer serve` runs: the vaults, the server, the journal nudge
// and the Claude Code worker. Shared by the command line (src/cli/llacer.ts) and the desktop app
// (desktop/), which runs it inside its own process.
import { VaultSet } from "../core/vaults.ts";
import { ClaudeCodeEngine, claudeSettings } from "../agent/claude-code.ts";
import { ApiEngine, apiSettings } from "../agent/api.ts";
import { webSettings } from "../agent/prompts.ts";
import { readApiKey } from "../core/api-key.ts";
import { EngineRouter } from "../agent/router.ts";
import { Worker, type WorkerOptions } from "../agent/worker.ts";
import { LlacerServer, browserToken, type ServerInfo, type Startup } from "./server.ts";
import { linkListen, mapTiles, remoteSettings } from "./settings.ts";
import { Calendar } from "./calendar.ts";
import { JournalNudge, journalNudgeHours, windowsToasts, type Notifier } from "./nudges.ts";
import { PushService, allNotifiers } from "./push.ts";
import { listPasskeys } from "./auth.ts";
import { Updates } from "./updates.ts";
import { androidFingerprints } from "./android.ts";
import { logFormat, logger, type LogFormat } from "./log.ts";

export interface ServeOptions {
  /** One vault folder instead of the registered vaults (--vault <path>, or $LLACER_VAULT). */
  vaultPath?: string;
  /** Default: $PORT, else 4823. */
  port?: number;
  /** No Claude Code worker: chat turns run in a separate `llacer worker`. */
  noWorker?: boolean;
  /** A new browser token, signing every browser out. */
  newToken?: boolean;
  /** The Claude Code executable. */
  claude?: string;
  model?: string;
  /**
   * Shows the journal nudge on this computer. Default: Windows toasts (none behind a proxy or off
   * Windows). `openUrl` is the page a click should open.
   */
  notifier?: (openUrl: () => string) => Notifier | null;
  /** This copy's version, and how it updates (the desktop app's). Default: a copy run from source. */
  updates?: Updates;
  /** Starting at sign-in (the installed desktop app's). Default: none, so Settings doesn't offer it. */
  startup?: Startup;
  /** Shows a folder picker on this computer (the desktop app's); null: cancelled. */
  pickFolder?: () => Promise<string | null>;
  /** Where log lines go (default stdout). */
  write?: (line: string) => void;
}

export interface Serving {
  server: LlacerServer;
  vaults: VaultSet;
  remote: ReturnType<typeof remoteSettings>;
  /** Stops the worker, the nudge and the server, then closes the vaults (and their indexes). */
  stop(): Promise<void>;
}

/** Starts what `llacer serve` runs. Bad settings throw before anything starts. */
export async function startServing(opts: ServeOptions = {}): Promise<Serving> {
  const format = logFormat(); // a bad LLACER_LOG_FORMAT stops here, before anything starts
  if (!opts.noWorker) { apiSettings(); claudeSettings({ model: opts.model }); webSettings(); } // and so does a bad LLACER_API_EFFORT, LLACER_WEB or LLACER_FOOD_WEB
  const remote = remoteSettings(); // and a half-done remote access setup
  const tiles = mapTiles(); // and a bad LLACER_MAP_TILES
  const nudgeHours = journalNudgeHours(); // and a bad LLACER_JOURNAL_NUDGE_HOURS
  const lan = linkListen(); // and a bad LLACER_LINK_LISTEN
  const log = logger("server", format, opts.write);
  // Every enabled vault (and the default one) opens now; others open when a browser selects them.
  const vaults = VaultSet.resolve({ vaultArg: opts.vaultPath });
  await vaults.open();
  const v = vaults.default().local; // the journal nudge watches the default vault
  const openUrl = () => `${server.browserOrigin}/?journal`;
  // Toasts on the PC itself (Windows); a container has no desktop to show them on.
  const local = opts.notifier
    ? opts.notifier(openUrl)
    : process.platform === "win32" && !remote?.proxy ? windowsToasts(openUrl, log) : null;
  // And pushed to the phones (and browsers) that turned notifications on, opening llacer there.
  const push = new PushService({ subject: remote?.origin, livePasskeys: () => new Set(listPasskeys().map((p) => p.id)), log });
  const notifier = allNotifiers(local, push.notifier(() => "/?journal"));
  const nudge = new JournalNudge(v, { hours: nudgeHours, notifier, log }); // off: it waits for Settings → Notifications
  // Calendar events among the reminders: off unless calendar_ics / LLACER_CALENDAR_ICS is set.
  const calendar = Calendar.fromConfig({ log: (msg) => log(msg, { level: "warn" }) });
  const server = new LlacerServer(vaults, { browserToken: await browserToken(opts.newToken), remote, log, mapTiles: tiles, nudge, linkListen: lan, push, androidFingerprints: androidFingerprints(), calendar, updates: opts.updates, startup: opts.startup, claudeModel: opts.model, research: { pickFolder: opts.pickFolder, checkConnector: opts.noWorker ? undefined : (id) => new ClaudeCodeEngine({ claude: opts.claude }).checkConnector(id) } });
  try {
    await server.start(opts.port ?? (Number(process.env.PORT) || 4823));
  } catch (err) {
    vaults.close();
    throw err;
  }
  nudge.start();
  server.research.start(); // does nothing until a source is turned on in Settings → Research
  if (remote?.proxy) {
    // No browser on this machine (a container): the launch link only works from inside it.
    log(`llacer: ${remote.origin} through a TLS-ending proxy, which reaches llacer over HTTP on ${remote.proxy.host}:${server.proxyPort}. Signing in with a passkey. Remote unlocks last ${remote.unlockMinutes} minute${remote.unlockMinutes === 1 ? "" : "s"}.`,
      { origin: remote.origin, listen: `${remote.proxy.host}:${server.proxyPort}` });
  } else {
    log(`llacer: ${server.launchUrl}`);
    if (remote) {
      log(`Remote: ${remote.origin} (HTTPS on port ${server.httpsPort}), signing in with a passkey. Remote unlocks last ${remote.unlockMinutes} minute${remote.unlockMinutes === 1 ? "" : "s"}.`,
        { origin: remote.origin, https_port: server.httpsPort });
    }
  }
  if (remote && !server.auth!.passkeyCount) log("No passkeys yet: run `llacer passkey add` to add one.");
  if (lan) log(`Links: other computers' llacer can reach this one's vaults on ${lan.host}:${server.linkPort} (codes from \`llacer link add\`).`, { link_listen: `${lan.host}:${server.linkPort}` });
  for (const [id, why] of vaults.problems) log(`llacer: vault "${id}" isn't available: ${why}`, { level: "warn" });
  const worker = opts.noWorker ? null : startWorker({ url: server.origin, worker_token: server.workerToken, pid: process.pid }, format, opts);

  server.onAiChanged = () => void worker?.reload().catch((err) => log(`Couldn't apply the AI settings: ${err.message}`, { level: "warn" }));

  let stopped: Promise<void> | undefined;
  const stop = () => stopped ??= (async () => {
    await server.research.stop(); // before the worker: it ends its job itself, and goes on at the next start
    worker?.stop();
    server.updates.stop();
    await nudge.stop();
    await server.stop();
    vaults.close();
  })();
  return { server, vaults, remote, stop };
}

/**
 * A worker running chat turns with Claude Code (the user's subscription), falling back to the
 * Claude API when there is a key (ANTHROPIC_API_KEY, or Settings → Assistant), Claude Code isn't available and the user says yes.
 */
export function startWorker(info: ServerInfo, format: LogFormat, opts: Pick<ServeOptions, "claude" | "model" | "write"> = {}, locate?: WorkerOptions["locate"]): Worker {
  let worker: Worker | undefined = undefined;
  const out = logger("worker", format, opts.write);
  const log = (msg: string) => out(format === "json" ? msg : `[worker] ${msg}`);
  const onClose = (conversation: string) => worker?.conversationClosed(conversation);
  const claudeCode = new ClaudeCodeEngine({ claude: opts.claude, model: opts.model, onClose, log });
  const api = new ApiEngine({ onClose, log });
  if (readApiKey()) log(`API fallback ready (${api.model}, effort ${api.effort}); used only after you approve it in a conversation.`);
  const engine = new EngineRouter({ claudeCode, api });
  worker = new Worker({ url: info.url, token: info.worker_token, engine, log, locate });
  void worker.run();
  return worker;
}
