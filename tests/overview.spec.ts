import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page, type Request } from "@playwright/test";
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
    // Loaded only with the map; found later, it would reload the page in the middle of a test.
    optimizeDeps: { include: ["leaflet", "maplibre-gl", "@maplibre/maplibre-gl-leaflet", "@maplibre/maplibre-gl-style-spec"] },
  });
  await server.listen();
  origin = new URL(server.resolvedUrls!.local[0]).origin;
});
test.afterAll(() => server.close());

const picture = fileURLToPath(new URL("../public/favicon-16.png", import.meta.url));

/** Answers for the map service, which tests must never reach. */
async function answerTiles(page: Page) {
  const tiles: Request[] = [];
  await page.context().route((url) => url.hostname.endsWith("openstreetmap.org") || url.hostname.endsWith("openfreemap.org"), (route) => {
    tiles.push(route.request());
    if (new URL(route.request().url()).hostname === "tiles.openfreemap.org") {
      return route.fulfill({ json: { version: 8, sources: {}, layers: [
        { id: "background", type: "background", paint: { "background-color": "#45516e" } },
      ] } });
    }
    return route.fulfill({ path: picture });
  });
  return tiles;
}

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

/** Bob's albums "Trip" and "Garden". Everything in "Trip" is from 14 June 2025 in one place. */
async function signIn(page: Page, { modern = true, tripSize = 120 } = {}) {
  const titles = { one: "Trip", two: "Garden" };
  const photos = [
    ...Array.from({ length: tripSize }, (_, index) => ({ id: `t${index}`, albumId: "one", name: `Trip ${index}.jpg`,
      date: "2025-06-14", captured: "2025-06-14 10:00", location: [50.0865, 14.4114] })),
    { id: "g1", albumId: "two", name: "Rose.jpg", date: "2024-05-02", captured: "2024-05-02 09:00", location: undefined },
  ] as const;
  const service = { failsAt: "", opened: [] as number[], sameDay: 0 };
  const album = (id: "one" | "two") => ({ id, title: titles[id], description: "", location: "", date: "", role: "Reader",
    photoCount: photos.filter(({ albumId }) => albumId === id).length, coverPhotoId: null, etag: "v1" });
  const full = ({ id, albumId, name, captured, location }: (typeof photos)[number]) => ({ id, albumId, albumTitle: titles[albumId],
    name, caption: "", tags: [], favorite: false, dates: { captured },
    properties: [["Date taken", captured], ...(location ? [["Location", location.map((value) => value.toFixed(5)).join(", ")]] : [])] });
  const context = page.context();
  await context.route((url) => url.origin === origin && (["/", "/map", "/calendar"].includes(url.pathname) || url.pathname.startsWith("/albums/")),
    (route) => route.fulfill({ contentType: "text/html", body: signedIn }));
  await context.route("**/api/overview**", (route) => {
    const { searchParams } = new URL(route.request().url());
    if (route.request().method() === "POST") {
      const wanted = (route.request().postDataJSON() as { photos: { photoId: string }[] }).photos;
      service.opened.push(wanted.length);
      return route.fulfill({ status: 201, json: { items: photos.filter(({ id }) => wanted.some(({ photoId }) => photoId === id)).map(full) } });
    }
    if (searchParams.get("onThisDay")) {
      service.sameDay++;
      return route.fulfill({ json: { albums: [], cursor: null } });
    }
    const [id, next] = searchParams.get("cursor") ? ["two", null] as const : ["one", "next"] as const;
    if (service.failsAt === id) return route.fulfill({ status: 503, json: { error: "The gallery is busy." } });
    return route.fulfill({ json: { albums: [{ id, title: titles[id], photos: photos.filter(({ albumId }) => albumId === id)
      .map(({ id, date, location }) => ({ id, date, location })) }], cursor: next } });
  });
  await context.route("**/api/albums**", (route) => {
    const path = new URL(route.request().url()).pathname.slice("/api/albums".length);
    if (!path) {
      return route.fulfill({ json: { items: [album("one"), album("two")], cursor: null, canCreate: true, ...(modern && { overview: true }) } });
    }
    const [, id, resource, photoId, action] = path.split("/") as [string, "one" | "two", string?, string?, string?];
    if (!resource) return route.fulfill({ json: album(id) });
    if (resource === "users") return route.fulfill({ json: { items: [], cursor: null } });
    if (!photoId) return route.fulfill({ json: { items: photos.filter(({ albumId }) => albumId === id).map(full), cursor: null } });
    if (!action) return route.fulfill({ json: full(photos.find((photo) => photo.id === photoId)!) });
    return route.fulfill({ json: { url: `https://test.blob.core.windows.net${path}`, expiresOn: new Date(Date.now() + 300_000) } });
  });
  await context.route("https://test.blob.core.windows.net/**", (route) => route.fulfill({ path: picture }));
  return service;
}

