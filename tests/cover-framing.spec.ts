import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";

const require = createRequire(new URL("../api/index.js", import.meta.url));
const sharp = require("sharp");
let server: ViteDevServer;
let origin: string;
test.beforeAll(async () => {
  server = await createServer({ configFile: false, root: fileURLToPath(new URL("..", import.meta.url)), logLevel: "error",
    define: { "import.meta.env.VITE_CLERK_PUBLISHABLE_KEY": '""' }, server: { host: "127.0.0.1", port: 0 } });
  await server.listen();
  origin = new URL(server.resolvedUrls!.local[0]).origin;
});
test.afterAll(() => server.close());
const styles = readFileSync(new URL("../index.html", import.meta.url), "utf8").match(/<style>.*?<\/style>/s)![0];
const html = `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="stylesheet" href="/appearance.css">${styles}</head><body class="gallery-open">
  <div id="api-health-position"><span id="api-health"></span></div><div id="gallery"></div>
  <script type="module">
    import { startGallery } from "/src/gallery.ts";
    import { createApiStore } from "/src/gallery-api.ts";
    const user = { id: "ada", name: "Ada", email: "ada@example.com", role: "Reader" };
    startGallery(document.querySelector("#gallery"), user, () => {}, createApiStore(user, async () => "token"));
  </script></body></html>`;

// Cyan heads at the top and orange figures at the bottom make actual rasterized cropping observable.
const portrait = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="1000">
  <rect width="600" height="1000" fill="#263544"/>
  <circle cx="180" cy="90" r="55" fill="#00ffff"/><circle cx="420" cy="90" r="55" fill="#00ffff"/>
  <rect x="125" y="145" width="110" height="350" fill="#c0c8d0"/><rect x="365" y="145" width="110" height="350" fill="#c0c8d0"/>
  <circle cx="300" cy="820" r="45" fill="#ff8000"/><rect x="255" y="865" width="90" height="100" fill="#ff8000"/>
  </svg>`;
const landscape = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="600">
  <rect width="1200" height="600" fill="#263544"/>
  <circle cx="100" cy="90" r="55" fill="#00ffff"/><circle cx="1050" cy="150" r="55" fill="#00ffff"/>
  <rect x="55" y="145" width="90" height="350" fill="#c0c8d0"/>
  <circle cx="1000" cy="490" r="45" fill="#ff8000"/>
  </svg>`;

