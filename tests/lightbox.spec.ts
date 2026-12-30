import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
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

/** The proportions differ, and the grid cuts the edges off some of them. */
const pictures: Record<string, [width: number, height: number, color: string]> = {
  first: [1600, 900, "seagreen"], second: [700, 1500, "steelblue"], third: [2400, 600, "darkorange"], fourth: [1000, 1000, "orchid"],
};

/** Bob reads "Trip" with four photos. Previews listed in `hold`, and the links to all photos, wait until they are released. */
async function signIn(page: Page) {
  const service = { reads: [] as string[], held: new Map<string, () => void>(), hold: [] as string[], broken: [] as string[],
    links: Promise.resolve() };
  const photos = Object.entries(pictures).map(([id, [width, height]]) => ({ id, name: `${id}.jpg`, width, height }));
  const album = { id: "one", title: "Trip", description: "", location: "", date: "", role: "Reader",
    photoCount: photos.length, coverPhotoId: null, etag: "v1" };
  await page.route((url) => url.origin === origin && (url.pathname === "/" || url.pathname.startsWith("/albums/")),
    (route) => route.fulfill({ contentType: "text/html", body: signedIn }));
  await page.route("**/api/albums**", async (route) => {
    const path = new URL(route.request().url()).pathname.slice("/api/albums".length);
    const [, id, resource, photoId, action] = path.split("/");
    if (!id) return route.fulfill({ json: { items: [album], cursor: null, canCreate: false } });
    if (!resource) return route.fulfill({ json: album });
    if (resource !== "photos") return route.fulfill({ json: { items: [], cursor: null } });
    if (!photoId) return route.fulfill({ json: { items: photos, cursor: null } });
    if (!action) return route.fulfill({ json: { ...photos.find((photo) => photo.id === photoId), properties: [] } });
    await service.links;
    return route.fulfill({ json: { url: `https://test.blob.core.windows.net/${photoId}/${action}`, expiresOn: new Date(Date.now() + 300_000) } });
  });
  await page.route("https://test.blob.core.windows.net/**", async (route) => {
    const [, id, variant] = new URL(route.request().url()).pathname.split("/");
    if (variant === "preview") {
      service.reads.push(id);
      if (service.broken.includes(id)) return route.fulfill({ status: 404 });
      if (service.hold.includes(id)) await new Promise<void>((resolve) => { service.held.set(id, resolve); });
    }
    const [width, height, color] = pictures[id];
    const scale = variant === "thumbnail" ? 512 / Math.max(width, height) : 1;
    // Like the real service, which does not let the browser keep photos.
    return route.fulfill({ contentType: "image/svg+xml", headers: { "Cache-Control": "private, no-store" },
      body: `<svg xmlns="http://www.w3.org/2000/svg" width="${width * scale}" height="${height * scale}" viewBox="0 0 ${width} ${height}">
        <rect width="100%" height="100%" fill="${color}"/><circle cx="50%" cy="50%" r="200" fill="white"/></svg>` });
  });
  return service;
}

const photo = (page: Page) => page.locator("dialog.viewer .viewer-image");
const thumbnail = (page: Page, id: string) => page.locator(`.photos-view [data-photo-id="${id}"], .gallery-content [data-photo-id="${id}"]`).first();
const isShown = (page: Page) => photo(page).evaluate((image: HTMLImageElement) =>
  image.complete && image.naturalWidth > 0 && getComputedStyle(image).opacity === "1");

/** Makes animations slow enough to look at them. */
const slowDown = (page: Page) => page.addInitScript(() => {
  const { animate } = Element.prototype;
  Element.prototype.animate = function (frames, options) {
    const animation = animate.call(this, frames, options);
    (window as unknown as { moves: string[] }).moves.push((this as Element).className || this.tagName);
    animation.updatePlaybackRate((window as unknown as { rate?: number }).rate ?? 1);
    return animation;
  };
  (window as unknown as { moves: string[] }).moves = [];
});
const setRate = (page: Page, rate: number) => page.evaluate((rate) => { Object.assign(window, { rate, moves: [] }); }, rate);
const moves = (page: Page) => page.evaluate(() => (window as unknown as { moves: string[] }).moves);

