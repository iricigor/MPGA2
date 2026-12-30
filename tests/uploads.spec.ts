import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";

let server: ViteDevServer;
let origin: string;
/** Photos that a test really sends. They get no further than the test reads them, as over a slow connection. */
const slowUploads: { request: IncomingMessage; response: ServerResponse }[] = [];

test.beforeAll(async () => {
  server = await createServer({
    configFile: false,
    define: { "import.meta.env.VITE_CLERK_PUBLISHABLE_KEY": '""' },
    root: fileURLToPath(new URL("..", import.meta.url)),
    logLevel: "error",
    // Over a connection that was used before, the browser itself would send a photo again when that is lost.
    server: { host: "127.0.0.1", port: 0, headers: { connection: "close" } },
    plugins: [{
      name: "slow-uploads",
      configureServer({ middlewares }) {
        middlewares.use("/api/albums/one/duplicates", (_, response) => {
          response.writeHead(201, { "content-type": "application/json" }).end('{"items":[]}');
        });
        middlewares.use("/api/albums/one/photos", (request, response) => { slowUploads.push({ request, response, at: Date.now() } as never); });
      },
    }],
  });
  await server.listen();
  origin = new URL(server.resolvedUrls!.local[0]).origin;
});
test.afterAll(() => server.close());

// The real gallery and API client, without a live authentication service.
const signedIn = `<!DOCTYPE html><html lang="en"><head>
  <meta name="viewport" content="width=device-width, initial-scale=1.0, interactive-widget=resizes-content" />
  <link rel="stylesheet" href="/appearance.css"></head><body>
  <div id="api-health-position"><span id="api-health"></span></div><div id="gallery"></div>
  <script type="module">
    import { startGallery } from "/src/gallery.ts";
    import { createApiStore } from "/src/gallery-api.ts";
    const user = { id: "user_bob", name: "Bob", email: "bob@example.com", role: "Reader" };
    startGallery(document.querySelector("#gallery"), user, () => {}, createApiStore(user, async () => "token"));
  </script></body></html>`;

const digestOf = (content: string) => createHash("sha256").update(content).digest("hex");

/** Bob contributes to the empty album "Trip" and reads the empty album "Garden". */
async function signIn(page: Page) {
  const service = {
    names: [] as string[],
    photos: [] as { id: string; name: string }[],
    /** What the check for duplicates finds in "Trip" and its recycle bin. */
    known: [] as { digest: string; id: string; name: string; inBin: boolean }[],
    restored: [] as string[],
    /** Uploads wait here until they are released. */
    waiting: [] as (() => void)[],
    holdUploads: false,
    /** Lets the check for duplicates finish. */
    check: undefined as (() => void) | undefined,
    holdCheck: false,
  };
  const album = (id: string) => ({ id, title: id === "one" ? "Trip" : "Garden", description: "", location: "", date: "",
    role: id === "one" ? "Contributor" : "Reader", photoCount: id === "one" ? service.photos.length : 0, coverPhotoId: null, etag: "v1" });
  await page.route((url) => url.origin === origin && (url.pathname === "/" || url.pathname.startsWith("/albums/")),
    (route) => route.fulfill({ contentType: "text/html", body: signedIn }));
  await page.route("**/api/albums**", async (route) => {
    const request = route.request();
    const [, id, resource, photoId] = new URL(request.url()).pathname.slice("/api/albums".length).split("/");
    if (!id) return route.fulfill({ json: { items: [album("one"), album("two")], cursor: null, canCreate: true } });
    if (!resource) return route.fulfill({ json: album(id) });
    if (resource === "duplicates") {
      if (service.holdCheck) await new Promise<void>((resolve) => { service.check = resolve; });
      const { digests } = request.postDataJSON() as { digests: string[] };
      return route.fulfill({ status: 201, json: { items: service.known.filter(({ digest }) => digests.includes(digest)) } });
    }
    if (resource === "bin" && request.method() === "POST") {
      const photo = service.known.find((known) => known.id === photoId)!;
      service.restored.push(photo.name);
      service.photos.push({ id: photo.id, name: photo.name });
      return route.fulfill({ json: { album: album(id) } });
    }
    if (resource === "photos" && request.method() === "POST") {
      const name = decodeURIComponent(request.headers()["x-photo-name"]);
      service.names.push(name);
      if (service.holdUploads) await new Promise<void>((resolve) => { service.waiting.push(resolve); });
      if (name.startsWith("bad") && service.names.filter((other) => other === name).length === 1) {
        return route.fulfill({ status: 400, json: { error: "This photo is damaged." } });
      }
      service.photos.push({ id: `photo-${service.photos.length}`, name });
      return route.fulfill({ status: 201, json: service.photos.at(-1) });
    }
    if (photoId) return route.fulfill({ json: { url: `https://test.blob.core.windows.net/${photoId}`, expiresOn: new Date(Date.now() + 300_000) } });
    return route.fulfill({ json: { items: resource === "photos" && id === "one" ? service.photos : [], cursor: null } });
  });
  await page.route("https://test.blob.core.windows.net/**", (route) =>
    route.fulfill({ path: fileURLToPath(new URL("../public/favicon-16.png", import.meta.url)) }));
  return service;
}