function service(role = "Admin", old = false) {
  return {
    album: { id: "a", title: "Family", description: "", location: "Garden", date: "2026-12", role,
      photoCount: 3, coverPhotoId: "photo", coverVersion: 0, etag: "v1",
      ...(!old && { coverFraming: { x: 0.5, y: 0.5, mode: "automatic" } }) },
    puts: [] as { photoId: string; editVersion: number; focus: { x: number; y: number } | null }[],
    calls: [] as string[],
    fail: 0, missing: false, landscape: false, changedPhoto: false,
  };
}
async function signIn(browser: Browser, state: ReturnType<typeof service>, phone = false) {
  const context = await browser.newContext(phone
    ? { viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true }
    : { viewport: { width: 1440, height: 1000 } });
  await context.route((url) => url.origin === origin && (url.pathname === "/" || url.pathname.startsWith("/albums/")),
    (route) => route.fulfill({ contentType: "text/html", body: html }));
  await context.route("**/api/albums**", (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.slice("/api/albums".length);
    state.calls.push(`${request.method()} ${path}`);
    if (!path) return route.fulfill({ json: { items: [state.album], cursor: null, canCreate: false, featured: { albumId: "a" } } });
    if (path === "/a") return route.fulfill({ json: state.album });
    if (path === "/a/users") return route.fulfill({ json: { items: [], cursor: null } });
    if (path === "/a/photos") return route.fulfill({ json: { items: [{ id: "photo", name: "Group portrait.svg", editVersion: 0 }], cursor: null } });
    if (path === "/a/photos/photo") return route.fulfill({ json: { id: "photo", name: "Group portrait.svg",
      contentType: "image/svg+xml", size: 600, width: 600, height: 1000, properties: [] } });
    if (path === "/a/cover-framing") {
      if (request.method() === "GET") return route.fulfill({ json: { photoId: state.changedPhoto ? "other" : "photo",
        editVersion: 0, etag: state.album.etag, framing: state.album.coverFraming, automatic: { x: 0.5, y: 0.08, mode: "automatic" } } });
      if (state.fail) return route.fulfill({ status: state.fail, json: { error: state.fail === 412 ? "This record changed. Reload it before trying again." : "Storage unavailable. Please retry." } });
      const body = request.postDataJSON();
      expect(request.headers()["if-match"]).toBe(state.album.etag);
      state.puts.push(body);
      state.album.coverFraming = body.focus ? { ...body.focus, mode: "manual" } : { x: 0.5, y: 0.08, mode: "automatic" };
      state.album.etag = `v${state.puts.length + 1}`;
      return route.fulfill({ json: state.album });
    }
    return route.fulfill({ json: { url: "https://test.blob.core.windows.net/cover.svg", expiresOn: new Date(Date.now() + 300_000) } });
  });
  await context.route("**/cover.svg", (route) => state.missing ? route.fulfill({ status: 404 })
    : route.fulfill({ contentType: "image/svg+xml", body: state.landscape ? landscape : portrait }));
  const page = await context.newPage();
  await page.goto(`${origin}/albums/a`);
  await expect(page.getByRole("heading", { name: "Family", level: 1 })).toBeVisible();
  return page;
}
const dialog = (page: Page) => page.getByRole("dialog", { name: "Adjust cover" });
async function open(page: Page) {
  await page.getByRole("button", { name: "Adjust cover", exact: true }).click();
  await expect(dialog(page).getByRole("button", { name: "Save", exact: true })).toBeEnabled();
}
async function markerPixels(image: Buffer, color: "cyan" | "orange" = "cyan") {
  const { data } = await sharp(image).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let count = 0;
  for (let at = 0; at < data.length; at += 3) {
    if (color === "cyan" ? data[at] < 30 && data[at + 1] > 220 && data[at + 2] > 220
      : data[at] > 220 && data[at + 1] > 100 && data[at + 1] < 160 && data[at + 2] < 30) count++;
  }
  return count;
}

