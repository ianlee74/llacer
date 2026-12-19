// Makes the Android app's signing key, once, in the app folder (~/.llacer/android), and prints
// what to do with it: its fingerprint goes in config.json (so assetlinks.json names the app), and
// the key itself in the repository's secrets (so GitHub can build the app). Keep the key: an app
// signed with another one can't update this one, and the site would stop vouching for it.
//   node android/scripts/keystore.ts
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { appDataDir } from "../../src/core/app-config.ts";

const dir = path.join(appDataDir(), "android");
const keystore = path.join(dir, "llacer.keystore");
const passwordFile = path.join(dir, "keystore-password.txt");
mkdirSync(dir, { recursive: true });

if (!existsSync(keystore)) {
  const password = randomBytes(18).toString("base64url");
  writeFileSync(passwordFile, password, { mode: 0o600 });
  execFileSync("keytool", ["-genkeypair", "-keystore", keystore, "-storetype", "PKCS12", "-alias", "llacer", "-keyalg", "RSA", "-keysize", "3072",
    "-validity", "36500", "-dname", "CN=llacer", "-storepass", password, "-keypass", password], { stdio: "inherit" });
  console.log(`Made a signing key: ${keystore}`);
} else {
  console.log(`The signing key already exists: ${keystore}`);
}
const password = readFileSync(passwordFile, "utf8").trim();
const listing = execFileSync("keytool", ["-list", "-v", "-keystore", keystore, "-alias", "llacer", "-storepass", password], { encoding: "utf8" });
const fingerprint = /SHA256:\s*([0-9A-F:]{95})/.exec(listing)?.[1];
if (!fingerprint) throw new Error("keytool didn't print the key's SHA-256 fingerprint.");

console.log(`
Its fingerprint (SHA-256): ${fingerprint}

1. So your llacer vouches for the app, add to config.json (${path.join(appDataDir(), "config.json")}):
     "android_app_fingerprints": ["${fingerprint}"]
   and restart llacer. https://<your llacer>/.well-known/assetlinks.json then names the app.

2. So GitHub can build the app, store the key in the repository's secrets and your llacer's
   host name in a variable (gh, from this folder${process.platform === "win32" ? ", in PowerShell" : ""}):
${process.platform === "win32"
  ? `     [Convert]::ToBase64String([IO.File]::ReadAllBytes("${keystore}")) | gh secret set LLACER_ANDROID_KEYSTORE
     Get-Content -Raw "${passwordFile}" | gh secret set LLACER_ANDROID_KEYSTORE_PASSWORD`
  : `     base64 -w0 "${keystore}" | gh secret set LLACER_ANDROID_KEYSTORE
     gh secret set LLACER_ANDROID_KEYSTORE_PASSWORD < "${passwordFile}"`}
     gh variable set LLACER_ANDROID_HOST --body <your llacer's host name>
   Then run the "Android app" workflow (Actions, Run workflow) and install the APK it makes.

Back up ${dir}: a phone only takes updates signed with the same key.`);
