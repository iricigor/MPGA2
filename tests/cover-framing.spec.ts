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
  await expect(page.getByRole("heading", { name: state.album.title, level: 1 })).toBeVisible();
  return page;
}
const dialog = (page: Page) => page.getByRole("dialog", { name: "Adjust cover" });
async function open(page: Page) {
  await page.getByRole("button", { name: "Adjust cover", exact: true }).click();
  await expect(dialog(page).getByRole("button", { name: "Save", exact: true })).toBeEnabled();
  await dialog(page).getByRole("radio", { name: "Card", exact: true }).check();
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
  const frame = dialog(page).locator(".cover-adjustment-card .album-frame");
  expect(await markerPixels(await frame.screenshot())).toBe(0);
  await dialog(page).getByRole("group", { name: "Card positioning", exact: true }).focus();
  await page.keyboard.press("Shift+ArrowUp");
  expect(Number(await dialog(page).getByLabel("Vertical position", { exact: true }).inputValue())).toBeGreaterThan(50);
  await dialog(page).getByLabel("Vertical position", { exact: true }).focus();
  await dialog(page).getByLabel("Vertical position", { exact: true }).fill("0");
  await expect(dialog(page).getByLabel("Vertical position", { exact: true })).toHaveValue("0");
  expect(await markerPixels(await frame.screenshot())).toBeGreaterThan(100);
  await dialog(page).getByLabel("Vertical position", { exact: true }).fill("100");
  expect(await markerPixels(await frame.screenshot(), "orange")).toBeGreaterThan(100);
  await dialog(page).getByLabel("Vertical position", { exact: true }).fill("0");
  await dialog(page).getByRole("button", { name: "Hold to preview hover zoom" }).focus();
  await page.keyboard.down(" ");
  expect(await markerPixels(await frame.screenshot())).toBeGreaterThan(100);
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
  expect(await markerPixels(await tile.locator(".album-frame").screenshot())).toBeGreaterThan(100);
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

test("zooming out reveals the whole photo, not a smaller pre-cropped rectangle, in previews and saved covers", async ({ browser }, testInfo) => {
  for (const phone of [false, true]) {
    const state = service();
    state.landscape = true;
    const page = await signIn(browser, state, phone);
    await page.getByRole("button", { name: "Adjust cover", exact: true }).click();
    const editor = dialog(page);
    await expect(editor.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
    await expect(editor.getByRole("radio", { name: "Featured banner", exact: true })).toBeChecked();
    await expect.poll(() => editor.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
    const choices = editor.getByRole("radiogroup", { name: "Preview", exact: true });
    for (const label of await choices.locator("label").all()) {
      expect(await label.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    }
    await editor.getByLabel("Zoom", { exact: true }).fill("40");
    await page.addStyleTag({ content:
      ".album-text, .album-role, .album-open, .featured-body, .featured-remove, .album-action { visibility: hidden !important; }" });
    let photoIndex = 0;
    const visiblePhoto = async (selector: string) => {
      await page.mouse.move(0, 0);
      await expect(page.locator(".album-results [style*='view-transition-name']")).toHaveCount(0);
      const media = page.locator(selector).locator(".album-cover-media");
      await expect(media.locator("img")).toHaveJSProperty("naturalWidth", 1200);
      await expect(media.locator("img")).toHaveCSS("transform", "none");
      const frame = (await media.boundingBox())!;
      const photo = (await media.locator("img").boundingBox())!;
      expect(photo.width / photo.height).toBeCloseTo(2, 2);
      expect(photo.x).toBeGreaterThanOrEqual(frame.x - 1);
      expect(photo.y).toBeGreaterThanOrEqual(frame.y - 1);
      expect(photo.x + photo.width).toBeLessThanOrEqual(frame.x + frame.width + 1);
      expect(photo.y + photo.height).toBeLessThanOrEqual(frame.y + frame.height + 1);
      const picture = await media.screenshot({ path: testInfo.outputPath(`${phone ? "phone" : "desktop"}-whole-photo-${photoIndex++}.png`) });
      expect(await markerPixels(picture), `${selector}, phone=${phone}`).toBeGreaterThan(10);
      expect(await markerPixels(picture, "orange"), `${selector}, phone=${phone}`).toBeGreaterThan(0);
    };
    for (const [name, selector] of [
      ["Featured banner", ".cover-adjustment .featured-banner"],
      ["Card", ".cover-adjustment-card"],
      ["Timeline card", ".cover-adjustment-timeline"],
      ["List", ".cover-adjustment .album-row"],
    ]) {
      await editor.getByRole("radio", { name, exact: true }).check();
      await expect.poll(() => editor.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
      await visiblePhoto(selector);
    }
    await editor.getByRole("radio", { name: "Featured banner", exact: true }).check();
    await editor.screenshot({ path: testInfo.outputPath(`${phone ? "phone" : "desktop"}-whole-photo-preview.png`) });
    await editor.getByRole("button", { name: "Save", exact: true }).click();
    await page.locator(".back-link").click();
    await visiblePhoto(".featured-banner");
    await page.locator(".featured-banner").screenshot({ path: testInfo.outputPath(`${phone ? "phone" : "desktop"}-whole-photo-saved.png`) });
    for (const layout of ["Grid", "Timeline", "List"]) {
      await page.locator(".albums-toolbar").getByRole("radio", { name: layout, exact: true }).check();
      await visiblePhoto(".album-results");
    }
    await page.reload();
    await page.addStyleTag({ content:
      ".album-text, .album-role, .album-open, .featured-body, .featured-remove, .album-action { visibility: hidden !important; }" });
    await visiblePhoto(".featured-banner");
    await page.context().close();
  }
});

test("zoomed-out portrait covers reveal both ends and arrows and dragging move the photo in their direction", async ({ browser }) => {
  const page = await signIn(browser, service());
  await open(page);
  const editor = dialog(page);
  await editor.getByLabel("Zoom", { exact: true }).fill("30");
  const frame = editor.locator(".cover-adjustment-card .album-frame");
  await page.addStyleTag({ content: ".album-text, .album-open { visibility: hidden !important; }" });
  const picture = await frame.screenshot();
  expect(await markerPixels(picture)).toBeGreaterThan(10);
  expect(await markerPixels(picture, "orange")).toBeGreaterThan(10);
  const surface = editor.getByRole("group", { name: "Card positioning", exact: true });
  const image = frame.locator("img");
  for (const zoom of ["30", "150"]) {
    await editor.getByLabel("Zoom", { exact: true }).fill(zoom);
    await surface.focus();
    const before = (await image.boundingBox())!;
    await page.keyboard.press("Shift+ArrowRight");
    await page.keyboard.press("Shift+ArrowDown");
    const after = (await image.boundingBox())!;
    expect(after.x).toBeGreaterThan(before.x);
    expect(after.y).toBeGreaterThan(before.y);
    await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.press("Shift+ArrowUp");
    const restored = (await image.boundingBox())!;
    expect(restored.x).toBeCloseTo(before.x, 1);
    expect(restored.y).toBeCloseTo(before.y, 1);
    const box = (await surface.boundingBox())!;
    const start = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 20, start.y + 15, { steps: 4 });
    await page.mouse.up();
    const moved = (await image.boundingBox())!;
    expect(moved.x - restored.x).toBeCloseTo(20, 0);
    expect(moved.y - restored.y).toBeCloseTo(15, 0);
  }
  await page.context().close();
});

test("fit whole photo centers it at the largest zoom that crops nothing in the chosen preview, and says when it cannot", async ({ browser }, testInfo) => {
  for (const phone of [false, true]) {
    for (const wide of [false, true]) {
      const state = service();
      state.landscape = wide;
      const page = await signIn(browser, state, phone);
      await open(page);
      const editor = dialog(page);
      const zoom = editor.getByLabel("Zoom", { exact: true });
      await zoom.fill("200");
      await editor.getByLabel("Horizontal position", { exact: true }).fill("-40");
      await editor.getByLabel("Vertical position", { exact: true }).fill("130");
      for (const name of ["Card", "Timeline card", "List", "Featured banner"]) {
        await editor.getByRole("radio", { name, exact: true }).check();
        const media = editor.getByRole("group", { name: `${name} positioning`, exact: true }).locator(".album-cover-media");
        const overflow = () => media.evaluate((frame) => {
          const [outer, inner] = [frame, frame.querySelector("img")!].map((element) => element.getBoundingClientRect());
          return { across: inner.width / outer.width, down: inner.height / outer.height,
            left: (inner.left - outer.left) / outer.width, right: (outer.right - inner.right) / outer.width,
            top: (inner.top - outer.top) / outer.height, bottom: (outer.bottom - inner.bottom) / outer.height };
        });
        await editor.getByRole("button", { name: "Fit whole photo", exact: true }).click();
        const fitted = await overflow();
        expect(fitted.left).toBeCloseTo(fitted.right, 2);
        expect(fitted.top).toBeCloseTo(fitted.bottom, 2);
        const tooNarrow = !phone && !wide && name === "Featured banner";
        await expect(editor.locator("p[role=status]")).toContainText(tooNarrow ? "cannot fit the Featured banner preview" : `fits the ${name} preview`);
        if (tooNarrow) {
          await expect(zoom).toHaveValue("25");
        } else {
          expect(Math.max(fitted.across, fitted.down)).toBeLessThanOrEqual(1.001);
          expect(Math.max(fitted.across, fitted.down)).toBeGreaterThan(0.95);
        }
        await editor.screenshot({ path: testInfo.outputPath(`${phone ? "phone" : "desktop"}-${wide ? "wide" : "tall"}-${name}.png`) });
      }
      await editor.getByRole("radio", { name: "Card", exact: true }).check();
      await editor.getByRole("button", { name: "Fit whole photo", exact: true }).click();
      const chosen = Number(await zoom.inputValue()) / 100;
      await expect.poll(() => editor.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
      await editor.getByRole("button", { name: "Save", exact: true }).click();
      await expect(editor).toHaveCount(0);
      expect(state.puts[0].focus).toEqual({ x: 0.5, y: 0.5, zoom: chosen });
      await page.context().close();
    }
  }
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
    state.album.title = "An album with a long family title that wraps across several lines in its cover";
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
    const ratio = async (selector: string) => page.locator(selector).evaluate((element) => {
      const { width, height } = element.getBoundingClientRect();
      return width / height;
    });
    const cardRatio = await ratio(".cover-adjustment-card .album-frame");
    const cardCyan = await cyanShare(".cover-adjustment-card .album-frame");
    await editor.getByRole("radio", { name: "Timeline card", exact: true }).check();
    const timelineRatio = await ratio(".cover-adjustment-timeline .album-frame");
    const timelineCyan = await cyanShare(".cover-adjustment-timeline .album-frame");
    await editor.getByRole("radio", { name: "List", exact: true }).check();
    const rowRatio = await ratio(".cover-adjustment .album-row .album-frame");
    await editor.getByRole("radio", { name: "Featured banner", exact: true }).check();
    const bannerRatio = await ratio(".cover-adjustment .featured-cover");
    const bannerCyan = await cyanShare(".cover-adjustment .featured-banner");
    await hideOverlays.evaluate((element) => element.remove());
    await editor.screenshot({ path: testInfo.outputPath(phone ? "phone-banner-crop.png" : "desktop-banner-crop.png") });
    await editor.getByRole("button", { name: "Save", exact: true }).click();
    await page.locator(".back-link").click();
    await expect(page.locator(".featured-cover img")).toHaveCSS("scale", "1.5");
    expect(await ratio(".featured-cover")).toBeCloseTo(bannerRatio, 2);
    await page.addStyleTag({ content:
      ".album-text, .album-role, .album-open, .featured-body, .featured-remove, .album-action { visibility: hidden !important; }" });
    expect(await cyanShare(".featured-banner")).toBeCloseTo(bannerCyan, 2);
    await page.locator(".albums-toolbar").getByRole("radio", { name: "Grid" }).check();
    await expect(page.locator(".album-results .album-tile")).toBeVisible();
    expect(await ratio(".album-results .album-tile .album-frame")).toBeCloseTo(cardRatio, 2);
    expect(await cyanShare(".album-results .album-frame")).toBeCloseTo(cardCyan, 2);
    await page.locator(".albums-toolbar").getByRole("radio", { name: "Timeline" }).check();
    await expect(page.locator(".album-results .timeline-period")).toBeVisible();
    expect(await ratio(".album-results .album-frame")).toBeCloseTo(timelineRatio, 2);
    expect(await cyanShare(".album-results .album-frame")).toBeCloseTo(timelineCyan, 2);
    await page.locator(".albums-toolbar").getByRole("radio", { name: "List" }).check();
    await expect(page.locator(".album-results .album-row")).toBeVisible();
    expect(await ratio(".album-results .album-row .album-frame")).toBeCloseTo(rowRatio, 2);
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
  const adjust = viewer.getByRole("button", { name: "Adjust cover", exact: true });
  for (const size of [{ width: 360, height: 780 }, { width: 1440, height: 1000 }]) {
    await page.setViewportSize(size);
    await expect(adjust).toBeInViewport({ ratio: 1 });
    expect(await viewer.locator(".viewer-panel").evaluate((element) => element.scrollTop)).toBe(0);
    expect((await adjust.boundingBox())!.y).toBeLessThan((await viewer.locator(".viewer-dates").boundingBox())!.y);
  }
  await adjust.click();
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

test("the real demo opens the featured preview without overflowing or clipping its controls", async ({ browser }) => {
  for (const width of [1573, 360]) {
    const context = await browser.newContext({ viewport: { width, height: 1100 } });
    const page = await context.newPage();
    await page.goto(origin);
    await page.locator("#demo-login").click();
    await page.locator(".album-results").getByRole("button", { name: "Feature album", exact: true }).first().click();
    await page.locator(".featured-open").click();
    await page.getByRole("button", { name: "Adjust cover", exact: true }).click();
    const editor = dialog(page);
    await expect(editor.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
    await expect(editor.getByRole("radio", { name: "Featured banner", exact: true })).toBeChecked();
    await expect.poll(() => editor.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
    const bounds = (await editor.boundingBox())!;
    for (const label of ["Cancel", "Save"]) {
      const button = editor.getByRole("button", { name: label, exact: true });
      await button.scrollIntoViewIfNeeded();
      const box = (await button.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(bounds.x);
      expect(box.x + box.width).toBeLessThanOrEqual(bounds.x + bounds.width);
    }
    await context.close();
  }
});
