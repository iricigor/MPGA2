// Measures how an imported album opens and scrolls.
//   node scripts/load-test/open.mjs ALBUM_ID [--runs 5] [--idle MINUTES] [--scroll] [--up 20] [--down 50] [--delay 40] [--name TEXT]
// With --idle, each time starts after these minutes without a request. With --scroll, it measures frames instead of opening.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";
import { ask, folder, median, photoRows, serverLog, site } from "./common.mjs";
import { launch, serve, slowDown, visit } from "./site.mjs";

const text = (value) => ({ type: "string", default: value });
const { values: options, positionals: [albumId] } = parseArgs({ allowPositionals: true, options: {
  runs: text("5"), idle: text("0"), scroll: { type: "boolean" }, up: text("20"), down: text("50"), delay: text("40"), name: text("open"),
} });
const line = { up: Number(options.up), down: Number(options.down), delay: Number(options.delay) };
const runs = Number(options.runs);
const results = join(folder, "results");
mkdirSync(results, { recursive: true });
const started = Date.now();
const file = join(results, `${new Date(started).toISOString().slice(0, 19).replaceAll(":", "")}-${options.name}.json`);

const { value: album } = await ask("admin", `/albums/${albumId}`);
const taken = ({ properties }) => new Map(JSON.parse(properties)).get("Date taken") ?? "";
const photos = (await photoRows(albumId)).filter(({ state }) => state === "ready").sort((a, b) => taken(a).localeCompare(taken(b)));
/** A photo near the end of the album, so a link to it needs the whole list. */
const last = photos[Math.floor(photos.length * 0.9)].id;
const server = await serve();
const browser = await launch();
const desktop = { viewport: { width: 1440, height: 900 } };
const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const note = (line) => console.log(new Date().toISOString().slice(11, 19), line);
const quiet = async (page) => {
  const seen = [];
  for (let since = Date.now(); Date.now() - since < 1200; await wait(200)) {
    const { calls, waiting } = await page.evaluate(() => window.loadTest.take());
    seen.push(...calls);
    if (calls.length || waiting) since = Date.now();
  }
  return seen;
};

/** For a person who was here before: the files of the website are in the browser's cache. */
const cachedLink = "short link, files cached";

async function open(size, way, connection) {
  const isCached = way === cachedLink;
  const page = await visit(browser, "admin", { ...size, signIn: isCached ? 270 : connection.down ? 740 : 620 });
  const session = await slowDown(page, connection);
  // Pictures come from the storage, not from the API.
  const pictures = [];
  const protocols = new Map();
  session.on("Network.responseReceived", ({ type, response }) => {
    if (response.url.includes(".azurewebsites.net")) protocols.set(response.protocol, (protocols.get(response.protocol) ?? 0) + 1);
    if (type === "Image" && response.url.includes(".blob.core.windows.net")) pictures.push(Number(response.headers["content-length"] ?? response.headers["Content-Length"]));
  });
  const isPhoto = way === "link to a photo";
  let calls;
  const card = page.locator(`.gallery-content [data-album-id="${albumId}"]`).first();
  if (way === "click" || isCached) {
    await page.goto(site);
    await card.waitFor({ timeout: 90_000 });
    await quiet(page);
  }
  if (options.idle !== "0") await wait(60_000 * options.idle);
  if (way === "click") await quiet(page);
  pictures.length = 0;
  if (way === "click") await card.click();
  else await page.goto(site + (way === "short link" || isCached ? `/a/${album.alias}` : `/albums/${albumId}${isPhoto ? `/photos/${last}` : ""}`));
  const measured = await page.evaluate((wanted) => window.loadTest.shown(wanted), { title: album.title, opened: isPhoto, limit: 90_000 });
  const inTime = pictures.length;
  calls = await quiet(page);
  await page.context().close();
  const own = calls.filter(({ path }) => path !== "/api/health");
  return {
    size: size === phone ? "phone" : "PC", way, line: connection.down ? `${connection.down}/${connection.up} Mbit/s, ${connection.delay} ms` : "no limit",
    ...measured, requests: calls.length, slowest: Math.max(...own.map(({ ms }) => ms)),
    atOnce: Math.max(...own.map(({ at }) => own.filter((other) => other.at <= at && other.at + other.ms > at).length)),
    failed: calls.filter(({ status }) => !status || status >= 400).length, protocols: Object.fromEntries(protocols),
    pictures: inTime, pictureKilobytes: Math.round(pictures.slice(0, inTime).reduce((sum, bytes) => sum + bytes, 0) / 1000), calls,
  };
}

