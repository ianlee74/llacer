# llacer desktop app

`llacer serve` and the web app in one tray app. The server runs inside the app's own process
(Electron's Node 24 runs llacer's TypeScript directly, as `node` does), so there is no separate
server, console window or scheduled task.

- **Tray.** Closing the window hides it: the server keeps running, so your phone and other
  devices keep reaching llacer. The tray menu has Open llacer, Journal now, Unlock…, Lock, Start
  at sign-in, Open in browser, Show log and Quit llacer.
- **Quit stops the server cleanly**: the vaults and their indexes are closed before the app
  exits. So do Windows signing out or shutting down, and `llacer.exe --quit`.
- **Start at sign-in** (installed app only) starts it in the tray. Turning it on offers to remove
  the `llacer` scheduled task from `llacer service install`, which would otherwise fight it for
  the port.
- **Journal nudges** are native notifications; clicking one opens the check-in.
- **Remote access is unchanged**: with `public_origin`, `tls_cert` and `tls_key` set
  (docs/remote-access.md), it serves your phones on port 443 just as `llacer serve` does.
- **One instance.** Opening it again shows the window. `--hidden` starts it in the tray only,
  `--quit` stops the running app, `--lock` locks private data in it.

Settings, the vaults and passkeys are the same as `llacer serve`'s (the app folder,
`~\.llacer` on Windows). The app's own files are in `~\.llacer\desktop`: `llacer.log` (the
server's output; the previous run's is `llacer.log.1`) and `profile\` (the window's sign-in
cookie and cache).

## From the checkout

```
npm --prefix desktop ci
npm --prefix web run build
npm --prefix desktop start
```

It runs the checkout's `src/` and `web/dist`. Stop anything else on port 4823 first
(`Start llacer.cmd`, or the scheduled task). Start at sign-in is only offered in the installed
app. To try it on a demo vault without touching your own, unset `LLACER_VAULT` and set
`LLACER_DATA` to a scratch folder and `PORT` to a free port.

## Installer

```
npm --prefix desktop run dist           # desktop/dist/llacer Setup <version>.exe
npm --prefix desktop run dist -- --dir  # just desktop/dist/win-unpacked (quicker, to try it)
```

`scripts/dist.ts` builds the web app, stages `src/`, `skills/`, `web/` and the server's
production dependencies into `desktop/build/app` (the repository's layout, so every relative
path still holds), and packages it with electron-builder. It installs per user (no
administrator), unsigned for now, so Windows SmartScreen asks before the first run.

## What the installed app doesn't do

**Voice input** uses the browser's speech recognition, which Electron doesn't include: the
microphone button reports that it can't reach the speech service. Use the tray's *Open in
browser* (Chrome or Edge) to talk to llacer; replies are still read aloud in the app.

`Start llacer.cmd` follows `origin/main`: it pulls merged pull requests every minute and
restarts. The installed app runs the code it was built from, so a merged change reaches it only
when you build and install a new version. To keep following main, run the desktop app from the
checkout (above), or keep using `Start llacer.cmd`.