const menu = (page: Page, name: string) => page.getByRole("navigation").getByRole("button", { name: new RegExp(`^${name}( \\d+)?$`) });
const title = (page: Page) => page.getByRole("main").getByRole("heading", { level: 1 });
/** Those near the window, the first and the last one. The others aren't on the page. */
const photos = (page: Page) => page.locator(".opened-photos [data-photo-id]");
/** Expects so many photos of one month, whether they are on the page or not. */
const expectTotal = (page: Page, count: number) =>
  expect(page.locator(".opened-photos").getByRole("listitem").last()).toHaveAttribute("aria-setsize", String(count));
/** Photos get their shape with their pictures, and a click can miss what moves at that moment. */
async function clickAtRest(page: Page, target: Locator) {
  await target.scrollIntoViewIfNeeded();
  await expect.poll(() => page.locator(".opened-photos img").evaluateAll((images: HTMLImageElement[]) => images.every((image) => {
    const { top, bottom } = image.getBoundingClientRect();
    return bottom < -300 || top > innerHeight + 300 || image.naturalWidth > 0;
  }))).toBe(true);
  await target.click();
}
const inViewer = (page: Page) => page.locator("dialog.viewer .viewer-caption");
const memories = (page: Page) => page.getByRole("region", { name: "On this day" });

test("the demo map asks first, tells the map service only the area, and opens the photos of a place", async ({ page }) => {
  const tiles = await answerTiles(page);
  await page.addInitScript(() => localStorage.setItem("galleb.map-style", "standard"));
  const requests: string[] = [];
  page.on("request", (request) => { if (/^\/api\/(?!health$|.+\.mjs$)/.test(new URL(request.url()).pathname)) requests.push(request.url()); });
  await page.goto(origin);
  await page.locator("#demo-login").click();
  await menu(page, "Map").click();
  await expect(page).toHaveURL(`${origin}/map`);
  await expect(title(page)).toBeFocused();
  await expect(page.getByText("9 photos with a location in 7 places")).toBeVisible();
  await expect(page.getByText(/see your IP address and which part of the world/)).toBeVisible();
  expect(tiles).toHaveLength(0);

  await page.getByRole("button", { name: "Show the map" }).click();
  const map = page.getByRole("region", { name: /^Map of the photos/ });
  await expect(map).toBeFocused();
  await expect(map.getByRole("link", { name: "OpenStreetMap contributors" })).toHaveAttribute("href", "https://www.openstreetmap.org/copyright");
  // Which of the two photos from Prague names the place depends on their random IDs.
  const group = map.getByRole("button", { name: /^5 photos near 50\.0\d° N, 14\.41° E$/ });
  await group.click();
  await expect(title(page)).toHaveText(/^Near 50\.0\d° N, 14\.41° E$/);
  await expect(photos(page)).toHaveCount(5);
  await page.getByRole("button", { name: "← Map" }).click();
  await expect(group).toBeFocused();

  await map.focus();
  for (let step = 0; step < 16; step++) {
    await page.keyboard.press("+");
    await page.waitForTimeout(300);
  }
  expect(tiles.length).toBeGreaterThan(0);
  for (const tile of tiles) {
    const zoom = /^https:\/\/tile\.openstreetmap\.org\/(\d+)\/\d+\/\d+\.png$/.exec(tile.url())?.[1];
    expect(Number(zoom), tile.url()).toBeLessThanOrEqual(14);
    expect((await tile.allHeaders()).referer).toBe(`${origin}/`);
  }
  expect(Math.max(...tiles.map((tile) => Number(new URL(tile.url()).pathname.split("/")[1])))).toBe(14);

  await page.getByRole("button", { name: "Stop using the map" }).click();
  const before = tiles.length;
  await menu(page, "All albums").click();
  await menu(page, "Map").click();
  await expect(page.getByRole("button", { name: "Show the map" })).toBeVisible();
  expect(tiles).toHaveLength(before);
  expect(requests).toEqual([]);
});