test("neighbors are loaded ahead, once, and appear without an empty moment", async ({ page }) => {
  const service = await signIn(page);
  await page.goto(`${origin}/albums/one`);
  await thumbnail(page, "second").click();
  await expect.poll(() => [...service.reads].sort()).toEqual(["first", "second", "third"]);
  expect(service.reads[0]).toBe("second");
  await expect.poll(() => isShown(page)).toBe(true);

  await page.keyboard.press("ArrowRight");
  // Without waiting: the next photo is already there.
  expect(await photo(page).evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth)).toBe(2400);
  await expect.poll(() => service.reads.length).toBe(4);
  await page.keyboard.press("ArrowLeft");
  await expect(photo(page)).toHaveAttribute("alt", "second.jpg");
  await expect(photo(page)).toHaveCount(1);
  await page.waitForTimeout(300);
  expect(service.reads.filter((id) => id === "second" || id === "third"), "going back loads nothing again").toEqual(["second", "third"]);
});

test("the previous photo stays until a slow one arrives, also when somebody moves on quickly", async ({ page }) => {
  const service = await signIn(page);
  service.hold = ["second", "third"];
  await page.goto(`${origin}/albums/one`);
  await thumbnail(page, "first").click();
  await expect.poll(() => isShown(page)).toBe(true);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(photo(page)).toHaveAttribute("alt", "third.jpg");
  const leaving = page.locator(".viewer-leaving");
  await expect(leaving).toHaveCount(1);
  expect(await leaving.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1600);
  await expect.poll(() => service.held.has("third")).toBe(true);
  service.held.forEach((release) => release());
  await expect.poll(() => isShown(page)).toBe(true);
  await expect(leaving).toHaveCount(0);
});

test("a photo that cannot be loaded says so instead of leaving the one before it on screen", async ({ page }) => {
  const service = await signIn(page);
  service.broken = ["second"];
  await page.goto(`${origin}/albums/one`);
  await thumbnail(page, "first").click();
  await expect.poll(() => isShown(page)).toBe(true);
  await page.keyboard.press("ArrowRight");
  await expect(page.locator(".viewer-caption")).toContainText("second.jpg");
  await expect(page.locator(".viewer-caption")).toContainText(/could not|cannot|unavailable/i);
  await expect(page.locator(".viewer-loading")).toBeHidden();
  await expect(page.locator(".viewer-leaving")).toHaveCount(0);
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => isShown(page)).toBe(true);
});

test("no photo shows its name while it is loading, but screen readers get it", async ({ page }) => {
  const service = await signIn(page);
  let release = () => {};
  service.links = new Promise((resolve) => { release = resolve; });
  /** Whether the browser puts the name, or the icon of a broken image, at the top of the place of an image. */
  const isDrawn = async (image: Locator) => {
    const { x, y, width } = (await image.boundingBox())!;
    const top = { animations: "disabled", clip: { x, y, width: Math.min(width, 300), height: 30 } } as const;
    const seen = await page.screenshot(top);
    await image.evaluate((element) => { element.style.visibility = "hidden"; });
    const without = await page.screenshot(top);
    await image.evaluate((element) => { element.style.visibility = ""; });
    return !seen.equals(without);
  };
  const placeholder = page.locator(".viewer-loading");

  await page.goto(`${origin}/albums/one`);
  await expect(page.getByRole("img", { name: "first.jpg" })).toBeVisible();
  expect(await isDrawn(thumbnail(page, "first").locator("img"))).toBe(false);

  await thumbnail(page, "first").click();
  await expect(page.locator("dialog.viewer").getByRole("img", { name: "first.jpg" })).toBeVisible();
  await expect(placeholder).toBeVisible();
  expect(await isDrawn(photo(page))).toBe(false);

  // Without it, the slideshow only shows photos that are loaded.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.locator("dialog.viewer").getByRole("button", { name: "Slideshow" }).click();
  await expect(placeholder).toBeVisible();
  expect(await isDrawn(photo(page))).toBe(false);

  release();
  await expect.poll(() => isShown(page)).toBe(true);
  await expect(placeholder).toBeHidden();
});

test("a photo of the demo that cannot be loaded says so, and can be tried again", async ({ page }) => {
  await page.route(`${origin}/`, (route) => route.fulfill({ contentType: "text/html",
    body: signedIn.replace("() => {}, createApiStore(user, async () => \"token\")", "() => {}") }));
  const pictures = "**/demo/sprite-fright/ellie.webp";
  await page.route(pictures, (route) => route.fulfill({ status: 404 }));
  await page.goto(`${origin}/`);
  await page.getByRole("button", { name: /Sprite Fright/ }).first().click();
  const item = page.locator(".gallery-content li", { hasText: "Ellie.webp" });
  await expect(item).toContainText("Photo could not be displayed.");
  await item.locator(".photo-button").click();
  await expect(page.locator(".viewer-caption")).toContainText("Photo could not be displayed.");
  await expect(page.locator(".viewer-loading")).toBeHidden();
  await page.keyboard.press("Escape");

  await page.unroute(pictures);
  await page.getByRole("button", { name: "Retry Ellie.webp" }).click();
  await expect(page.getByText("Photo could not be displayed.")).toHaveCount(0);
  await expect(page.getByRole("img", { name: "Ellie.webp" })).toHaveJSProperty("complete", true);
});

