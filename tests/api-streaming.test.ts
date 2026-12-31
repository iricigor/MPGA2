import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { once } from "node:events";
import http, { request, type IncomingMessage, type Server } from "node:http";
import Module, { createRequire } from "node:module";
import { after, before, test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { batch, bob, gallery } from "./small-gallery.ts";

type Registered = { metadata: { bindings: Record<string, { name: string; type: string }> }; handler: unknown };
const require = createRequire(new URL("../api/index.js", import.meta.url));
const functions = new Map<string, Registered>();
let model: any;
let address: string;
let server: Server | undefined;

/** Loads the function app like Azure's worker process, which gives it a module that exists nowhere else. */
before(async () => {
  const starts: (() => unknown)[] = [];
  const worker = {
    log() {},
    registerHook: (name: string, run: () => unknown) => { if (name === "appStart") starts.push(run); },
    registerFunction: (metadata: Registered["metadata"] & { name: string }, handler: unknown) => functions.set(metadata.name, { metadata, handler }),
    setProgrammingModel: (value: unknown) => { model = value; },
    getProgrammingModel: () => model,
  };
  const load = Module.prototype.require;
  Module.prototype.require = function (name: string) { return name === "@azure/functions-core" ? worker : load.call(this, name); } as typeof load;
  const { createServer } = http;
  http.createServer = ((...options: []) => server = createServer(...options)) as typeof createServer;
  Object.assign(process.env, {
    GALLERY_ENVIRONMENT: "local", CLERK_SECRET_KEY: "sk_test_example", CLERK_ISSUER: "https://clerk.example.com",
    CLERK_AUTHORIZED_PARTIES: "http://localhost:3000",
    CLERK_JWT_KEY: generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey.export({ format: "pem", type: "spki" }),
  });
  require("./index");
  for (const start of starts) await start();
  address = (await model.getCapabilities({})).HttpUri;
});
after(() => {
  server?.closeAllConnections();
  server?.close();
});

/** What Azure does with a request: it announces the call first, and forwards the request itself afterwards. */
async function announce(name: string, id: string, headers = {}) {
  const { metadata, handler } = functions.get(name)!;
  const trigger = Object.values(metadata.bindings).find(({ type }) => type === "httpTrigger")!;
  const call = await model.getInvocationModel({
    invocationId: id, metadata, log() {},
    request: {
      invocationId: id, inputData: [{ name: trigger.name, data: {} }],
      triggerMetadata: { albumId: { string: "a" }, resource: { string: "photos" }, Headers: { json: JSON.stringify(headers) } },
    },
  });
  const { context, inputs } = await call.getArguments();
  await call.getResponse(context, await call.invokeFunction(context, inputs, handler));
}

test("an upload is checked when it starts, so a slow one doesn't outlive its sign-in token", { timeout: 10_000 }, async () => {
  const id = randomUUID();
  const headers = { authorization: "Bearer expired", "content-length": "5000000" };
  const call = announce("photos", id, headers);
  const upload = request(new URL(`/api/albums/a/photos?batch=${batch(2)}&index=0`, address), {
    method: "POST", headers: { ...headers, "x-ms-invocation-id": id, "x-forwarded-host": "gallery.example.com", "x-forwarded-proto": "https" },
  });
  upload.on("error", () => {});
  upload.write("the first part of a photo");
  const [answer]: IncomingMessage[] = await once(upload, "response");
  assert.equal(answer.statusCode, 401);
  await call;
  upload.destroy();
});

test("a call whose request never arrives ends after 30 seconds", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let error: Error | undefined;
  announce("photos", randomUUID()).catch((reason) => { error = reason; });
  await setImmediate();
  t.mock.timers.tick(29_999);
  await setImmediate();
  assert.equal(error, undefined);
  t.mock.timers.tick(1);
  await setImmediate();
  assert.match(String(error), /didn't arrive/);
});

test("a photo or a change that breaks off on its way can be sent again, and isn't logged as a failure", { timeout: 60_000 }, async (t) => {
  const { table } = await gallery(t);
  const broken = async () => { throw new TypeError("terminated"); };
  for (const resource of ["photos", "photo-list"]) {
    const answer = await require("./gallery").createGalleryApi({ table, media: {}, authenticate: async () => bob })({
      method: "POST", params: { albumId: "a", resource }, headers: new Headers({ "X-Photo-Name": "1.jpg" }),
      url: `http://localhost/api/albums/a/${resource}?batch=${batch(2)}&index=0`, arrayBuffer: broken, text: broken,
    }, { error: (...args: unknown[]) => assert.fail(JSON.stringify(args)) });
    assert.equal(answer.status, 408, resource);
    assert.match(answer.jsonBody.error, /Please retry/);
  }
});
