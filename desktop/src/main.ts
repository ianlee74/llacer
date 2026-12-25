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
import { app, BrowserWindow, Menu, Notification, Tray, clipboard, dialog, nativeImage, nativeTheme, powerMonitor, screen, session, shell } from "electron";
import { spawn, spawnSync } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, renameSync, type WriteStream } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { appDataDir, unpinRegisteredVault } from "../../src/core/app-config.ts";
import { startServing, type Serving } from "../../src/server/run.ts";
import { Updates } from "../../src/server/updates.ts";
import { needsFirstVault } from "../../src/core/new-vault.ts";
import type { Notifier } from "../../src/server/nudges.ts";
import { TASK_NAME, removeService } from "../../src/cli/service.ts";
import { CSRF_HEADER } from "../../src/shared/api.ts";
import { appMenu, contextMenu, type PageCommand } from "./menus.ts";
import { fixMacPath } from "./mac-path.ts";
import { focusSetup, runSetup } from "./setup.ts";
import { MIN_SIZE, nextState, placeWindow, readState, writeState, type WindowState } from "./window-state.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const ICON = path.join(ROOT, "desktop", "icon.png"); // drawn from desktop/icon.svg
const APP_ID = "net.llacer.desktop";
const WIN = process.platform === "win32", MAC = process.platform === "darwin";
/** The web app's top bar height in px (.masthead in web/src/shell.css), where the window's buttons sit. */
const MASTHEAD_HEIGHT = 52;
/** How long a clean stop may take before the app exits anyway. */
const STOP_GRACE_MS = 15_000;

let hidden = process.argv.includes("--hidden"); // started at sign-in: tray only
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
  else if (!focusSetup()) show();
});
// A Mac app's Dock icon, clicked with its window closed.
app.on("activate", () => { if (!focusSetup()) show(); });

/** The installed Windows app updates itself. On a Mac llacer only says that a newer version is out. */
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
/** The launch link is still signing the window in, and the page to open once it has (the last one asked for). */
let signingIn = false;
let wanted: string | undefined;
let tray: Tray | null = null;
let quitting = false;
/** Saves the open window's place now: quitting exits without closing it. */
const saveWindows = new Set<() => void>();

const origin = () => serving!.server.browserOrigin;
const ours = (url: string) => { try { return new URL(url).origin === origin(); } catch { return false; } };

