// Forces the worst case for the memory of a server: the largest photos and photo searches, for a long time, and
// so many at once that every server always works on as many as it accepts. Needs a fast line (about 1 Gbit/s).
//   node scripts/load-test/memory.mjs [--minutes 25] [--atOnce 12] [--name TEXT]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";
import { ask, folder, serverLog, serverReport } from "./common.mjs";

const { values: options } = parseArgs({ options: {
  minutes: { type: "string", default: "25" }, atOnce: { type: "string", default: "12" }, name: { type: "string", default: "memory" },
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

const create = async (title) => (await ask("admin", "/albums", { method: "POST", body: { title: `${title} ${time().replaceAll(":", "")}` } })).value;
const batch = crypto.randomUUID();
const send = (albumId, kind, base) => ask("admin", `/albums/${albumId}/photos?batch=${batch}&modified=${Date.now()}&index=${count}`,
  { method: "POST", body: copy(base), headers: { "X-Photo-Name": `${kind}${count}.${kind === "heic" ? "heic" : "jpg"}` } });
const album = await create("Memory");
// One photo is enough for the searches. Describing all the others would only cost money, on servers of its own.
const searched = await create("Memory search");
await ask("admin", `/albums/${searched.id}/photo-search`, { method: "PUT", body: { enabled: true } });
await send(searched.id, "jpeg", jpegs[0]);
const answers = [];
const words = ["mountains and a lake", "a green forest", "blue sky without clouds", "sunset at the sea", "people at a table"];
async function run(kind) {
  const at = Date.now();
  let answer;
  try {
    answer = kind === "search" ? await ask("admin", `/photo-search?q=${encodeURIComponent(words[count % words.length])}`)
      : await send(album.id, kind, kind === "heic" ? heics[count % heics.length] : jpegs[count % jpegs.length]);
  } catch (error) {
    answer = { status: 0, value: { error: `${error.name}: ${error.message}` } };
  }
  answers.push({ at, kind, ms: Date.now() - at, status: answer.status, error: answer.status < 400 && answer.status ? undefined : answer.value?.error });
}

const started = Date.now();
const until = started + 60_000 * options.minutes;
// A HEIC photo takes about four times as long as a JPEG photo, so about half of what a server works on is HEIC.
const kinds = ["jpeg", "heic", "jpeg", "jpeg", "search", "jpeg"];
let next = 0;
const progress = setInterval(() => {
  const failed = answers.filter(({ error }) => error);
  console.log(time(), `${answers.length} requests, ${failed.length} failed`, failed.at(-1)?.error ?? "");
}, 60_000);
await Promise.all(Array.from({ length: Number(options.atOnce) }, async () => {
  while (Date.now() < until) await run(kinds[next++ % kinds.length]);
}));
clearInterval(progress);
await wait(10_000);
const { perSecond, ...report } = await serverReport(started);
const processes = await serverLog(started);
const file = join(folder, "results", `${new Date(started).toISOString().slice(0, 19).replaceAll(":", "")}-${options.name}.json`);
mkdirSync(join(folder, "results"), { recursive: true });
writeFileSync(file, JSON.stringify({ options, started, album: album.title, answers, report, processes }));
console.log(report);
console.table(Object.fromEntries([...Map.groupBy(answers, ({ kind, status, error }) => `${kind} ${status} ${error ?? ""}`)].map(([name, rows]) =>
  [name, { times: rows.length, median: rows.map(({ ms }) => ms).sort((a, b) => a - b)[rows.length >> 1] }])));
const highest = (rows) => Math.max(...rows.map(({ withoutIdleFiles }) => withoutIdleFiles));
for (const { server, memory, calls } of processes.filter((process) => process.calls.some(({ method }) => method))) {
  const most = Math.max(...memory.map(({ active }) => active));
  console.log(server.slice(-12), `${calls.length} requests, ${most} at once in ${Math.round(100 * memory.filter(({ active }) => active === most).length / memory.length)}% of the time, highest MB in each minute:`,
    [...Map.groupBy(memory, ({ at }) => Math.floor((at - started) / 60_000)).values()].map(highest).join(" "));
}
console.log(`Saved in ${file}.`);
process.exit(0);
