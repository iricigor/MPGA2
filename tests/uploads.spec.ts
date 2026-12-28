import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";

let server: ViteDevServer;
let origin: string;

test.beforeAll(async () => {
  server = await createServer({
    configFile: false,
    define: { "import.meta.env.VITE_CLERK_PUBLISHABLE_KEY": '""' },
    root: fileURLToPath(new URL("..", import.meta.url)),
    logLevel: "error",
    server: { host: "127.0.0.1", port: 0 },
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

/** Bob contributes to the empty album "Trip" and reads the empty album "Garden". */
async function signIn(page: Page) {
  const service = {
    names: [] as string[],
    photos: [] as { id: string; name: string }[],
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
      return route.fulfill({ status: 201, json: { items: [] } });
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

const files = (...names: string[]) => names.map((name) => ({ name, mimeType: "image/jpeg", buffer: Buffer.from(name) }));
const area = (page: Page) => page.locator("button.drop-area");
const panel = (page: Page) => page.getByRole("region", { name: "Upload progress" });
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
  await expect(page.getByRole("heading", { name: "Albums", exact: true })).toBeVisible();
  await drag(page, ".gallery-content h1", "drop", ["Missed.jpg"]);
  await expect(panel(page)).toBeHidden();
  expect(service.names).toHaveLength(3);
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
  const width = (name: string) => page.locator(name).evaluate((part) => (part as HTMLElement).style.width);
  expect([await width(".upload-bar-done"), await width(".upload-bar-failed")]).toEqual(["75%", "25%"]);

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
