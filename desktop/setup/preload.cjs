// What the setup page may ask of the app (desktop/src/setup.ts). CommonJS: a sandboxed preload can't be a module.
const { contextBridge, ipcRenderer } = require("electron");
const ask = (name) => () => ipcRenderer.invoke(`setup:${name}`);
contextBridge.exposeInMainWorld("setup", { start: ask("start"), choose: ask("choose"), phrase: ask("phrase"), copy: ask("copy"), finish: ask("finish") });
