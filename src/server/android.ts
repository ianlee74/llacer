// llacer's Android app (android/): a Trusted Web Activity, which is Chrome showing this server's
// web app full screen, with no address bar, once the site vouches for the app. The site vouches
// in /.well-known/assetlinks.json, naming the app's package and the SHA-256 fingerprints of the
// certificates it's signed with (android_app_fingerprints in config.json, or
// $LLACER_ANDROID_FINGERPRINTS, comma-separated). Without them, the app still works, with an
// address bar.
import { readAppConfig } from "../core/app-config.ts";

export const ANDROID_PACKAGE = "net.llacer.app";

const FINGERPRINT = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;

/** Normalizes fingerprints ("ab:cd:…" or "abcd…"); throws on one that isn't SHA-256. */
export function parseFingerprints(value: string | string[] | undefined): string[] {
  const list = (Array.isArray(value) ? value : (value ?? "").split(",")).map((s) => s.trim()).filter(Boolean);
  return list.map((f) => {
    const hex = f.replace(/:/g, "").toUpperCase();
    const out = hex.match(/.{2}/g)?.join(":") ?? "";
    if (!FINGERPRINT.test(out)) throw new Error(`"${f}" isn't a SHA-256 certificate fingerprint (32 bytes in hex, as keytool -list prints it).`);
    return out;
  });
}

/** The configured fingerprints (the environment variable wins). */
export function androidFingerprints(): string[] {
  return parseFingerprints(process.env.LLACER_ANDROID_FINGERPRINTS ?? readAppConfig().android_app_fingerprints);
}

/** assetlinks.json's statement: this site lets the app open it full screen. */
export function assetLinks(fingerprints: string[]): object[] {
  return [{
    relation: ["delegate_permission/common.handle_all_urls"],
    target: { namespace: "android_app", package_name: ANDROID_PACKAGE, sha256_cert_fingerprints: fingerprints },
  }];
}
