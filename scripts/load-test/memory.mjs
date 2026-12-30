// Brings the largest photos together on one server, with photo searches in between, and shows its memory.
//   node scripts/load-test/memory.mjs [--minutes 25] [--atOnce 4] [--name TEXT]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";
import { app, ask, az, folder, group, serverLog, serverReport } from "./common.mjs";

const { values: options } = parseArgs({ options: {
  minutes: { type: "string", default: "25" }, atOnce: { type: "string", default: "4" }, name: { type: "string", default: "memory" },
} });
const bases = JSON.parse(readFileSync(join(folder, "photos", "photos.json"), "utf8"));
const jpegs = bases.filter(({ name, bytes }) => name.endsWith(".jpg") && bytes > 18e6);
const heics = bases.filter(({ name, bytes }) => name.endsWith(".heic") && bytes > 10e6);
const contents = new Map([...jpegs, ...heics].map(({ name }) => [name, readFileSync(join(folder, "photos", name))]));
const time = () => new Date().toISOString().slice(11, 19);
let count = 0;
function copy({ name, date }) {
  const data = Buffer.from(contents.get(name));
  data.write(new Date(Date.now() - 1000 * 86_400 * 700 + 1000 * count++).toISOString().slice(0, 19).replaceAll("-", ":").replace("T", " "), date, "latin1");
  return data;
}

const scale = (servers) => az("functionapp", "scale", "config", "set", "--resource-group", group, "--name", app, "--maximum-instance-count", String(servers));
const { value: album } = await ask("admin", "/albums", { method: "POST", body: { title: `Memory ${time().replaceAll(":", "")}` } });
await ask("admin", `/albums/${album.id}/photo-search`, { method: "PUT", body: { enabled: true } });
const batch = crypto.randomUUID();
const answers = [];
const words = ["mountains and a lake", "a green forest", "blue sky without clouds", "sunset at the sea", "people at a table"];
async function run(kind) {
  const at = Date.now();
  let answer;
  try {
    answer = kind === "search" ? await ask("admin", `/photo-search?q=${encodeURIComponent(words[count % words.length])}`)
      : await ask("admin", `/albums/${album.id}/photos?batch=${batch}&modified=${Date.now()}&index=${count}`, {
        method: "POST", body: copy(kind === "heic" ? heics[count % heics.length] : jpegs[count % jpegs.length]),
        headers: { "X-Photo-Name": encodeURIComponent(`${kind} ${count}.${kind === "heic" ? "heic" : "jpg"}`) },
      });
  } catch (error) {
    answer = { status: 0, value: { error: `${error.name}: ${error.message}` } };
  }
  answers.push({ at, kind, ms: Date.now() - at, status: answer.status, error: answer.status < 400 && answer.status ? undefined : answer.value?.error });
}

const started = Date.now();
try {
  console.log(time(), "At most one server from now on:", JSON.stringify(scale(1)));
  await wait(30_000);
  const until = Date.now() + 60_000 * options.minutes;
  // Each wave arrives together, so that the server also works on its photos together.
  const waves = [["jpeg", "jpeg", "jpeg"], ["heic", "jpeg", "jpeg"], ["heic", "heic", "heic"], ["search", "jpeg", "heic"], ["search", "jpeg", "jpeg"]];
  for (let wave = 0; Date.now() < until; wave++) {
    const kinds = waves[wave % waves.length];
    await Promise.all([...kinds, ...Array.from({ length: options.atOnce - kinds.length }, () => "search")].map(run));
    if (wave % 10) continue;
    const failed = answers.filter(({ error }) => error);
    console.log(time(), `${answers.length} requests, ${failed.length} failed`, failed.at(-1)?.error ?? "");
  }
} finally {
  console.log(time(), "40 servers again:", JSON.stringify(scale(40)));
}
await wait(10_000);
const { perSecond, ...report } = await serverReport(started);
const processes = await serverLog(started);
const file = join(folder, "results", `${new Date(started).toISOString().slice(0, 19).replaceAll(":", "")}-${options.name}.json`);
mkdirSync(join(folder, "results"), { recursive: true });
writeFileSync(file, JSON.stringify({ options, started, album: album.title, answers, report, processes }));
console.log(report);
console.table(Object.fromEntries([...Map.groupBy(answers, ({ kind, status, error }) => `${kind} ${status} ${error ?? ""}`)].map(([name, rows]) =>
  [name, { times: rows.length, median: rows.map(({ ms }) => ms).sort((a, b) => a - b)[rows.length >> 1] }])));
// The highest memory of each minute on each server that answered requests.
for (const { server, memory, calls } of processes.filter((process) => process.calls.some(({ method }) => method))) {
  const minutes = Map.groupBy(memory, ({ at }) => Math.floor((at - started) / 60_000));
  console.log(server, `${calls.length} calls, MB in each minute:`, [...minutes].map(([, rows]) => Math.max(...rows.map(({ withoutIdleFiles }) => withoutIdleFiles))).join(" "));
}
console.log(`Saved in ${file}.`);
process.exit(0);
