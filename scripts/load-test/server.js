// azure.mjs puts this file into the package of the temporary app, where it loads before everything else.
// It must never be in api/, because the deployment packs every file from there.
const { randomBytes } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { setTimeout: wait } = require("node:timers/promises");
const { Worker } = require("node:worker_threads");
const { app } = require("@azure/functions");
const clerk = require("@clerk/backend");

const { version, publicKey } = JSON.parse(readFileSync(join(__dirname, "load-test.json"), "utf8"));
process.env.CLERK_JWT_KEY = publicKey;

/** Made-up people: user_anna is Anna with the verified address anna@load-test.invalid. */
function person(id) {
  const name = id.slice("user_".length);
  return {
    id, firstName: name[0].toUpperCase() + name.slice(1), lastName: "Test", hasImage: false, imageUrl: "", banned: false, locked: false,
    primaryEmailAddressId: "email",
    emailAddresses: [{ id: "email", emailAddress: `${name}@load-test.invalid`, verification: { status: "verified" } }],
  };
}

// An answer from Clerk takes about 0.17 seconds.
require.cache[require.resolve("@clerk/backend")].exports = {
  ...clerk,
  createClerkClient: () => ({
    users: {
      getUser: (id) => wait(170, person(id)),
      getUserList: ({ userId }) => wait(170, { data: userId.map(person) }),
    },
  }),
};

// Each process of a server writes a file of its own: a line of JSON for its start, every second and every call.
const instance = randomBytes(4).toString("hex");
const server = process.env.CONTAINER_NAME || process.env.WEBSITE_INSTANCE_ID || "local";
const started = Date.now();
let lines = [];
const note = (kind, values) => lines.push(JSON.stringify({ kind, ...values }));
note("start", { at: started, server, instance, version, pid: process.pid, node: process.version });

let target;
async function save() {
  if (!lines.length) return;
  target ??= (async () => {
    const blob = require("./photo-search-model").modelContainer(process.env).getAppendBlobClient(`load-test/${server}-${instance}.jsonl`);
    await blob.createIfNotExists();
    return blob;
  })();
  const blob = await target;
  const sent = lines;
  lines = [];
  const data = Buffer.from(`${sent.join("\n")}\n`);
  try {
    await blob.appendBlock(data, data.length);
  } catch (error) {
    lines = [...sent, ...lines];
    throw error;
  }
}
let saving = false;
async function saveNow() {
  if (saving) return;
  saving = true;
  await save().catch(() => { target = undefined; });
  saving = false;
}
setInterval(saveNow, 5000).unref();

let active = 0;
let arriving = 0;
// Reads the memory of the container every 20 ms and passes on the highest values of each second, in MB.
const worker = new Worker(`
  const { readFileSync } = require("node:fs");
  const { parentPort } = require("node:worker_threads");
  const read = (...files) => { for (const file of files) try { return readFileSync(file, "utf8"); } catch {} return ""; };
  const map = (text, pattern, unit) => Object.fromEntries(text.split("\\n").map((line) => line.match(pattern)).filter(Boolean)
    .map(([, key, value]) => [key, Number(value) / unit]));
  let highest = {}, since = Date.now();
  setInterval(() => {
    const stat = map(read("/sys/fs/cgroup/memory.stat", "/sys/fs/cgroup/memory/memory.stat"), /^(\\w+) (\\d+)$/, 1048576);
    const all = map(read("/proc/meminfo"), /^(\\w+):\\s+(\\d+) kB/, 1024);
    const group = Number(read("/sys/fs/cgroup/memory.current", "/sys/fs/cgroup/memory/memory.usage_in_bytes")) / 1048576;
    const now = {
      withoutIdleFiles: group - (stat.inactive_file ?? stat.total_inactive_file), group,
      anonymous: stat.anon ?? stat.total_rss, used: all.MemTotal - all.MemAvailable, total: all.MemTotal,
    };
    for (const key in now) highest[key] = Math.max(highest[key] ?? 0, Math.round(now[key]));
    if (Date.now() - since < 1000) return;
    parentPort.postMessage({ at: since, ...highest });
    highest = {};
    since = Date.now();
  }, 20);
`, { eval: true });
worker.on("message", (row) => {
  note("memory", { ...row, active, arriving });
  // A server that runs out of memory has no time left to save its last seconds.
  if (row.withoutIdleFiles > 2500) void saveNow();
});
worker.unref();

function personOf(input) {
  try {
    return JSON.parse(Buffer.from(input.headers.get("authorization").split(".")[1], "base64url")).sub;
  } catch {
    return undefined;
  }
}

/** Notes how long a function ran, how many ran at once, and what it answered. */
function measured(name, handler) {
  return async (input, context) => {
    const at = Date.now();
    const row = { at, name, active: ++active };
    if (input?.headers) {
      Object.assign(row, { method: input.method, album: input.params.albumId, person: personOf(input) });
      const read = input.arrayBuffer.bind(input);
      input.arrayBuffer = async () => {
        const waiting = Date.now();
        try {
          const data = await read();
          row.bytes = data.byteLength;
          return data;
        } catch (error) {
          row.broken = `${error} ${error?.cause ?? ""}`;
          throw error;
        } finally {
          row.reading = Date.now() - waiting;
        }
      };
    }
    const report = context.error.bind(context);
    context.error = (...values) => {
      (row.errors ??= []).push(values.map((value) => value?.stack ?? String(value)).join(" ").slice(0, 2000));
      report(...values);
    };
    try {
      const response = await handler(input, context);
      if (input?.headers) row.status = response?.status ?? 200;
      if (row.status >= 400) row.answer = response.jsonBody?.error;
      return response;
    } catch (error) {
      (row.errors ??= []).push(String(error?.stack ?? error).slice(0, 2000));
      throw error;
    } finally {
      active--;
      note("call", { ...row, ms: Date.now() - at });
    }
  };
}
for (const kind of ["http", "storageQueue", "timer"]) {
  const register = app[kind];
  app[kind] = (name, options) => register(name, { ...options, handler: measured(name, options.handler) });
}

// Azure announces a call first and forwards its request afterwards. Notes the calls that waited long for it or never got it.
let isGuarded = false;
app.hook.appStart(() => setImmediate(() => {
  const model = require("@azure/functions-core").getProgrammingModel();
  isGuarded = Object.hasOwn(model, "getInvocationModel");
  const create = model.getInvocationModel.bind(model);
  model.getInvocationModel = async (call) => {
    const invocation = await create(call);
    const getArguments = invocation.getArguments.bind(invocation);
    invocation.getArguments = async () => {
      const at = Date.now();
      let error;
      arriving++;
      try {
        return await getArguments();
      } catch (reason) {
        error = String(reason);
        throw reason;
      } finally {
        arriving--;
        if (error || Date.now() - at > 1000) note("arrival", { at, name: call.metadata.name, ms: Date.now() - at, error });
      }
    };
    return invocation;
  };
}));

app.http("loadTest", {
  route: "load-test", methods: ["GET"], authLevel: "anonymous",
  handler: () => ({ headers: { "Cache-Control": "no-store" }, jsonBody: { version, server, instance, started, active, arriving, isGuarded } }),
});
