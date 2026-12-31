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
  const isJson = response.headers.get("content-type")?.includes("json");
  return { status: response.status, ms, bytes: Buffer.byteLength(text), value: isJson ? JSON.parse(text) : text || undefined };
}

const require = createRequire(join(checkout, "api", "package.json"));
/** The packages of the API, signed in as the person at this computer or as the computer itself. */
export function storage() {
  const { AzureCliCredential, ChainedTokenCredential, ManagedIdentityCredential } = require("@azure/identity");
  const { BlobServiceClient } = require("@azure/storage-blob");
  const { TableClient } = require("@azure/data-tables");
  const { dataAccount, hostAccount } = setup();
  const credential = new ChainedTokenCredential(new AzureCliCredential(), new ManagedIdentityCredential());
  return {
    table: new TableClient(`https://${dataAccount}.table.core.windows.net`, "Mpga2Development", credential),
    measured: new BlobServiceClient(`https://${hostAccount}.blob.core.windows.net`, credential).getContainerClient("models"),
  };
}

/** What server.js has written on every server since a time: its start, its memory for each second, all calls, and late requests. */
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
      arrivals: rows.filter(({ kind, at }) => kind === "arrival" && at >= since),
    });
  }
  return processes.sort((a, b) => a.at - b.at);
}

export const median = (values) => values.toSorted((a, b) => a - b)[values.length >> 1];

/** All stored photos of an album, as the table has them. */
export async function photoRows(albumId) {
  const { photoPrefix } = require("./gallery");
  const rows = [];
  const filter = `PartitionKey eq '${require("./gallery").partitionKey}' and RowKey ge '${photoPrefix(albumId)}' and RowKey lt '${photoPrefix(albumId)}~'`;
  for await (const row of storage().table.listEntities({ queryOptions: { filter } })) rows.push(row);
  return rows;
}

/** The numbers of all servers since a time. Memory is without the file cache, which the system can free at any time. */
export async function serverReport(since) {
  const processes = await serverLog(since);
  const calls = processes.flatMap((process) => process.calls);
  const kindOf = ({ calls: own }) => own.some(({ name }) => name === "photoSearch") ? "photo search" : own.some(({ method }) => method) ? "requests" : "idle";
  const running = (own) => {
    const seconds = new Map();
    for (const { memory } of own) for (const { at } of memory) seconds.set(Math.floor(at / 1000), (seconds.get(Math.floor(at / 1000)) ?? 0) + 1);
    return seconds;
  };
  const report = {};
  for (const kind of ["requests", "photo search", "idle"]) {
    const own = processes.filter((process) => kindOf(process) === kind);
    if (!own.length) continue;
    const highest = own.map(({ memory }) => Math.max(0, ...memory.map(({ withoutIdleFiles }) => withoutIdleFiles)));
    const seconds = running(own);
    report[kind] = {
      servers: new Set(own.map(({ server }) => server)).size, mostAtOnce: Math.max(0, ...seconds.values()),
      highestMemory: Math.max(...highest), medianOfHighest: median(highest),
      mostRequestsAtOnce: Math.max(0, ...own.flatMap((process) => process.calls.map(({ active }) => active))),
    };
  }
  const starts = Map.groupBy(processes, ({ server }) => server);
  return {
    ...report, perSecond: running(processes),
    crashed: [...starts].filter(([, own]) => own.length > 1).map(([server, own]) => ({ server, starts: own.map(({ at }) => new Date(at).toISOString()) })),
    errors: Object.fromEntries([...Map.groupBy(calls.filter(({ errors, status }) => errors || status >= 500),
      ({ name, status, answer, errors }) => `${name} ${status ?? ""} ${answer ?? ""} ${errors?.[0].split("\n")[0] ?? ""}`)].map(([text, rows]) => [text, rows.length])),
  };
}
