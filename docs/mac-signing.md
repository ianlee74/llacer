# Signing and notarizing the Mac app (no Mac needed)

The Mac app is built on GitHub's macOS runners by the **Release Mac** workflow
([release-mac.yml](../.github/workflows/release-mac.yml)), once a day or when you run it by hand. It
adds the Mac app to the latest release if that release doesn't have it yet, so Windows releases
never wait for it. The app is released only when it's signed with a Developer ID certificate and
notarized by Apple, because macOS blocks other downloads. Until the five secrets below exist, the
daily run does nothing. A pull request that touches the desktop app still builds a test copy, and so
does running the workflow with **test** on (artifact `mac-test-copy`).

One Developer ID certificate covers all of a developer's apps. If you already sign another app, use
the same certificate and key, and go straight to [step 4](#4-add-the-github-secrets).

Everything here can be done on Windows, in PowerShell. The `openssl` commands use the copy that
comes with Git for Windows, which isn't on PowerShell's PATH, so step 2 starts by pointing
`openssl` at it. (Avoid Git Bash for these: it rewrites the `-subj "/..."` argument as a file
path.)

## 1. Join the Apple Developer Program

1. Sign in at <https://developer.apple.com/programs/enroll/> with an Apple Account that has
   two-factor authentication on.
2. Enroll as an **Individual** ($99 a year). Your own name is shown as the app's developer. To
   enroll as an organization you need a D-U-N-S number and a legal entity, which takes longer.
3. Wait for the approval email. It usually comes within 48 hours.

## 2. Create the Developer ID Application certificate

Work in a new, empty folder that you'll delete at the end, for example `C:\Temp\llacer-signing`. In
PowerShell, `cd` into it and make `openssl` available for this window:

```powershell
Set-Alias openssl "$env:ProgramFiles\Git\mingw64\bin\openssl.exe"
```

1. Make a private key and a certificate signing request (CSR). Put your own email and name in
   the second command:

   ```powershell
   openssl genrsa -out devid.key 2048
   openssl req -new -key devid.key -out devid.csr -subj "/emailAddress=you@example.com/CN=Your Name/C=US"
   ```

2. Go to <https://developer.apple.com/account/resources/certificates/add>, choose
   **Developer ID Application** and click **Continue** (it is issued from the G2 Sub-CA). Upload `devid.csr` and download the
   certificate (`developerID_application.cer`) into the same folder. Only the Account Holder can
   create this certificate; on an Individual account that's you.
3. Download Apple's intermediate certificate, which the runner needs to build the certificate
   chain: <https://www.apple.com/certificateauthority/DeveloperIDG2CA.cer>.
4. Combine them into a password-protected `.p12`. The 3DES/SHA-1 options make a file that
   macOS's keychain tools can import; OpenSSL 3's default format may not import. Pick a strong
   password when it asks:

   ```powershell
   openssl x509 -inform DER -in developerID_application.cer -out devid.pem
   openssl x509 -inform DER -in DeveloperIDG2CA.cer -out devid-ca.pem
   openssl pkcs12 -export -inkey devid.key -in devid.pem -certfile devid-ca.pem `
     -name "Developer ID Application" -keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -macalg sha1 `
     -out devid.p12
   ```

5. Check it: `openssl pkcs12 -in devid.p12 -info -noout` should ask for the password and
   finish without errors.

## 3. Create an App Store Connect API key (for notarization)

1. Go to <https://appstoreconnect.apple.com/access/integrations/api>, then **Team Keys**. The
   first time, the Account Holder has to click **Request Access** and accept the terms.
2. Click **+** (Generate API Key). Name it `llacer notarization` and give it the
   **Developer** role.
3. Download the `AuthKey_<KEYID>.p8` file. Apple lets you download it **only once**.
4. Note the **Key ID** (shown in the key's row) and the **Issuer ID** (shown above the list of
   keys).

## 4. Add the GitHub secrets

The workflows read exactly these five names. In PowerShell, from the folder with the files (the
`gh` CLI must be signed in; you can also paste values at
<https://github.com/ianlee74/llacer/settings/secrets/actions>):

```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("$PWD\devid.p12")) | gh secret set MAC_CERTIFICATE_P12_BASE64 --repo ianlee74/llacer
gh secret set MAC_CERTIFICATE_PASSWORD --repo ianlee74/llacer
[Convert]::ToBase64String([IO.File]::ReadAllBytes((Resolve-Path "AuthKey_*.p8"))) | gh secret set APPLE_API_KEY_P8_BASE64 --repo ianlee74/llacer
gh secret set APPLE_API_KEY_ID --repo ianlee74/llacer
gh secret set APPLE_API_ISSUER --repo ianlee74/llacer
```

The commands without a pipe ask for the value: the `.p12` password, the Key ID and the
Issuer ID. The base64 values must be on one line; `ToBase64String` produces that.

| Secret | Value |
|---|---|
| `MAC_CERTIFICATE_P12_BASE64` | `devid.p12`, base64 |
| `MAC_CERTIFICATE_PASSWORD` | the `.p12` password |
| `APPLE_API_KEY_P8_BASE64` | `AuthKey_<KEYID>.p8`, base64 |
| `APPLE_API_KEY_ID` | the Key ID |
| `APPLE_API_ISSUER` | the Issuer ID |

## 5. Keep the originals safe, then clean up

Store `devid.p12`, its password and the `.p8` file in your password manager. Then delete the
working folder, including `devid.key`. Never commit any of these files.

## 6. Check that it works

This needs a release made after Mac support was added: older ones are skipped. Run **Actions →
Release Mac → Run workflow** with the defaults. When it finishes, the log should show
notarization and `spctl` accepting the app as `source=Notarized Developer ID`, and the latest
release has `llacer-<version>-mac.dmg`. From then on, the daily run adds the Mac app to each new
release.

## Renewing

Check the certificate's expiration date on its page in the Apple Developer site.
Before it expires, repeat steps 2 and 4 (and 5). Apps that were
already signed and notarized keep working. The membership itself renews every year; if it
lapses, signing fails and new releases stay Windows-only until it is renewed.