/** Drags files over an element, as from the file manager, and says what the browser would do with them. */
const drag = (page: Page, selector: string, type: "dragover" | "drop", names: string[]) =>
  page.locator(selector).first().evaluate((element, { type, names }) => {
    const dataTransfer = new DataTransfer();
    for (const name of names) dataTransfer.items.add(new File([name], name, { type: "image/jpeg" }));
    const event = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer });
    element.dispatchEvent(event);
    return { isHandled: event.defaultPrevented };
  }, { type, names });

/** Drops this many different photos on the empty album. */
const dropMany = (page: Page, total: number, size: number) => area(page).evaluate((element, { total, size }) => {
  const dataTransfer = new DataTransfer();
  for (let index = 1; index <= total; index++) {
    const name = `${index}.jpg`;
    dataTransfer.items.add(new File([name, new Uint8Array(size - name.length)], name, { type: "image/jpeg" }));
  }
  element.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
}, { total, size });

/** Pastes files or text into an element, and says whether the page took them. */
const paste = (page: Page, selector: string, pasted: [name: string, type: string][], text = "") =>
  page.locator(selector).first().evaluate((element, { pasted, text }) => {
    const clipboardData = new DataTransfer();
    for (const [name, type] of pasted) clipboardData.items.add(new File([name], name, { type }));
    if (text) clipboardData.setData("text/plain", text);
    const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData });
    element.dispatchEvent(event);
    return { isHandled: event.defaultPrevented };
  }, { pasted, text });

const files = (...names: string[]) => names.map((name) => ({ name, mimeType: "image/jpeg", buffer: Buffer.from(name) }));
const copyOf = (original: string, name: string) => ({ name, mimeType: "image/jpeg", buffer: Buffer.from(original) });
const area = (page: Page) => page.locator("button.drop-area");
const panel = (page: Page) => page.getByRole("region", { name: "Upload progress" });
/** The lines of the panel. A small queue has no line for its speed. */
const lines = (page: Page) => panel(page).locator("strong, .download-detail:not([hidden])");
const bar = (page: Page) => page.getByRole("progressbar", { name: "Photo upload progress" });

/** Collects what a screen reader is told. */
const listen = (page: Page) => page.evaluate(() => {
  const heard: string[] = [];
  Object.assign(window, { heard });
  new MutationObserver((changes) => {
    for (const { target } of changes) {
      const status = (target instanceof Element ? target : target.parentElement)?.closest('[role="status"], [role="alert"]');
      const text = status?.textContent?.trim();
      if (text && heard.at(-1) !== text) heard.push(text);
    }
  }).observe(document.body, { childList: true, subtree: true, characterData: true });
});
const heard = (page: Page) => page.evaluate(() => (window as unknown as { heard: string[] }).heard);

test("the empty area opens the file picker with the mouse and the keyboard, and gives way to the photos", async ({ page }) => {
  const service = await signIn(page);
  // Playwright notices pickers only while somebody listens, and a key press is faster than it starts to.
  page.on("filechooser", () => {});
  await page.goto(`${origin}/albums/one`);
  await expect(area(page)).toHaveAccessibleName(/Drop photos here or click to upload/);
  await expect(page.getByRole("button", { name: "Add photos" })).toBeVisible();
  expect((await area(page).boundingBox())!.height).toBeGreaterThan(200);

  let chooser = page.waitForEvent("filechooser");
  await area(page).click({ position: { x: 20, y: 20 } });
  await (await chooser).setFiles([]);
  await area(page).focus();
  chooser = page.waitForEvent("filechooser");
  await page.keyboard.press("Enter");
  await (await chooser).setFiles(files("Lake.jpg"));
  await expect(page.getByAltText("Lake.jpg")).toBeVisible();
  await expect(area(page)).toHaveCount(0);
  // The focused area is gone, but the keyboard goes on from the button that does the same.
  await expect(page.getByRole("button", { name: "Add photos" })).toBeFocused();
  expect(service.names).toEqual(["Lake.jpg"]);
});