// Frames as in issue #225: the same window, gestures and slower processor.
async function scroll(size, slower) {
  const page = await visit(browser, "admin", size);
  await slowDown(page, line);
  await page.addInitScript(() => localStorage.setItem("galleb.photo-size", "120"));
  await page.goto(`${site}/albums/${albumId}`);
  await page.evaluate((title) => window.loadTest.shown({ title }), album.title);
  await quiet(page);
  const session = await page.context().newCDPSession(page);
  await session.send("Performance.enable");
  await session.send("Emulation.setCPUThrottlingRate", { rate: slower });
  const work = async () => (await session.send("Performance.getMetrics")).metrics.find(({ name }) => name === "TaskDuration").value * 1000;
  const measured = {};
  const measure = async (name, action) => {
    await page.evaluate(() => {
      window.frameTimes = [];
      let previous = performance.now();
      const next = (now) => {
        window.frameTimes?.push(now - previous);
        previous = now;
        if (window.frameTimes) requestAnimationFrame(next);
      };
      requestAnimationFrame(next);
    });
    const before = await work();
    await action();
    const busy = await work() - before;
    const frames = (await page.evaluate(() => { const all = window.frameTimes; window.frameTimes = undefined; return all.slice(1); })).sort((a, b) => a - b);
    const { all } = await page.evaluate(() => window.loadTest.shown({ fromNow: true }));
    measured[name] = {
      median: Math.round(frames[frames.length >> 1]), most: Math.round(frames[Math.floor(frames.length * 0.95)]), longest: Math.round(frames.at(-1)),
      over50: frames.filter((ms) => ms > 50).length, work: Math.round(busy), untilAllPhotos: all,
    };
    note(`${size === phone ? "phone" : "PC"}, ${name}: ${JSON.stringify(measured[name])}`);
    await wait(500);
  };
  const top = async () => { await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" })); await wait(1500); };
  const wheel = (distance, speed) => session.send("Input.synthesizeScrollGesture",
    { x: size.viewport.width * 0.6, y: 450, yDistance: -distance, speed, gestureSourceType: "mouse", preventFling: true });
  // On a PC the months are in the sidebar, below their years.
  const lastYear = page.locator(".nav-timeline details").last();
  if (size === desktop && !await lastYear.evaluate((year) => year.open)) await lastYear.locator("summary").click();
  await measure("jump to the last month", async () => {
    if (size === desktop) await lastYear.getByRole("button").last().click();
    else {
      const months = page.getByLabel("Jump to date", { exact: true });
      await months.selectOption(await months.locator("option").last().getAttribute("value"));
    }
    await wait(2500);
  });
  await top();
  if (size === phone) {
    await measure("12 quick swipes down", async () => {
      for (let count = 0; count < 12; count++) {
        const touch = (type, step) => session.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: 200, y: 700 - step * 60 }] });
        await touch("touchStart", 0);
        for (let step = 1; step <= 8; step++) { await touch("touchMove", step); await wait(12); }
        await touch("touchEnd");
        await wait(350);
      }
      await wait(500);
    });
    await top();
  }
  for (const speed of [1500, 6000]) {
    await measure(`mouse wheel, ${speed} px/s`, () => wheel(speed * 3, speed));
    await top();
  }
  await page.context().close();
  return measured;
}

const found = [];
const save = () => writeFileSync(file, JSON.stringify({ options, started, album: album.title, photos: photos.length, found }));
if (options.scroll) {
  for (let run = 0; run <= runs; run++) {
    for (const [name, size, slower] of [["PC", desktop, 1], ["phone, processor 4 times slower", phone, 4]]) {
      const measured = await scroll(size, slower);
      // The first time only fills the caches.
      if (run) found.push(...Object.entries(measured).map(([action, values]) => ({ device: name, action, ...values })));
      save();
    }
  }
  const groups = Map.groupBy(found, ({ device, action }) => `${device}: ${action}`);
  console.table(Object.fromEntries([...groups].map(([name, rows]) => [name, Object.fromEntries(["median", "most", "longest", "over50", "work", "untilAllPhotos"]
    .map((key) => [key, median(rows.map((row) => row[key]))]))])));
} else {
  const ways = ["click", "short link", "long link", "link to a photo"];
  const cases = options.idle === "0" ? [desktop, phone].flatMap((size) => [line, {}].flatMap((connection) => [...ways, cachedLink].map((way) => [size, way, connection])))
    : ways.map((way) => [desktop, way, line]);
  for (let run = 0; run < runs; run++) {
    for (const [size, way, connection] of cases) {
      const row = await open(size, way, connection);
      found.push(row);
      const { calls, protocols, ...shown } = row;
      note(JSON.stringify(shown));
      save();
    }
  }
  const groups = Map.groupBy(found, ({ size, way, line: speed }) => `${size}, ${way}, ${speed}`);
  console.table(Object.fromEntries([...groups].map(([name, rows]) => {
    const of = (key) => median(rows.map((row) => row[key] ?? NaN));
    const wanted = (row) => row.sharp ?? row.first;
    return [name, { times: rows.length, wanted: median(rows.map(wanted)), longest: Math.max(...rows.map(wanted)), overTwoSeconds: rows.filter((row) => wanted(row) > 2000).length,
      places: of("places"), first: of("first"), all: of("all"), requests: of("requests"), slowest: of("slowest"), pictures: of("pictures"), pictureKilobytes: of("pictureKilobytes") }];
  })));
}
await browser.close();
await server.close();

// The list of albums reads much of the table, so its time depends on how many photos there are.
if (!options.scroll && options.idle === "0") {
  const email = "member@load-test.invalid";
  await ask("admin", `/albums/${albumId}/users`, { method: "POST", body: { name: "Member Test", email, role: "Reader" } });
  const lists = {};
  for (const person of ["admin", "member"]) {
    const times = [];
    for (let run = 0; run <= 10; run++) times.push((await ask(person, "/albums")).ms);
    lists[person] = { median: median(times.slice(1)), longest: Math.max(...times.slice(1)) };
  }
  await wait(7000);
  const calls = (await serverLog(started)).flatMap((process) => process.calls);
  const byName = Map.groupBy(calls.filter(({ status }) => status < 400), ({ name }) => name);
  console.log("List of albums, asked from this computer (admin is in all albums, member only in this one):", lists);
  console.table(Object.fromEntries([...byName].map(([name, own]) => [name, { times: own.length, median: median(own.map(({ ms }) => ms)), longest: Math.max(...own.map(({ ms }) => ms)) }])));
}
console.log(`Saved in ${file}.`);
process.exit(0);
