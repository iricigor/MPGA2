import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export function updateMetadata(badging, apk) {
  const identity = /^package: name='([^']+)' versionCode='([^']+)' versionName='([^']+)'/m.exec(badging);
  if (!identity || identity[1] !== "online.iric.galleb" || /^application-debuggable(?:\s|$)/m.test(badging)) {
    throw new Error("Publish only the signed, non-debuggable Galleb production APK.");
  }
  const versionCode = Number(identity[2]);
  const versionName = identity[3];
  if (!/^[0-9]+$/.test(identity[2]) || !Number.isInteger(versionCode) || versionCode < 2 ||
      versionCode > 2147483647 || !/^[0-9]+\.[0-9]+\.[0-9]+$/.test(versionName) ||
      apk.length < 1 || apk.length > 256 * 1024 * 1024) {
    throw new Error("The APK has an invalid release version or size.");
  }
  return {
    versionCode,
    versionName,
    downloadUrl: `https://github.com/iricigor/MPGA2/releases/download/android-v${versionName}-${versionCode}/galleb-release.apk`,
    size: apk.length,
    sha256: createHash("sha256").update(apk).digest("hex"),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [apk, badging, output] = process.argv.slice(2);
  if (!apk || !badging || !output || process.argv.length !== 5) {
    throw new Error("Usage: node prepare-android-update.mjs APK BADGING OUTPUT");
  }
  writeFileSync(output, `${JSON.stringify(updateMetadata(readFileSync(badging, "utf8"), readFileSync(apk)), null, 2)}\n`);
}