test("photos can be dropped on an empty and on a filled album, and nowhere else", async ({ page }) => {
  const service = await signIn(page);
  await page.goto(`${origin}/albums/one`);
  await expect(area(page)).toBeVisible();
  const hint = page.locator(".drop-hint");
  await expect(hint).toBeHidden();
  await drag(page, ".drop-area", "dragover", ["Lake.jpg"]);
  await expect(hint).toBeVisible();
  await expect(hint).toHaveText('Drop photos to add them to "Trip"');
  await drag(page, ".drop-area", "drop", ["Lake.jpg", "Hill.jpg"]);
  await expect(hint).toBeHidden();
  await expect(page.getByAltText("Hill.jpg")).toBeVisible();

  await drag(page, ".gallery-content h1", "drop", ["Sea.jpg"]);
  await expect(page.getByAltText("Sea.jpg")).toBeVisible();
  expect(service.names.sort()).toEqual(["Hill.jpg", "Lake.jpg", "Sea.jpg"]);

  // A drop that misses does nothing, but the browser may not open the file either.
  expect(await drag(page, ".gallery-brand", "drop", ["Missed.jpg"])).toEqual({ isHandled: true });
  await page.getByAltText("Lake.jpg").click();
  expect(await drag(page, "dialog.viewer", "dragover", ["Missed.jpg"])).toEqual({ isHandled: true });
  await expect(hint).toBeHidden();
  await drag(page, "dialog.viewer", "drop", ["Missed.jpg"]);

  await page.goto(`${origin}/albums/two`);
  await expect(page.getByText("This album is empty.")).toBeVisible();
  await expect(area(page)).toHaveCount(0);
  await drag(page, ".gallery-content h1", "dragover", ["Missed.jpg"]);
  await expect(hint).toBeHidden();
  expect(await drag(page, ".gallery-content h1", "drop", ["Missed.jpg"])).toEqual({ isHandled: true });
  await page.goto(origin);
  await expect(page.getByRole("heading", { name: "All albums" })).toBeVisible();
  await drag(page, ".gallery-content h1", "drop", ["Missed.jpg"]);
  await expect(panel(page)).toBeHidden();
  expect(service.names).toHaveLength(3);
});

test("Ctrl+V adds a copied picture to the open album under a readable name", async ({ page }) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const service = await signIn(page);
  await page.goto(`${origin}/albums/one`);
  await expect(area(page)).toBeVisible();
  await page.evaluate(async () => {
    const canvas = new OffscreenCanvas(8, 8);
    canvas.getContext("2d")!.fillRect(0, 0, 8, 8);
    await navigator.clipboard.write([new ClipboardItem({ "image/png": await canvas.convertToBlob() })]);
  });
  const upload = page.waitForRequest((request) => request.method() === "POST" && request.url().includes("/photos?"));
  await page.keyboard.press("ControlOrMeta+V");
  // Without a capture date the photo gets the file date, which is when it was pasted.
  const modified = new URL((await upload).url()).searchParams.get("modified");
  expect(Math.abs(Date.now() - Date.parse(modified!))).toBeLessThan(60_000);
  await expect(page.locator("[data-photo-id]")).toHaveCount(1);
  await expect(panel(page)).toContainText("1 photo uploaded");
  expect(service.names).toEqual([expect.stringMatching(/^Pasted photo \d{4}-\d\d-\d\d \d\d\.\d\d\.\d\d\.png$/)]);

  // Holding the keys down must not add it again and again.
  service.holdCheck = true;
  await page.keyboard.down("ControlOrMeta");
  for (let press = 0; press < 3; press++) await page.keyboard.down("V");
  await page.keyboard.up("V");
  await page.keyboard.up("ControlOrMeta");
  await expect(panel(page)).toContainText("Preparing 1 photo…");
});

test("only photos are pasted, only where they may be added, and never from a field", async ({ page }) => {
  const service = await signIn(page);
  await page.goto(`${origin}/albums/one`);
  await expect(area(page)).toBeVisible();
  await paste(page, "body", [["Lake.jpg", "image/jpeg"], ["Hill.png", "image/png"]]);
  await expect(page.getByAltText("Hill.png")).toBeVisible();
  expect(service.names.sort()).toEqual(["Hill.png", "Lake.jpg"]);

  expect(await paste(page, "body", [], "Just text")).toEqual({ isHandled: false });
  await paste(page, "body", [["Moving.gif", "image/gif"]]);
  await expect(page.getByText("the clipboard has no photo in a supported format")).toBeVisible();
  await page.evaluate(() => document.querySelector(".gallery-content")!.append(document.createElement("textarea")));
  expect(await paste(page, ".gallery-content textarea", [["Missed.jpg", "image/jpeg"]])).toEqual({ isHandled: false });

  await page.getByAltText("Lake.jpg").click();
  await expect(page.locator("dialog.viewer")).toBeVisible();
  expect(await paste(page, "dialog.viewer", [["Missed.jpg", "image/jpeg"]])).toEqual({ isHandled: false });
  await page.goto(`${origin}/albums/two`);
  await expect(page.getByText("This album is empty.")).toBeVisible();
  expect(await paste(page, "body", [["Missed.jpg", "image/jpeg"]])).toEqual({ isHandled: false });
  await page.goto(origin);
  await expect(page.getByRole("heading", { name: "All albums" })).toBeVisible();
  expect(await paste(page, "body", [["Missed.jpg", "image/jpeg"]])).toEqual({ isHandled: false });
  await expect(panel(page)).toBeHidden();
  expect(service.names).toHaveLength(2);
});

