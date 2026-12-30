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

const stepSize = 40;
/** In an order that is not the order of their dates. */
const guessed = Array.from({ length: 30 }, (_, index) => `p${(index * 77 + 150) % 200}`);

/** Bob is a member of "Trip" and "Garden", with 300 photos in total, which the service searches 40 at a time. */
async function signIn(page: Page, modern = true) {
  const titles = { one: "Trip", two: "Garden" };
  const photos = Array.from({ length: 300 }, (_, index) => ({
    id: `p${index}`, name: `${index % 2 ? "Lake" : "Hill"} ${index}.jpg`, albumId: index < 200 ? "one" : "two",
    albumTitle: index < 200 ? titles.one : titles.two, caption: "", tags: index % 4 === 1 ? ["Boat"] : [], favorite: false,
    dates: { captured: `2025-${String(12 - Math.floor(index / 30)).padStart(2, "0")}-10 10:00` },
  }));
  const service = {
    searches: [] as string[],
    /** Holds back every step after the first until it is resolved. */
    gate: undefined as Promise<void> | undefined,
    fails: false,
    /** Whether the service finds photos by what is in them: 30 of them, the best first, whatever the text is. */
    guesses: false,
    guessSearches: [] as string[],
    guessFails: false,
    guessGate: undefined as Promise<void> | undefined,
    waiting: 0,
    /** How many of the guesses match strongly and how many possibly; the others are weak. Older services do not tell. */
    matches: undefined as readonly [strong: number, possible: number] | undefined,
  };
  const matchOf = (index: number) => {
    const [strong, possible] = service.matches!;
    return index < strong ? "strong" : index < strong + possible ? "possible" : "weak";
  };
  const album = (id: "one" | "two") => ({ id, title: titles[id], description: "", location: "", date: "", role: "Reader",
    photoCount: photos.filter(({ albumId }) => albumId === id).length, coverPhotoId: id === "one" ? "p0" : null, etag: "v1",
    ...(service.guesses && { photoSearch: { on: id === "one" } }) });
  const context = page.context();
  await context.route((url) => url.origin === origin && (["/", "/search"].includes(url.pathname) || url.pathname.startsWith("/albums/")),
    (route) => route.fulfill({ contentType: "text/html", body: signedIn }));
  await context.route("**/api/search**", async (route) => {
    const { search, searchParams } = new URL(route.request().url());
    if (searchParams.get("choices")) {
      return route.fulfill({ json: { tags: ["Boat"], cameras: [], uploaders: [], checked: 300, cursor: null } });
    }
    service.searches.push(search);
    const from = Number(searchParams.get("cursor") ?? 0);
    if (from && service.gate) await service.gate;
    if (service.fails) return route.fulfill({ status: 503, json: { error: "The gallery is busy." } });
    const [q, tag, only] = ["q", "tag", "album"].map((name) => searchParams.get(name) ?? "");
    const searched = photos.filter(({ albumId }) => !only || albumId === only);
    await route.fulfill({ json: {
      items: searched.slice(from, from + stepSize).filter(({ name, tags }) =>
        name.toLowerCase().includes(q.toLowerCase()) && (!tag || tags.includes(tag))),
      checked: searched.slice(from, from + stepSize).length,
      cursor: from + stepSize < searched.length ? String(from + stepSize) : null,
    } });
  });
  await context.route("**/api/photo-search**", async (route) => {
    const { search, searchParams } = new URL(route.request().url());
    service.guessSearches.push(search);
    if (service.guessGate) await service.guessGate;
    if (service.guessFails) return route.fulfill({ status: 503, json: { error: "The gallery is busy." } });
    const q = searchParams.get("q")!;
    if (q.endsWith(" OR")) {
      return route.fulfill({ status: 400, json: { error: "Something is missing.", field: "q", code: "unclear_search" } });
    }
    const from = Number(searchParams.get("cursor") ?? 0);
    await route.fulfill({ json: {
      ...(q.includes(" OR ") && { understood: q.replace(" OR ", " or ") }),
      items: guessed.slice(from, from + 12).map((id, index) =>
        ({ ...photos.find((photo) => photo.id === id), ...(service.matches && { match: matchOf(from + index) }) })),
      ...(service.matches && { nextMatch: from + 12 < guessed.length ? matchOf(from + 12) : null }),
      waiting: service.waiting,
      cursor: from + 12 < guessed.length ? String(from + 12) : null,
    } });
  });
  await context.route("**/api/albums**", (route) => {
    const path = new URL(route.request().url()).pathname.slice("/api/albums".length);
    if (!path) {
      return route.fulfill({ json: { items: [album("one"), album("two")], cursor: null, canCreate: true, ...(modern && { search: true }) } });
    }
    const [, id, resource, photoId, action] = path.split("/") as [string, "one" | "two", string?, string?, string?];
    if (!resource) return route.fulfill({ json: album(id) });
    if (resource === "users") return route.fulfill({ json: { items: [], cursor: null } });
    if (!photoId) return route.fulfill({ json: { items: photos.filter(({ albumId }) => albumId === id), cursor: null } });
    if (!action) {
      const photo = photos.find((photo) => photo.id === photoId)!;
      return route.fulfill({ json: { ...photo, properties: [["Date taken", photo.dates.captured]] } });
    }
    return route.fulfill({ json: { url: `https://test.blob.core.windows.net${path}`, expiresOn: new Date(Date.now() + 300_000) } });
  });
  await context.route("https://test.blob.core.windows.net/**", (route) =>
    route.fulfill({ path: fileURLToPath(new URL("../public/favicon-16.png", import.meta.url)) }));
  return service;
}