test("OpenFreeMap follows the theme and never inherits permission from OpenStreetMap", async ({ page }) => {
  const tiles = await answerTiles(page);
  await page.emulateMedia({ colorScheme: "light" });
  await page.addInitScript(() => localStorage.setItem("galleb.map", "shown"));
  await page.goto(origin);
  await page.locator("#demo-login").click();
  await menu(page, "Map").click();
  await expect(page.getByText(/The map comes from OpenFreeMap/)).toBeVisible();
  expect(tiles).toHaveLength(0);
  await page.getByRole("button", { name: "Show the map" }).click();
  const map = page.locator(".map-canvas");
  const expectStyle = async (style: string) => {
    await expect.poll(() => tiles.at(-1)?.url()).toBe(`https://tiles.openfreemap.org/styles/${style}`);
    expect((await tiles.at(-1)!.allHeaders()).referer).toBe(`${origin}/`);
    await expect(map.locator("canvas")).toBeVisible();
    await expect(map.locator(".leaflet-tile-pane")).toHaveCSS("filter", "none");
    await expect(map.getByRole("link", { name: "OpenMapTiles" })).toBeVisible();
    await expect(map.getByRole("button", { name: /^5 photos near/ })).toBeVisible();
  };
  await expectStyle("liberty");
  await menu(page, "Settings").click();
  await expect(page.getByRole("radio", { name: "OpenFreeMap Colourful" })).toBeChecked();
  await page.locator("#appearance").click();
  await menu(page, "Map").click();
  await expectStyle("fiord");
  await menu(page, "Settings").click();
  await page.getByRole("radio", { name: "OpenFreeMap Minimal" }).check();
  await menu(page, "Map").click();
  await expectStyle("dark");
  await menu(page, "Settings").click();
  await page.locator("#appearance").click();
  await menu(page, "Map").click();
  await expectStyle("positron");
  await menu(page, "Settings").click();
  await page.getByRole("radio", { name: "OpenStreetMap Standard" }).check();
  await menu(page, "Map").click();
  await expect(page.getByText(/The map comes from OpenStreetMap/)).toBeVisible();
  expect(tiles).toHaveLength(4);
});

test("an unavailable OpenFreeMap leaves places usable without contacting another provider", async ({ page }) => {
  const tiles = await answerTiles(page);
  await page.route("https://tiles.openfreemap.org/styles/**", (route) => route.fulfill({ status: 503 }));
  await page.goto(origin);
  await page.locator("#demo-login").click();
  await menu(page, "Map").click();
  await page.getByRole("button", { name: "Show the map" }).click();
  await expect(page.getByText(/Parts of the map could not be loaded/)).toBeVisible();
  await page.getByRole("button", { name: "Stop using the map" }).click();
  await expect(page.getByRole("button", { name: "Show the map" })).toBeFocused();
  await page.getByRole("button", { name: /^50\.0\d° N, 14\.41° E 2 photos/ }).click();
  await expect(photos(page)).toHaveCount(2);
  expect(tiles).toHaveLength(0);
});