test("keyboard positioning changes the actual crop, saves across layouts/reloads, and cancel leaves it intact", async ({ browser }, testInfo) => {
  const state = service();
  const page = await signIn(browser, state);
  await open(page);
  await dialog(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(state.puts).toHaveLength(0);
  await open(page);
  const card = dialog(page).locator(".cover-adjustment-card .album-cover");
  expect(await markerPixels(await card.screenshot())).toBe(0);
  await dialog(page).getByRole("group", { name: "Card positioning", exact: true }).focus();
  await page.keyboard.press("Shift+ArrowUp");
  await expect(dialog(page).getByLabel("Vertical position", { exact: true })).toHaveValue("40");
  await dialog(page).getByLabel("Vertical position", { exact: true }).focus();
  await dialog(page).getByLabel("Vertical position", { exact: true }).fill("0");
  await expect(dialog(page).getByLabel("Vertical position", { exact: true })).toHaveValue("0");
  expect(await markerPixels(await card.screenshot())).toBeGreaterThan(100);
  await dialog(page).getByLabel("Vertical position", { exact: true }).fill("100");
  expect(await markerPixels(await card.screenshot(), "orange")).toBeGreaterThan(100);
  await dialog(page).getByLabel("Vertical position", { exact: true }).fill("0");
  await dialog(page).getByRole("button", { name: "Hold to preview hover zoom" }).focus();
  await page.keyboard.down(" ");
  expect(await markerPixels(await card.screenshot())).toBeGreaterThan(100);
  await page.keyboard.up(" ");
  await dialog(page).screenshot({ path: testInfo.outputPath("desktop-cover-framing.png") });
  await dialog(page).getByRole("radio", { name: "Featured banner", exact: true }).check();
  await expect(dialog(page).getByRole("group", { name: "Featured banner positioning", exact: true })).toBeVisible();
  await dialog(page).screenshot({ path: testInfo.outputPath("desktop-banner-framing.png") });
  await dialog(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(state.puts[0].focus).toEqual({ x: 0.5, y: 0 });
  await page.locator(".back-link").click();
  await page.locator(".albums-toolbar").getByRole("radio", { name: "Grid" }).check();
  const tile = page.locator(".album-results .album-tile");
  await expect(tile.locator("img")).toHaveJSProperty("complete", true);
  expect(await markerPixels(await tile.locator("img").screenshot())).toBeGreaterThan(100);
  await tile.hover();
  await expect(tile.locator("img")).toHaveCSS("transform", "matrix(1.03, 0, 0, 1.03, 0, 0)");
  await page.locator(".albums-toolbar").getByRole("radio", { name: "Timeline" }).check();
  await expect(page.locator(".album-results img")).toHaveCSS("object-position", "50% 0%");
  state.calls.length = 0;
  await page.reload();
  await expect(page.locator(".featured-cover img")).toHaveCSS("object-position", "50% 0%");
  expect(state.calls.filter((call) => /recognition|face-tags/.test(call))).toEqual([]);
  expect(state.calls.filter((call) => call === "GET /a/photos")).toEqual([]);
  await page.locator(".album-results [data-album-id=a]").click();
  await open(page);
  await dialog(page).getByLabel("Vertical position", { exact: true }).fill("100");
  await dialog(page).getByRole("button", { name: "Cancel", exact: true }).click();
  expect(state.puts).toHaveLength(1);
  await open(page);
  await expect(dialog(page).getByLabel("Vertical position", { exact: true })).toHaveValue("0");
});

test("zoom controls and edge fill save across previews and reload, while reset and cancel preserve their contract", async ({ browser }, testInfo) => {
  const state = service();
  const page = await signIn(browser, state);
  await open(page);
  const editor = dialog(page);
  const zoom = editor.getByLabel("Zoom", { exact: true });
  const card = editor.locator(".cover-adjustment-card .album-cover");
  await expect(zoom).toHaveValue("100");
  await editor.getByRole("button", { name: "Zoom in", exact: true }).click();
  await expect(zoom).toHaveValue("110");
  await expect(card).toHaveCSS("scale", "1.1");
  await editor.getByRole("button", { name: "Zoom out", exact: true }).click();
  await zoom.fill("25");
  await expect(editor.getByRole("button", { name: "Zoom out", exact: true })).toBeDisabled();
  await zoom.fill("300");
  await expect(editor.getByRole("button", { name: "Zoom in", exact: true })).toBeDisabled();
  await zoom.fill("50");
  await editor.getByLabel("Horizontal position", { exact: true }).fill("-25");
  await editor.getByLabel("Vertical position", { exact: true }).fill("125");
  await expect(card).toHaveCSS("object-position", "-25% 125%");
  await expect(card).toHaveCSS("scale", "0.5");
  const frame = editor.locator(".cover-adjustment-card .album-frame");
  const withFill = await frame.screenshot();
  const hideFill = await page.addStyleTag({ content: ".album-cover-media::before { display: none !important; }" });
  const withoutFill = await frame.screenshot();
  expect(Buffer.compare(withFill, withoutFill)).not.toBe(0);
  await hideFill.evaluate((element) => element.remove());
  await editor.screenshot({ path: testInfo.outputPath("edge-fill-cover.png") });
  for (const name of ["List", "Featured banner"]) {
    await editor.getByRole("radio", { name, exact: true }).check();
    const image = editor.getByRole("group", { name: `${name} positioning`, exact: true }).locator("img");
    await expect(image).toHaveCSS("scale", "0.5");
    await expect(image).toHaveCSS("object-position", "-25% 125%");
  }
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  expect(state.puts[0].focus).toEqual({ x: -0.25, y: 1.25, zoom: 0.5 });
  await page.reload();
  await open(page);
  await expect(zoom).toHaveValue("50");
  await editor.getByRole("button", { name: "Reset to automatic" }).click();
  await expect(zoom).toHaveValue("100");
  await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  await open(page);
  await expect(zoom).toHaveValue("50");
  await editor.getByRole("button", { name: "Reset to automatic" }).click();
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  expect(state.puts[1].focus).toBeNull();
  await page.context().close();
});

test("hover preview is momentary for pointer, touch and keyboard and does not change framing", async ({ browser }) => {
  for (const phone of [false, true]) {
    const state = service();
    const page = await signIn(browser, state, phone);
    await open(page);
    const editor = dialog(page);
    const button = editor.getByRole("button", { name: "Hold to preview hover zoom" });
    const card = editor.locator(".cover-adjustment-card .album-cover");
    await editor.locator(".cover-adjustment-card").hover();
    await expect(card).toHaveCSS("transform", "none");
    await button.focus();
    for (const key of [" ", "Enter"]) {
      await page.keyboard.down(key);
      await expect(button).toHaveAttribute("aria-pressed", "true");
      await expect(card).toHaveCSS("transform", "matrix(1.03, 0, 0, 1.03, 0, 0)");
      await page.keyboard.up(key);
      await expect(button).toHaveAttribute("aria-pressed", "false");
      await expect(card).toHaveCSS("transform", "none");
    }
    await button.scrollIntoViewIfNeeded();
    const box = (await button.boundingBox())!;
    if (phone) {
      const session = await page.context().newCDPSession(page);
      await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: box.x + 10, y: box.y + 10 }] });
      await expect(button).toHaveAttribute("aria-pressed", "true");
      await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    } else {
      await button.hover();
      await page.mouse.down();
      await expect(button).toHaveAttribute("aria-pressed", "true");
      await page.mouse.move(1, 1);
      await page.mouse.up();
    }
    await expect(button).toHaveAttribute("aria-pressed", "false");
    for (const event of ["pointercancel", "lostpointercapture", "blur"]) {
      await button.focus();
      await page.keyboard.down(" ");
      await button.dispatchEvent(event);
      await expect(button).toHaveAttribute("aria-pressed", "false");
      await page.keyboard.up(" ");
    }
    await button.focus();
    await page.keyboard.down(" ");
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await expect(button).toHaveAttribute("aria-pressed", "false");
    await page.keyboard.up(" ");
    await editor.getByRole("radio", { name: "List", exact: true }).check();
    await button.focus();
    await page.keyboard.down(" ");
    await expect(editor.locator(".album-row img")).toHaveCSS("transform", "matrix(1.03, 0, 0, 1.03, 0, 0)");
    await editor.getByRole("radio", { name: "Featured banner", exact: true }).check();
    await page.keyboard.up(" ");
    await expect(button).toBeHidden();
    await expect(editor.locator(".cover-adjustment-previews")).not.toHaveClass(/is-hovered/);
    await editor.getByRole("button", { name: "Save", exact: true }).click();
    expect(state.puts).toHaveLength(0);
    await page.context().close();
  }
});