const field = (page: Page) => page.getByRole("searchbox", { name: "Search photos and albums" });
const status = (page: Page) => page.locator("main > .search-status");
/** What the status shows, without its hidden button. */
const visible = { useInnerText: true };
/** Those near the window, and the last one. The others aren't on the page. */
const results = (page: Page) => page.locator(".search-results [data-photo-id]");
const expectLastResult = (page: Page, id: string) => expect(results(page).last()).toHaveAttribute("data-photo-id", id);
const guesses = (page: Page) => page.getByRole("region", { name: "Photos that may match" });
const idsOf = (section: Locator) =>
  section.locator("[data-photo-id]").evaluateAll((buttons) => buttons.map((button) => (button as HTMLElement).dataset.photoId));
const labels = (page: Page) => page.getByRole("list", { name: "Filters in use" }).getByRole("listitem");
const viewerButton = (page: Page, name: string) => page.locator("dialog.viewer").getByRole("button", { name, exact: true });
const inViewer = (page: Page) => page.locator("dialog.viewer .viewer-caption");
/** Whether all photos have loaded that are near enough to the window for it. */
const nearbyHaveLoaded = (page: Page) => page.locator(".search-results img").evaluateAll((images) => images.every((image) => {
  const { top, bottom } = image.getBoundingClientRect();
  return bottom < -300 || top > innerHeight + 300 || (image as HTMLImageElement).naturalWidth > 0;
}));

test("a search goes on in steps, shows that it is still searching and can be continued after a failure", async ({ page }) => {
  const service = await signIn(page);
  let open = () => {};
  service.gate = new Promise((resolve) => { open = resolve; });
  await page.goto(origin);
  await expect(page.getByRole("searchbox")).toHaveCount(0);
  await page.getByRole("navigation").getByRole("button", { name: "Search" }).click();
  await expect(field(page)).toBeFocused();
  await page.keyboard.type("lake");
  await expect(page).toHaveURL(`${origin}/search?q=lake`);
  await expectLastResult(page, "p39");
  await expect(status(page)).toContainText("Searching…");
  await expect(status(page)).toContainText("40 of 300 photos checked");
  await expect(field(page)).toBeFocused();

  service.fails = true;
  open();
  await expect(status(page)).toContainText("The search stopped. The gallery is busy.");
  await expectLastResult(page, "p39");
  service.fails = false;
  await status(page).getByRole("button", { name: "Retry" }).click();
  await expect(status(page)).toContainText("100 photos from 1 album so far");
  await page.getByRole("button", { name: "Show more results" }).click();
  await expect(status(page)).toHaveText("150 photos from 2 albums", visible);
  await expectLastResult(page, "p299");
  await expect(page.getByRole("button", { name: "Show more results" })).toHaveCount(0);
});

test("an album without a date is found with the date of its cover, also when the search is the first page", async ({ page }) => {
  await signIn(page);
  await page.goto(`${origin}/search?q=trip`);
  await expect(page.locator(".album-row", { hasText: "Trip" })).toContainText("December 2025");
});

test("filters are labels and part of the address, for Back, a refresh and a search in one album", async ({ page }) => {
  await signIn(page);
  await page.goto(`${origin}/albums/two`);
  await page.getByRole("button", { name: "Search this album" }).click();
  await expect(page).toHaveURL(`${origin}/search?album=two`);
  await expect(labels(page)).toHaveText(["Album: Garden"]);
  await expect(status(page)).toHaveText("100 photos from 1 album", visible);
  await page.getByRole("button", { name: "Filters" }).click();
  await page.getByLabel("Tag").selectOption("Boat");
  await expect(status(page)).toHaveText("25 photos from 1 album", visible);
  await field(page).fill("hill");
  await expect(page).toHaveURL(`${origin}/search?q=hill&album=two&tag=Boat`);
  await expect(page.locator(".search-results")).toContainText("Searched for “hill” · Album: Garden · Tag: Boat.");

  await page.reload();
  await expect(field(page)).toHaveValue("hill");
  await expect(labels(page)).toHaveText(["Album: Garden", "Tag: Boat"]);
  await page.getByRole("button", { name: "Remove filter Tag: Boat" }).press("Enter");
  await expect(page.getByRole("button", { name: "Remove filter Album: Garden" })).toBeFocused();
  await expect(status(page)).toHaveText("50 photos from 1 album", visible);
  await page.goBack();
  await expect(labels(page)).toHaveText(["Album: Garden", "Tag: Boat"]);
  await page.locator(".empty-state").getByRole("button", { name: "Clear filters" }).click();
  await expect(page).toHaveURL(`${origin}/search?q=hill`);
  await expect(field(page)).toBeFocused();
  await expect(labels(page)).toHaveCount(0);
});

