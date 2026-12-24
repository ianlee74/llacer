// llacer's desktop app: runs `llacer serve` inside this process and shows the web app in its own
// window. It lives in the tray: closing the window hides it, so phones and other devices keep
// reaching llacer; only Quit stops the server, cleanly (the vaults and their indexes are closed
// before the process ends).
//
//   npm --prefix desktop start      from the checkout (see desktop/README.md)
//   … --hidden                      start in the tray only (how sign-in starts it)
//   … --quit                        stop the running app cleanly
//   … --lock                        lock private data in the running app
//   desktop/dist/…                  the installed app (npm --prefix desktop run dist)
import { app, BrowserWindow, Menu, Notification, Tray, dialog, nativeImage, nativeTheme, powerMonitor, session, shell } from "electron";
import { spawn, spawnSync } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, renameSync, type WriteStream } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { appDataDir, unpinRegisteredVault } from "../../src/core/app-config.ts";
import { startServing, type Serving } from "../../src/server/run.ts";
import { Updates } from "../../src/server/updates.ts";
import type { Notifier } from "../../src/server/nudges.ts";
import { TASK_NAME, removeService } from "../../src/cli/service.ts";
import { CSRF_HEADER } from "../../src/shared/api.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const ICON = path.join(ROOT, "web", "public", "icon-192.png");
const APP_ID = "net.llacer.desktop";
const WIN = process.platform === "win32";
/** The web app's masthead height in px (.masthead in web/src/app.css), where the window's buttons sit. */
const MASTHEAD_HEIGHT = 52;
/** How long a clean stop may take before the app exits anyway. */
const STOP_GRACE_MS = 15_000;

const hidden = process.argv.includes("--hidden"); // started at sign-in: tray only
const desktopDir = path.join(appDataDir(), "desktop");
mkdirSync(desktopDir, { recursive: true });
// Chromium's profile (cookies, cache) under llacer's own app folder, not AppData: see
// appDataDir() for why llacer keeps out of AppData on Windows. Set before the single-instance
// lock, which belongs to this folder: so one app per app folder ($LLACER_DATA), not per computer.
app.setPath("userData", path.join(desktopDir, "profile"));
app.setPath("sessionData", path.join(desktopDir, "profile"));
// One instance: a second launch hands its arguments to the first (below) and exits.
if (!app.requestSingleInstanceLock()) process.exit(0);
// Nothing running to stop or lock: don't start llacer just to do that.
if (process.argv.includes("--quit") || process.argv.includes("--lock")) process.exit(0);
// The app's identity on the taskbar (its icon and name come from the Start menu shortcut with
// this ID). Run from the checkout it gets an ID of its own: Electron makes a Start menu shortcut
// to electron.exe for its notifications, which would otherwise give the installed app Electron's icon.
if (WIN) app.setAppUserModelId(app.isPackaged ? APP_ID : `${APP_ID}.dev`);

// ── log ─────────────────────────────────────────────────────────────────────

const LOG = path.join(desktopDir, "llacer.log");
let logFile: WriteStream | null = null;
try {
  if (existsSync(LOG)) renameSync(LOG, `${LOG}.1`);
  logFile = createWriteStream(LOG, { flags: "a" });
} catch {
  // Without a log file it still runs; in the checkout the output is on the terminal too.
}
function write(line: string): void {
  logFile?.write(line + "\n");
  if (!app.isPackaged) process.stdout.write(line + "\n");
}
const say = (msg: string) => write(`[desktop] ${msg}`);

// ── one instance ────────────────────────────────────────────────────────────

// Opening the app again shows its window; `--quit` stops it cleanly and `--lock` locks private data.
app.on("second-instance", (_e, argv) => {
  if (argv.includes("--quit")) void quit();
  else if (argv.includes("--lock")) void lock();
  else show();
});

/** Only the installed Windows app updates itself: that's the one installer released. */
const updates = new Updates({
  version: app.isPackaged ? app.getVersion() : undefined,
  build: app.isPackaged ? "app" : "source",
  install: app.isPackaged && WIN ? installUpdate : undefined,
  dir: path.join(desktopDir, "updates"),
  log: say,
});
void main();

let serving: Serving | null = null;
let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;

const origin = () => serving!.server.browserOrigin;
const ours = (url: string) => { try { return new URL(url).origin === origin(); } catch { return false; } };

