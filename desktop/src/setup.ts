// The first run: a small window that asks where the vault goes and shows its recovery passphrase,
// before the server starts. Nothing is written until the passphrase is said to be saved, so a
// window closed halfway leaves nothing behind, least of all a vault nobody can unlock.
import { BrowserWindow, app, clipboard, dialog, ipcMain, shell, type IpcMainInvokeEvent } from "electron";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { recoveryPhrase } from "../../src/core/crypto.ts";
import { DEFAULT_VAULT } from "../../src/core/app-config.ts";
import { isVault } from "../../src/core/vault.ts";
import { firstVault, vaultFolderIn } from "../../src/core/new-vault.ts";

export interface SetupOptions {
  root: string;
  icon: string;
  background: string;
  say(msg: string): void;
}

let win: BrowserWindow | null = null;

/** Brings the setup window up again (the app was opened a second time). False: it isn't showing. */
export function focusSetup(): boolean {
  if (!win || win.isDestroyed()) return false;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  return true;
}

/** Shows the setup window. True once there's a vault; false if it was closed first. */
export function runSetup(o: SetupOptions): Promise<boolean> {
  const page = path.join(o.root, "desktop", "setup", "index.html");
  const url = pathToFileURL(page).href;
  const phrase = recoveryPhrase();
  const w = win = new BrowserWindow({
    width: 620, height: 640, resizable: false, maximizable: false, fullscreenable: false, show: false,
    title: "Set up llacer", icon: o.icon, backgroundColor: o.background, autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, sandbox: true, preload: path.join(o.root, "desktop", "setup", "preload.cjs") },
  });
  w.once("ready-to-show", () => w.show());
  w.webContents.setWindowOpenHandler(({ url: target }) => {
    if (/^https:\/\//.test(target)) void shell.openExternal(target);
    return { action: "deny" };
  });
  w.webContents.on("will-navigate", (e) => e.preventDefault());

  const describe = (folder: string) => ({ folder, shown: folder.startsWith(os.homedir() + path.sep) ? `~${folder.slice(os.homedir().length)}` : folder, existing: isVault(folder) });
  let folder = vaultFolderIn(DEFAULT_VAULT);

  return new Promise<boolean>((resolve) => {
    let done = false;
    const handlers: Record<string, () => unknown> = {
      "setup:start": () => describe(folder),
      "setup:choose": async () => {
        const { canceled, filePaths } = await dialog.showOpenDialog(w, { title: "Where should your vault go?", buttonLabel: "Use this folder", defaultPath: path.dirname(folder), properties: ["openDirectory", "createDirectory"] });
        if (!canceled && filePaths[0]) folder = vaultFolderIn(filePaths[0]);
        return describe(folder);
      },
      "setup:phrase": () => phrase,
      "setup:copy": () => clipboard.writeText(phrase),
      "setup:finish": async () => {
        try {
          const def = await firstVault(folder, phrase);
          o.say(`Set up the vault "${def.id}".`);
          done = true;
          // Once the page has its answer: closing right away would cut it off.
          setImmediate(() => w.close());
          return {};
        } catch (err: any) {
          o.say(`Setup failed: ${err.message}`);
          return { error: String(err.message) };
        }
      },
    };
    for (const [name, run] of Object.entries(handlers)) {
      ipcMain.handle(name, (e: IpcMainInvokeEvent) => {
        if (e.senderFrame?.url !== url) throw new Error("Not allowed.");
        return run();
      });
    }
    w.on("closed", () => {
      for (const name of Object.keys(handlers)) ipcMain.removeHandler(name);
      win = null;
      resolve(done);
    });
    void w.loadFile(page).catch((err) => { o.say(`Couldn't show setup: ${err.message}`); w.close(); });
    if (process.platform === "darwin") app.focus({ steal: true });
  });
}
