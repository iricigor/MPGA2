import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";
import { recognitionVersion } from "../src/recognition/models.ts";

let server: ViteDevServer;
let origin: string;

test.beforeAll(async () => {
  server = await createServer({
    configFile: false,
    define: { "import.meta.env.VITE_CLERK_PUBLISHABLE_KEY": '""', "import.meta.env.VITE_GALLERY_API_ORIGIN": '""' },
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

const shapes = [[4000, 3000], [3000, 4000], [1920, 1080], [3024, 4032], [1000, 1000], [5000, 1800]] as const;

/** Photos in the order of the album, 60 for each month from January 2016 on. Bob added those in `own`, by their number. */
function samplePhotos(count: number, { sameShape = false, turned = false, own = [] as readonly number[] } = {}) {
  return Array.from({ length: count }, (_, index) => {
    const real = sameShape ? shapes[0] : shapes[(index * 5 + (index >> 3)) % shapes.length];
    // Phones store a portrait as a landscape, with a note to turn it. The gallery only knows the stored size.
    const [width, height] = turned && real[0] < real[1] ? [real[1], real[0]] : real;
    const captured = new Date(Date.UTC(2016, Math.floor(index / 60), 1 + Math.floor(index % 60 / 3), 10));
    return { id: `p${index}`, name: `Photo ${String(index).padStart(5, "0")}.jpg`, width, height, real, caption: "", tags: [] as string[], descriptionVersion: 0,
      digest: `file ${index}`, canDelete: own.includes(index), canDescribe: own.includes(index), favorite: false,
      date: undefined as string | undefined, properties: [["Date taken", captured.toISOString().slice(0, 16).replace("T", " ")]] };
  });
}

/**
 * Opens an album that somebody else shares, or another page of the gallery with its photos. Promises hold back answers.
 * `about` says more about the album, and `answers` has what its other pages ask for, by the end of the address.
 */
async function openGallery(page: Page, photos: ReturnType<typeof samplePhotos>, path = "/albums/one",
  { role = "Reader", about = {}, answers = {}, ...held }: {
    role?: string; about?: object; answers?: Record<string, unknown>; list?: Promise<unknown>; details?: Promise<unknown>;
  } = {}) {
  const service = {
    /** How often each thumbnail was downloaded. */
    downloads: new Map<string, number>(),
    /** What the pictures wait for before they arrive. */
    ready: Promise.resolve(),
    /** What the list of all albums waits for. */
    albums: Promise.resolve(),
    /** What the short list of the photos waits for. If this fails, the service is out of order. */
    list: Promise.resolve() as Promise<unknown>,
    /** What the details of photos wait for. If this fails, the service is out of order. */
    details: Promise.resolve() as Promise<unknown>,
    /** The photos whose details were asked for, one entry for each request. */
    asked: [] as string[][],
    /** Photos that are no longer in the album. */
    gone: new Set<string>(),
    /** Photos that were deleted or described here, in this order. */
    changed: [] as string[],
    ...held,
  };
  const left = () => photos.filter(({ id }) => !service.gone.has(id));
  const album = () => ({ id: "one", title: "Trip", description: "", location: "", date: "", role, binDays: 30,
    photoCount: left().length, coverPhotoId: null, etag: "v1", photoList: 50, ...about });
  const linkTo = (id: string, variant: string) => ({
    url: `https://test.blob.core.windows.net/${id}/${variant}`, expiresOn: new Date(Date.now() + 300_000) });
  const favorites = () => photos.filter(({ favorite }) => favorite).map((photo) => ({ ...photo, albumId: "one", albumTitle: "Trip" }));
  await page.route((url) => url.origin === origin && /^\/(albums\/.*|favorites|search)$/.test(url.pathname),
    (route) => route.fulfill({ contentType: "text/html", body: signedIn }));
  await page.route("**/api/favorites**", (route) => route.fulfill({ json: { items: favorites(), cursor: null } }));
  // The only search in this file is the one for favorites.
  await page.route("**/api/search**", (route) => route.fulfill({ json: { checked: photos.length, cursor: null,
    ...(route.request().url().includes("choices=") ? { tags: [], cameras: [], uploaders: [] } : { items: favorites() }) } }));
  await page.route("**/api/albums**", async (route) => {
    const [, id, resource, photoId, action] = new URL(route.request().url()).pathname.slice("/api/albums".length).split("/");
    if (!id) {
      await service.albums;
      return route.fulfill({ json: { items: [album()], cursor: null, canCreate: false, favorites: true, search: true, overview: true } });
    }
    if (!resource) return route.fulfill({ json: album() });
    const method = route.request().method();
    if (resource === "photo-list" && method === "POST") {
      const { photoIds } = route.request().postDataJSON() as { photoIds: string[] };
      service.asked.push(photoIds);
      const isWorking = await service.details.then(() => true, () => false);
      if (!isWorking) return route.fulfill({ status: 500, json: { error: "Out of order." } });
      return route.fulfill({ status: 201, json: { items: photoIds.filter((id) => !service.gone.has(id))
        .map((id) => ({ ...photos[Number(id.slice(1))], thumbnail: linkTo(id, "thumbnail") })) } });
    }
    if (resource === "photo-list") {
      const isWorking = await service.list.then(() => true, () => false);
      return route.fulfill(isWorking ? { json: { cursor: null,
        items: left().map(({ id, date, width, height, tags, properties }) => ({ id, date, width, height, tags, captured: properties[0][1] })) } }
        : { status: 500, json: { error: "Out of order." } });
    }
    if (resource !== "photos") return route.fulfill({ json: answers[photoId ? `${resource}/${photoId}` : resource] ?? { items: [], cursor: null } });
    if (!photoId && method === "PATCH") {
      const { photoIds, date } = route.request().postDataJSON() as { photoIds: string[]; date: string };
      const items = photoIds.map((id) => Object.assign(photos[Number(id.slice(1))], { date }));
      return route.fulfill({ json: { album: album(), items: items.map(({ id, date, properties }) => ({ id, date, captured: properties[0][1] })) } });
    }
    if (!photoId) return route.fulfill({ json: { items: left(), cursor: null } });
    const photo = photos[Number(photoId.slice(1))];
    if (!action && method === "DELETE") {
      service.changed.push(photoId);
      service.gone.add(photoId);
      return route.fulfill({ json: { cleanupPending: false, album: album() } });
    }
    if (!action) return route.fulfill({ json: photo });
    if (action === "favorite") {
      photo.favorite = method === "PUT";
      return route.fulfill({ json: { favorite: photo.favorite } });
    }
    if (action === "description") {
      const { caption, tags, version } = route.request().postDataJSON() as { caption: string; tags: string[]; version: number };
      if (version !== photo.descriptionVersion) return route.fulfill({ status: 409, json: { error: "Changed.", code: "description_changed" } });
      service.changed.push(photoId);
      return route.fulfill({ json: { photo: Object.assign(photo, { caption, tags, descriptionVersion: version + 1 }), album: album() } });
    }
    return route.fulfill({ json: linkTo(photoId, action) });
  });
  await page.route("https://test.blob.core.windows.net/**", async (route) => {
    const [, id, variant] = new URL(route.request().url()).pathname.split("/");
    if (variant === "thumbnail") service.downloads.set(id, (service.downloads.get(id) ?? 0) + 1);
    await service.ready;
    const [width, height] = photos[Number(id.slice(1))].real;
    return route.fulfill({ contentType: "image/svg+xml", headers: { "Cache-Control": "private, no-store" },
      body: `<svg xmlns="http://www.w3.org/2000/svg" width="${width / 10}" height="${height / 10}">
        <rect width="100%" height="100%" fill="hsl(${Number(id.slice(1)) * 47 % 360} 45% 55%)"/></svg>` });
  });
  await page.goto(`${origin}${path}`);
  return service;
}

const tiles = (page: Page) => page.locator(".photo-grid [data-photo-id]");
const tile = (page: Page, id: string) => page.locator(`.photo-grid [data-photo-id=${id}]`);
const viewer = (page: Page) => page.locator("dialog.viewer");
const strip = (page: Page) => page.locator(".viewer-strip").getByRole("button");
const month = (page: Page, name: string) => page.getByRole("navigation", { name: "Gallery" }).getByRole("button", { name });
const action = (page: Page, name: string) => page.locator(".selection-actions").getByRole("button", { name, exact: true });
const status = (page: Page) => page.locator(".gallery-status");
const scrollTop = (page: Page) => page.evaluate(() => Math.round(window.scrollY));

/** Where the photos in view are, from the top of the window. */
const inView = (page: Page) => tiles(page).evaluateAll((buttons) => Object.fromEntries(buttons
  .map((button) => ({ id: (button as HTMLElement).dataset.photoId!, place: button.getBoundingClientRect() }))
  .filter(({ place }) => place.bottom > 0 && place.top < window.innerHeight)
  .map(({ id, place }) => [id, Math.round(place.top)])));

/** How many photos near the window are shown as a landscape, although their pictures are portraits. */
const cutPortraits = (page: Page) => page.locator(".photo-grid img").evaluateAll((images) => (images as HTMLImageElement[]).filter((image) => {
  const { top, bottom, width, height } = image.getBoundingClientRect();
  return bottom > -250 && top < window.innerHeight + 250 && image.naturalWidth < image.naturalHeight && width > height;
}).length);

async function selectAll(page: Page) {
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await page.getByRole("button", { name: "Select all", exact: true }).click();
}

/** Waits until the pictures around the window have loaded and then nothing has moved for a while. */
async function settle(page: Page, { pictures = true } = {}) {
  await page.evaluate(async (pictures) => {
    let seen = "";
    let since = performance.now();
    while (performance.now() - since < 400) {
      await new Promise(requestAnimationFrame);
      const near = [...document.querySelectorAll<HTMLImageElement>(".photo-grid img")]
        .map((image) => ({ image, place: image.getBoundingClientRect() }))
        .filter(({ place }) => place.bottom > -250 && place.top < window.innerHeight + 250);
      const places = near.map(({ image, place }) => `${image.alt} ${place.left} ${place.top}`).join();
      const loading = pictures && near.some(({ image }) => !image.naturalWidth);
      if (places && places === seen && !loading) continue;
      seen = places;
      since = performance.now();
    }
  }, pictures);
}

test("an album of 5,000 photos has hardly more elements than one of 500, at the start, at the end and in the viewer", async ({ page }) => {
  const counts = [];
  for (const total of [500, 5000]) {
    await openGallery(page, samplePhotos(total, { sameShape: true }));
    await settle(page);
    const start = await tiles(page).count();
    await page.mouse.move(700, 400);
    for (let step = 0; step < 20; step++) await page.mouse.wheel(0, total * 3);
    await page.keyboard.press("End");
    await expect(tile(page, `p${total - 1}`)).toBeInViewport();
    await settle(page);
    const end = await tiles(page).count();
    await tile(page, `p${total - 1}`).click();
    await expect(page.locator(".viewer-strip [aria-current]")).toHaveAccessibleName(`Photo ${total} of ${total}`);
    counts.push({ start, end, viewer: await strip(page).count() });
    await page.unrouteAll();
  }
  const [small, large] = counts;
  for (const part of ["start", "end", "viewer"] as const) {
    expect(small[part], part).toBeLessThan(100);
    expect(Math.abs(large[part] - small[part]) / small[part], part).toBeLessThanOrEqual(0.1);
  }
});

test("a jump to a far month ends at its heading, even if photos on the way turn out to be portraits", async ({ page }) => {
  await openGallery(page, samplePhotos(1000, { turned: true }));
  await settle(page);
  await month(page, "December 60").click();
  const heading = page.getByRole("heading", { name: "December 2016" });
  await expect(heading).toBeFocused();
  await expect(heading).toBeInViewport();
  await settle(page);
  await expect(heading).toBeInViewport({ ratio: 1 });
  expect((await heading.boundingBox())!.y).toBeLessThan(100);
  await expect(tile(page, "p660")).toBeInViewport({ ratio: 1 });
});

test("nothing in view moves while somebody scrolls up and photos above turn out to be portraits", async ({ page }) => {
  // The jump then takes no time, so none of the photos above are known yet.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openGallery(page, samplePhotos(1000, { turned: true }));
  await month(page, "December 60").click();
  await expect(tile(page, "p660")).toBeInViewport();
  await settle(page);
  await page.mouse.move(700, 400);
  let corrections = 0;
  for (let step = 0; step < 12; step++) {
    const [before, from] = [await inView(page), await scrollTop(page)];
    await page.mouse.wheel(0, -150);
    await settle(page);
    const after = await inView(page);
    const stayed = Object.keys(before).filter((id) => id in after);
    expect(stayed.length).toBeGreaterThan(3);
    expect(stayed.filter((id) => Math.abs(after[id] - before[id] - 150) > 1), `step ${step}`).toEqual([]);
    if (Math.abs(from - await scrollTop(page) - 150) > 1) corrections++;
  }
  expect(corrections, "some rows above did get another height").toBeGreaterThan(0);
});

// Each step of a search builds the page again too.
test("photos get their real shape even if the page is built again before their pictures arrive", async ({ page }) => {
  // Both pages share one download, and browsers tell their images in any order. Here those that left are always first.
  await page.addInitScript(() => document.addEventListener("load", (event) => {
    const { isTrusted, target } = event;
    if (!isTrusted || !(target instanceof HTMLImageElement)) return;
    event.stopImmediatePropagation();
    setTimeout(() => target.dispatchEvent(new Event("load")), 50);
  }, true));
  const service = await openGallery(page, samplePhotos(300, { turned: true }), "/search");
  const menu = page.getByRole("navigation", { name: "Gallery" });
  const pictures = Promise.withResolvers<void>();
  service.ready = pictures.promise;
  const open = async () => {
    await menu.getByRole("button", { name: "Trip" }).click();
    // A portrait that is stored as a landscape.
    await expect(tile(page, "p5").locator("img")).toHaveAttribute("src", /thumbnail/);
  };
  await open();
  await menu.getByRole("button", { name: "Favorites" }).click();
  await expect(tiles(page)).toHaveCount(0);
  await open();
  pictures.resolve();
  await settle(page);
  expect(await cutPortraits(page)).toBe(0);
});

// On a slow device, the page can move by more than one screen before it gets to build anything.
test("photos are in their places in time while somebody scrolls quickly, and those far away leave afterwards", async ({ page }) => {
  await openGallery(page, samplePhotos(1000));
  await settle(page);
  for (const [direction, steps] of [[1, 10], [-1, 7]]) {
    const { reached, count } = await page.evaluate(async ({ direction, steps }) => {
      /** How far the photos reach beyond the window. The first and the last one of the album are always there. */
      const reached: number[] = [];
      const places = () => [...document.querySelectorAll(".photo-grid > li")].map((item) => item.getBoundingClientRect());
      for (let step = 0; step < steps; step++) {
        window.scrollBy({ top: direction * 1.5 * window.innerHeight, behavior: "instant" });
        reached.push(direction > 0 ? places().slice(-2)[0].bottom - window.innerHeight : -places()[1].top);
        await new Promise(requestAnimationFrame);
      }
      return { reached, count: places().length };
    }, { direction, steps });
    // Nobody can tell from the first steps that more will follow.
    expect(reached.slice(3).filter((pixels) => pixels < 0)).toEqual([]);
    await expect.poll(() => tiles(page).count()).toBeLessThan(0.85 * count);
  }
});

test("an album shows its photos before their details, which then complete the same tiles", async ({ page }) => {
  const photos = samplePhotos(1000, { sameShape: true });
  photos[1].favorite = true;
  const details = Promise.withResolvers<void>();
  const service = await openGallery(page, photos, "/albums/one", { details: details.promise });
  await expect(tile(page, "p1").getByRole("img")).toHaveAccessibleName("Photo");
  await expect(tile(page, "p1").getByText("Favorite")).toBeHidden();
  await expect(month(page, "December 60")).toBeVisible();
  const before = await inView(page);
  expect(before).toHaveProperty("p1");
  await tiles(page).evaluateAll((buttons) => { for (const button of buttons) (button as HTMLElement).dataset.first = ""; });
  await expect.poll(() => service.asked.length).toBe(1);

  details.resolve();
  await expect(tile(page, "p1").getByRole("img")).toHaveAccessibleName("Photo 00001.jpg");
  await expect(tile(page, "p1").getByText("Favorite")).toBeVisible();
  await settle(page);
  expect(await inView(page)).toEqual(before);
  await expect(page.locator(".photo-grid [data-photo-id]:not([data-first])")).toHaveCount(0);
  await expect(page.getByRole("img", { name: "Photo", exact: true })).toHaveCount(0);
  expect(Math.max(...service.downloads.values()), "each picture is downloaded once").toBe(1);
  expect(service.asked.length, "only photos near the window are asked for").toBe(1);

  // Answers that come at once would leave time for any number of requests on the way.
  const answers = Promise.withResolvers<void>();
  service.details = answers.promise;
  await page.keyboard.press("End");
  await expect(tile(page, "p999")).toBeInViewport();
  answers.resolve();
  await expect(tile(page, "p999").getByRole("img")).toHaveAccessibleName("Photo 00999.jpg");
  await expect(tile(page, "p980").getByRole("img")).toHaveAccessibleName("Photo 00980.jpg");
  expect(service.asked.flat().length, "each photo is asked for once").toBe(new Set(service.asked.flat()).size);
  expect(service.asked.length, "one request at the start, two on the way and two at the end").toBeLessThanOrEqual(5);
});

for (const moment of ["before", "after"] as const) {
  test(`the list of albums for a page that was left can arrive ${moment} the details of the album opened next`, async ({ page }) => {
    const service = await openGallery(page, samplePhotos(300), "/search");
    const menu = page.getByRole("navigation", { name: "Gallery" });
    await expect(menu.getByRole("button", { name: "Trip" })).toBeVisible();
    const [albums, details] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    Object.assign(service, { albums: albums.promise, details: details.promise });
    const listArrives = async () => {
      const answer = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/albums");
      albums.resolve();
      await (await answer).finished();
      await settle(page, { pictures: false });
    };

    await menu.getByRole("button", { name: "Favorites" }).click();
    await menu.getByRole("button", { name: "Trip" }).click();
    await expect(tile(page, "p1").getByRole("img")).toHaveAccessibleName("Photo");
    if (moment === "before") await listArrives();
    details.resolve();
    await expect(tile(page, "p1").getByRole("img")).toHaveAccessibleName("Photo 00001.jpg");
    if (moment === "after") await listArrives();
    await tile(page, "p1").click();
    await expect(viewer(page).locator(".viewer-caption")).toHaveText("Photo 00001.jpgPhoto 2 of 300 · Trip");
  });
}

test("a photo that is gone when its details are loaded leaves the album and the viewer without an error", async ({ page }) => {
  const details = Promise.withResolvers<void>();
  const service = await openGallery(page, samplePhotos(300, { own: Array.from({ length: 300 }, (_, index) => index) }), "/albums/one",
    { role: "Contributor", details: details.promise });
  await expect(page.getByText("300 photos")).toBeVisible();
  await tile(page, "p3").click();
  const caption = viewer(page).locator(".viewer-caption");
  await expect(caption).toContainText("Photo 4 of 300 · Trip");
  // Nobody can tell yet what this person may do with it.
  await expect(viewer(page).getByRole("button", { name: "Favorite" })).toBeDisabled();
  service.gone.add("p3").add("p7");
  details.resolve();
  await expect(caption).toContainText("Photo 00004.jpg");
  await expect(caption).toContainText("Photo 4 of 298 · Trip");
  await expect(viewer(page).getByText("That photo is no longer in the album.")).toBeVisible();
  await expect(viewer(page).getByRole("button", { name: "Favorite" })).toBeEnabled();
  await expect(page).toHaveURL(`${origin}/albums/one/photos/p4`);

  await page.keyboard.press("Escape");
  await expect(tile(page, "p4")).toBeFocused();
  await expect(page.getByText("298 photos")).toBeVisible();
  await expect(month(page, "January 58")).toBeVisible();
  await expect(tile(page, "p3")).toHaveCount(0);
  await expect(tile(page, "p7")).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("new dates for photos without details put them in the same order as opening the album again", async ({ page }) => {
  const details = Promise.withResolvers<void>();
  await openGallery(page, samplePhotos(300), "/albums/one", { role: "Contributor", details: details.promise });
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await tile(page, "p1").click();
  await page.getByRole("button", { name: "Select month: February 2016" }).click();
  await action(page, "Change date").click();
  const dialog = page.getByRole("dialog", { name: "When were these 61 photos taken?" });
  await dialog.getByLabel("Year").fill("2015");
  await dialog.getByRole("button", { name: "Save date" }).click();
  await expect(status(page)).toHaveText("Date saved for 61 photos.");
  await expect(month(page, "Month not known 61")).toBeVisible();
  await page.keyboard.press("Home");
  const months = page.getByRole("navigation", { name: "Gallery" }).getByRole("button", { name: /\d$/, includeHidden: true });
  const seen = async () => ({ months: await months.allTextContents(), photos: Object.keys(await inView(page)) });
  await expect(tile(page, "p60")).toBeInViewport();
  const changed = await seen();
  expect(changed.photos.slice(0, 3)).toEqual(["p1", "p60", "p61"]);
  details.resolve();
  await expect(tile(page, "p61").getByRole("img")).toHaveAccessibleName("Photo 00061.jpg");
  expect(await seen()).toEqual(changed);
  await page.reload();
  await expect(tile(page, "p61")).toBeInViewport();
  expect(await seen()).toEqual(changed);
});

test("a link to a photo far down opens it, and closing it leads to its place in the album", async ({ page }) => {
  await openGallery(page, samplePhotos(1000, { turned: true }), "/albums/one/photos/p700");
  const current = page.locator(".viewer-strip [aria-current]");
  await expect(current).toHaveAccessibleName("Photo 701 of 1000");
  await expect(current).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Escape");
  await expect(viewer(page)).toBeHidden();
  await expect(tile(page, "p700")).toBeFocused();
  // Photos around it load now and turn out to be portraits.
  await settle(page);
  await expect(tile(page, "p700")).toBeInViewport({ ratio: 1 });
});

test("a link shows its photo before the album is there, and the album follows without moving it", async ({ page }) => {
  const list = Promise.withResolvers<void>();
  const service = await openGallery(page, samplePhotos(1000, { sameShape: true }), "/albums/one/photos/p700", { list: list.promise });
  const image = viewer(page).locator(".viewer-image");
  const next = viewer(page).getByRole("button", { name: "Next photo" });
  await expect(viewer(page).locator(".viewer-caption")).toHaveText("Photo 00700.jpgTrip");
  await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBeGreaterThan(0);
  await expect(next).toBeHidden();
  await expect(strip(page)).toHaveCount(0);
  // Playing needs the other photos.
  await expect(viewer(page).getByRole("button", { name: "Slideshow" })).toBeDisabled();
  expect(service.asked).toEqual([]);
  const star = viewer(page).getByRole("button", { name: "Favorite" });
  await star.click();
  await expect(star).toHaveAttribute("aria-pressed", "true");
  const before = await image.boundingBox();

  list.resolve();
  await expect(viewer(page).locator(".viewer-caption")).toHaveText("Photo 00700.jpgPhoto 701 of 1000 · Trip");
  await expect(page.locator(".viewer-strip [aria-current]")).toHaveAccessibleName("Photo 701 of 1000");
  await expect(viewer(page).getByRole("button", { name: "Slideshow" })).toBeEnabled();
  await expect(star).toHaveAttribute("aria-pressed", "true");
  expect(await image.boundingBox()).toEqual(before);
  await next.click();
  await expect(viewer(page).locator(".viewer-caption")).toHaveText("Photo 00701.jpgPhoto 702 of 1000 · Trip");
  await page.keyboard.press("Escape");
  await expect(tile(page, "p701")).toBeFocused();
  await expect(tile(page, "p701")).toBeInViewport({ ratio: 1 });
  await expect(page).toHaveURL(`${origin}/albums/one`);
});

test("a linked photo that is closed before its album is there leads to its place in the album", async ({ page }) => {
  const list = Promise.withResolvers<void>();
  await openGallery(page, samplePhotos(1000, { turned: true }), "/albums/one/photos/p700", { list: list.promise });
  await expect(viewer(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(viewer(page)).toBeHidden();
  await expect(page.getByText("Loading gallery…")).toBeVisible();
  await expect(page).toHaveURL(`${origin}/albums/one`);
  list.resolve();
  await expect(tile(page, "p700")).toBeFocused();
  await expect(tile(page, "p700")).toBeInViewport({ ratio: 1 });
  await settle(page);
  await expect(tile(page, "p700")).toBeInViewport();
  await expect(viewer(page)).toBeHidden();
});

test("a linked photo stays open if its album can't be loaded, which can be tried again", async ({ page }) => {
  const list = Promise.withResolvers<void>();
  const service = await openGallery(page, samplePhotos(300), "/albums/one/photos/p200", { list: list.promise });
  await expect(viewer(page).locator(".viewer-caption")).toContainText("Photo 00200.jpg");
  list.reject(new Error("Out of order."));
  await expect(page.getByText("This page could not be loaded.")).toHaveCount(1);
  await expect(viewer(page).locator(".viewer-caption")).toHaveText("Photo 00200.jpgTrip");
  await page.keyboard.press("Escape");
  service.list = Promise.resolve();
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(tile(page, "p0")).toBeInViewport();
  await expect(viewer(page)).toBeHidden();
});

test("tags and deletions of all photos include those whose details come later, and follow the rights for each of them", async ({ page }) => {
  const photos = samplePhotos(300, { own: [2, 120, 299] });
  photos[120].tags = ["Beach"];
  const details = Promise.withResolvers<void>();
  const service = await openGallery(page, photos, "/albums/one", { role: "Contributor", details: details.promise });
  await selectAll(page);
  await action(page, "Edit tags").click();
  await expect(action(page, "Edit tags")).toHaveAttribute("aria-busy", "true");
  await expect(status(page)).toHaveText("Loading the details of the selected photos…");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  details.resolve();
  const tags = page.getByRole("dialog", { name: "Edit tags of 3 photos" });
  await expect(tags).toContainText("297 photos will be skipped, because you can tag only photos that you added.");
  await expect(tags.getByRole("button", { name: "Remove Beach from 1 photo" })).toBeVisible();
  await expect(status(page)).toHaveText("");
  expect(service.asked.flat().sort(), "each photo is asked for once").toEqual(photos.map(({ id }) => id).sort());
  await tags.getByLabel("Add tags").fill("Sea");
  await tags.getByRole("button", { name: "Save" }).click();
  await expect(status(page)).toContainText("297 photos skipped: you can tag only photos that you added.");
  expect(service.changed.splice(0)).toEqual(["p2", "p120", "p299"]);
  expect(photos[120].tags).toEqual(["Beach", "Sea"]);

  await selectAll(page);
  await action(page, "Delete").click();
  await page.getByRole("dialog", { name: "Delete 3 photos?" }).getByRole("button", { name: "Delete 3 photos" }).click();
  await expect(status(page)).toContainText("3 photos moved to the recycle bin. 297 photos skipped: you can delete only photos that you added.");
  expect(service.changed).toEqual(["p2", "p120", "p299"]);
  await expect(month(page, "January 59")).toBeVisible();
});

test("a deletion that waits for details can be tried again, and leaves out a photo that is gone by then", async ({ page }) => {
  const photos = samplePhotos(200, { own: Array.from({ length: 200 }, (_, index) => index) });
  const details = Promise.withResolvers<void>();
  const service = await openGallery(page, photos, "/albums/one", { role: "Contributor", details: details.promise });
  await selectAll(page);
  await action(page, "Delete").click();
  details.reject(new Error("Out of order."));
  await expect(status(page)).toHaveText("Out of order.");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  service.gone.add("p150");
  service.details = Promise.resolve();
  // With the keyboard, because Safari doesn't give a button the focus when it is clicked.
  await action(page, "Delete").press("Enter");
  const dialog = page.getByRole("dialog", { name: "Delete 199 photos?" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(action(page, "Delete")).toBeFocused();
  await expect(page.getByText("199 selected")).toBeVisible();
  await expect(month(page, "March 59")).toBeVisible();
});

test("nothing opens for a selection that somebody changed while its details were loading", async ({ page }) => {
  const details = Promise.withResolvers<void>();
  await openGallery(page, samplePhotos(200, { own: [0, 1, 2] }), "/albums/one", { role: "Contributor", details: details.promise });
  await selectAll(page);
  await action(page, "Delete").click();
  await tile(page, "p0").click();
  await expect(page.getByText("199 selected")).toBeVisible();
  details.resolve();
  await expect(action(page, "Delete")).not.toHaveAttribute("aria-busy");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await action(page, "Delete").click();
  await expect(page.getByRole("dialog", { name: "Delete 2 photos?" })).toBeVisible();
});

test("the Faces page tells whether a scan is needed, and names photos whose details come later", async ({ page }) => {
  const details = Promise.withResolvers<void>();
  const data = Buffer.from(Array.from({ length: 128 }, (_, index) => index)).toString("base64");
  const scanned = (photoId: string) => ({ photoId, editVersion: 0,
    faces: [{ id: `face of ${photoId}`, area: { x: 0.1, y: 0.2, width: 0.2, height: 0.3 }, data, personId: null, rejected: [] }] });
  const answers = { recognition: { items: [scanned("p200"), scanned("p280")], people: [], next: null }, "recognition/pending": { items: [], canScan: true } };
  const service = await openGallery(page, samplePhotos(300, { own: [200] }), "/albums/one", { role: "Contributor", details: details.promise,
    about: { faces: { nameLength: 100, connect: true }, recognition: { version: recognitionVersion, on: true } }, answers });
  await page.getByRole("button", { name: "Faces", exact: true }).click();
  await expect(page.getByText("All photos are scanned for faces.")).toBeVisible();
  const before = service.asked.length;
  await page.getByRole("button", { name: "Add a name to person 1, 2 photos" }).click();
  const faces = page.getByRole("dialog", { name: "Who is this?" }).getByRole("checkbox", { name: "Face in" });
  await expect(faces.first()).toHaveAccessibleName("Face in a photo");
  expect(service.asked.slice(before)).toEqual([["p200", "p280"]]);
  details.resolve();
  await expect(faces.first()).toHaveAccessibleName("Face in Photo 00200.jpg");
  await expect(faces.last()).toHaveAccessibleName("Face in Photo 00280.jpg");
  await page.keyboard.press("Escape");

  answers["recognition/pending"].canScan = false;
  await page.getByRole("button", { name: "Photos", exact: true }).click();
  await page.getByRole("button", { name: "Faces", exact: true }).click();
  await expect(page.getByText("Add photos to find the faces in them.")).toBeVisible();
});

test("details that arrive while the page of a person loads do not show that page before the person is there", async ({ page }) => {
  const details = Promise.withResolvers<void>();
  const eva = Promise.withResolvers<void>();
  await openGallery(page, samplePhotos(300), "/albums/one/photos/p3", { details: details.promise, about: { faces: { nameLength: 80 } },
    answers: { "face-tags/p3": { items: [{ id: "t1", person: { id: "eva", name: "Eva" }, area: null }] } } });
  await page.route("**/api/albums/one/faces/eva", async (route) => {
    await eva.promise;
    return route.fulfill({ json: { id: "eva", name: "Eva", photoCount: 2, face: null, photoIds: ["p3", "p200"] } });
  });
  const heading = page.getByRole("main").getByRole("heading", { level: 1 });
  await expect(tile(page, "p3")).toBeAttached();
  await viewer(page).getByRole("button", { name: "Eva", exact: true }).click();
  await expect(viewer(page)).toBeHidden();
  const arrived = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/photo-list"));
  details.resolve();
  await arrived;
  await page.waitForTimeout(300);
  await expect(heading).toHaveText("Trip");
  eva.resolve();
  await expect(heading).toHaveText("Eva");
  await expect(tiles(page)).toHaveCount(2);
  await expect(tile(page, "p200").getByRole("img")).toHaveAccessibleName("Photo 00200.jpg");
});

test("the activity and the calendar of an album complete the photos they show, without those that are gone", async ({ page }) => {
  const details = Promise.withResolvers<void>();
  const added = (id: string, photoIds: string[]) => ({ id, type: "photos-added", at: "2026-12-01T10:00:00.000Z",
    actor: { id: "a", name: "Ana", imageUrl: "", isSelf: false }, count: photoIds.length, photoIds });
  const service = await openGallery(page, samplePhotos(300), "/albums/one", { details: details.promise, about: { activityDays: 90 },
    answers: { activity: { items: [added("2", ["p200", "p201"]), added("1", ["p200", "p250"])], cursor: null, latest: "2026-12-01T10:00:00.000Z" } } });
  await page.getByRole("button", { name: "Activity", exact: true }).click();
  const openers = page.locator(".activity-list").getByRole("button");
  await expect(openers).toHaveCount(4);
  await expect(openers.first()).toHaveAccessibleName("Open a photo");
  await openers.nth(1).focus();
  service.gone.add("p201");
  details.resolve();
  await expect(openers).toHaveCount(3);
  await expect(page.locator(".activity-list li").first()).toBeFocused();
  for (const [index, name] of ["Photo 00200.jpg", "Photo 00200.jpg", "Photo 00250.jpg"].entries()) {
    await expect(openers.nth(index)).toHaveAccessibleName(`Open ${name}`);
  }

  await page.getByRole("button", { name: "Photos", exact: true }).click();
  await page.getByRole("main").getByRole("button", { name: "Calendar", exact: true }).click();
  const day = page.getByRole("button", { name: "01.05.2016, 3 photos" });
  await expect(day).toBeVisible();
  service.gone.add("p241");
  await day.click();
  await expect(tiles(page)).toHaveCount(2);
  await expect(tile(page, "p242").getByRole("img")).toHaveAccessibleName("Photo 00242.jpg");
});

test("duplicates are found among all photos of an album, also far apart", async ({ page }) => {
  const photos = samplePhotos(300, { own: Array.from({ length: 300 }, (_, index) => index) });
  photos[280].digest = photos[3].digest;
  const details = Promise.withResolvers<void>();
  const service = await openGallery(page, photos, "/albums/one", { role: "Admin", details: details.promise });
  await page.getByRole("button", { name: "Details" }).click();
  await page.getByRole("button", { name: "Find duplicates" }).click();
  await expect(status(page)).toHaveText("Loading…");
  details.resolve();
  const group = page.getByRole("group", { name: "2 identical photos" });
  await expect(group.getByRole("radio")).toHaveCount(2);
  await expect(group).toContainText("Photo 00003.jpg");
  await expect(group).toContainText("Photo 00280.jpg");
  await expect(page.getByText("could not be compared")).toHaveCount(0);
  expect(new Set(service.asked.flat()).size).toBe(300);
});

test("closing the viewer far from where it was opened shows the photo it went on to, with its new star", async ({ page }) => {
  await openGallery(page, samplePhotos(1000, { turned: true }));
  await settle(page);
  await tile(page, "p3").click();
  await expect(viewer(page)).toBeVisible();
  await page.getByRole("button", { name: "Photo 1000 of 1000" }).click();
  for (const number of [999, 998]) {
    await page.keyboard.press("ArrowLeft");
    await expect(page.locator(".viewer-strip [aria-current]")).toHaveAccessibleName(`Photo ${number} of 1000`);
  }
  await viewer(page).getByRole("button", { name: "Favorite" }).click();
  await expect(viewer(page).getByRole("button", { name: "Favorite" })).toHaveAttribute("aria-pressed", "true");
  await expect(tile(page, "p997"), "the album only shows what is near").toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(viewer(page)).toBeHidden();
  await expect(tile(page, "p997")).toBeFocused();
  await settle(page);
  await expect(tile(page, "p997")).toBeInViewport({ ratio: 1 });
  await expect(tile(page, "p997").locator(".photo-star")).toBeVisible();
  await expect(page.locator(".photo-grid .photo-star:visible")).toHaveCount(1);
});

// Playwright hides scroll bars. On most computers they take up some room, and are gone while the viewer is open.
const scrollBar = "body:not(:has(.viewer[open])) { padding-right: 15px; }";

test("closing the viewer brings back the rows from before, although the page was wider without its scroll bar", async ({ page }) => {
  await openGallery(page, samplePhotos(1000, { turned: true }));
  await page.addStyleTag({ content: scrollBar });
  await settle(page);
  // The first month begins only a few rows above. Behind the viewer, more of its photos load and turn out to be portraits.
  await page.evaluate(() => window.scrollTo(0, 2000));
  await settle(page);
  const before = await inView(page);
  const [opened] = Object.keys(before).filter((id) => before[id] > 200);
  await tile(page, opened).click();
  await expect(viewer(page)).toBeVisible();
  await settle(page);
  expect(await inView(page), "the rows behind the viewer").not.toEqual(before);
  await page.keyboard.press("Escape");
  await expect(page.locator("dialog.viewer, .viewer-flight")).toHaveCount(0);
  await settle(page);
  await expect(tile(page, opened)).toBeFocused();
  expect(await inView(page)).toEqual(before);
});

for (const [name, path] of [["the favorites page", "/favorites"], ["a search for favorites", "/search?favorite=1"]]) {
  test(`${name} stays where it is when the first photo in view loses its star in the viewer`, async ({ page }) => {
    await openGallery(page, samplePhotos(1000).map((photo) => ({ ...photo, favorite: true })), path);
    // Chromium can find the place again by itself after the page was too short for it. Other browsers can't.
    await page.addStyleTag({ content: `${scrollBar} * { overflow-anchor: none; }` });
    await settle(page);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight / 2));
    await settle(page);
    const top = await scrollTop(page);
    const [first] = Object.keys(await inView(page));
    await tile(page, first).evaluate((button) => button.click());
    const star = viewer(page).getByRole("button", { name: "Favorite", exact: true });
    await star.click();
    await expect(star).toHaveAttribute("aria-pressed", "false");
    // Unlike the Escape key, this leaves the viewer open until the page behind it changes.
    await page.goBack();
    await expect(page.locator("dialog.viewer, .viewer-flight")).toHaveCount(0);
    await expect(tile(page, first)).toHaveCount(0);
    await settle(page);
    await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
    expect(await scrollTop(page)).toBe(top);
  });
}

test("a range, a month and all photos are selected even where they aren't on the page", async ({ page }) => {
  await openGallery(page, samplePhotos(1000));
  await settle(page);
  const count = page.locator(".selection-count");
  const pressed = (state: boolean) => page.locator(`.photo-grid [aria-pressed=${state}]`)
    .evaluateAll((buttons) => buttons.map((button) => (button as HTMLElement).dataset.photoId));
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await tile(page, "p2").click();
  await page.keyboard.press("End");
  await tile(page, "p997").click({ modifiers: ["Shift"] });
  await expect(count).toHaveText("996 selected");
  // None of the photos in the middle has been on the page so far. The first and the last one always are,
  // and so are those next to the focus.
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight / 2));
  await expect(tile(page, "p500")).toBeInViewport();
  expect(await pressed(false)).toEqual(["p0", "p998", "p999"]);
  await tile(page, "p500").click();
  await expect(count).toHaveText("995 selected");

  await page.getByRole("button", { name: "Select month: May 2017" }).click();
  await expect(count).toHaveText("997 selected");
  await page.getByRole("button", { name: "Select all" }).click();
  await expect(count).toHaveText("1000 selected");
  expect(await pressed(false)).toEqual([]);
  await page.keyboard.press("Home");
  await expect(tile(page, "p1")).toBeInViewport();
  expect(await pressed(false)).toEqual([]);

  // Photos that were on the page before don't look selected when they come back.
  await page.getByRole("button", { name: "Done" }).click();
  await page.keyboard.press("End");
  await expect(tile(page, "p997")).toBeInViewport();
  expect([...await pressed(true), ...await pressed(false)]).toEqual([]);
});

test("the keyboard reaches every photo in turn, and a photo keeps the focus when it is scrolled far away", async ({ page }) => {
  await openGallery(page, samplePhotos(1000));
  await settle(page);
  await tile(page, "p8").focus();
  const reached = [];
  for (let step = 0; step < 60; step++) {
    await page.keyboard.press("Tab");
    reached.push(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.photoId));
  }
  expect(reached).toEqual(Array.from({ length: 60 }, (_, index) => `p${9 + index}`));
  await expect(tile(page, "p68")).toBeInViewport();
  // Screen readers hear how many photos the month has, although only a part of them is on the page.
  const item = page.getByRole("listitem").filter({ has: page.locator("[data-photo-id=p68]") });
  await expect(item).toHaveAttribute("aria-posinset", "9");
  await expect(item).toHaveAttribute("aria-setsize", "60");

  await page.mouse.move(700, 400);
  await page.mouse.wheel(0, 30_000);
  await settle(page);
  await expect(tile(page, "p68")).not.toBeInViewport();
  await expect(tile(page, "p68")).toBeFocused();
  await expect(tile(page, "p75")).toHaveCount(0);
  await page.keyboard.press("Shift+Tab");
  await expect(tile(page, "p67")).toBeFocused();
  await expect(tile(page, "p67")).toBeInViewport();
});

// iPhones ignore a new scroll position while a finger is on the screen, and many stop there while the page moves on.
test("photos above only get their real shape once a finger has left the screen and the page has come to rest", async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: "reduce",
  });
  const page = await context.newPage();
  const service = await openGallery(page, samplePhotos(1000, { turned: true }));
  await page.getByLabel("Jump to date", { exact: true }).selectOption("2016-12");
  const heading = page.getByRole("heading", { name: "December 2016" });
  await expect(heading).toBeFocused();
  await settle(page);
  /** Where the page is, and where the heading is in the window. */
  const places = () => heading.evaluate((element) => [window.scrollY, element.getBoundingClientRect().top].map(Math.round));
  expect(await cutPortraits(page)).toBe(0);

  let arrive = () => {};
  service.ready = new Promise<void>((resolve) => { arrive = resolve; });
  const touch = await context.newCDPSession(page);
  const finger = (type: "touchStart" | "touchMove" | "touchEnd", y?: number) =>
    touch.send("Input.dispatchTouchEvent", { type, touchPoints: y === undefined ? [] : [{ x: 200, y }] });
  const [from] = await places();
  await finger("touchStart", 300);
  for (let y = 320; y <= 700; y += 20) await finger("touchMove", y);
  await settle(page, { pictures: false });
  const [held, heldTop] = await places();
  expect(held).toBeLessThan(from - 300);
  arrive();
  await settle(page);
  expect(await cutPortraits(page), "the pictures are there, their shapes wait").toBeGreaterThan(0);
  expect(await places()).toEqual([held, heldTop]);

  // The page moves on by itself after a swipe. Any other movement in between would stop it.
  await finger("touchEnd");
  const moved = await page.evaluate(async () => {
    const positions = [Math.round(window.scrollY)];
    for (let step = 0; step < 60; step++) {
      window.scrollBy({ top: -1, behavior: "instant" });
      await new Promise(requestAnimationFrame);
      positions.push(Math.round(window.scrollY));
    }
    return positions;
  });
  expect(moved).toEqual(moved.map((_, step) => held - step));
  expect(await cutPortraits(page)).toBeGreaterThan(0);

  await expect.poll(() => cutPortraits(page)).toBe(0);
  await settle(page);
  const [end, endTop] = await places();
  expect(end, "photos above did change").not.toBe(held - 60);
  expect(Math.abs(endTop - heldTop - 60), "the heading in view stays").toBeLessThanOrEqual(1);
  await context.close();
});

for (const { change, sizes } of [
  { change: "a window gets narrower and then wide again", sizes: [[1280, 720], [900, 720], [600, 720], [1280, 720]] },
  { change: "a phone is turned and then turned back", sizes: [[390, 844], [844, 390], [390, 844]] },
]) {
  test(`the first photo in view stays in its place when ${change}, and all are back in theirs`, async ({ page }) => {
    await page.setViewportSize({ width: sizes[0][0], height: sizes[0][1] });
    await openGallery(page, samplePhotos(1000, { turned: true }));
    await settle(page);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight / 2));
    await settle(page);
    const before = await inView(page);
    const [first] = Object.keys(before).filter((id) => before[id] >= 0);
    for (const [width, height] of sizes.slice(1)) {
      await page.setViewportSize({ width, height });
      await settle(page);
      await expect(tile(page, first)).toBeInViewport({ ratio: 1 });
      expect(Math.abs((await inView(page))[first] - before[first]), `${width} pixels`).toBeLessThanOrEqual(1);
    }
    expect(await inView(page)).toEqual(before);
  });
}

