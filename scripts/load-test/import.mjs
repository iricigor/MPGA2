// Imports albums of generated photos in one browser, browses meanwhile like a person, and checks that every photo is accounted for.
//   node scripts/load-test/import.mjs [--albums 3] [--photos 1000] [--duplicates 10] [--search] [--quiet]
//     [--http1] [--most 5] [--megabytes 25] [--up MBIT] [--down MBIT] [--delay MS] [--name TEXT]
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";
import { ask, folder, median, photoRows, serverReport, site } from "./common.mjs";
import { launch, protocolsOf, serve, slowDown, visit } from "./site.mjs";

const text = (value) => ({ type: "string", default: value });
const { values: options } = parseArgs({ options: {
  albums: text("3"), photos: text("1000"), duplicates: text("10"), search: { type: "boolean" }, quiet: { type: "boolean" }, http1: { type: "boolean" },
  most: text(""), megabytes: text("25"), up: text("0"), down: text("0"), delay: text("0"), name: text("import"),
} });
const [albumCount, photoCount, duplicateCount, most, up, down, delay] =
  ["albums", "photos", "duplicates", "most", "up", "down", "delay"].map((name) => Number(options[name]));

const results = join(folder, "results");
mkdirSync(results, { recursive: true });
const started = Date.now();
const time = () => new Date().toISOString().slice(11, 19);
const file = join(results, `${new Date(started).toISOString().slice(0, 19).replaceAll(":", "")}-${options.name}.json`);
const tell = (...values) => console.log(time(), ...values);

// Every copy of a base photo gets its own date within three years, in no order.
const bases = JSON.parse(readFileSync(join(folder, "photos", "photos.json"), "utf8")).filter(({ bytes }) => bytes < 1e6 * options.megabytes);
const used = new Set();
function randomDate() {
  const date = new Date(Date.UTC(2023, 11, 1) + 1000 * Math.floor(Math.random() * 3 * 365 * 86_400))
    .toISOString().slice(0, 19).replaceAll("-", ":").replace("T", " ");
  if (used.has(date)) return randomDate();
  used.add(date);
  return date;
}
const shuffle = (items) => items.map((item) => [Math.random(), item]).sort(([a], [b]) => a - b).map(([, item]) => item);
function plan(index) {
  const photos = shuffle(Array.from({ length: photoCount }, (_, at) => bases[at % bases.length]))
    .map(({ name, date: at, bytes }, number) => ({
      name: `IMG_${String(number + 1).padStart(4, "0")}.${name.split(".")[1]}`, base: name, at, bytes, date: randomDate(),
    }));
  // Exact copies under another name, only in the first album.
  const copies = index ? [] : shuffle(photos).slice(0, duplicateCount).map((photo) => ({ ...photo, name: `Copy of ${photo.name}`, isCopy: true }));
  return { photos: copies.length ? shuffle([...photos, ...copies]) : photos };
}

const albums = [];
for (let index = 0; index < albumCount; index++) {
  const { status, value } = await ask("admin", "/albums", { method: "POST", body: { title: `Load ${time().replaceAll(":", "")} ${index + 1}` } });
  if (status >= 400) throw new Error(value.error);
  if (options.search) {
    const on = await ask("admin", `/albums/${value.id}/photo-search`, { method: "PUT", body: { enabled: true } });
    if (on.status >= 400) throw new Error(on.value.error);
  }
  albums.push({ id: value.id, title: value.title, ...plan(index) });
}
const total = albums.reduce((sum, { photos }) => sum + photos.length, 0);
const bytes = albums.reduce((sum, { photos }) => sum + photos.reduce((all, photo) => all + photo.bytes, 0), 0);
tell(`${total} photos, ${(bytes / 1e9).toFixed(1)} GB, for ${albums.map(({ title }) => title).join(", ")}`);

const server = await serve({ most });
const browser = await launch(options);
const page = await visit(browser, "admin");
const problems = [];
page.on("pageerror", (error) => problems.push({ at: Date.now(), message: String(error.stack ?? error) }));
const protocols = await protocolsOf(page);
await page.goto(site);
await page.locator(".gallery-content [data-album-id]").first().waitFor({ timeout: 90_000 });
if (up || down || delay) await slowDown(page, { up, down, delay });

