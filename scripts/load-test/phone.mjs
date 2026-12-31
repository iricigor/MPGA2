// Uploads many photos with the Android app on an emulator. A small server on this computer takes, checks and counts them.
//   node scripts/load-test/phone.mjs EMULATOR [--photos 1000]
// It needs neither Azure nor Clerk. See README.md, "Load test of the Android app".
import { execFileSync, spawn } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer, json, text } from "node:stream/consumers";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";
import { getCertificate } from "@vitejs/plugin-basic-ssl";

const { values: options, positionals: [emulator] } = parseArgs({ allowPositionals: true, options: {
  photos: { type: "string", default: "1000" },
} });
if (!emulator) throw new Error("Which emulator? `adb devices` lists them.");
const port = 8443;
const onPhone = "/data/local/tmp/galleb-photos";
// The same folder as in common.mjs, which would need the Azure CLI.
const folder = process.env.LOAD_TEST_FOLDER ?? join(tmpdir(), "galleb-load-test");
const photos = readdirSync(join(folder, "photos")).filter((name) => /\.(jpg|heic)$/.test(name)).map((name) => join(folder, "photos", name));

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const originals = new Set(photos.map((photo) => sha256(readFileSync(photo))));
const checked = new Set();
const stored = new Map();
const problems = [];
let bytes = 0;

async function answer(request) {
  const { pathname } = new URL(request.url, "https://localhost");
  if (request.method === "POST" && pathname.endsWith("/duplicates")) {
    const { digests } = await json(request);
    for (const digest of digests) checked.add(digest);
    const items = digests.filter((digest) => stored.has(digest)).map((digest) => ({ digest, ...stored.get(digest), inBin: false }));
    return [200, { items, cursor: null }];
  }
  if (request.method === "POST" && pathname.endsWith("/photos")) {
    const name = decodeURIComponent(request.headers["x-photo-name"]);
    const photo = await buffer(request);
    const digest = sha256(photo);
    // TestPhotos.java adds 16 bytes to each copy, so that no two are the same.
    if (!originals.has(sha256(photo.subarray(0, -16)))) return [400, { error: `${name} is damaged.` }];
    if (!checked.has(digest)) return [400, { error: `Nobody asked whether ${name} is a duplicate.` }];
    if (stored.has(digest)) return [400, { error: `${name} is a duplicate of ${stored.get(digest).name}.` }];
    // About as long as the real server needs for a photo.
    await wait(1000 + 1000 * Math.random());
    const id = name.replace(/\D/g, "");
    stored.set(digest, { id, name });
    bytes += photo.length;
    return [201, { id }];
  }
  return [404, { error: `${request.method} ${pathname} isn't part of this test.` }];
}

const pem = await getCertificate(join(folder, "certificate"));
const server = createServer({ key: pem, cert: pem }, async (request, response) => {
  try {
    const [status, body] = await answer(request);
    if (status >= 400) problems.push(body.error);
    response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
  } catch (error) {
    problems.push(error.message);
    response.destroy();
  }
});
await new Promise((ready) => server.listen(port, "127.0.0.1", ready));

const adb = process.env.ANDROID_HOME ? join(process.env.ANDROID_HOME, "platform-tools", "adb") : "adb";
// Shows what adb writes only if it fails.
const run = (...args) => execFileSync(adb, ["-s", emulator, ...args], { stdio: "pipe" });
// Without the key, which is in the same file.
const certificate = join(folder, "certificate", "server.pem");
writeFileSync(certificate, new X509Certificate(pem).toString());
try {
  run("shell", `rm -rf ${onPhone} && mkdir ${onPhone}`);
  run("push", ...photos, certificate, onPhone);
  run("shell", `chmod 755 ${onPhone} && chmod 644 ${onPhone}/*`);
  run("reverse", `tcp:${port}`, `tcp:${port}`);
  const test = spawn(adb, ["-s", emulator, "shell", "am", "instrument", "-w", "-e", "class", "online.iric.galleb.ManyUploadsTest",
    "-e", "uploadFolder", onPhone, "-e", "uploadCount", options.photos, "online.iric.galleb.test/online.iric.galleb.TestRunner"],
  { stdio: ["ignore", "pipe", "inherit"] });
  const output = await text(test.stdout);
  console.log(output.trim());
  console.log(`The server took ${stored.size} photos with ${(bytes / 1e9).toFixed(1)} GB.`);
  for (const problem of problems) console.log(problem);
  // adb doesn't tell in another way whether a test has failed.
  process.exitCode = output.includes("OK (1 test)") && !problems.length ? 0 : 1;
} finally {
  run("reverse", "--remove", `tcp:${port}`);
  run("shell", "rm", "-r", onPhone);
  server.close();
  server.closeAllConnections();
}