test("the photo with the focus is still in view when a phone is turned", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openGallery(page, samplePhotos(1000, { turned: true }));
  await settle(page);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight / 2));
  await settle(page);
  const before = await inView(page);
  // One that ends below the edge of a phone on its side, and one that begins below it.
  for (const from of [300, 400]) {
    const [low] = Object.keys(before).filter((id) => before[id] > from);
    await tile(page, low).evaluate((button) => button.focus({ preventScroll: true }));
    await page.setViewportSize({ width: 844, height: 390 });
    await settle(page);
    await expect(tile(page, low)).toBeFocused();
    await expect(tile(page, low)).toBeInViewport({ ratio: 0.99 });
    await page.setViewportSize({ width: 390, height: 844 });
    await settle(page);
    expect(await inView(page)).toEqual(before);
  }
});

test("photos aren't downloaded again on the way back", async ({ page }) => {
  const service = await openGallery(page, samplePhotos(1000));
  const browser = await page.context().newCDPSession(page);
  await page.mouse.move(700, 400);
  const passed: string[] = [];
  for (const by of [1, 1, 1, 1, 1, 1, -1, -1, -1, -1, -1, -1]) {
    await settle(page);
    passed.push(...Object.keys(await inView(page)));
    // Browsers forget the pictures of elements that are gone once they clean up their memory.
    await browser.send("HeapProfiler.collectGarbage");
    await page.mouse.wheel(0, by * 700);
  }
  await settle(page);
  expect(new Set(passed).size).toBeGreaterThan(60);
  expect([...service.downloads].filter(([, times]) => times > 1)).toEqual([]);
});