test("the viewer grows out of the thumbnail and shrinks back into the one that is current", async ({ page }) => {
  await signIn(page);
  await slowDown(page);
  await page.goto(`${origin}/albums/one`);
  await expect(thumbnail(page, "second").locator("img")).toHaveJSProperty("complete", true);
  await setRate(page, 0.001);
  const box = (await thumbnail(page, "second").locator("img").boundingBox())!;
  await thumbnail(page, "second").click();
  const ghost = page.locator("dialog.viewer .viewer-ghost");
  await expect(ghost).toHaveCount(1);
  // The visible part starts exactly at the thumbnail, whatever its proportions are.
  const visible = (selector: string) => page.locator(selector).evaluate((element) => {
    const { left, top, width, height } = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const scale = new DOMMatrix(style.transform).a;
    const [ends, sides = ends] = style.clipPath.match(/[\d.]+(?=px)/g)!.map((value) => Number(value) * scale);
    return { x: left + sides, y: top + ends, width: width - 2 * sides, height: height - 2 * ends };
  });
  const expectAt = (actual: { x: number; y: number; width: number; height: number }, wanted: typeof actual) => {
    for (const key of ["x", "y", "width", "height"] as const) expect(Math.abs(actual[key] - wanted[key]), key).toBeLessThan(6);
  };
  expectAt(await visible(".viewer-ghost"), box);
  await setRate(page, 1);
  await page.evaluate(() => document.getAnimations().forEach((animation) => animation.finish()));
  await expect(ghost).toHaveCount(0);
  await expect.poll(() => isShown(page)).toBe(true);
  // Opening a photo is not a slideshow.
  await expect(page.locator(".viewer .is-slideshow")).toHaveCount(0);

  await page.keyboard.press("ArrowRight");
  await expect(photo(page)).toHaveAttribute("alt", "third.jpg");
  await expect(page.locator(".viewer-leaving")).toHaveCount(0);
  const landed = (await thumbnail(page, "third").locator("img").boundingBox())!;
  await page.keyboard.press("Escape");
  await expect(page.locator("dialog.viewer")).toHaveCount(0);
  await expect(thumbnail(page, "third")).toBeFocused();
  await expect(page.locator(".viewer-flight")).toHaveCount(0);
  await expect(page).toHaveURL(`${origin}/albums/one`);

  // Again, but stopped just before it lands.
  await page.keyboard.press("Enter");
  await expect.poll(() => isShown(page)).toBe(true);
  await expect(page.locator(".viewer-ghost")).toHaveCount(0);
  await setRate(page, 0.001);
  await page.keyboard.press("Escape");
  const image = page.locator(".viewer-flight img");
  await expect(image).toHaveCount(1);
  await expect(thumbnail(page, "third")).toBeFocused();
  await expect.poll(() => image.evaluate((element) => element.getAnimations().length)).toBe(1);
  await image.evaluate((element) => element.getAnimations().forEach((animation) => { animation.currentTime = 259.9; }));
  expectAt(await visible(".viewer-flight img"), landed);
  // The page below already works.
  await setRate(page, 1);
  await thumbnail(page, "first").click();
  await expect(photo(page)).toHaveAttribute("alt", "first.jpg");
});