async function main(): Promise<void> {
  await app.whenReady();
  try {
    // LLACER_VAULT, which setup used to leave set, would limit the app to that one vault.
    const pinned = await unpinRegisteredVault(process.env, { adopt: true });
    if (pinned) say(`LLACER_VAULT names ${pinned}, which isn't a registered vault, so llacer uses only that folder. Unset it to use the registered vaults.`);
    serving = await startServing({ notifier, write, updates });
  } catch (err: any) {
    const busy = err?.code === "EADDRINUSE";
    say(`Couldn't start: ${err?.stack ?? err}`);
    dialog.showErrorBox("llacer couldn't start", busy
      ? `Something is already using llacer's port (${err.port ?? "4823"}). It's probably llacer itself, started by "Start llacer.cmd" or the "${TASK_NAME}" background task.\n\nStop it, then open the desktop app again. The background task: Task Scheduler → "${TASK_NAME}" → End, or \`llacer service remove\`.`
      : String(err?.message ?? err));
    app.exit(1);
    return;
  }
  guardSession();
  followTheme();
  watchSessionEnd();
  tray = makeTray();
  if (app.isPackaged && WIN) updates.start();
  if (!hidden) show();
}

/**
 * Windows signing out or shutting down: stop cleanly first. Windows tells only top-level windows,
 * so a small invisible one listens, also when the app started in the tray with no window open.
 * Holding the query back keeps Windows waiting ("llacer is stopping") until the vaults are closed.
 */
function watchSessionEnd(): void {
  if (!WIN) return;
  const watcher = new BrowserWindow({ show: false, width: 1, height: 1, skipTaskbar: true, focusable: false, webPreferences: { sandbox: true } });
  watcher.on("query-session-end", (e) => {
    e.preventDefault();
    void quit();
  });
  watcher.on("session-end", () => void quit());
}

// ── window ──────────────────────────────────────────────────────────────────

/** Shows the window, making it first if needed; `url` (a page of llacer's) is opened in it. */
function show(url?: string): void {
  if (!serving) return;
  if (!win || win.isDestroyed()) {
    win = new BrowserWindow({
      width: 1280, height: 860, minWidth: 380, minHeight: 500,
      show: false, autoHideMenuBar: true, title: "llacer", icon: ICON,
      // No title bar of its own: the web app's masthead is it (draggable; see .desktop in
      // web/src/app.css), with the window's buttons drawn over its right end.
      ...(process.platform === "darwin" ? { titleBarStyle: "hiddenInset" as const } : { titleBarStyle: "hidden" as const, titleBarOverlay: overlay() }),
      backgroundColor: theme().bg,
      webPreferences: { contextIsolation: true, sandbox: true, spellcheck: true },
    });
    win.once("ready-to-show", () => win?.show());
    win.on("close", (e) => {
      if (quitting) return;
      e.preventDefault(); // to the tray: the server keeps running for other devices
      win?.hide();
    });
    // The page's theme-color follows the theme it shows (system, or the device's choice; see
    // web/src/theme.ts), so the window's buttons follow the page, not only the system.
    win.webContents.on("did-change-theme-color", (_e, color) => {
      pageBg = color;
      if (!win || win.isDestroyed()) return;
      if (process.platform !== "darwin") win.setTitleBarOverlay(overlay());
      win.setBackgroundColor(theme().bg);
    });
    win.webContents.on("did-finish-load", () => {
      // The page has its own zoom (Settings, Ctrl + wheel, Ctrl + / − / 0; see web/src/zoom.ts) and
      // takes those keys, so a native zoom set earlier (Electron remembers it) would be stuck: reset it.
      win!.webContents.setZoomFactor(1);
      say(`Loaded ${new URL(win!.webContents.getURL()).pathname}`);
    });
    win.webContents.on("did-fail-load", (_e, code, why, failed) => say(`Couldn't load ${failed}: ${why} (${code})`));
    win.webContents.setWindowOpenHandler(({ url: target }) => {
      if (!ours(target)) void shell.openExternal(target); // Google Photos, maps, websites
      return { action: "deny" };
    });
    win.webContents.on("will-navigate", (e, target) => {
      if (ours(target)) return;
      e.preventDefault();
      void shell.openExternal(target);
    });
    // The launch link signs this window in (a cookie kept in the profile) and goes on to `url`.
    void win.loadURL(serving.server.launchUrl).then(() => { if (url) void win?.loadURL(url); });
    return;
  }
  if (url) void win.loadURL(url);
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

/** The page's theme-color (null until it says, or when it has none). */
let pageBg: string | null = null;
/** The web app's colors (web/src/theme.css): the page's theme when it has said, else the system's. */
function theme(): { bg: string; fg: string } {
  const dark = pageBg ? pageBg.toUpperCase() !== "#F4F1EC" : nativeTheme.shouldUseDarkColors;
  return dark ? { bg: "#0D0F22", fg: "#ECEAF4" } : { bg: "#F4F1EC", fg: "#1C1F44" };
}
/** The window's buttons: on the masthead's own background, as tall as the masthead. */
function overlay(): Electron.TitleBarOverlay {
  return { color: "#00000000", symbolColor: theme().fg, height: MASTHEAD_HEIGHT };
}
/** The system switching between light and dark: the window's buttons follow the web app. */
function followTheme(): void {
  nativeTheme.on("updated", () => {
    if (!win || win.isDestroyed()) return;
    if (process.platform !== "darwin") win.setTitleBarOverlay(overlay());
    win.setBackgroundColor(theme().bg);
  });
}

/** The window may use the microphone, notifications and the clipboard, for llacer's own pages only. */
function guardSession(): void {
  const allowed = new Set(["media", "notifications", "clipboard-read", "clipboard-sanitized-write", "fullscreen", "geolocation"]);
  session.defaultSession.setPermissionRequestHandler((wc, permission, done) => done(ours(wc.getURL()) && allowed.has(permission)));
  session.defaultSession.setPermissionCheckHandler((_wc, permission, requestingOrigin) => requestingOrigin === origin() && allowed.has(permission));
}

// ── tray ────────────────────────────────────────────────────────────────────

function makeTray(): Tray {
  const t = new Tray(nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 }));
  const remote = serving!.remote;
  t.setToolTip(remote && !remote.proxy ? `llacer: also at ${remote.origin}` : "llacer");
  t.on("click", () => show());
  t.on("double-click", () => show());
  t.setContextMenu(menu());
  return t;
}