async function main(): Promise<void> {
  await app.whenReady();
  if (MAC) {
    // A Mac passes no arguments at sign-in: it says so here instead.
    if (app.getLoginItemSettings().wasOpenedAtLogin) hidden = true;
    if (app.isPackaged) await fixMacPath();
  }
  try {
    // LLACER_VAULT, which setup used to leave set, would limit the app to that one vault.
    const pinned = await unpinRegisteredVault(process.env, { adopt: true });
    if (pinned) say(`LLACER_VAULT names ${pinned}, which isn't a registered vault, so llacer uses only that folder. Unset it to use the registered vaults.`);
    if (needsFirstVault()) {
      say("No vault yet: showing setup.");
      setAppMenu(); // for copy and paste on a Mac
      if (!await runSetup({ root: ROOT, icon: ICON, background: theme().bg, say })) {
        say("Setup was closed before it finished.");
        return void quit();
      }
      hidden = false;
    }
    serving = await startServing({ notifier, write, updates, pickFolder, startup: app.isPackaged ? { on: () => app.getLoginItemSettings(loginArgs()).openAtLogin, set: startAtSignIn } : undefined });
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
  setAppMenu();
  tray = makeTray();
  if (app.isPackaged) updates.start();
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

/** The window, showing llacer's own pages, where it was last time. */
function makeWindow(): BrowserWindow {
  const saved = readState(WINDOW_FILE);
  const w = new BrowserWindow({
    ...placeWindow(saved?.bounds, screen.getAllDisplays().map((d) => d.workArea)),
    minWidth: MIN_SIZE.width, minHeight: MIN_SIZE.height,
    show: false, autoHideMenuBar: true, title: "llacer", icon: ICON,
    // No title bar of its own: the page's top bar is it (draggable; see .desktop in web/src/shell.css
    // and settings.css), with the window's buttons drawn over its right end.
    ...(MAC ? { titleBarStyle: "hidden" as const, titleBarOverlay: { height: MASTHEAD_HEIGHT }, trafficLightPosition: { x: 18, y: (MASTHEAD_HEIGHT - 16) / 2 } } : { titleBarStyle: "hidden" as const, titleBarOverlay: overlay() }),
    backgroundColor: theme().bg,
    webPreferences: { contextIsolation: true, sandbox: true, spellcheck: true },
  });
  w.once("ready-to-show", () => {
    if (saved?.maximized) w.maximize(); // shows it too
    w.show();
  });
  rememberWindow(w, WINDOW_FILE, saved);
  addContextMenu(w);
  // The page's theme-color follows the theme it shows (system, or the device's choice; see
  // web/src/theme.ts), so the window's buttons follow the page, not only the system.
  w.webContents.on("did-change-theme-color", (_e, color) => {
    pageBg = color;
    paint(w);
  });
  w.webContents.on("did-finish-load", () => {
    // The page has its own zoom (Settings, Ctrl + wheel, Ctrl + / − / 0; see web/src/zoom.ts) and
    // takes those keys, so a native zoom set earlier (Electron remembers it) would be stuck: reset it.
    w.webContents.setZoomFactor(1);
    say(`Loaded ${new URL(w.webContents.getURL()).pathname}`);
  });
  w.webContents.on("did-fail-load", (_e, code, why, failed) => say(`Couldn't load ${failed}: ${why} (${code})`));
  w.webContents.setWindowOpenHandler(({ url: target }) => {
    if (!ours(target)) void shell.openExternal(target); // Google Photos, maps, websites
    return { action: "deny" };
  });
  // A reload, or another address, over a new vault's recovery passphrase, which shows once
  // (web/src/leaving.ts). Closing the window only hides it, and quitting doesn't ask.
  w.webContents.on("will-prevent-unload", (e) => {
    const choice = dialog.showMessageBoxSync(w, {
      type: "warning", buttons: ["Keep it open", "Leave"], defaultId: 0, cancelId: 0, title: "llacer",
      message: "The recovery passphrase won't be shown again. Have you saved it?",
    });
    if (choice === 1) e.preventDefault(); // lets it go
  });
  w.webContents.on("will-navigate", (e, target) => {
    if (ours(target)) return;
    e.preventDefault();
    void shell.openExternal(target);
  });
  return w;
}

/** Shows the window, making it first if needed; `url` (a page of llacer's) is opened in it. */
function show(url?: string): void {
  if (!serving) return;
  if (!win || win.isDestroyed()) {
    win = makeWindow();
    win.on("close", (e) => {
      if (quitting) return;
      e.preventDefault(); // to the tray: the server keeps running for other devices
      win?.hide();
    });
    // The launch link signs this window in (a cookie kept in the profile) and goes on to `wanted`.
    signingIn = true;
    wanted = url;
    void load(win, serving.server.launchUrl).then(() => {
      signingIn = false;
      if (wanted && win && !win.isDestroyed()) void load(win, wanted);
      wanted = undefined;
    });
    return;
  }
  // Up first: leaving the page may ask something (will-prevent-unload), which has to be seen with it.
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  if (!url) return;
  if (signingIn) wanted = url; // loading it now could leave the window signed out
  else void load(win, url);
}

/** Loads an address. It never rejects: a load that's cancelled (staying on the page) or fails is only logged. */
function load(w: BrowserWindow, url: string): Promise<void> {
  return w.loadURL(url).catch((err) => say(`Didn't open ${new URL(url).pathname}: ${err.code ?? "it failed"}`)); // not err.message: it has the whole address, and the launch link signs in
}

/** Settings, in the window, on a category. */
const openSettings = (category = ""): void => page(`settings:${category}`);

const WINDOW_FILE = path.join(desktopDir, "window.json");
/** Keeps a window's size, place and whether it's maximized for the next launch, once a change settles. */
function rememberWindow(w: BrowserWindow, file: string, state: WindowState | null): void {
  let timer: NodeJS.Timeout | undefined;
  const save = () => {
    clearTimeout(timer);
    // Until it's been shown it may not be maximized yet; minimized says nothing about where it belongs.
    if (w.isDestroyed() || !w.isVisible() || w.isMinimized() || w.isFullScreen()) return;
    try {
      // Normal bounds: what un-maximizing goes back to.
      state = nextState(state, { bounds: w.getNormalBounds(), maximized: w.isMaximized() });
      writeState(file, state);
    } catch (err) {
      say(`Couldn't save the window's place: ${(err as Error).message}`);
    }
  };
  const soon = () => { clearTimeout(timer); timer = setTimeout(save, 400); };
  w.on("resize", soon);
  w.on("move", soon);
  w.on("maximize", soon);
  w.on("unmaximize", soon);
  w.on("close", save); // to the tray, or for good
  saveWindows.add(save);
  w.on("closed", () => saveWindows.delete(save));
}

// ── menus ───────────────────────────────────────────────────────────────────

/** Sends a window's page a command (web/src/desktop.ts). */
function tell(w: BrowserWindow, command: PageCommand): void {
  void w.webContents.executeJavaScript(`window.dispatchEvent(new CustomEvent("llacer:command", { detail: ${JSON.stringify(command)} })); 0`)
    .catch((err) => say(`The menu's ${command} failed: ${err.message}`));
}

/** Asks the open page to do something, without reloading it; with no page open, opens it at an address that does. */
function page(command: PageCommand): void {
  if (!serving) return; // still setting up
  if (win && !win.isDestroyed() && !signingIn && !win.webContents.isLoading() && ours(win.webContents.getURL())) {
    show();
    tell(win, command);
    return;
  }
  if (command === "new-chat") show(`${origin()}/?new`);
  else if (command.startsWith("settings:")) show(`${origin()}/${command.replace(":", "/").replace(/\/$/, "")}`); // /settings/about, or /settings
}

/**
 * The application menu. A window without a frame has no menu bar on Windows and Linux, so there it's
 * the shortcuts, and Alt (or F10) opens it under the top bar.
 */
function setAppMenu(): void {
  Menu.setApplicationMenu(Menu.buildFromTemplate(appMenu({
    page,
    settings: openSettings,
    journal: () => { if (serving) show(`${origin()}/?journal`); },
    openInBrowser: () => { if (serving) void shell.openExternal(serving.server.launchUrl); },
    showLog: () => shell.showItemInFolder(LOG),
    quit: () => void quit(),
  }, MAC)));
}
/** Alt pressed and let go by itself, or F10, opens the application menu. */
function openMenuByKey(w: BrowserWindow): void {
  if (MAC) return;
  let alt = false;
  w.webContents.on("before-input-event", (e, input) => {
    const plainAlt = input.key === "Alt" && !input.control && !input.shift && !input.meta;
    const opens = (input.type === "keyUp" && plainAlt && alt) || (input.type === "keyDown" && input.key === "F10" && !input.shift);
    alt = input.type === "keyDown" && plainAlt;
    if (!opens) return;
    e.preventDefault();
    Menu.getApplicationMenu()?.popup({ window: w, x: 8, y: MASTHEAD_HEIGHT });
  });
  w.on("blur", () => { alt = false; }); // Alt + Tab
}

function addContextMenu(w: BrowserWindow): void {
  openMenuByKey(w);
  w.webContents.on("context-menu", (_e, params) => {
    const items = contextMenu(params, {
      replaceMisspelling: (word) => w.webContents.replaceMisspelling(word),
      copyText: (text) => clipboard.writeText(text),
      openExternal: (url) => void shell.openExternal(url),
    }, ours);
    if (items.length) Menu.buildFromTemplate(items).popup({ window: w });
  });
}

// ── colors ──────────────────────────────────────────────────────────────────

/** The page's theme-color (null until it says, or when it has none). */
let pageBg: string | null = null;
/** --shell and --fg in web/src/theme.css. */
const DARK = { bg: "#080A1A", fg: "#ECEAF4" }, LIGHT = { bg: "#ECE9E3", fg: "#1C1F44" };
/** The web app's colors: the page's theme when it has said, else the system's. */
function theme(): { bg: string; fg: string } {
  const dark = pageBg ? pageBg.toUpperCase() !== LIGHT.bg : nativeTheme.shouldUseDarkColors;
  return dark ? DARK : LIGHT;
}
/** The window's buttons: on the top bar's own background, as tall as it is. */
function overlay(): Electron.TitleBarOverlay {
  return { color: "#00000000", symbolColor: theme().fg, height: MASTHEAD_HEIGHT };
}
function paint(w: BrowserWindow | null): void {
  if (!w || w.isDestroyed()) return;
  if (!MAC) w.setTitleBarOverlay(overlay());
  w.setBackgroundColor(theme().bg);
}
/** The system switching between light and dark: the window's buttons follow the web app. */
function followTheme(): void {
  nativeTheme.on("updated", () => paint(win));
}

/** The window may use the microphone, notifications and the clipboard, for llacer's own pages only. */
function guardSession(): void {
  const allowed = new Set(["media", "notifications", "clipboard-read", "clipboard-sanitized-write", "fullscreen", "geolocation"]);
  session.defaultSession.setPermissionRequestHandler((wc, permission, done) => done(ours(wc.getURL()) && allowed.has(permission)));
  session.defaultSession.setPermissionCheckHandler((_wc, permission, requestingOrigin) => ours(requestingOrigin) && allowed.has(permission)); // it comes with a trailing slash
}

// ── tray ────────────────────────────────────────────────────────────────────

/** Small for the tray; a Mac's menu bar gets a sharp one for Retina screens too. */
function trayIcon(): Electron.NativeImage {
  const icon = nativeImage.createFromPath(ICON);
  if (!MAC) return icon.resize({ width: 16, height: 16 });
  const small = nativeImage.createEmpty();
  for (const scaleFactor of [1, 2]) small.addRepresentation({ scaleFactor, buffer: icon.resize({ width: 18 * scaleFactor, height: 18 * scaleFactor }).toPNG() });
  return small;
}

function makeTray(): Tray {
  const t = new Tray(trayIcon());
  const remote = serving!.remote;
  t.setToolTip(remote && !remote.proxy ? `llacer: also at ${remote.origin}` : "llacer");
  if (!MAC) { // there a click opens the menu
    t.on("click", () => show());
    t.on("double-click", () => show());
  }
  t.setContextMenu(menu());
  return t;
}

function menu(): Menu {
  const login = app.getLoginItemSettings(loginArgs());
  return Menu.buildFromTemplate([
    { label: "Open llacer", click: () => show() },
    { label: "Journal now", click: () => show(`${origin()}/?journal`) },
    { label: "Add a phone…", click: () => openSettings("devices") },
    { type: "separator" },
    { label: "Unlock…", click: () => show(`${origin()}/?unlock`) },
    { label: "Lock", click: () => void lock() },
    { type: "separator" },
    {
      label: app.isPackaged ? "Start at sign-in" : "Start at sign-in (installed app only)",
      type: "checkbox", checked: app.isPackaged && login.openAtLogin, enabled: app.isPackaged,
      click: (item) => void startAtSignIn(item.checked),
    },
    { label: "Open in browser", click: () => void shell.openExternal(serving!.server.launchUrl) },
    { label: "Settings…", click: () => openSettings() },
    { label: "About and updates…", click: () => openSettings("about") },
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

/** Settings → Research, "Add a folder…": the system's folder picker, over the window it was asked from. */
async function pickFolder(): Promise<string | null> {
  const opts = { title: "Choose a folder for research", buttonLabel: "Add", properties: ["openDirectory" as const] };
  const over = BrowserWindow.getFocusedWindow();
  const { canceled, filePaths } = await (over ? dialog.showOpenDialog(over, opts) : dialog.showOpenDialog(opts));
  return canceled ? null : filePaths[0] ?? null;
}

async function startAtSignIn(on: boolean): Promise<void> {
  if (!app.isPackaged) return; // from the checkout it would start a bare electron.exe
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
    for (const save of saveWindows) save();
    say("Stopping…");
    const timeout = new Promise<void>((resolve) => setTimeout(() => { say("The server didn't stop in time; exiting anyway."); resolve(); }, STOP_GRACE_MS));
    await Promise.race([serving?.stop() ?? Promise.resolve(), timeout]).catch((err) => say(`Stopping failed: ${err?.message ?? err}`));
    say("Stopped.");
    await last?.();
    tray?.destroy();
    // The last lines must reach the log before the process is gone: exit() doesn't wait for them.
    await new Promise<void>((resolve) => { if (logFile) logFile.end(resolve); else resolve(); });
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