test("preview crops match the real Card, List and Featured presentations at desktop and phone widths", async ({ browser }, testInfo) => {
  for (const phone of [false, true]) {
    const state = service();
    const page = await signIn(browser, state, phone);
    await open(page);
    const editor = dialog(page);
    await editor.getByLabel("Zoom", { exact: true }).fill("150");
    await editor.getByLabel("Vertical position", { exact: true }).fill("10");
    const hideOverlays = await page.addStyleTag({ content:
      ".album-text, .album-role, .album-open, .featured-body, .featured-remove, .album-action { visibility: hidden !important; }" });
    let cropIndex = 0;
    const cyanShare = async (selector: string) => {
      await page.mouse.move(0, 0);
      await expect(page.locator(".album-results [style*='view-transition-name']")).toHaveCount(0);
      await expect(page.locator(selector).locator("img")).toHaveCSS("transform", "none");
      const screenshot = await page.locator(selector).screenshot({ path: testInfo.outputPath(`${phone ? "phone" : "desktop"}-crop-${cropIndex++}.png`) });
      const { width, height } = await sharp(screenshot).metadata();
      return await markerPixels(screenshot) / (width! * height!);
    };
    const ratio = async (selector: string) => page.locator(selector).evaluate((element) =>
      element.clientWidth / element.clientHeight);
    const cardRatio = await ratio(".cover-adjustment-card .album-cover");
    const cardCyan = await cyanShare(".cover-adjustment-card .album-frame");
    await editor.getByRole("radio", { name: "Timeline card", exact: true }).check();
    const timelineRatio = await ratio(".cover-adjustment-timeline .album-cover");
    const timelineCyan = await cyanShare(".cover-adjustment-timeline .album-frame");
    await editor.getByRole("radio", { name: "List", exact: true }).check();
    const rowRatio = await ratio(".cover-adjustment .album-row img");
    await editor.getByRole("radio", { name: "Featured banner", exact: true }).check();
    const bannerRatio = await ratio(".cover-adjustment .featured-cover img");
    const bannerCyan = await cyanShare(".cover-adjustment .featured-banner");
    await hideOverlays.evaluate((element) => element.remove());
    await editor.screenshot({ path: testInfo.outputPath(phone ? "phone-banner-crop.png" : "desktop-banner-crop.png") });
    await editor.getByRole("button", { name: "Save", exact: true }).click();
    await page.locator(".back-link").click();
    await expect(page.locator(".featured-cover img")).toHaveCSS("scale", "1.5");
    expect(await ratio(".featured-cover img")).toBeCloseTo(bannerRatio, 2);
    await page.addStyleTag({ content:
      ".album-text, .album-role, .album-open, .featured-body, .featured-remove, .album-action { visibility: hidden !important; }" });
    expect(await cyanShare(".featured-banner")).toBeCloseTo(bannerCyan, 2);
    await page.locator(".albums-toolbar").getByRole("radio", { name: "Grid" }).check();
    await expect(page.locator(".album-results .album-tile")).toBeVisible();
    expect(await ratio(".album-results .album-tile .album-cover")).toBeCloseTo(cardRatio, 2);
    expect(await cyanShare(".album-results .album-frame")).toBeCloseTo(cardCyan, 2);
    await page.locator(".albums-toolbar").getByRole("radio", { name: "Timeline" }).check();
    await expect(page.locator(".album-results .timeline-period")).toBeVisible();
    expect(await ratio(".album-results .album-cover")).toBeCloseTo(timelineRatio, 2);
    expect(await cyanShare(".album-results .album-frame")).toBeCloseTo(timelineCyan, 2);
    await page.locator(".albums-toolbar").getByRole("radio", { name: "List" }).check();
    await expect(page.locator(".album-results .album-row")).toBeVisible();
    expect(await ratio(".album-results .album-row .album-cover")).toBeCloseTo(rowRatio, 2);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.locator(".album-results .album-row").hover();
    await expect(page.locator(".album-results .album-cover")).toHaveCSS("scale", "1.5");
    await expect(page.locator(".album-results .album-cover")).toHaveCSS("transform", "none");
    await page.context().close();
  }
});