function menu(): Menu {
  const login = app.getLoginItemSettings(loginArgs());
  return Menu.buildFromTemplate([
    { label: "Open llacer", click: () => show() },
    { label: "Journal now", click: () => show(`${origin()}/?journal`) },
    { label: "Add a phone…", click: () => show(`${origin()}/?adddevice`) },
    { type: "separator" },
    { label: "Unlock…", click: () => show(`${origin()}/?unlock`) },
    { label: "Lock", click: () => void lock() },
    { type: "separator" },
    {
      label: app.isPackaged ? "Start at sign-in" : "Start at sign-in (installed app only)",
      type: "checkbox", checked: app.isPackaged && login.openAtLogin, enabled: app.isPackaged,
      click: (item) => void startAtSignIn(item.checked),
    },
    // Voice input uses the browser's speech service, which Electron hasn't got: speak in the browser.
    { label: "Open in browser", click: () => void shell.openExternal(serving!.server.launchUrl) },
    { label: "About and updates…", click: () => show(`${origin()}/?settings=about`) },
    { label: "Show log", click: () => shell.showItemInFolder(LOG) },
    { type: "separator" },
    { label: "Quit llacer", click: () => void quit() },
  ]);
}

/** Locks private data the way the web app's lock button does (POST /api/lock, recorded in the audit log). */
async function lock(): Promise<void> {
  const res = await signedIn("/api/lock", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })
    .catch((err) => ({ ok: false, status: 0, statusText: String(err.message) }) as Response);
  if (!res.ok) say(`Lock failed: ${res.status} ${res.statusText}`);
  else { say("Locked."); new Notification({ title: "llacer", body: "Private data is locked.", icon: ICON, silent: true }).show(); }
}

/**
 * A request to llacer's API signed in like the window: the profile's sign-in cookie, which the
 * launch link sets. Started in the tray, no window has opened it yet, so this does first.
 */
async function signedIn(apiPath: string, init: RequestInit): Promise<Response> {
  const ses = session.defaultSession;
  const send = () => ses.fetch(`${origin()}${apiPath}`, { ...init, headers: { ...(init.headers as Record<string, string>), [CSRF_HEADER]: "1" } });
  const res = await send();
  if (res.status !== 401) return res;
  await ses.fetch(serving!.server.launchUrl);
  return send();
}

// ── start at sign-in ────────────────────────────────────────────────────────

const loginArgs = () => ({ path: process.execPath, args: ["--hidden"] });