test("the progress shows preparing, uploading, failures and success, and counts each upload anew", async ({ page }) => {
  const service = await signIn(page);
  service.holdCheck = service.holdUploads = true;
  await page.goto(`${origin}/albums/one`);
  await expect(area(page)).toBeVisible();
  await listen(page);
  const release = async () => {
    await expect.poll(() => service.waiting.length).toBeGreaterThan(0);
    service.waiting.shift()!();
  };
  const input = page.locator('input[type="file"]');
  await input.setInputFiles(files("1.jpg", "bad.jpg", "3.jpg", "4.jpg"));
  await expect(panel(page)).toContainText("Preparing 4 photos…");
  await expect(bar(page)).not.toHaveAttribute("aria-valuenow");
  await expect.poll(() => service.check !== undefined).toBe(true);
  service.holdCheck = false;
  service.check!();
  await expect(panel(page)).toContainText("Uploading 0 of 4 photos");
  await expect(bar(page)).toHaveAttribute("aria-valuenow", "0");
  for (const finished of [1, 2, 3]) {
    await release();
    await expect(panel(page)).toContainText(`Uploading ${finished} of 4 photos`);
    await expect(bar(page)).toHaveAttribute("aria-valuenow", String(finished));
  }
  await release();
  await expect(panel(page)).toContainText("3 of 4 photos uploaded");
  await expect(panel(page)).toContainText("1 failed");
  await expect(bar(page)).toHaveAttribute("aria-valuetext", "4 of 4 photos, 1 failed");
  // The bar follows the size: 7 of 22 bytes failed.
  const width = (name: string) => page.locator(name).evaluate((part) => parseFloat((part as HTMLElement).style.width));
  expect(await width(".upload-bar-done")).toBeCloseTo(100 * 15 / 22);
  expect(await width(".upload-bar-failed")).toBeCloseTo(100 * 7 / 22);

  // The list of files has the reason and tries again; only that file counts now.
  await panel(page).getByRole("button", { name: "Show files" }).click();
  await expect(page.locator(".upload-history")).toContainText("This photo is damaged.");
  await page.getByRole("button", { name: "Retry bad.jpg" }).click();
  await expect(panel(page)).toContainText("Uploading 0 of 1 photo");
  await release();
  await expect(panel(page)).toContainText("1 photo uploaded");
  await expect(panel(page)).not.toContainText("failed");
  await expect(page.locator(".upload-history summary")).toHaveText("4 succeeded");

  // Starts and results are said, but not every file.
  expect(await heard(page)).toEqual(["Preparing 4 photos.", "Uploading 4 photos.", "A photo could not be uploaded.",
    "Photo uploads: 1 failed · 3 succeeded", "Uploading 1 photo.", "Photo uploads: 4 succeeded"]);
  await panel(page).getByRole("button", { name: "Dismiss" }).click();
  await expect(panel(page)).toBeHidden();
});

test("the progress goes on while other pages are open, and still counts what was added in between", async ({ page }) => {
  const service = await signIn(page);
  service.holdUploads = true;
  await page.goto(`${origin}/albums/one`);
  await page.locator('input[type="file"]').setInputFiles(files("1.jpg", "2.jpg"));
  await expect(panel(page)).toContainText("Uploading 0 of 2 photos");
  await drag(page, ".gallery-content h1", "drop", ["3.jpg"]);
  await expect(panel(page)).toContainText("Uploading 0 of 3 photos");
  await page.getByRole("button", { name: "← All albums" }).click();
  await expect(panel(page)).toBeVisible();
  service.holdUploads = false;
  await expect.poll(() => { service.waiting.splice(0).forEach((next) => next()); return service.photos.length; }).toBe(3);
  await expect(panel(page)).toContainText("3 photos uploaded");
});

const history = (page: Page) => page.locator(".upload-history");