const content = page.locator(".gallery-content");
const menu = (name) => page.getByRole("navigation", { name: "Gallery" }).getByRole("button", { name, exact: false }).first();
const albumButton = (id) => content.locator(`[data-album-id="${id}"]`).first();
const heading = (title) => content.getByRole("heading", { level: 1, name: title }).waitFor({ timeout: 60_000 });

for (const { id, title, photos } of albums) {
  await menu("All albums").click();
  await albumButton(id).click();
  await heading(title);
  await page.evaluate((chosen) => window.loadTest.drop(".gallery-main", chosen), photos.map(({ name, base, at, date }) => ({ name, base, at, date })));
}
const begun = Date.now();
tell("All photos are chosen.");

const calls = [];
const states = [];
const steps = [];
// The panel hides itself a few seconds after everything went well.
const panel = () => page.evaluate(() => {
  const element = document.querySelector(".upload-panel:not([hidden])");
  return { text: element?.innerText.replaceAll(/\s+/g, " ") ?? "", isBusy: Boolean(element && !element.classList.contains("is-finished")) };
});
const isPhoto = ({ method, path }) => method === "POST" && /^\/api\/albums\/[^/]+\/photos\?/.test(path);
const isStored = (call) => isPhoto(call) && call.status >= 200 && call.status < 300;

async function look() {
  const { calls: ended, ...state } = await page.evaluate(() => window.loadTest.take());
  calls.push(...ended);
  const stored = calls.filter(isStored).length;
  const { text: shownText, isBusy } = await panel();
  states.push({ ...state, stored, refused: calls.filter((call) => isPhoto(call) && !isStored(call)).length, isBusy, panel: shownText });
  return states.at(-1);
}

// What a person does while the photos are on their way. Each step has its time, and what went wrong.
const skip = page.getByRole("button", { name: /^Skip duplicates?$/ });
async function step(name, action) {
  // The page asks this as soon as an album is complete.
  if (await skip.isVisible()) await skip.click();
  const at = Date.now();
  try {
    const measured = await action();
    steps.push({ at, name, ms: measured?.sharp ?? measured?.all ?? Date.now() - at, ...measured });
    if (measured?.isEmpty || measured?.missing) throw new Error(`${name}: ${JSON.stringify(measured)}`);
  } catch (error) {
    problems.push({ at, message: `${name}: ${error.message.slice(0, 600)}` });
    const picture = `${file.slice(0, -5)}-problem-${problems.length}.png`;
    await page.screenshot({ path: picture }).catch(() => {});
    tell(`Problem in "${name}": ${error.message.split("\n")[0]}`);
    await page.keyboard.press("Escape");
  }
  await wait(1000 + 3000 * Math.random());
}
const shown = (wanted) => page.evaluate((wanted) => window.loadTest.shown(wanted), wanted);
const openAlbums = () => step("list of albums", async () => {
  await menu("All albums").click();
  await heading("All albums");
  await content.locator("[data-album-id]").first().waitFor();
});
const words = ["mountains and a lake", "a green forest", "blue sky", "sunset at the sea", "colorful noise"];
let isDone = false;
async function browse() {
  for (let round = 0; !isDone; round++) {
    const stored = albums.map(({ id }) => calls.filter((call) => isStored(call) && call.path.includes(id)).length);
    const filled = albums.filter((_, index) => stored[index]);
    if (!filled.length) { await wait(2000); continue; }
    const album = filled[round % filled.length];
    const isGrowing = stored[albums.indexOf(album)] < album.photos.length;
    await openAlbums();
    await step(isGrowing ? "open an album during its import" : "open a complete album", async () => {
      await albumButton(album.id).click();
      return { ...await shown({ title: album.title }), stored: stored[albums.indexOf(album)] };
    });
    await step("scroll", async () => {
      await page.mouse.move(800, 500);
      for (let turn = 0; turn < 12; turn++) { await page.mouse.wheel(0, 500); await wait(80); }
      return shown({ title: album.title, fromNow: true });
    });
    await step("open a photo", async () => {
      await content.locator(".photo-grid [data-photo-id]").filter({ visible: true }).nth(3).click();
      return shown({ opened: true });
    });
    await page.keyboard.press("Escape");
    if (round % 3 === 0) {
      await step("search albums and names", async () => {
        await menu("Search").click();
        await page.getByLabel("Search photos and albums").fill(album.title);
        await content.locator(`.search-albums [data-album-id="${album.id}"]`).waitFor({ timeout: 60_000 });
      });
    }
    if (options.search && round % 3 === 1) {
      await step("search by what photos show", async () => {
        await menu("Search").click();
        await page.getByLabel("Search photos and albums").fill(words[round % words.length]);
        await content.locator(".search-guesses:not([hidden])").waitFor({ timeout: 60_000 });
        await page.waitForFunction(() => !/Looking at what/.test(document.querySelector(".search-guesses p[tabindex]")?.textContent), undefined, { timeout: 90_000 });
        return { answer: await content.locator(".search-guesses p[tabindex]").innerText() };
      });
    }
    if (round % 3 === 2) {
      // Answers then arrive when another page is open already.
      await step("quick clicks between pages", async () => {
        const other = filled[(round + 1) % filled.length];
        for (const [name, id] of [["All albums", other.id], ["Search"], ["All albums", album.id], ["All albums", other.id], ["All albums", album.id]]) {
          await menu(name).click();
          if (id) await albumButton(id).click();
        }
        return shown({ title: album.title });
      });
    }
  }
}

