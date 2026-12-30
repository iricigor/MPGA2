// Shared by the scripts of the load test. See README.md, "Load test with 3 × 1,000 photos".
import { execFileSync } from "node:child_process";
import { createPrivateKey, sign } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const checkout = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
/** Holds the keys, the package, the photos and the results. Nothing of it belongs into the repository. */
export const folder = process.env.LOAD_TEST_FOLDER ?? join(tmpdir(), "galleb-load-test");
mkdirSync(folder, { recursive: true });

// Every command names these two, so nothing here can change the real gallery.
export const group = "MPGA2-load-test";
export const app = "func-galleb-load-test";
export const site = "https://localhost:3000";
export const issuer = "https://load-test.invalid";

/** What azure.mjs has set up: the address of the API and the two storage accounts. */
export const setup = () => JSON.parse(readFileSync(join(folder, "setup.json"), "utf8"));

// On Windows az is a batch file, which breaks | and & in its arguments. It only starts this program.
const [program, ...start] = process.platform === "win32"
  ? [join(dirname(execFileSync("where.exe", ["az.cmd"], { encoding: "utf8" }).split(/\r?\n/)[0]), "..", "python.exe"), "-IBm", "azure.cli"]
  : ["az"];
export function az(...args) {
  const text = execFileSync(program, [...start, ...args, "--only-show-errors", "--output", "json"],
    { encoding: "utf8", maxBuffer: 2 ** 30, stdio: ["ignore", "pipe", "inherit"] });
  return text.trim() ? JSON.parse(text) : undefined;
}

const part = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
/** A sign-in token like Clerk's, valid for 60 seconds, for one of the made-up people in server.js. */
export function token(name) {
  const now = Math.floor(Date.now() / 1000);
  const text = `${part({ alg: "RS256", typ: "JWT", kid: "load-test" })}.${part({
    iss: issuer, azp: site, sub: `user_${name}`, sid: `sess_${name}`, iat: now, nbf: now - 1, exp: now + 60,
  })}`;
  return `${text}.${sign("RSA-SHA256", Buffer.from(text), createPrivateKey(readFileSync(join(folder, "key.pem")))).toString("base64url")}`;
}

/** Asks the API of the temporary app like the page does, but without a browser. */
export async function ask(person, path, { method = "GET", body, headers = {}, timeout = 120_000 } = {}) {
  const start = performance.now();
  const isFile = body instanceof Uint8Array;
  const response = await fetch(`${setup().origin}/api${path}`, {
    method, signal: AbortSignal.timeout(timeout), body: isFile || body === undefined ? body : JSON.stringify(body),
    headers: { Authorization: `Bearer ${token(person)}`, "Content-Type": isFile ? "application/octet-stream" : "application/json", ...headers },
  });
  const text = await response.text();
  const ms = Math.round(performance.now() - start);
  return { status: response.status, ms, bytes: Buffer.byteLength(text), value: text ? JSON.parse(text) : undefined };
}

const require = createRequire(join(checkout, "api", "package.json"));
/** The packages of the API, signed in as the person at this computer. */
export function storage() {
  const { AzureCliCredential } = require("@azure/identity");
  const { BlobServiceClient } = require("@azure/storage-blob");
  const { TableClient } = require("@azure/data-tables");
  const { dataAccount, hostAccount } = setup();
  const credential = new AzureCliCredential();
  return {
    table: new TableClient(`https://${dataAccount}.table.core.windows.net`, "Mpga2Development", credential),
    measured: new BlobServiceClient(`https://${hostAccount}.blob.core.windows.net`, credential).getContainerClient("models"),
  };
}

/** What server.js has written on every server since a time: its start, its memory for each second, and all calls. */
export async function serverLog(since = 0) {
  const { measured } = storage();
  const processes = [];
  for await (const { name, properties } of measured.listBlobsFlat({ prefix: "load-test/" })) {
    if (properties.lastModified < since) continue;
    const text = (await measured.getBlobClient(name).downloadToBuffer()).toString();
    const [start, ...rows] = text.trim().split("\n").map((line) => JSON.parse(line));
    processes.push({
      ...start,
      memory: rows.filter(({ kind, at }) => kind === "memory" && at >= since),
      calls: rows.filter(({ kind, at }) => kind === "call" && at >= since),
    });
  }
  return processes.sort((a, b) => a.at - b.at);
}