// TEMPORARY MEASUREMENT
for (const isIntercepted of [true, false]) for (let run = 1; run <= Number(process.env.MEASURE ?? 30); run++) {
  test(`MEASURE ${isIntercepted ? "intercepted" : "direct"} ${run}`, async ({ page }) => {
    test.setTimeout(120_000);
    slowUploads.length = 0;
    const { monitorEventLoopDelay } = await import("node:perf_hooks");
    const delay = monitorEventLoopDelay({ resolution: 10 });
    const times: [string, number][] = [];
    const mark = (name: string, at = Date.now()) => { times.push([name, at]); };
    await page.addInitScript(() => {
      const times: [string, number][] = (window as any).__times = [];
      const mark = (name: string) => { times.push([name, Date.now()]); };
      const digest = crypto.subtle.digest.bind(crypto.subtle);
      crypto.subtle.digest = async (...args) => { mark("digest"); const result = await digest(...args); mark("digested"); return result; };
      const send = XMLHttpRequest.prototype.send;
      XMLHttpRequest.prototype.send = function (...args) {
        mark("SEND");
        for (const name of ["loadstart", "progress", "error"]) this.upload.addEventListener(name, (event) => mark(`upload ${name} ${(event as ProgressEvent).loaded}`), { once: true });
        this.addEventListener("error", () => mark("request error"));
        return send.apply(this, args);
      };
    });
    await signIn(page);
    if (isIntercepted) await page.route("**/api/albums/one/photos?**", async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      mark("route called");
      await route.continue();
      mark("route continued");
    });
    page.on("load", () => mark("load"));
    page.on("request", (request) => { if (request.method() === "POST") mark(`request ${new URL(request.url()).pathname.split("/").at(-1)}`); });
    page.on("requestfailed", (request) => mark(`failed ${request.failure()?.errorText}`));
    await page.goto(`${origin}/albums/one`);
    if (!isIntercepted) {
      await expect(area(page)).toBeVisible();
      await page.unrouteAll({ behavior: "wait" });
    }
    delay.enable();
    mark("choose");
    await page.locator('input[type="file"]').setInputFiles({ name: "Lake.jpg", mimeType: "image/jpeg", buffer: Buffer.alloc(4 << 20) });
    mark("chosen");
    await panel(page).getByRole("button", { name: "Show files" }).click();
    mark("listed");
    const row = history(page).getByRole("listitem");
    let state = "";
    for (const end = Date.now() + 60_000; !slowUploads.length && Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 20))) {
      const next = (await row.innerText({ timeout: 5000 }).catch((error) => String(error))).replace(/\s+/g, " ");
      if (next !== state) mark(`"${state = next}"`);
    }
    delay.disable();
    const all = [...times, ...await page.evaluate(() => (window as any).__times as [string, number][])];
    const arrived = (slowUploads[0] as any)?.at as number | undefined;
    all.push(["ARRIVED", arrived ?? Infinity]);
    all.sort((first, second) => first[1] - second[1]);
    const since = (name: string) => arrived === undefined ? "NEVER" : arrived - all.find(([other]) => other === name)![1];
    console.log(`\nMEASURE ${isIntercepted ? "intercepted" : "direct"} ${run}: listed to arrived ${since("listed")}, send to arrived ${since("SEND")}, longest stall ${Math.round(delay.max / 1e6)} | ` +
      all.map(([name, at], index) => `${name} +${index ? at - all[index - 1][1] : 0}`).join(", "));
    slowUploads[0]?.request.resume();
    slowUploads[0]?.response.writeHead(201, { "content-type": "application/json" }).end('{"id":"lake","name":"Lake.jpg"}');
  });
}
// END OF THE TEMPORARY MEASUREMENT
test("a photo shows how much of it is sent, starts again after a lost connection, and then waits for the server", async ({ page }) => {
  slowUploads.length = 0;
  await signIn(page);
  await page.goto(`${origin}/albums/one`);
  await expect(area(page)).toBeVisible();
  // While any answer is faked, the browser hands each photo to the test before it sends it, which takes long for a large one.
  await page.unrouteAll({ behavior: "wait" });
  await page.locator('input[type="file"]').setInputFiles({ name: "Lake.jpg", mimeType: "image/jpeg", buffer: Buffer.alloc(4 << 20) });
  await panel(page).getByRole("button", { name: "Show files" }).click();
  const row = history(page).getByRole("listitem");
  await expect(row).toContainText("Uploading…");
  await expect.poll(() => slowUploads.length).toBe(1);
  const first = slowUploads[0].request;
  let received = 0;
  first.on("data", (part: Buffer) => {
    received += part.length;
    if (received > 2 << 20) first.pause();
  });
  expect(first.headers).toMatchObject({ authorization: "Bearer token", "content-type": "application/octet-stream",
    "content-length": `${4 << 20}` });
  await expect(row).toContainText(/Uploading… [5-9]\d%/);
  await expect(lines(page)).toHaveText([/^Uploading 0 of 1 photo · [23]\.\d of 4\.0 MB$/]);
  await expect(bar(page)).toHaveAttribute("aria-valuenow", "0");

  first.destroy();
  await expect(row).toContainText(/Retrying \(1\/2\) · [1-4]?\d%/);
  await expect(lines(page)).toHaveText([/^Uploading 0 of 1 photo · [01]\.\d of 4\.0 MB$/]);

  const { request, response } = slowUploads[1];
  request.resume();
  await expect(row).toContainText("Processing…");
  await expect(lines(page)).toHaveText(["Uploading 0 of 1 photo · 4.0 of 4.0 MB · processing…"]);
  const service = await signIn(page);
  service.photos.push({ id: "lake", name: "Lake.jpg" });
  response.writeHead(201, { "content-type": "application/json" }).end(JSON.stringify(service.photos[0]));
  await expect(panel(page)).toContainText("1 photo uploaded");
  await expect(page.getByAltText("Lake.jpg")).toBeVisible();
});