test("the list of places does all that the map does, from the keyboard", async ({ page }) => {
  const tiles = await answerTiles(page);
  // High enough for all photos to be on the page.
  await page.setViewportSize({ width: 1280, height: 2500 });
  await page.goto(origin);
  await page.locator("#demo-login").click();
  await menu(page, "Map").press("Enter");
  const place = page.getByRole("button", { name: /^50\.0\d° N, 14\.41° E 2 photos/ });
  await place.press("Enter");
  await expect(title(page)).toBeFocused();
  await expect(title(page)).toHaveText(/^Near 50\.0\d° N, 14\.41° E$/);
  await photos(page).first().press("Enter");
  await expect(inViewer(page)).toContainText("Bridge at noon.svg");
  await page.keyboard.press("ArrowRight");
  await expect(inViewer(page)).toContainText("River bend.svg");
  await page.keyboard.press("Escape");
  await expect(photos(page).nth(1)).toBeFocused();
  await page.goBack();
  await expect(place).toBeFocused();

  await page.getByRole("button", { name: "Show them" }).press("Enter");
  await expect(title(page)).toHaveText("Photos without a location");
  await expect(photos(page)).toHaveCount(17);
  await page.goBack();
  await expect(page.getByRole("button", { name: "Show them" })).toBeFocused();
  await page.goForward();
  await expect(photos(page)).toHaveCount(17);
  expect(tiles).toHaveLength(0);
});

test("the demo calendar shows each day with photos, and those without a day next to it", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-10-05T12:00:00"));
  await page.goto(origin);
  await page.locator("#demo-login").click();
  await menu(page, "Calendar").click();
  await expect(page.getByRole("table", { name: "August 2026" })).toBeVisible();
  await expect(page.locator(".calendar button")).toHaveCount(3);
  const day = page.getByRole("button", { name: "15.08.2026, 2 photos" });
  await day.press("Enter");
  await expect(page).toHaveURL(`${origin}/calendar?month=2026-08&date=2026-08-15`);
  await expect(title(page)).toHaveText("15.08.2026");
  await expect(photos(page)).toHaveCount(2);
  await page.goBack();
  await expect(day).toBeFocused();

  await page.getByRole("button", { name: "Earlier: October 2025" }).press("Enter");
  await expect(page.getByRole("table", { name: "October 2025" })).toBeVisible();
  await page.getByLabel("Go to month").selectOption({ label: "December 2019" });
  await expect(page.locator(".calendar button")).toHaveCount(0);
  await page.getByRole("button", { name: "December 2019, day not known, 1 photo" }).click();
  await expect(title(page)).toHaveText("December 2019, day not known");
  await photos(page).click();
  await expect(inViewer(page)).toContainText("First snow.svg");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "← Calendar" }).click();
  const year = page.getByRole("navigation").getByRole("group").filter({ hasText: "2004" });
  await year.getByText("2004", { exact: true }).click();
  await year.getByRole("button").click();
  await expect(page.getByRole("button", { name: "2004, month not known, 1 photo" })).toBeVisible();
});