const browsing = options.quiet ? undefined : browse();
let told = 0;
for (let quietSince = 0; ;) {
  const state = await look();
  writeFileSync(file, JSON.stringify({ options, started, begun, albums, states, steps, problems, calls }));
  if (Date.now() - told > 60_000) {
    told = Date.now();
    tell(`${state.stored} of ${total} stored, ${state.uploading} at once, ${(state.sent / 1e6).toFixed(0)} MB sent, ${state.refused} refused | ${state.panel}`);
  }
  const isStarting = !calls.some(isPhoto) && Date.now() - begun < 120_000;
  if (state.uploading || state.isBusy || isStarting) quietSince = 0;
  else quietSince ||= Date.now();
  if (quietSince && Date.now() - quietSince > 8000) break;
  await wait(10_000);
}
const ended = Date.now();
isDone = true;
await browsing;
await look();
tell("The page has nothing left to do.");

// The duplicates wait for a decision, as for a person.
const review = page.getByRole("button", { name: "Review duplicates" });
if (!await skip.isVisible() && await review.isVisible()) await review.click();
if (await skip.isVisible()) await skip.click();
const listed = await page.locator(".upload-history li").evaluateAll((rows) => rows.map((row) => ({
  album: row.querySelector(".muted").textContent, name: row.querySelector("strong").textContent,
  message: row.querySelector(".upload-details > span:last-child").textContent, failed: Boolean(row.querySelector(".upload-error")),
})));
await browser.close();
await server.close();

// Every photo must be stored once, be set aside as a copy, or have failed with a reason.
const contents = new Map(bases.map(({ name }) => [name, readFileSync(join(folder, "photos", name))]));
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const digestOf = ({ base, at, date }) => {
  const data = contents.get(base);
  data.write(date, at, "latin1");
  return sha256(data);
};
const accounts = [];
for (const album of albums) {
  const rows = await photoRows(album.id);
  const byDigest = Map.groupBy(rows, ({ digest }) => digest);
  const files = listed.filter(({ album: title }) => title === album.title);
  const wanted = album.photos.filter(({ isCopy }) => !isCopy);
  const missing = wanted.filter((photo) => byDigest.get(digestOf(photo))?.length !== 1);
  // Some originals, as a member downloads them.
  const originals = await Promise.all(shuffle(wanted.filter((photo) => !missing.includes(photo))).slice(0, 10).map(async (photo) => {
    const digest = digestOf(photo);
    const { value } = await ask("admin", `/albums/${album.id}/photos/${byDigest.get(digest)[0].id}/original`);
    return sha256(Buffer.from(await (await fetch(value.url)).arrayBuffer())) === digest;
  }));
  const reasons = Map.groupBy(files.filter(({ failed }) => failed), ({ message }) => message);
  accounts.push({
    album: album.title, chosen: album.photos.length, stored: rows.filter(({ state }) => state === "ready").length,
    unfinished: rows.filter(({ state }) => state !== "ready").length, duplicates: files.filter(({ message }) => message.startsWith("Skipped")).length,
    failed: Object.fromEntries([...reasons].map(([message, items]) => [message, items.length])),
    unexplained: missing.filter(({ name }) => !files.some((item) => item.failed && item.name === name)).map(({ name }) => name),
    inTable: Number((await ask("admin", `/albums/${album.id}`)).value.photoCount),
    goodOriginals: `${originals.filter(Boolean).length} of ${originals.length}`,
  });
}
if (options.search) {
  tell("Photo search looks at the last photos.");
  for (let isWaiting = true; isWaiting;) {
    isWaiting = false;
    for (const [index, { id }] of albums.entries()) {
      const { total, done, failed } = (await ask("admin", `/albums/${id}/photo-search`)).value;
      isWaiting ||= done + failed < total && Date.now() - ended < 30 * 60_000;
      Object.assign(accounts[index], { searchable: done, notSearchable: total - done });
    }
    if (isWaiting) await wait(5000);
  }
}
const searchable = Date.now();

