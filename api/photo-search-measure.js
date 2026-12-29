/**
 * Temporary: measures the limits of #179 in the development environment with sample photos. Needs a function key,
 * is never registered in production and is removed as soon as the results are written down.
 */
const { randomBytes } = require("node:crypto");
const { readFile } = require("node:fs/promises");
const os = require("node:os");
const { TableTransaction } = require("@azure/data-tables");
const { partitionKey } = require("./gallery");
const { listRows, processPhoto, withPrefix } = require("./photos");
const model = require("./photo-search-model");
const { bytesPerFingerprint, packFingerprint, queuePhoto, scoreAt } = require("./photo-search");
const { galleryTable } = require("./storage");

const env = process.env;
const instance = randomBytes(4).toString("hex");
const albumId = "measure";
const blob = (name) => model.modelContainer(env).getBlockBlobClient(`measure/${name}`);
const rowPrefix = (album) => `v!measure-${album}!`;
const fileName = (count, album) => `albums/${count}/${album}`;

async function timed(action) {
  const started = performance.now();
  const value = await action();
  return { value, ms: Math.round(performance.now() - started) };
}

async function inGroups(items, size, action) {
  let next = 0;
  await Promise.all(Array.from({ length: size }, async () => { while (next < items.length) await action(items[next++]); }));
}

/** Memory in MB: of this process, and of everything on the instance, which includes the Functions host. */
async function memory() {
  const fields = async (file) => Object.fromEntries((await readFile(file, "utf8").catch(() => "")).split("\n")
    .map((line) => line.match(/^(\w+):\s+(\d+) kB/)).filter(Boolean).map(([, key, value]) => [key, Math.round(value / 1024)]));
  const own = await fields("/proc/self/status");
  const all = await fields("/proc/meminfo");
  const group = await readFile("/sys/fs/cgroup/memory.current", "utf8")
    .catch(() => readFile("/sys/fs/cgroup/memory/memory.usage_in_bytes", "utf8")).catch(() => 0);
  // Pages of files that are only kept for the case that they are read again are free memory for whoever needs it.
  const stat = Object.fromEntries((await readFile("/sys/fs/cgroup/memory.stat", "utf8")
    .catch(() => readFile("/sys/fs/cgroup/memory/memory.stat", "utf8")).catch(() => "")).split("\n")
    .map((line) => line.split(" ")).map(([key, value]) => [key, Math.round(value / 1048576)]));
  return {
    anonymous: stat.anon ?? stat.total_rss, files: stat.file ?? stat.total_cache, shared: stat.shmem ?? stat.total_shmem,
    idleFiles: stat.inactive_file ?? stat.total_inactive_file, processFiles: own.RssFile,
    process: own.VmRSS, processPeak: own.VmHWM, total: all.MemTotal, used: all.MemTotal - all.MemAvailable, group: Math.round(group / 1048576),
  };
}