test("photos are sent with the same results and errors as other requests", async ({ page }) => {
  await signIn(page);
  await page.route("**/sent/*", (route) => {
    const answers: Record<string, () => Promise<void>> = {
      "/sent/new": () => route.fulfill({ status: 201, json: { id: "new" } }),
      "/sent/empty": () => route.fulfill({ status: 204 }),
      "/sent/busy": () => route.fulfill({ status: 503, contentType: "text/plain", body: "Busy" }),
      "/sent/moved": () => route.fulfill({ status: 302, headers: { location: "/sent/new" } }),
      "/sent/lost": () => route.abort("connectionreset"),
    };
    return answers[new URL(route.request().url()).pathname]?.();
  });
  await page.goto(`${origin}/albums/one`);
  const [expected, actual] = await page.evaluate(async () => {
    const load = (path: string) => import(path);
    const { sendFile } = await load("/src/upload-request.ts");
    return Promise.all([fetch, sendFile].map(async (send) => {
      const outcome = async (path: string, signal?: AbortSignal) => {
        try {
          const response: Response = await send(`/sent/${path}`, { method: "POST", body: new Blob(["photo"]), redirect: "error", signal });
          return [response.status, response.headers.get("content-type") ?? "", await response.text()];
        } catch (error) {
          return (error as Error).name;
        }
      };
      const stop = new AbortController();
      window.setTimeout(() => stop.abort(new DOMException("Signed out.", "AbortError")), 100);
      return {
        new: await outcome("new"), empty: await outcome("empty"), busy: await outcome("busy"), moved: await outcome("moved"),
        lost: await outcome("lost"), stopped: await outcome("held", stop.signal), late: await outcome("held", AbortSignal.timeout(100)),
        stoppedBefore: await outcome("new", AbortSignal.abort()),
      };
    }));
  });
  expect(actual).toEqual(expected);
  expect(actual).toEqual({
    new: [201, "application/json", '{"id":"new"}'], empty: [204, "", ""], busy: [503, "text/plain", "Busy"], moved: "TypeError",
    lost: "TypeError", stopped: "AbortError", late: "TimeoutError", stoppedBefore: "AbortError",
  });
});