for (const width of [320, 1280]) {
  test(`the start page of the demo looks back, until the person hides that at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    // On other days, photos of the other demo albums can be from this day too.
    await page.clock.setFixedTime(new Date("2026-12-28T12:00:00"));
    await page.goto(origin);
    await page.locator("#demo-login").click();
    await expect(memories(page).getByRole("listitem")).toHaveCount(3);
    await memories(page).getByRole("button", { name: /^3 years ago/ }).click();
    await expect(photos(page)).toHaveCount(2);
    await page.goBack();
    await memories(page).getByRole("button", { name: "Hide" }).click();
    await expect(memories(page)).toHaveCount(0);
    await expect(title(page)).toHaveAccessibleName("All albums");
    await expect(title(page)).toBeFocused();

    const open = async (name: string) => {
      if (width === 320) await page.getByRole("button", { name: "Menu", exact: true }).click();
      await menu(page, name).click();
    };
    const again = page.getByLabel("Show photos from the same day in earlier years on the start page");
    await open("Settings");
    await expect(again).not.toBeChecked();
    await open("All albums");
    await expect(title(page)).toHaveText("All albums");
    await expect(memories(page)).toHaveCount(0);
    await open("Settings");
    await again.check();
    await open("All albums");
    await expect(memories(page)).toBeVisible();
  });
}

test("the service answers in steps, a stopped reading goes on, and many photos open some at a time", async ({ page }) => {
  await answerTiles(page);
  const service = await signIn(page);
  service.failsAt = "two";
  await page.goto(`${origin}/map`);
  await expect(page.getByText("Not all photos could be read. The gallery is busy.")).toBeVisible();
  await expect(page.getByText("120 photos with a location in 1 place")).toBeVisible();
  service.failsAt = "";
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByText("1 photo has no location.")).toBeVisible();

  await page.getByRole("button", { name: /^50\.09° N/ }).click();
  await expectTotal(page, 50);
  await clickAtRest(page, page.getByRole("button", { name: "Show more photos" }));
  await expectTotal(page, 100);
  await clickAtRest(page, photos(page).last());
  await expect(inViewer(page)).toContainText("Photo 100 of 100");
  await expectTotal(page, 120);
  expect(service.opened).toEqual([50, 50, 20]);
  await page.keyboard.press("Escape");
  // Closing goes back in the history, which would cancel a reload.
  await expect(page.locator("dialog.viewer")).toHaveCount(0);
  await page.reload();
  await expect(title(page)).toHaveText("Near 50.09° N, 14.41° E");

  await page.goto(`${origin}/calendar?date=2024-05-02`);
  await expect(photos(page)).toHaveCount(1);
  await page.goto(`${origin}/calendar?month=2024-05&date=2024-05-03`);
  await expect(page.getByRole("table", { name: "May 2024" }), "a day without photos leads to its month").toBeVisible();
});

test("an album has its own map and calendar, and an account asks for this day only once", async ({ page }) => {
  await answerTiles(page);
  const service = await signIn(page, { tripSize: 3 });
  await page.goto(origin);
  await expect.poll(() => service.sameDay).toBe(1);
  await expect(memories(page)).toHaveCount(0);
  await menu(page, "Trip").click();
  await page.getByRole("main").getByRole("button", { name: "Map", exact: true }).click();
  await expect(page).toHaveURL(`${origin}/map?album=one`);
  await expect(page.getByText("3 photos with a location in 1 place")).toBeVisible();
  await expect(page.getByText("no location")).toBeHidden();
  await page.getByRole("button", { name: "← Trip" }).click();
  await page.getByRole("main").getByRole("button", { name: "Calendar", exact: true }).click();
  await page.getByRole("button", { name: "14.06.2025, 3 photos" }).click();
  await expect(page.getByText("3 photos in Trip")).toBeVisible();
  await expect(photos(page)).toHaveCount(3);
  await page.reload();
  await expect(photos(page)).toHaveCount(3);
  expect(service.opened).toEqual([]);
  await menu(page, "All albums").click();
  await expect(title(page)).toHaveText("All albums");
});

test("a service that cannot tell yet has neither the pages nor the way to them", async ({ page }) => {
  const service = await signIn(page, { modern: false });
  await page.goto(`${origin}/map`);
  await expect(page.getByText("This gallery service cannot show this page yet.")).toBeVisible();
  await expect(menu(page, "Map")).toHaveCount(0);
  await expect(menu(page, "Calendar")).toHaveCount(0);
  await menu(page, "Trip").click();
  await expect(title(page)).toHaveText("Trip");
  await expect(page.getByRole("main").getByRole("button", { name: "Map", exact: true })).toHaveCount(0);
  expect(service.sameDay).toBe(0);
});