async function watched(action) {
  const before = await memory();
  const peak = { ...before };
  let active = true;
  const watch = (async () => {
    while (active) {
      const now = await memory();
      for (const key in now) peak[key] = Math.max(peak[key], now[key]);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  })();
  try { return { ...await action(), before, peak, after: await memory() }; } finally { active = false; await watch; }
}

async function sample(name) {
  if (!/^[\w-]{1,60}$/.test(name)) throw new Error("Unknown sample.");
  return blob(`samples/${name}`).downloadToBuffer();
}

let processed = 0;
/** What the queue runs for one sample photo: read it, describe it and store the result. */
async function photo({ albumId: album, photoId }) {
  if (album !== albumId) return;
  const [name, run, number] = photoId.split("_");
  const started = Date.now();
  const load = await timed(() => model.loadPhotoModel());
  const read = await timed(() => sample(name));
  const describe = await timed(() => model.describePhoto(read.value));
  const store = await timed(() => blob(`fingerprints/${run}/${number}`).uploadData(packFingerprint(describe.value)));
  await blob(`results/${run}/${number}`).uploadData(Buffer.from(JSON.stringify({
    started, ended: Date.now(), instance, first: processed++ === 0, load: load.ms, read: read.ms, describe: describe.ms, store: store.ms,
    memory: await memory(),
  })));
}

/** Random fingerprints: only their size matters here. */
function synthetic() {
  return packFingerprint(Float32Array.from({ length: model.dimensions }, () => (Math.random() - 0.5) / 14));
}

const actions = {
  state: async () => ({
    temporary: (await readFile("/proc/mounts", "utf8").catch(() => "")).split("\n").filter((line) => / \/(tmp)? /.test(line)), cores: os.cpus().length, processor: os.cpus()[0]?.model, node: process.version, uptime: Math.round(process.uptime()),
  }),
  async load() {
    const { text, textWeights, tokenizer } = model.model.files;
    const files = await timed(() => Promise.all([text, textWeights, tokenizer].map((file) => model.modelFile(file))));
    return { files: files.ms };
  },
  async text({ query = "a dog on the grass" }) {
    const load = await timed(() => model.loadTextModel());
    const describe = await timed(() => model.describeText(query));
    return { load: load.ms, describe: describe.ms };
  },
  async heic({ name = "large", model: withModel = true, parallel = 2 }) {
    const data = await sample(name);
    if (withModel) await model.loadTextModel();
    let active = true;
    const searches = [];
    const searching = (async () => {
      while (withModel && active) {
        searches.push((await timed(() => model.describeText("a dog on the grass"))).ms);
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    })();
    const convert = await timed(() => Promise.all(Array.from({ length: parallel }, () => processPhoto(data))))
      .finally(() => { active = false; });
    await searching;
    return { convert: convert.ms, searches };
  },
  /** The same fingerprints in one row each and in one file per album. */
  async store({ count, albums = 1 }) {
    const table = galleryTable(env);
    const each = count / albums;
    const names = Array.from({ length: albums }, (_, index) => index);
    const rows = await timed(() => inGroups(names, 4, async (album) => {
      for (let start = 0; start < each; start += 100) {
        const batch = new TableTransaction();
        for (let index = start; index < Math.min(start + 100, each); index++) {
          batch.upsertEntity({ partitionKey, rowKey: `${rowPrefix(`${count}-${album}`)}${String(index).padStart(38, "0")}`, data: synthetic() }, "Replace");
        }
        await table.submitTransaction(batch.actions);
      }
    }));
    const files = await timed(() => inGroups(names, 4, (album) =>
      blob(fileName(`${count}-${albums}`, album)).uploadData(Buffer.concat(Array.from({ length: each }, synthetic)))));
    return { rows: rows.ms, files: files.ms };
  },
  async readRows({ count, albums = 1, parallel = 10 }) {
    const table = galleryTable(env);
    let read = 0;
    const result = await timed(() => inGroups([...Array(albums).keys()], parallel, async (album) => {
      for await (const page of listRows(table, withPrefix(rowPrefix(`${count}-${album}`)), ["rowKey", "data"]).byPage({ maxPageSize: 1000 })) read += page.length;
    }));
    return { rows: read, ms: result.ms };
  },
  async readFiles({ count, albums = 1, parallel = 10 }) {
    const parts = [];
    const result = await timed(() => inGroups([...Array(albums).keys()], parallel, async (album) => {
      parts.push(await blob(fileName(`${count}-${albums}`, album)).downloadToBuffer());
    }));
    return { fingerprints: parts.reduce((sum, part) => sum + part.length, 0) / bytesPerFingerprint, ms: result.ms };
  },
  /** A complete search: describe the text, read every fingerprint, compare and keep the best. */
  async search({ query = "a dog on the grass", count = 10000, albums = 50, from = "files" }) {
    const text = await timed(() => model.describeText(query));
    const parts = [];
    const read = await timed(() => inGroups([...Array(albums).keys()], 10, async (album) => {
      if (from === "files") parts.push(await blob(fileName(`${count}-${albums}`, album)).downloadToBuffer());
      else for await (const row of listRows(galleryTable(env), withPrefix(rowPrefix(`${count}-${album}`)), ["rowKey", "data"])) parts.push(Buffer.from(row.data));
    }));
    const compare = await timed(() => {
      const scores = [];
      for (const part of parts) for (let offset = 0; offset < part.length; offset += bytesPerFingerprint) scores.push(scoreAt(part, offset, text.value));
      return scores.sort((a, b) => b - a).slice(0, 50).length;
    });
    return { text: text.ms, read: read.ms, compare: compare.ms, total: text.ms + read.ms + compare.ms };
  },
  /** How long one photo takes to save, alone and when several are saved to the same album at once. */
  async save({ count, albums = 1, parallel = 1, to = "files" }) {
    const table = galleryTable(env);
    const target = blob(fileName(`${count}-${albums}`, 0));
    let repeated = 0;
    const times = [];
    await Promise.all(Array.from({ length: parallel }, async (_, index) => {
      times.push((await timed(async () => {
        if (to !== "files") return table.upsertEntity({ partitionKey, rowKey: `${rowPrefix("saved")}${index}`, data: synthetic() }, "Replace");
        for (;;) {
          const { etag } = await target.getProperties();
          const data = await target.downloadToBuffer();
          try { return await target.uploadData(Buffer.concat([data, synthetic()]), { conditions: { ifMatch: etag } }); }
          catch (error) { if (error.statusCode !== 412) throw error; repeated += 1; }
        }
      })).ms);
    }));
    return { times, repeated };
  },
  async queue({ names, count, run }) {
    await inGroups([...Array(count).keys()], 20, (index) => queuePhoto(albumId, `${names[index % names.length]}_${run}_${index}`));
    return { queued: Date.now() };
  },
  async results({ run }) {
    const results = [];
    const names = [];
    for await (const { name } of model.modelContainer(env).listBlobsFlat({ prefix: `measure/results/${run}/` })) names.push(name);
    await inGroups(names, 20, async (name) => results.push(JSON.parse(await model.modelContainer(env).getBlobClient(name).downloadToBuffer())));
    return { results };
  },
  async clear() {
    const table = galleryTable(env);
    const rows = [];
    for await (const { rowKey } of listRows(table, withPrefix("v!measure-"), ["rowKey"])) rows.push(rowKey);
    await inGroups(rows, 40, (rowKey) => table.deleteEntity(partitionKey, rowKey));
    const names = [];
    for await (const { name } of model.modelContainer(env).listBlobsFlat({ prefix: "measure/" })) names.push(name);
    await inGroups(names, 20, (name) => model.modelContainer(env).deleteBlob(name));
    return { rows: rows.length, blobs: names.length };
  },
};

function register(app) {
  app.http("photoSearchMeasure", {
    methods: ["POST"], authLevel: "function", route: "photo-search-measure",
    async handler(request) {
      const { action, ...input } = await request.json();
      if (!Object.hasOwn(actions, action)) return { status: 400 };
      const uptime = process.uptime();
      try {
        const result = await watched(() => actions[action](input));
        return { jsonBody: { instance, uptimeAtStart: Math.round(uptime * 1000), ...result }, headers: { "Cache-Control": "no-store" } };
      } catch (error) {
        return { status: 500, jsonBody: { instance, error: error.message } };
      }
    },
  });
}

module.exports = { photo, register };