for (const [size, viewport] of [["wide", { width: 1280, height: 800 }], ["phone", { width: 360, height: 640 }]] as const) {
  test(`the viewer stays within the results and leads back to the same place on a ${size} screen`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const service = await signIn(page);
    await page.goto(`${origin}/search?q=lake`);
    await expect(status(page)).toContainText("100 photos from 1 album so far");
    await expect.poll(async () => {
      await page.mouse.wheel(0, viewport.height);
      return page.getByAltText("Lake 171.jpg").count();
    }, { intervals: [50], timeout: 15_000 }).toBe(1);
    await page.getByAltText("Lake 171.jpg").scrollIntoViewIfNeeded();
    const topOf = (name: string) => page.locator(".search-results").getByAltText(name).evaluate((image) => image.getBoundingClientRect().top);
    await page.getByAltText("Lake 171.jpg").click();
    await expect(inViewer(page)).toContainText("Lake 171.jpg");
    await page.keyboard.press("ArrowRight");
    await expect(inViewer(page)).toContainText("Lake 173.jpg");
    await page.reload();
    await expect(inViewer(page)).toContainText("Lake 173.jpg");
    if (size === "phone") await viewerButton(page, "Info").click();
    await viewerButton(page, "Show in album").click();
    await expect(page).toHaveURL(`${origin}/albums/one/photos/p173`);
    await expect(page.locator('dialog.viewer [aria-label="Photos in this album"]')).toBeAttached();
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(`${origin}/albums/one`);
    await page.goBack();
    await expect(page).toHaveURL(`${origin}/search?q=lake`);
    await expect(inViewer(page)).toContainText("Lake 173.jpg");
    await page.keyboard.press("Escape");
    // A closed viewer stays in the page for a moment.
    await expect(page.locator("dialog.viewer")).toBeHidden();
    await expect(page.locator(".search-results").getByAltText("Lake 173.jpg")).toBeInViewport();

    // Photos that are still loading move the rows. On a busy computer this takes several seconds.
    let before = NaN;
    await expect.poll(async () => {
      const last = before;
      before = await topOf("Lake 173.jpg");
      return before === last && await nearbyHaveLoaded(page);
    }, { intervals: [300], timeout: 15_000 }).toBe(true);
    const searches = service.searches.length;
    if (size === "phone") await page.getByRole("button", { name: "Menu", exact: true }).click();
    await page.getByRole("navigation").getByRole("button", { name: "All albums" }).click();
    await expect(page).toHaveURL(`${origin}/`);
    await page.goBack();
    // Loading may have moved the photo out of the window before, so only its place counts.
    await expect.poll(async () => Math.abs(await topOf("Lake 173.jpg") - before)).toBeLessThan(40);
    expect(service.searches.length, "going back does not search again").toBe(searches);
  });
}

test("photos that may show the text are a section of their own, the best first and 12 at a time", async ({ page }) => {
  const service = await signIn(page);
  service.guesses = true;
  service.waiting = 3;
  await page.goto(`${origin}/search`);
  await expect(field(page)).toBeFocused();
  await expect(guesses(page)).toBeHidden();
  await page.keyboard.type("lake");
  await expect(guesses(page).locator("[data-photo-id]")).toHaveCount(12);
  expect(await idsOf(guesses(page))).toEqual(guessed.slice(0, 12));
  expect(service.guessSearches).toEqual(["?q=lake"]);
  await expect(guesses(page)).toContainText("These are guesses");
  await expect(guesses(page).getByRole("status")).toContainText("12 photos");
  await expect(guesses(page).getByRole("status")).toContainText("3 photos are still being processed and cannot be found here yet.");
  // The search itself stays as it is.
  await expect(status(page)).toContainText("100 photos from 1 album so far");
  await expectLastResult(page, "p199");

  service.waiting = 0;
  await guesses(page).getByRole("button", { name: "Show more" }).click();
  await expect(guesses(page).locator("[data-photo-id]")).toHaveCount(24);
  await expect(guesses(page).getByRole("button", { name: "Show more" })).toBeFocused();
  await expect(guesses(page)).not.toContainText("still being processed");
  await page.keyboard.press("Enter");
  await expect(guesses(page).locator("[data-photo-id]")).toHaveCount(30);
  expect(await idsOf(guesses(page))).toEqual(guessed);
  await expect(guesses(page).getByRole("button", { name: "Show more" })).toBeHidden();
  await expect(guesses(page).locator("p:focus")).toHaveText("30 photos");

  await status(page).getByRole("button", { name: "See photos that may match" }).click();
  await expect(guesses(page).getByRole("heading")).toBeFocused();
  await expect(guesses(page).getByRole("heading")).toBeInViewport();
});

