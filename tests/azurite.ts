import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

/** Starts a storage emulator for one test and returns its connection string. */
export async function azurite(t: TestContext, service: "table" | "blob") {
  const socket = createServer();
  await new Promise<void>((resolve) => socket.listen(0, "127.0.0.1", resolve));
  const address = socket.address();
  assert.ok(address && typeof address !== "string");
  const port = address.port;
  await new Promise<void>((resolve) => socket.close(() => resolve()));
  const key = Buffer.alloc(32, 7).toString("base64");
  const emulator = spawn(process.execPath, [
    fileURLToPath(new URL(`../api/node_modules/azurite/dist/src/${service}/main.js`, import.meta.url)),
    `--${service}Host`, "127.0.0.1", `--${service}Port`, String(port), "--inMemoryPersistence", "--silent", "--skipApiVersionCheck",
  ], { env: { ...process.env, AZURITE_ACCOUNTS: `local:${key}` }, stdio: ["ignore", "pipe", "pipe"] });
  let logs = "";
  emulator.stdout.on("data", (data) => { logs += data; });
  emulator.stderr.on("data", (data) => { logs += data; });
  t.after(async () => {
    if (emulator.exitCode === null) {
      const exited = new Promise<void>((resolve) => emulator.once("exit", () => resolve()));
      emulator.kill();
      await exited;
    }
  });
  const endpoint = service === "table" ? "TableEndpoint" : "BlobEndpoint";
  for (let attempt = 0; attempt < 300; attempt++) {
    if (emulator.exitCode !== null) assert.fail(logs);
    if (logs.includes("successfully listens")) {
      return `DefaultEndpointsProtocol=http;AccountName=local;AccountKey=${key};${endpoint}=http://127.0.0.1:${port}/local;`;
    }
    await delay(100);
  }
  assert.fail(logs);
}
