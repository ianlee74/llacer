# llacer desktop app

`llacer serve` and the web app in one tray app. The server runs inside the app's own process
(Electron's Node 24 runs llacer's TypeScript directly, as `node` does), so there is no separate
server, console window or scheduled task.

- **The first run** makes your vault: you pick a folder, it shows the recovery passphrase, and nothing
  is written until you say you've saved it (`src/setup.ts`, `setup/`). A vault that's already there is
  used as it is.
- **Tray.** Closing the window hides it: the server keeps running, so your phone and other
  devices keep reaching llacer. The tray menu has Open llacer, Journal now, Add a phone…, Unlock…, Lock, Start
  at sign-in, Open in browser, Settings…, About and updates…, Show log and Quit llacer.
- **The window** opens where it was, at the size it was (`window.json`), if that screen is still
  there. Alt or F10 opens the menu (File, Edit, View, Window, Help); Ctrl + T starts a new chat and
  Ctrl + , opens Settings, which takes over the window; *‹ Back to llacer* goes back to where you
  were. Right-click has cut, copy and paste, spelling, and a link's own items.
- **Quit stops the server cleanly**: the vaults and their indexes are closed before the app
  exits. So do Windows signing out or shutting down, and `llacer.exe --quit`.
- **Start at sign-in** (installed app only; also in Settings → General) starts it in the tray. Turning it on offers to remove
  the `llacer` scheduled task from `llacer service install`, which would otherwise fight it for
  the port.
- **Journal nudges** are native notifications; clicking one opens the check-in.
- **Remote access is unchanged**: with `public_origin`, `tls_cert` and `tls_key` set
  (docs/remote-access.md), it serves your phones on port 443 just as `llacer serve` does.
- **One instance.** Opening it again shows the window. `--hidden` starts it in the tray only,
  `--quit` stops the running app, `--lock` locks private data in it.

Settings, the vaults and passkeys are the same as `llacer serve`'s (the app folder,
`~\.llacer` on Windows). The app's own files are in `~\.llacer\desktop`: `llacer.log` (the
server's output; the previous run's is `llacer.log.1`), `window.json` (where the window was) and
`profile\` (the window's sign-in cookie and cache). A `settings-window.json` from an older version is
no longer used and can be deleted.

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
npm --prefix desktop run dist           # desktop/dist/llacer-Setup-<version>.exe, or llacer-<version>-mac.dmg on a Mac
npm --prefix desktop run dist -- --dir  # just the unpacked app in desktop/dist (quicker, to try it)
```

`scripts/dist.ts` builds the web app, stages `src/`, `skills/`, `web/` and the server's
production dependencies into `desktop/build/app` (the repository's layout, so every relative
path still holds), and packages it with electron-builder. It installs per user (no
administrator), unsigned for now, so Windows SmartScreen asks before the first run. The Mac app is one
download for Apple silicon and Intel.

The app's icon (taskbar, Start menu, tray, notifications) is `desktop/icon.png`, drawn from
`desktop/icon.svg`. After changing the drawing, make the PNG again with ImageMagick:

```
magick -background none desktop/icon.svg -resize 256x256 -strip -define png:color-type=6 -depth 8 desktop/icon.png
```

The Mac's Dock icon is `desktop/icon-mac.png` (1024 px, with the margin and rounded corners macOS expects).

## Updates

The installed Windows app asks GitHub for the latest release a minute after it starts and then once
a day (the checkbox in **Settings → About and updates** turns that off). A newer one puts a dot on the gear.
Nothing is installed until you press **Update and restart**: llacer downloads the installer, checks
it against the SHA-256 GitHub lists, closes the vaults, installs silently and opens again. On a Mac it
checks the same way, but links to the download instead: open the `.dmg` and replace the app.

No GitHub sign-in is needed. In a private copy of this repository, llacer asks through the
[GitHub CLI](https://cli.github.com)'s sign-in (`gh auth login`); it never sees or keeps a token. Versions before this was added have to
be updated by hand once, with the installer from the Releases page.

## Releases (GitHub Actions)

- **Every pull request** is checked on Linux, where Actions minutes cost half what Windows ones do:
  the typechecks, the tests, and the Linux build of the app started on a demo vault and stopped
  again (`scripts/smoke.ts`, under `xvfb-run`).
- **After a push to main**, *Release llacer* works out whether the PRs merged since the last
  published release need one and, if so, builds that version's Windows installer at once (a
  newer push cancels a build still running and starts its own). *Publish llacer* publishes it as
  release `vX.Y.Z` on the commit it was built from. The tag is the version; nothing is committed
  back to main. The Windows installer is only built for releases, or with *Run workflow* on the
  *Desktop* workflow.
- **How much a PR bumps:** a `release:none`, `release:patch`, `release:minor` or `release:major`
  label wins. Otherwise its title decides: `feat: …` minor, `fix!: …` (or a `BREAKING CHANGE:`
  line in the body) major, `docs:`/`chore:`/`test:`/`ci:`/`build:` none, and anything else,
  such as "Chat: …", a patch. So by default every merge ships a patch release.
- **The first release** is made by hand: push a `v0.1.0` tag, and *Draft tagged release* builds
  it and drafts the release; publish the draft on GitHub. Until a release is published, pushes to
  main release nothing.
- **Signing:** set the `CSC_LINK` (certificate, base64 or URL) and `CSC_KEY_PASSWORD` secrets
  and the installer is signed; without them it isn't.
- **The Mac app** has its own workflow, *Release Mac*, so it never holds up a Windows release. Once a
  day it adds a signed and notarized `.dmg` to the latest release, once the signing secrets are set
  ([docs/mac-signing.md](../docs/mac-signing.md)). A pull request that touches `desktop/` builds a test
  copy and goes through its first run.
- The Linux build is only started in the checks, not released.

**Voice input** is turned into text on this PC by Whisper, since Electron has no speech service of
its own. The first use of the microphone opens Settings → Voice, which downloads it (about 70 MB,
Windows x64 only so far). It isn't in the installer. See
[the decision](../docs/decisions/design-d4-voice.md).

`Start llacer.cmd` follows `origin/main`: it pulls merged pull requests every minute and
restarts. The installed app runs the code it was built from, so a merged change reaches it with the
next release (see *Updates*). To keep following main, run the desktop app from the
checkout (above), or keep using `Start llacer.cmd`.