for (const viewport of [{ width: 1840, height: 900 }, { width: 1280, height: 900 }, { width: 360, height: 640 }]) {
  test(`guesses start soon after the search and are as wide as the results in a window of ${viewport.width} px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const service = await signIn(page);
    service.guesses = true;
    const box = async (locator: Locator) => (await locator.boundingBox())!;
    await page.goto(`${origin}/search?q=lake`);
    await expect(guesses(page).locator("[data-photo-id]")).toHaveCount(12);
    await expectLastResult(page, "p199");
    expect((await box(guesses(page))).width).toBe((await box(page.locator(".search-results"))).width);

    await field(page).fill("zebra");
    await expect(status(page)).toHaveText("No photos found", visible);
    await expect(guesses(page).locator("[data-photo-id]")).toHaveCount(12);
    const message = page.locator(".search-results > .empty-state");
    await expect(message).toContainText("Searched all your albums for “zebra”.");
    const form = await box(page.getByRole("search"));
    expect((await box(guesses(page))).y - form.y - form.height).toBeLessThan(viewport.width > 720 ? 150 : 200);
    if (viewport.width > 720) await expect(guesses(page).locator("[data-photo-id]").first()).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

    // Without guesses the message has the page for itself.
    const small = (await box(message)).height;
    service.guesses = false;
    await page.reload();
    await expect(message).toBeVisible();
    await expect(guesses(page)).toBeHidden();
    expect((await box(message)).height).toBeGreaterThan(small + 80);
    await message.getByRole("button", { name: "Clear the search" }).click();
    await expect(field(page)).toBeFocused();
    await expect(page).toHaveURL(`${origin}/search`);
  });
}

test("guesses can come from one album, and start over when the album changes", async ({ page }) => {
  const service = await signIn(page);
  service.guesses = true;
  await page.goto(`${origin}/search?q=hill&album=one`);
  await expect(guesses(page).locator("[data-photo-id]")).toHaveCount(12);
  await guesses(page).getByRole("button", { name: "Show more" }).click();
  await expect(guesses(page).locator("[data-photo-id]")).toHaveCount(24);
  expect(service.guessSearches).toEqual(["?q=hill&album=one", "?q=hill&album=one&cursor=12"]);

  await page.getByRole("button", { name: "Remove filter Album: Trip" }).click();
  await expect(guesses(page).locator("[data-photo-id]")).toHaveCount(12);
  expect(service.guessSearches.slice(2)).toEqual(["?q=hill"]);
  await page.getByRole("button", { name: "Filters" }).click();
  const albums = page.getByRole("combobox", { name: "Album" });
  await albums.selectOption("Garden");
  await expect(guesses(page), "this album does not allow it").toBeHidden();
  await albums.selectOption("Trip");
  await expect(guesses(page).locator("[data-photo-id]")).toHaveCount(12);
  expect(service.guessSearches.slice(3)).toEqual(["?q=hill&album=one"]);
});

test("guesses are made only for text, only where an album allows it, and a note says which filters prevent them", async ({ page }) => {
  const service = await signIn(page);
  service.guesses = true;
  const note = "This works only without filters, or with just the Album filter.";
  for (const [address, hasNote] of [["tag=Boat", false], ["q=hill&album=two", false], ["q=hill&album=two&tag=Boat", false],
    ["q=hill&tag=Boat", true], ["q=lake&album=one&tag=Boat", true], ["q=lake&from=2025-01-01", true]] as const) {
    await page.goto(`${origin}/search?${address}`);
    await expect(status(page)).toContainText(/^(\d+ photos? from|No photos)/, visible);
    if (hasNote) await expect(guesses(page), address).toHaveText(`Photos that may match ${note}`, visible);
    else await expect(guesses(page), address).toBeHidden();
  }
  expect(service.guessSearches).toEqual([]);

  await page.goto(`${origin}/search?q=lake`);
  await expect(guesses(page).locator("[data-photo-id]")).toHaveCount(12);
  await page.getByRole("button", { name: "Filters" }).click();
  await page.getByLabel("Tag").selectOption("Boat");
  await expect(guesses(page).getByRole("status")).toHaveText(note);
  await expect(guesses(page).locator("[data-photo-id]")).toHaveCount(0);
  await expect(guesses(page).getByRole("button")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "See photos that may match" })).toBeHidden();
  await page.getByRole("button", { name: "Remove filter Tag: Boat" }).click();
  await expect(guesses(page).locator("[data-photo-id]")).toHaveCount(12);
  await expect(guesses(page)).toContainText("These are guesses");

  service.guesses = false;
  service.guessSearches.length = 0;
  await page.goto(`${origin}/search?q=lake`);
  await expectLastResult(page, "p199");
  await expect(guesses(page)).toBeHidden();
  await expect(status(page)).toHaveText(/^100 photos from 1 album so far/, visible);
  await expect(page.locator("main")).not.toContainText("may match", visible);
  expect(service.guessSearches).toEqual([]);
});

test("a search by what is in the photos can fail and be retried while the other results stay", async ({ page }) => {
  const service = await signIn(page);
  service.guesses = true;
  service.guessFails = true;
  await page.goto(`${origin}/search?q=lake`);
  await expect(guesses(page)).toContainText("Looking at what is in the photos did not work. The gallery is busy.");
  await expectLastResult(page, "p199");
  await expect(status(page)).toContainText("100 photos from 1 album so far");
  service.guessFails = false;
  await guesses(page).getByRole("button", { name: "Retry" }).click();
  await expect(guesses(page).locator("[data-photo-id]")).toHaveCount(12);

  service.guessFails = true;
  await guesses(page).getByRole("button", { name: "Show more" }).click();
  await expect(guesses(page)).toContainText("did not work");
  await expect(guesses(page).locator("[data-photo-id]")).toHaveCount(12);
  service.guessFails = false;
  await guesses(page).getByRole("button", { name: "Retry" }).click();
  await expect(guesses(page).locator("[data-photo-id]")).toHaveCount(24);
  expect(await idsOf(guesses(page))).toEqual(guessed.slice(0, 24));
});

test("a combined search says how it was understood, and an unclear one what to change", async ({ page }) => {
  const service = await signIn(page);
  service.guesses = true;
  await page.goto(`${origin}/search?q=lake`);
  await expect(guesses(page).locator("[data-photo-id]")).toHaveCount(12);
  await expect(guesses(page)).toContainText("Combine words with AND, OR and NOT");
  await expect(guesses(page)).not.toContainText("Looking for");

  await field(page).fill("lake OR hill");
  await expect(guesses(page).getByRole("status")).toContainText("Looking for: lake or hill");
  await expect(guesses(page).locator("[data-photo-id]")).toHaveCount(12);

  await field(page).fill("lake OR");
  await expect(guesses(page).getByRole("status")).toHaveText("Something is missing.");
  await expect(guesses(page).locator("[data-photo-id]")).toHaveCount(0);
  await expect(guesses(page).locator(".is-error")).toHaveCount(0);
  await expect(guesses(page).getByRole("button", { name: "Retry" })).toBeHidden();

  await field(page).fill("lake");
  await expect(guesses(page).locator("[data-photo-id]")).toHaveCount(12);
  await expect(guesses(page)).not.toContainText("Something is missing");
});

test("guesses for an earlier text never appear", async ({ page }) => {
  const service = await signIn(page);
  service.guesses = true;
  let open = () => {};
  service.guessGate = new Promise((resolve) => { open = resolve; });
  await page.goto(`${origin}/search?q=lake`);
  await expect(guesses(page)).toContainText("Looking at what is in the photos…");
  await expect.poll(() => service.guessSearches.length).toBe(1);
  await field(page).fill("");
  await expect(guesses(page)).toBeHidden();
  open();
  await expect(page).toHaveURL(`${origin}/search`);
  await page.waitForTimeout(300);
  await expect(guesses(page)).toBeHidden();
  await expect(guesses(page).locator("[data-photo-id]")).toHaveCount(0);
});

const guessTiles = (page: Page) => guesses(page).locator("[data-photo-id]");
const guessButtons = (page: Page) => guesses(page).locator(":scope > button");

test("each guess says how well it matches, and weak matches wait behind the same button", async ({ page }) => {
  const service = await signIn(page);
  service.guesses = true;
  service.matches = [2, 12];
  await page.goto(`${origin}/search?q=lake`);
  await expect(guessTiles(page)).toHaveCount(12);
  await expect(guessTiles(page).nth(1)).toHaveAccessibleName(/Strong match/);
  await expect(guessTiles(page).nth(1).getByText("Strong match")).toBeVisible();
  await expect(guessTiles(page).nth(2)).toHaveAccessibleName(/Possible match/);
  await expect(results(page).first()).not.toHaveAccessibleName(/match/);
  await expect(guesses(page).getByRole("status")).toHaveText("12 photos");
  await expect(guessButtons(page)).toHaveText(["Show more"]);

  // The second dozen has 2 possible matches; its 10 weak ones stay hidden.
  await guessButtons(page).click();
  await expect(guessTiles(page)).toHaveCount(14);
  await expect(guesses(page).getByText("Weak match", { exact: true })).toHaveCount(0);
  await expect(guesses(page).getByRole("status")).toHaveText("14 photos");
  await expect(guessButtons(page)).toHaveText(["Show weak matches"]);
  await expect(guessButtons(page)).toBeFocused();

  // They are here already, so showing them asks for nothing.
  const searches = service.guessSearches.length;
  await page.keyboard.press("Enter");
  await expect(guessTiles(page)).toHaveCount(24);
  expect(service.guessSearches.length).toBe(searches);
  expect(await idsOf(guesses(page))).toEqual(guessed.slice(0, 24));
  await expect(guessTiles(page).nth(14)).toHaveAccessibleName(/Weak match/);
  await expect(guesses(page).getByRole("status")).toHaveText("14 photos and 10 weak matches");
  await expect(guessButtons(page)).toHaveText(["Show more weak matches"]);
  await page.keyboard.press("Enter");
  await expect(guessTiles(page)).toHaveCount(30);
  await expect(guessButtons(page)).toBeHidden();
  await expect(guesses(page).locator("p:focus")).toHaveText("14 photos and 16 weak matches");

  // Another text hides them again.
  await field(page).fill("hill");
  await expect(guesses(page).getByRole("status")).toHaveText("12 photos");
  await expect(guessTiles(page)).toHaveCount(12);
});

for (const search of ["?q=lake", "?q=lake&album=one", "?q=lake+OR+boat"]) {
  test(`only weak matches are said to be weak and can be shown: ${search}`, async ({ page }) => {
    const service = await signIn(page);
    service.guesses = true;
    service.matches = [0, 0];
    await page.goto(`${origin}/search${search}`);
    await expect(guesses(page).getByRole("status")).toContainText("Only weak matches found");
    await expect(guessTiles(page)).toHaveCount(0);
    await expect(guessButtons(page)).toHaveText(["Show weak matches"]);
    await guessButtons(page).click();
    await expect(guessTiles(page)).toHaveCount(12);
    await expect(guesses(page).getByRole("status")).toContainText("12 weak matches");
    await expect(guessButtons(page)).toHaveText(["Show more weak matches"]);
  });
}

test("weak matches that are not here yet come with the first press", async ({ page }) => {
  const service = await signIn(page);
  service.guesses = true;
  service.matches = [0, 12];
  await page.goto(`${origin}/search?q=lake`);
  await expect(guesses(page).getByRole("status")).toHaveText("12 photos, no strong matches");
  await guessButtons(page).getByText("Show weak matches").click();
  await expect(guessTiles(page)).toHaveCount(24);
  await expect(guesses(page).getByRole("status")).toHaveText("12 photos and 12 weak matches");
});

test("the viewer leaves hidden weak matches out, and shown ones stay after a return and a reload", async ({ page }) => {
  const service = await signIn(page);
  service.guesses = true;
  service.matches = [1, 1];
  await page.goto(`${origin}/search?q=lake`);
  await guessTiles(page).nth(1).click();
  await expect(inViewer(page)).toContainText(`${guessed[1].slice(1)}.jpg`);
  await expect(page.getByRole("button", { name: /^Photo \d+ of 2$/ })).toHaveCount(2);
  await page.keyboard.press("Escape");
  await expect(guessTiles(page)).toHaveCount(2);

  await guessButtons(page).click();
  await expect(guessTiles(page)).toHaveCount(12);
  await page.getByRole("navigation").getByRole("button", { name: "All albums" }).click();
  await expect(field(page)).toHaveCount(0);
  await page.goBack();
  await expect(guessTiles(page)).toHaveCount(12);

  await guessTiles(page).nth(5).click();
  await expect(inViewer(page)).toContainText(`${guessed[5].slice(1)}.jpg`);
  await page.reload();
  await expect(inViewer(page)).toContainText(`${guessed[5].slice(1)}.jpg`);
  await viewerButton(page, "Next photo").click();
  await expect(inViewer(page)).toContainText(`${guessed[6].slice(1)}.jpg`);
});

test("the viewer keeps the order of the guesses and leads back to them", async ({ page }) => {
  const service = await signIn(page);
  service.guesses = true;
  await page.goto(`${origin}/search?q=hill`);
  await expect(guesses(page).locator("[data-photo-id]")).toHaveCount(12);
  await expectLastResult(page, "p198");
  // This photo is also among the results.
  const both = guessed[1];
  await guesses(page).getByRole("button", { name: "Show more" }).click();
  await expect(guesses(page).locator("[data-photo-id]")).toHaveCount(24);
  await guesses(page).locator(`[data-photo-id="${guessed[0]}"]`).click();
  await expect(inViewer(page)).toContainText(`${guessed[0].slice(1)}.jpg`);
  await viewerButton(page, "Next photo").click();
  await expect(inViewer(page)).toContainText(`${both.slice(1)}.jpg`);
  await viewerButton(page, "Next photo").click();
  await expect(inViewer(page)).toContainText(`${guessed[2].slice(1)}.jpg`);
  await page.keyboard.press("Escape");
  await expect(page.locator("dialog.viewer")).toHaveCount(0);
  await expect(guesses(page).locator(`[data-photo-id="${guessed[2]}"]`)).toBeFocused();

  // Another page and back leads to the same place, without another search.
  const searches = service.guessSearches.length;
  const top = () => guesses(page).locator(`[data-photo-id="${guessed[2]}"]`).evaluate((button) => button.getBoundingClientRect().top);
  const before = await top();
  await page.getByRole("navigation").getByRole("button", { name: "All albums" }).click();
  await expect(field(page)).toHaveCount(0);
  await page.goBack();
  await expect(guesses(page).locator("[data-photo-id]")).toHaveCount(24);
  expect(Math.abs(await top() - before)).toBeLessThan(3);
  expect(service.guessSearches.length).toBe(searches);

  // A reload opens the same guess again, also from the second dozen.
  await guesses(page).locator(`[data-photo-id="${guessed[14]}"]`).click();
  await expect(inViewer(page)).toContainText(`${guessed[14].slice(1)}.jpg`);
  await page.reload();
  await expect(inViewer(page)).toContainText(`${guessed[14].slice(1)}.jpg`);
  await viewerButton(page, "Next photo").click();
  await expect(inViewer(page)).toContainText(`${guessed[15].slice(1)}.jpg`);
});

test("a service without search keeps the album search of before", async ({ page }) => {
  const service = await signIn(page, false);
  await page.goto(origin);
  await page.getByLabel("Search albums").fill("gar");
  await expect(page.locator(".gallery-content").getByRole("button", { name: /Garden/ })).toBeVisible();
  await expect(page.locator(".gallery-content").getByRole("button", { name: /Trip/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Search", exact: true })).toHaveCount(0);
  expect(service.searches).toEqual([]);
});

test("the person filter names the album, keeps its name after a refresh and goes away with the album", async ({ page }) => {
  await page.goto(origin);
  await page.locator("#demo-login").click();
  await page.locator(".page-header").getByRole("button", { name: "Search", exact: true }).click();
  await page.getByRole("button", { name: "Filters" }).click();
  const person = page.getByLabel("Person in the photo");
  const album = page.getByRole("combobox", { name: "Album" });
  await expect(person.locator("option")).toHaveText(
    ["Any person", "Grandma Ida (Sample weekend)", "Luka (Sample weekend)", "Nora (Autumn in Šarac)", "Nora (Sample weekend)", "Victoria (Sprite Fright)"]);
  await person.selectOption("Nora (Autumn in Šarac)");
  await expect(labels(page)).toHaveText(["Person: Nora (Autumn in Šarac)"]);
  await expect(status(page)).toHaveText("1 photo from 1 album", visible);
  await album.selectOption("Autumn in Šarac");
  await expect(labels(page)).toHaveText(["Album: Autumn in Šarac", "Person: Nora"]);
  await expect(person.locator("option")).toHaveText(["Any person", "Nora"]);
  await album.selectOption("Sample weekend");
  await expect(labels(page)).toHaveText(["Album: Sample weekend"]);
  await expect(person).toHaveValue("");
});

test("an address with a person gets its name from the service, which older services do not know", async ({ page }) => {
  await signIn(page);
  await page.goto(`${origin}/search?person=p1`);
  await expect(labels(page)).toHaveText(["One person"]);
  await page.getByRole("button", { name: "Filters" }).click();
  await expect(page.getByLabel("Added by")).toBeVisible();
  await expect(page.getByLabel("Person in the photo")).toHaveCount(0);
  await page.context().route("**/api/search?**choices**", (route) => route.fulfill({ json: {
    tags: [], cameras: [], uploaders: [], people: [{ id: "p1", name: "Ida", albumId: "two" }], checked: 300, cursor: null,
  } }));
  await page.reload();
  await expect(labels(page)).toHaveText(["Person: Ida (Garden)"]);
});

test("a connected person stays selected and uses the name of the chosen album", async ({ page }) => {
  await signIn(page);
  const albums = [
    {
      id: "one", title: "Trip", description: "", location: "", date: "", role: "Reader", photoCount: 1,
      coverPhotoId: null, etag: "v1", faces: { nameLength: 80 },
    },
    {
      id: "two", title: "Garden", description: "", location: "", date: "", role: "Reader", photoCount: 1,
      coverPhotoId: null, etag: "v1", faces: { nameLength: 80 },
    },
  ];
  await page.context().route("**/api/albums**", (route) => {
    const path = new URL(route.request().url()).pathname;
    return path === "/api/albums"
      ? route.fulfill({ json: { items: albums, cursor: null, canCreate: true, search: true } })
      : route.fallback();
  });
  await page.context().route("**/api/search**", (route) => {
    const params = new URL(route.request().url()).searchParams;
    const only = params.get("album") ?? "";
    const people = [{
      id: "shared", name: "Nora", albumId: "one",
      people: [
        { id: "n1", name: "Nora", albumId: "one", photoCount: 1 },
        { id: "n2", name: "Mum", albumId: "two", photoCount: 1 },
      ],
    }];
    if (params.get("choices")) {
      return route.fulfill({ json: {
        tags: [], cameras: [], uploaders: [],
        people: only ? [{
          id: only === "one" ? "n1" : "n2", name: only === "one" ? "Nora" : "Mum", albumId: only,
          groupId: "shared", people: people[0].people,
        }] : people,
        cursor: null, checked: 2,
      } });
    }
    const items = [
      { id: "one-photo", name: "One.jpg", albumId: "one", albumTitle: "Trip" },
      { id: "two-photo", name: "Two.jpg", albumId: "two", albumTitle: "Garden" },
    ].filter(({ albumId }) => !only || albumId === only).map((photo) => ({
      ...photo, caption: "", tags: [], favorite: false, dates: { captured: "2025-01-01" },
    }));
    return route.fulfill({ json: { items, checked: 2, cursor: null } });
  });
  await page.goto(origin);
  await page.locator(".page-header").getByRole("button", { name: "Search", exact: true }).click();
  await page.getByRole("button", { name: "Filters" }).click();
  const person = page.getByLabel("Person in the photo");
  const album = page.getByRole("combobox", { name: "Album" });
  await person.selectOption("Nora");
  await expect(labels(page)).toHaveText(["Person: Nora"]);
  await expect(status(page)).toHaveText("2 photos from 2 albums", visible);
  await album.selectOption("Garden");
  await expect(labels(page)).toHaveText(["Album: Garden", "Person: Mum"]);
  await expect(person.locator("option")).toHaveText(["Any person", "Mum"]);
  await expect(person).toHaveValue("n2");
  await expect(status(page)).toHaveText("1 photo from 1 album", visible);
  await album.selectOption("Trip");
  await expect(labels(page)).toHaveText(["Album: Trip", "Person: Nora"]);
});

test("the demo searches its own albums from the keyboard, without the gallery service", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", (request) => {
    if (/\/api\/(albums|favorites|search)/.test(request.url())) requests.push(request.url());
  });
  // Some demo photos are from today in earlier years, so their dates move on.
  await page.clock.setFixedTime(new Date("2026-12-28T12:00:00"));
  // High enough for all photos to be on the page.
  await page.setViewportSize({ width: 1280, height: 2000 });
  await page.goto(origin);
  await page.locator("#demo-login").click();
  await page.locator(".page-header").getByRole("button", { name: "Search", exact: true }).press("Enter");
  await expect(field(page)).toBeFocused();
  await page.keyboard.type("sarac");
  await expect(status(page)).toHaveText("4 photos from 1 album", visible);
  await expect(page.locator(".search-albums")).toContainText("Autumn in Šarac");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Filters" })).toBeFocused();
  await page.keyboard.press("Enter");
  const alone = async (use: () => Promise<unknown>, names: string[]) => {
    await use();
    await expect(results(page).locator("img")).toHaveCount(names.length);
    for (const name of names) await expect(page.locator(".search-results").getByAltText(`${name}.svg`)).toBeVisible();
    await page.getByRole("list", { name: "Filters in use" }).getByRole("button").first().press("Enter");
    await expect(labels(page)).toHaveCount(0);
  };
  await field(page).fill("");
  await expect(page).toHaveURL(`${origin}/search`);
  const fog = "Lake in the fog";
  await alone(() => page.getByLabel("Tag").selectOption("Lake"), [fog, "Lakeside"]);
  await alone(() => page.getByLabel("Camera").selectOption("Samplecam One"), ["Road to Šarac", "Chestnut woods"]);
  await alone(() => page.getByLabel("Added by").selectOption("Luka Sample"), ["Evening walk", "Lakeside", fog]);
  await alone(() => page.getByLabel("Person in the photo").selectOption("Nora (Sample weekend)"),
    ["Morning hills", "Pine ridge", "Evening walk"]);
  await alone(() => page.getByLabel("Taken until").fill("2000-01-01"), ["Old postcard"]);
  await alone(() => page.getByLabel("Taken from").fill("2026-08-15"), ["Evening walk", "Lakeside", "Way home"]);
  await alone(() => page.getByLabel("Has a location").check(), ["Road to Šarac", "Chestnut woods", "Bridge at noon",
    "River bend", "Sandstone towers", "Harbor lights", "White cliffs", "Midnight sun", "First snow"]);
  await alone(() => page.getByLabel("My favorites").check(), ["Lakeside"]);
  await alone(() => page.getByRole("combobox", { name: "Album" }).selectOption("Autumn in Šarac"),
    ["Road to Šarac", "Chestnut woods", fog, "Vineyards"]);

  await page.getByLabel("Added by").selectOption("Luka Sample");
  await page.getByLabel("Tag").selectOption("Lake");
  await page.getByLabel("My favorites").check();
  await field(page).fill("colder");
  await expect(labels(page)).toHaveText(["Added by Luka Sample", "Tag: Lake", "My favorites"]);
  await expect(status(page)).toHaveText("1 photo from 1 album", visible);
  await results(page).press("Enter");
  await expect(inViewer(page)).toContainText("Lakeside.svg");
  await viewerButton(page, "Favorite").click();
  await expect(inViewer(page)).toContainText("Lakeside.svg");
  await page.keyboard.press("Escape");
  await expect(status(page)).toHaveText("No photos found", visible);
  expect(requests).toEqual([]);
});