test("reset is previewed, cancellation is harmless, and failed/stale saves remain explicit and retryable", async ({ browser }) => {
  const state = service();
  const page = await signIn(browser, state);
  await open(page);
  await dialog(page).getByRole("button", { name: "Reset to automatic" }).click();
  await expect(dialog(page).getByLabel("Vertical position", { exact: true })).toHaveValue("8");
  state.fail = 412;
  await dialog(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog(page).getByRole("alert")).toContainText("This record changed");
  expect(state.puts).toHaveLength(0);
  state.fail = 503;
  await dialog(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog(page).getByRole("alert")).toContainText("Storage unavailable");
  state.fail = 0;
  await dialog(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(state.puts[0].focus).toBeNull();
  await page.reload();
  await open(page);
  await expect(dialog(page).getByLabel("Vertical position", { exact: true })).toHaveValue("8");
});

test("the cover photo information opens the same adjustment flow without closing or editing the photo", async ({ browser }) => {
  const state = service();
  const page = await signIn(browser, state);
  await page.getByAltText("Group portrait.svg", { exact: true }).click();
  const viewer = page.locator("dialog.viewer");
  await expect(viewer).toBeVisible();
  const info = viewer.getByRole("button", { name: "Info", exact: true });
  if (await info.getAttribute("aria-expanded") !== "true") await info.click();
  await viewer.getByRole("button", { name: "Adjust cover", exact: true }).click();
  await expect(dialog(page).getByRole("button", { name: "Save", exact: true })).toBeEnabled();
  await dialog(page).getByLabel("Vertical position", { exact: true }).fill("10");
  await dialog(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(viewer).toBeVisible();
  await expect(viewer.locator(".viewer-cover")).toHaveText("Album cover");
  expect(state.puts[0].focus).toEqual({ x: 0.5, y: 0.1 });
  expect(state.calls.filter((call) => /\/edit/.test(call))).toEqual([]);
});

test("phone touch dragging and desktop pointer dragging reposition off-center portrait and landscape covers", async ({ browser }, testInfo) => {
  for (const phone of [false, true]) {
    const state = service();
    state.landscape = !phone;
    const page = await signIn(browser, state, phone);
    await open(page);
    const surface = dialog(page).getByRole("group", { name: "Card positioning", exact: true });
    const slider = dialog(page).getByLabel(phone ? "Vertical position" : "Horizontal position", { exact: true });
    await surface.scrollIntoViewIfNeeded();
    const box = (await surface.boundingBox())!;
    const start = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    if (phone) {
      const session = await page.context().newCDPSession(page);
      await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: start.x, y: start.y }] });
      await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: start.x, y: start.y + 65 }] });
      await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    } else {
      await page.mouse.move(start.x, start.y);
      await page.mouse.down();
      await page.mouse.move(start.x + 45, start.y, { steps: 5 });
      await page.mouse.up();
    }
    expect(Number(await slider.inputValue())).toBeLessThan(50);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await dialog(page).screenshot({ path: testInfo.outputPath(phone ? "phone-cover-framing.png" : "landscape-cover-framing.png") });
    await dialog(page).getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog(page)).toHaveCount(0);
    expect(state.puts).toHaveLength(1);
    await page.context().close();
  }
});

test("Readers and older services keep existing cover browsing without adjustment, and unavailable or changed covers cannot be saved", async ({ browser }) => {
  for (const state of [service("Reader"), service("Admin", true)]) {
    const page = await signIn(browser, state);
    await expect(page.getByRole("button", { name: "Adjust cover", exact: true })).toHaveCount(0);
    await page.context().close();
  }
  for (const changedPhoto of [false, true]) {
    const state = service();
    state.missing = !changedPhoto;
    state.changedPhoto = changedPhoto;
    const page = await signIn(browser, state);
    await page.getByRole("button", { name: "Adjust cover", exact: true }).click();
    await expect(dialog(page).getByRole("alert")).toContainText(changedPhoto ? "The cover changed" : "could not be loaded");
    await expect(dialog(page).getByRole("button", { name: "Save", exact: true })).toBeDisabled();
    await page.context().close();
  }
});