async function startAtSignIn(on: boolean): Promise<void> {
  if (on && WIN && taskInstalled()) {
    const { response } = await dialog.showMessageBox({
      type: "question",
      buttons: ["Remove the task", "Keep both"],
      defaultId: 0, cancelId: 1,
      title: "llacer",
      message: `The "${TASK_NAME}" scheduled task also starts llacer at sign-in.`,
      detail: "Both would try to use the same port, and the second one wouldn't start. Remove the task so the desktop app is what starts llacer? (This stops the task's server if it's running.)",
    });
    if (response === 0) await removeService(say).catch((err) => say(`Couldn't remove the task: ${err.message}`));
  }
  app.setLoginItemSettings({ ...loginArgs(), openAtLogin: on });
  tray?.setContextMenu(menu());
}

function taskInstalled(): boolean {
  return spawnSync("schtasks", ["/Query", "/TN", TASK_NAME], { windowsHide: true }).status === 0;
}

// ── notifications ───────────────────────────────────────────────────────────

/** The journal nudge as a native notification; clicking it opens the check-in. */
function notifier(openUrl: () => string): Notifier {
  const shown = new Map<string, Notification>();
  return {
    async show(nudge) {
      shown.get(nudge.kind)?.close();
      const n = new Notification({ title: nudge.title, body: nudge.message, icon: ICON });
      n.on("click", () => show(openUrl()));
      shown.set(nudge.kind, n);
      n.show();
    },
    async clear(kind) {
      shown.get(kind)?.close();
      shown.delete(kind);
    },
  };
}

// ── quitting ────────────────────────────────────────────────────────────────

let stopping: Promise<void> | undefined;
/** Stops the server cleanly (closing the vaults), runs `last` if given, then exits. */
function quit(code = 0, last?: () => Promise<void>): Promise<void> {
  return stopping ??= (async () => {
    quitting = true;
    say("Stopping…");
    const timeout = new Promise<void>((resolve) => setTimeout(() => { say("The server didn't stop in time; exiting anyway."); resolve(); }, STOP_GRACE_MS));
    await Promise.race([serving?.stop() ?? Promise.resolve(), timeout]).catch((err) => say(`Stopping failed: ${err?.message ?? err}`));
    say("Stopped.");
    await last?.();
    tray?.destroy();
    logFile?.end();
    app.exit(code);
  })();
}

/**
 * Runs a new version's installer once the vaults are closed. It's silent, keeps the install folder,
 * waits for this process to be gone and opens llacer again. If it can't start, this version does.
 */
function installUpdate(file: string): Promise<void> {
  return quit(0, () => new Promise((resolve) => {
    const installer = spawn(file, ["--updated", "/S", "--force-run"], { detached: true, stdio: "ignore" });
    installer.once("spawn", () => { installer.unref(); resolve(); });
    installer.once("error", (err) => {
      say(`The installer didn't start: ${err.message}`);
      app.relaunch();
      resolve();
    });
  }));
}

// Every other way out goes through quit() too: the OS asking (macOS menu, an installer updating
// the app), shutdown, or a stop signal when started from a terminal.
app.on("before-quit", (e) => {
  if (stopping) return;
  e.preventDefault();
  void quit();
});
app.on("window-all-closed", () => { /* stays in the tray */ });
powerMonitor?.on?.("shutdown", () => void quit());
for (const s of ["SIGINT", "SIGTERM", ...(WIN ? ["SIGBREAK"] : [])] as NodeJS.Signals[]) process.on(s, () => void quit());

// A crash mustn't leave a half-working app holding the port: log it, close the vaults, restart.
process.on("uncaughtException", (err) => {
  say(`Unexpected error: ${err.stack ?? err}`);
  if (stopping) return;
  const restarts = Number(process.env.LLACER_DESKTOP_RESTARTS ?? 0);
  if (restarts < 3) {
    process.env.LLACER_DESKTOP_RESTARTS = String(restarts + 1);
    app.relaunch({ args: process.argv.slice(1).filter((a) => a !== "--hidden").concat("--hidden") });
  } else {
    dialog.showErrorBox("llacer stopped", `llacer hit an error it couldn't recover from:\n\n${err.message}\n\nThe log: ${LOG}`);
  }
  void quit(1);
});
process.on("unhandledRejection", (reason) => say(`Unhandled rejection: ${(reason as Error)?.stack ?? reason}`));
