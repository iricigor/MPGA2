import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { updateMetadata } from "../scripts/prepare-android-update.mjs";

const badging = "package: name='online.iric.galleb' versionCode='12' versionName='1.2.3' platformBuildVersionName='16'\nsdkVersion:'26'";
const apk = Buffer.from("APK bytes");

test("Android publication derives the version, size and digest from the supplied APK", () => {
  assert.deepEqual(updateMetadata(badging, apk), {
    versionCode: 12,
    versionName: "1.2.3",
    downloadUrl: "https://github.com/iricigor/MPGA2/releases/download/android-v1.2.3-12/galleb-release.apk",
    size: apk.length,
    sha256: createHash("sha256").update(apk).digest("hex"),
  });
});

test("Android publication rejects wrong packages, debug builds, invalid versions and empty APKs", () => {
  for (const invalid of [
    "",
    badging.replace("online.iric.galleb", "another.app"),
    `${badging}\napplication-debuggable`,
    badging.replace("versionCode='12'", "versionCode='1'"),
    badging.replace("versionCode='12'", "versionCode='2147483648'"),
    badging.replace("versionCode='12'", "versionCode='1e3'"),
    badging.replace("versionName='1.2.3'", "versionName='1.2.3-beta'"),
  ]) {
    assert.throws(() => updateMetadata(invalid, apk));
  }
  assert.throws(() => updateMetadata(badging, Buffer.alloc(0)));
});
