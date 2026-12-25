# llacer for Android

An app icon for your llacer on an Android phone. It's a Trusted Web Activity: Chrome showing your
llacer's web app full screen, with no address bar, plus:

- **Journal reminders** as notifications, even with the app closed (turn them on with *More › Settings › Notifications* in llacer).
- **Share to llacer** from any app: photos and text land in the Assistant's box.
- **The camera** straight from the Assistant's box, for a plate or a label.

The web app has all three on its own too (installed from Chrome's menu, *Add to home screen*). The
app adds a real entry in the app drawer and share sheet, and notifications under its own name.

The phone reaches your llacer the way it already does (see [remote access](../docs/remote-access.md)):
the app opens `https://<your llacer>/` and signs in with your passkey like the browser.

## Build it

GitHub builds it for you, in a **private** copy of this repository (**Import repository** on GitHub; a fork of a
public repository can't be private): the app has your llacer's address in it, and anyone can download what a
public repository builds. You need, once:

1. **A signing key**, made on your PC (it needs `keytool`, from any JDK):

   ```powershell
   node android/scripts/keystore.ts
   ```

   It makes the key in `~\.llacer\android` (back that folder up: a phone only takes updates signed
   with the same key) and prints its fingerprint and the next steps.

2. **Your llacer vouches for the app.** Add the fingerprint to `config.json` as
   `"android_app_fingerprints": ["AB:CD:…"]` and restart llacer.
   `https://<your llacer>/.well-known/assetlinks.json` then names the app. Without it the app
   still works, with an address bar at the top.

3. **The key and your host name in the repository**, the `gh` commands the script printed:
   the secrets `LLACER_ANDROID_KEYSTORE` and `LLACER_ANDROID_KEYSTORE_PASSWORD`, and the variable
   `LLACER_ANDROID_HOST` (your llacer's host name, like `llacer.example.com`).

Then: **Actions → Android app → Run workflow**, with a version higher than the last one you
installed. Download `llacer-android-<version>` from the run (on the phone, or copy it over), unzip
it, and open the `.apk`. Android asks to allow installing apps from that source, once.

## How it fits together

- `app/build.gradle` reads `-PllacerHost` and `-PllacerVersion`; the release build is signed with
  `$LLACER_KEYSTORE`. Pull requests that touch `android/` build it unsigned with a placeholder
  host, as a check.
- The icons are drawn from the web app's logo (`web/public/favicon.svg`) by `node android/scripts/icons.ts` (needs ImageMagick); the PNGs are committed. The launcher icon is adaptive: the logo fills whatever shape the launcher uses, on the dark background.
- The share sheet entry posts to `/share`, which the web app's service worker takes
  (`web/sw.js`): what's shared waits on the phone only until the app picks it up.
- Notifications are Web Push (`src/server/push.ts`): encrypted for the phone, carried by
  Google's push service, and only ever the reminder's text, nothing from the vault.

## Notes

- Chrome checks `assetlinks.json` when the app first opens, and the check may need to reach your
  llacer from Google's side. If your llacer is only reachable over your VPN and the address bar
  stays, the app still works the same.
- Needs Chrome (or another browser with Trusted Web Activity support) on the phone.