for (const device of ["a computer", "an iPhone"]) {
  test(`closing the viewer on ${device} shows the photo it went on to, even if that was out of view`, async ({ page }) => {
    const moveOnAndClose = async (key: string, names: string[]) => {
      for (const name of names) {
        await page.keyboard.press(key);
        await expect(photo(page)).toHaveAttribute("alt", `${name}.jpg`);
      }
      await page.keyboard.press("Escape");
      await expect(page.locator("dialog.viewer, .viewer-flight")).toHaveCount(0);
      const last = thumbnail(page, names[names.length - 1]);
      await expect(last).toBeFocused();
      await expect(last).toBeInViewport({ ratio: 1 });
    };
    // Safari on an iPhone returns to where the viewer was opened only after the page has scrolled to the photo itself.
    if (device === "an iPhone") {
      await page.addInitScript(() => addEventListener("popstate", () => {
        if (history.scrollRestoration === "manual") return;
        const top = scrollY;
        requestAnimationFrame(() => requestAnimationFrame(() => scrollTo({ top, behavior: "instant" })));
      }));
    }
    await signIn(page);
    await page.setViewportSize({ width: 400, height: 300 });
    await page.goto(`${origin}/albums/one`);
    await expect(thumbnail(page, "fourth").locator("img")).toBeAttached();
    await expect(thumbnail(page, "fourth")).not.toBeInViewport();
    await thumbnail(page, "first").click();
    await moveOnAndClose("ArrowRight", ["second", "third", "fourth"]);
    if (device === "an iPhone") return;

    // Now the browser returns to the old place itself.
    await page.goForward();
    await expect(photo(page)).toHaveAttribute("alt", "fourth.jpg");
    // The photo can open before the album behind it, which then starts at its top.
    await expect(page.locator('.tabs [aria-current="page"]')).toBeInViewport();
    await expect(thumbnail(page, "first")).not.toBeInViewport();
    await moveOnAndClose("ArrowLeft", ["third", "second", "first"]);
  });
}

test("without a thumbnail in view the viewer fades, and Back closes it like the button", async ({ page }) => {
  await signIn(page);
  await slowDown(page);
  await page.goto(`${origin}/albums/one/photos/first`);
  await expect.poll(() => isShown(page)).toBe(true);
  expect((await moves(page)).filter((name) => name.includes("ghost"))).toEqual([]);
  await page.goto(`${origin}/albums/one`);
  await thumbnail(page, "first").click();
  await expect.poll(() => isShown(page)).toBe(true);
  await page.goBack();
  await expect(page.locator("dialog.viewer, .viewer-flight")).toHaveCount(0);
  await expect(thumbnail(page, "first")).toBeFocused();
  await page.goForward();
  await expect(photo(page)).toHaveAttribute("alt", "first.jpg");
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page.locator("dialog.viewer, .viewer-flight")).toHaveCount(0);
});

test("moving by hand slides, moving fast leaves one photo, and the slideshow keeps its own fade", async ({ page }) => {
  await signIn(page);
  await slowDown(page);
  await page.goto(`${origin}/albums/one`);
  await thumbnail(page, "first").click();
  await expect.poll(() => isShown(page)).toBe(true);
  await expect(page.locator(".viewer-ghost")).toHaveCount(0);
  await setRate(page, 1);
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => moves(page)).toEqual(["viewer-image", "viewer-leaving"]);
  for (let count = 0; count < 9; count++) await page.keyboard.press("ArrowRight");
  await expect(photo(page)).toHaveAttribute("alt", "third.jpg");
  await expect(page.locator(".viewer-leaving")).toHaveCount(0);
  await expect(page.locator(".viewer-stage img")).toHaveCount(1);

  await page.locator("dialog.viewer").getByRole("button", { name: "Slideshow" }).click();
  await expect(page.locator(".viewer .is-slideshow")).toHaveCount(1);
  await setRate(page, 1);
  await page.keyboard.press("ArrowRight");
  await expect(photo(page)).not.toHaveAttribute("alt", "third.jpg");
  expect(await moves(page)).toEqual([]);
});

test("with reduced motion on a phone nothing moves, and swiping still works", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 360, height: 640 }, hasTouch: true, isMobile: true, reducedMotion: "reduce" });
  const page = await context.newPage();
  await signIn(page);
  await slowDown(page);
  await page.goto(`${origin}/albums/one`);
  await thumbnail(page, "first").tap();
  await expect.poll(() => isShown(page)).toBe(true);
  const session = await context.newCDPSession(page);
  const touch = (type: string, x?: number) => session.send("Input.dispatchTouchEvent",
    { type: type as "touchStart", touchPoints: x === undefined ? [] : [{ x, y: 300 }] });
  await touch("touchStart", 300);
  for (const x of [250, 180, 100]) await touch("touchMove", x);
  await touch("touchEnd");
  await expect(photo(page)).toHaveAttribute("alt", "second.jpg");
  await expect(page.locator(".viewer-leaving, .viewer-ghost")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
  await page.goBack();
  await expect(page.locator("dialog.viewer, .viewer-flight")).toHaveCount(0);
  expect(await moves(page)).toEqual([]);
  await context.close();
});
