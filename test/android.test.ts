import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { tempVault } from "./helpers.ts";
import { LlacerServer } from "../src/server/server.ts";
import { ANDROID_PACKAGE, parseFingerprints } from "../src/server/android.ts";

const FP = "14:6D:E9:83:C5:73:06:50:D8:EE:B9:95:2F:34:FC:64:16:A0:83:42:E6:1D:BE:A8:8A:04:96:B2:3F:CF:44:E5";

test("android: fingerprints are normalized, and anything else is refused", () => {
  assert.deepEqual(parseFingerprints(FP.toLowerCase()), [FP]);
  assert.deepEqual(parseFingerprints(`${FP.replace(/:/g, "")}, ${FP}`), [FP, FP]);
  assert.deepEqual(parseFingerprints(undefined), []);
  assert.throws(() => parseFingerprints("AB:CD"), /SHA-256/);
});

test("android: assetlinks.json names the app without signing in, and is absent until configured", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "llacer-android-"));
  process.env.LLACER_DATA = dir;
  for (const fingerprints of [[], [FP]]) {
    const v = await tempVault();
    const server = new LlacerServer(v, { webRoot: path.join(dir, "no-web"), androidFingerprints: fingerprints });
    await server.start(0);
    try {
      const res = await fetch(`${server.origin}/.well-known/assetlinks.json`);
      if (!fingerprints.length) { assert.equal(res.status, 404); continue; }
      assert.equal(res.status, 200);
      assert.match(res.headers.get("content-type") ?? "", /json/);
      assert.deepEqual(await res.json(), [{
        relation: ["delegate_permission/common.handle_all_urls"],
        target: { namespace: "android_app", package_name: ANDROID_PACKAGE, sha256_cert_fingerprints: [FP] },
      }]);
    } finally {
      await server.stop();
      v.close();
    }
  }
  rmSync(dir, { recursive: true, force: true });
});