const uploads = calls.filter(isPhoto);
// For each moment, how many photos were on their way.
const edges = uploads.flatMap(({ at, ms }) => [[at, 1], [at + ms, -1]]).sort(([a], [b]) => a - b);
const shares = {};
edges.reduce(({ from, active }, [at, change]) => {
  if (active) shares[active] = (shares[active] ?? 0) + at - from;
  return { from: at, active: active + change };
}, { from: 0, active: 0 });
const busy = Object.values(shares).reduce((sum, ms) => sum + ms, 0);
const seconds = (Math.max(...uploads.map(({ at, ms }) => at + ms)) - begun) / 1000;
const storedBytes = uploads.filter(isStored).reduce((sum, call) => sum + call.bytes, 0);
const sentBytes = uploads.reduce((sum, { sent }) => sum + sent, 0);
const summary = {
  minutes: +(seconds / 60).toFixed(1), megabytesPerSecond: +(storedBytes / 1e6 / seconds).toFixed(2),
  photosPerMinute: +(uploads.filter(isStored).length * 60 / seconds).toFixed(1),
  gigabytesStored: +(storedBytes / 1e9).toFixed(2), gigabytesSent: +(sentBytes / 1e9).toFixed(2),
  secondsForOne: median(uploads.filter(isStored).map(({ ms }) => ms / 1000)),
  refused: Object.fromEntries([...Map.groupBy(uploads.filter((call) => !isStored(call)), ({ status, answer }) => `${status} ${answer}`)]
    .map(([reason, items]) => [reason, items.length])),
  ...(options.search && { minutesUntilSearchable: +((searchable - ended) / 60_000).toFixed(1) }),
  protocols, atOnce: Object.fromEntries(Object.entries(shares).map(([count, ms]) => [count, `${Math.round(100 * ms / busy)}%`])),
  otherProblems: Object.fromEntries([...Map.groupBy(calls.filter((call) => !isPhoto(call) && (!call.status || call.status >= 400)),
    ({ method, path, status, answer }) => `${method} ${path.split("?")[0].replaceAll(/[0-9a-f-]{36}/g, "ID")} ${status} ${answer}`)]
    .map(([reason, items]) => [reason, items.length])),
};
const browsed = Object.fromEntries([...Map.groupBy(steps, ({ name }) => name)].map(([name, items]) => {
  const of = (key) => items.map((item) => item[key]).filter((value) => value !== undefined);
  return [name, { times: items.length, median: median(of("ms")), longest: Math.max(...of("ms")),
    ...(of("first").length && { firstPhoto: median(of("first")), firstPhotoLongest: Math.max(...of("first")), allPhotos: median(of("all")) }),
    ...(of("opened").length && { opened: median(of("opened")), openedLongest: Math.max(...of("opened")) }) }];
}));
tell("The servers save their last seconds.");
await wait(8000);
const servers = await serverReport(started);
for (const state of states) state.servers = servers.perSecond.get(Math.floor(state.at / 1000)) ?? 0;
delete servers.perSecond;
writeFileSync(file, JSON.stringify({ options, started, begun, ended, albums, summary, accounts, browsed, servers, listed, states, steps, problems, calls }));
console.log(summary);
console.table(accounts.map((account) => ({ ...account, failed: JSON.stringify(account.failed), unexplained: account.unexplained.length })));
console.table(browsed);
console.log(servers);
console.log(`${problems.length} problems while browsing.`, problems.slice(0, 5));
console.log(`Saved in ${file}. A few minutes later, the cost: node scripts/load-test/azure.mjs usage ${new Date(started).toISOString()} ${new Date(ended + 60_000).toISOString()}`);
process.exit(0);