test("a large upload shows its speed and the time remaining, and says only now and then how far it is", async ({ page }) => {
  await page.clock.install({ time: new Date("2026-06-01T12:00:00") });
  const service = await signIn(page);
  service.holdUploads = true;
  await page.goto(`${origin}/albums/one`);
  await expect(area(page)).toBeVisible();
  await listen(page);
  await page.clock.pauseAt(new Date("2026-06-01T12:10:00"));
  await dropMany(page, 40, 1 << 20);
  await expect(lines(page)).toHaveText(["Uploading 0 of 40 photos · 0.0 of 40.0 MB", "Estimating the time remaining…",
    "3 uploading · 0 processing · 37 queued"]);
  /** Lets one photo after the other arrive, each after six seconds. */
  const receive = async (from: number, to: number) => {
    for (let finished = from; finished <= to; finished++) {
      await page.clock.runFor(6000);
      await expect.poll(() => service.waiting.length).toBeGreaterThan(0);
      service.waiting.shift()!();
      await expect(panel(page)).toContainText(`Uploading ${finished} of 40 photos`);
    }
  };
  await receive(1, 20);
  await expect(lines(page)).toHaveText(["Uploading 20 of 40 photos · 20.0 of 40.0 MB", "0.17 MB/s · 10 photos/min · about 2 min remaining",
    "3 uploading · 0 processing · 17 queued"]);
  await page.setViewportSize({ width: 360, height: 640 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);

  await receive(21, 39);
  service.waiting.shift()!();
  await expect(lines(page)).toHaveText(["40 photos uploaded"]);
  expect(await heard(page)).toEqual(["Preparing 40 photos.", "Uploading 40 photos.",
    "Uploading 10 of 40 photos, 10.0 of 40.0 MB, about 3 minutes remaining.",
    "Uploading 20 of 40 photos, 20.0 of 40.0 MB, about 2 minutes remaining.",
    expect.stringMatching(/^Uploading 30 of 40 photos, 30\.0 of 40\.0 MB, .* minute remaining\.$/),
    "Photo uploads: 40 succeeded"]);
});

test("with 1,000 photos in the queue, one photo changes only its own row", async ({ page }) => {
  const service = await signIn(page);
  service.holdUploads = true;
  await page.goto(`${origin}/albums/one`);
  await dropMany(page, 1000, 1000);
  await expect(panel(page)).toContainText("Uploading 0 of 1,000 photos");
  await panel(page).getByRole("button", { name: "Show files" }).click();
  await expect(history(page).getByRole("listitem")).toHaveCount(1000);
  // The panel stays in view above such a long list, and must not cover its beginning.
  const summary = history(page).locator("summary");
  await expect(summary).toBeFocused();
  await expect(summary).toBeInViewport({ ratio: 1 });
  await expect(panel(page)).toBeInViewport({ ratio: 1 });
  const above = (await panel(page).boundingBox())!;
  expect((await summary.boundingBox())!.y).toBeGreaterThan(above.y + above.height);
  await expect.poll(() => service.waiting.length).toBe(3);
  await history(page).evaluate((element) => {
    const changed = new Set<string>();
    Object.assign(window, { changed });
    new MutationObserver((changes) => {
      for (const { target } of changes) {
        const row = (target instanceof Element ? target : target.parentElement)?.closest("li");
        if (row) changed.add(row.querySelector("strong")!.textContent!);
      }
    }).observe(element, { childList: true, subtree: true, characterData: true, attributes: true });
  });
  service.waiting.shift()!();
  await expect(lines(page).last()).toHaveText("3 uploading · 0 processing · 996 queued");
  await expect.poll(() => service.waiting.length).toBe(3);
  // The one that arrived, the next one to upload, and the next one to prepare.
  expect(await page.evaluate(() => [...(window as unknown as { changed: Set<string> }).changed])).toEqual(["1.jpg", "4.jpg", "16.jpg"]);
});

/** Chooses two new photos and three duplicates: of a photo in the album, of one in its bin, and of a new one. */
async function importWithDuplicates(page: Page, holdUploads = false) {
  const service = await signIn(page);
  service.holdUploads = holdUploads;
  service.photos.push({ id: "lake", name: "Lake.jpg" });
  service.known.push({ digest: digestOf("Lake.jpg"), id: "lake", name: "Lake.jpg", inBin: false },
    { digest: digestOf("Old.jpg"), id: "old", name: "Old.jpg", inBin: true });
  await page.goto(`${origin}/albums/one`);
  await page.locator('input[type="file"]').setInputFiles([
    copyOf("Lake.jpg", "Lake again.jpg"), ...files("New.jpg"), copyOf("New.jpg", "New too.jpg"), ...files("Old.jpg", "Hill.jpg")]);
  return service;
}
const review = (page: Page) => page.getByRole("dialog", { name: "Skip the duplicates?" });

test("duplicates are set aside during the uploads, and reviewed together at the end", async ({ page }) => {
  const service = await importWithDuplicates(page, true);
  // One more file is held back, because it is a duplicate only once its original is uploaded.
  await expect(lines(page)).toHaveText(["Uploading 0 of 3 photos · 0 of 22 B", "2 duplicates"]);
  await expect.poll(() => service.waiting.length).toBe(2);
  service.waiting.shift()!();
  await expect(lines(page)).toHaveText(["Uploading 1 of 2 photos · 7 of 15 B", "3 duplicates"]);
  await expect(review(page)).toHaveCount(0);
  service.waiting.shift()!();

  await expect(review(page)).toContainText('3 of 5 files for "Trip" are exact copies, so they were set aside.');
  await expect(review(page).getByRole("listitem")).toHaveText(['Lake again.jpgAlready in the album as "Lake.jpg"',
    'New too.jpgSame as "New.jpg", which you also chose', "Old.jpgIn the recycle bin"]);
  await expect(page.getByAltText("Hill.jpg")).toBeVisible();
  await expect(review(page).getByRole("button", { name: "Skip duplicates" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator(".gallery-status")).toHaveText('"Old.jpg" restored from the recycle bin. 2 duplicates skipped.');
  await expect(page.getByAltText("Old.jpg")).toBeVisible();
  await expect(history(page).locator("summary")).toHaveText("2 succeeded · 3 duplicates");
  expect([service.names, service.restored]).toEqual([["New.jpg", "Hill.jpg"], ["Old.jpg"]]);
});

test("cancelling the review uploads and restores nothing, and keeps what was uploaded", async ({ page }) => {
  const service = await importWithDuplicates(page);
  await expect(review(page).getByRole("checkbox", { name: "Restore the photo from the recycle bin" })).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(page.locator(".gallery-status")).toHaveText("3 duplicates skipped.");
  await expect(panel(page)).toContainText("2 photos uploaded");
  await expect(panel(page).getByRole("button", { name: "Review duplicates" })).toBeHidden();
  await expect(history(page).locator("summary")).toHaveText("2 succeeded · 3 duplicates");
  await expect(page.locator("[data-photo-id]")).toHaveCount(3);
  expect([service.names, service.restored]).toEqual([["New.jpg", "Hill.jpg"], []]);
});

test("reviewed duplicates can be uploaded anyway, and each selection has its own review", async ({ page }) => {
  const service = await importWithDuplicates(page, true);
  await expect(panel(page)).toContainText("Uploading 0 of 3 photos");
  await drag(page, ".gallery-content h1", "drop", ["Lake.jpg", "Sea.jpg"]);
  await expect(lines(page)).toHaveText(["Uploading 0 of 4 photos · 0 of 29 B", "3 duplicates"]);
  service.holdUploads = false;
  service.waiting.splice(0).forEach((next) => next());
  await expect(review(page)).toContainText("3 of 5 files");
  await review(page).getByRole("button", { name: "Upload anyway" }).click();
  const second = page.getByRole("dialog", { name: "Skip the duplicate?" });
  await expect(second).toContainText("1 of 2 files");
  await second.getByRole("button", { name: "Skip duplicate" }).click();
  await expect(history(page).locator("summary")).toHaveText("6 succeeded · 1 duplicate");
  expect(service.names).toEqual(["New.jpg", "Hill.jpg", "Sea.jpg", "Lake again.jpg", "New too.jpg", "Old.jpg"]);
  expect(service.restored).toEqual([]);
});

test("away from the album nothing interrupts, and the progress offers the review", async ({ page }) => {
  const service = await importWithDuplicates(page, true);
  await expect.poll(() => service.waiting.length).toBe(2);
  await page.getByRole("button", { name: "← All albums" }).click();
  service.waiting.splice(0).forEach((next) => next());
  await expect(panel(page)).toContainText("2 photos uploaded3 duplicates");
  await expect(panel(page).getByRole("button", { name: "Dismiss" })).toBeHidden();
  await expect(review(page)).toHaveCount(0);
  await panel(page).getByRole("button", { name: "Review duplicates" }).click();
  await review(page).getByRole("checkbox").uncheck();
  await review(page).getByRole("button", { name: "Skip duplicates" }).click();
  // The button that opened the review is gone, but the keyboard goes on from the next one.
  await expect(panel(page).getByRole("button", { name: "Show files" })).toBeFocused();
  await expect(panel(page).getByRole("button", { name: "Dismiss" })).toBeVisible();
  expect([service.names, service.restored]).toEqual([["New.jpg", "Hill.jpg"], []]);
});

test("on a phone with reduced motion the area says to tap, nothing moves and nothing overflows", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 360, height: 640 }, hasTouch: true, isMobile: true, reducedMotion: "reduce" });
  const page = await context.newPage();
  const service = await signIn(page);
  service.holdUploads = true;
  await page.goto(`${origin}/albums/one`);
  await expect(area(page)).toHaveAccessibleName(/^Tap to upload photos/);
  const chooser = page.waitForEvent("filechooser");
  await area(page).tap();
  await (await chooser).setFiles(files("1.jpg", "2.jpg"));
  await expect(panel(page)).toContainText("Uploading 0 of 2 photos");
  expect(await panel(page).evaluate((element) => element.getAnimations({ subtree: true }).length)).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
  await context.close();
});

test("the demo shows its own progress and leaves out what is not a photo", async ({ page }) => {
  await page.route("**/api/health", (route) => route.fulfill({ json: { status: "ok" } }));
  await page.goto(origin);
  await page.locator("#demo-login").click();
  await page.getByRole("button", { name: "Create album" }).click();
  await page.getByLabel("Title").fill("Trip");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(area(page)).toBeVisible();
  await listen(page);
  await page.locator('input[type="file"]').setInputFiles([
    { name: "Icon.png", mimeType: "image/png", buffer: readFileSync(new URL("../public/favicon-16.png", import.meta.url)) },
    { name: "Notes.txt", mimeType: "text/plain", buffer: Buffer.from("notes") }]);
  await expect(page.locator("[data-photo-id]")).toHaveCount(1);
  await expect(panel(page)).toBeHidden();
  const messages = await heard(page);
  expect(messages.slice(0, 2)).toEqual(["Preparing 2 photos.", "Adding 2 photos."]);
  expect(messages.at(-1)).toContain("Notes.txt");
});
