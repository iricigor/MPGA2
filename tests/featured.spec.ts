import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Browser, type Page } from "@playwright/test";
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

/** The page's own styles, which the sizes below depend on. */
const styles = readFileSync(new URL("../index.html", import.meta.url), "utf8").match(/<style>.*?<\/style>/s)![0];

const signedIn = (user: string) => `<!DOCTYPE html><html lang="en"><head>
  <meta name="viewport" content="width=device-width, initial-scale=1.0, interactive-widget=resizes-content" />
  <link rel="stylesheet" href="/appearance.css">${styles}</head><body class="gallery-open">
  <div id="api-health-position"><span id="api-health"></span></div><div id="gallery"></div>
  <script type="module">
    import { startGallery } from "/src/gallery.ts";
    import { createApiStore } from "/src/gallery-api.ts";
    const user = { id: "${user}", name: "${user}", email: "${user}@example.com", role: "Reader" };
    startGallery(document.querySelector("#gallery"), user, () => {}, createApiStore(user, async () => user.id));
  </script></body></html>`;

/** One service for every browser and account of a test. */
function newService() {
  const album = (id: string, title: string, more = {}) => ({ id, title, description: "", location: "", date: "", createdAt: "2024-05-01T10:00:00.000Z",
    role: "Reader" as string | null, photoCount: 3, coverPhotoId: "cover", etag: "v1", ...more });
  return {
    albums: [
      album("trip", "Trip", { date: "2023-08", location: "Alps" }),
      album("garden", "Garden", { date: "2022-05", photoCount: 1 }),
      album("bare", "An album with quite a long title and Donaudampfschifffahrtsgesellschaftskapitänsmützen", { createdAt: undefined, photoCount: 0, coverPhotoId: null }),
    ],
    choices: {} as Record<string, string | null>,
    calls: [] as string[],
    /** Whether the album list comes without the choice, and whether requests for the choice fail. */
    unread: false,
    failing: false,
    old: false,
    brokenCovers: false,
  };
}

async function signIn(browser: Browser, service: ReturnType<typeof newService>, user = "bob", options = {}): Promise<Page> {
  const context = await browser.newContext(options);
  const visible = (id?: string | null) => service.albums.find((album) => album.id === id);
  await context.route((url) => url.origin === origin && (url.pathname === "/" || url.pathname.startsWith("/albums/")),
    (route) => route.fulfill({ contentType: "text/html", body: signedIn(user) }));
  await context.route("**/api/featured", (route) => {
    const request = route.request();
    const account = request.headers().authorization.slice("Bearer ".length);
    service.calls.push([request.method(), account, request.postDataJSON()?.albumId].filter(Boolean).join(" "));
    if (service.failing) return route.fulfill({ status: 503, json: { error: "The gallery is not available right now." } });
    if (request.method() !== "GET") service.choices[account] = request.method() === "PUT" ? request.postDataJSON().albumId : null;
    if (request.method() === "DELETE") return route.fulfill({ status: 204 });
    return route.fulfill({ json: { albumId: visible(service.choices[account])?.id ?? null } });
  });
  await context.route("**/api/albums**", (route) => {
    const account = route.request().headers().authorization.slice("Bearer ".length);
    const path = new URL(route.request().url()).pathname.slice("/api/albums".length);
    if (!path) {
      return route.fulfill({ json: { items: service.albums, cursor: null, canCreate: false,
        ...(!service.old && { featured: service.unread ? {} : { albumId: visible(service.choices[account])?.id ?? null } }) } });
    }
    const [, id, resource] = path.split("/");
    if (!visible(id)) return route.fulfill({ status: 404, json: { error: "The album does not exist." } });
    if (!resource) return route.fulfill({ json: visible(id)! });
    if (path.endsWith("/photos") || path.endsWith("/users")) return route.fulfill({ json: { items: [], cursor: null } });
    if (service.brokenCovers) return route.fulfill({ status: 404, json: { error: "The photo does not exist." } });
    return route.fulfill({ json: { url: `https://test.blob.core.windows.net${path}`, expiresOn: new Date(Date.now() + 300_000) } });
  });
  await context.route("https://test.blob.core.windows.net/**", (route) =>
    route.fulfill({ path: fileURLToPath(new URL("../public/favicon-16.png", import.meta.url)) }));
  const page = await context.newPage();
  await page.goto(origin);
  await expect(page.locator(".albums-toolbar")).toBeVisible();
  return page;
}

const banner = (page: Page) => page.getByRole("region", { name: "Featured album" });
const row = (page: Page, title: string) => page.locator(".album-results li").filter({ hasText: title });
const titles = (page: Page) => page.locator(".album-results .album-title").allTextContents();

// The identical fixture at 9a3481d, before header compaction.
for (const [width, height, previousRowTop, bannerHeight] of [[1846, 880, 646.09375, 330], [1280, 800, 574.984375, 268.796875]]) {
  test(`the compact collection header leaves room for photography at ${width}px`, async ({ browser }, testInfo) => {
    const service = newService();
    service.choices.bob = "trip";
    const page = await signIn(browser, service, "bob", { viewport: { width, height } });
    await page.evaluate(() => document.fonts.ready);
    const header = page.locator(".albums-header");
    const heading = page.getByRole("heading", { level: 1, name: "All albums", exact: true });
    await expect(heading).toHaveCount(1);
    const geometry = await page.evaluate(() => Object.fromEntries(
      [".albums-header", ".featured-banner", ".album-results li"].map((selector) => {
        const { x, y, width, height } = document.querySelector(selector)!.getBoundingClientRect();
        return [selector, { x, y, width, height }];
      })));
    await testInfo.attach("collection geometry", { body: JSON.stringify(geometry), contentType: "application/json" });
    await page.screenshot({ path: testInfo.outputPath("collection.png") });
    expect(previousRowTop - geometry[".album-results li"].y).toBeGreaterThanOrEqual(64);
    expect(geometry[".featured-banner"].height).toBeCloseTo(bannerHeight, 1);
    expect(geometry[".albums-header"].height).toBeLessThanOrEqual(72);
    expect((await heading.boundingBox())!.width).toBeLessThanOrEqual(1);
    await expect(header.locator(".albums-summary")).toHaveText("3 albums · 4 photos");
    await expect(header.getByRole("button", { name: "Create album" })).toBeDisabled();
    await heading.focus();
    await expect(heading).toBeFocused();
    expect(await page.evaluate(() => window.scrollY)).toBe(0);

    await page.getByRole("button", { name: "Menu", exact: true }).click();
    await expect(page.locator("#gallery")).toHaveClass(/sidebar-hidden/);
    expect((await heading.boundingBox())!.width).toBeGreaterThan(1);
    expect(parseFloat(await heading.evaluate((element) => getComputedStyle(element).fontSize))).toBeLessThanOrEqual(24);
  });
}

for (const [width, colorScheme] of [[320, "dark"], [1280, "light"]] as const) {
  test(`collection badges keep exceptional access and state, not routine Admin labels, at ${width}px`, async ({ browser }) => {
    const service = newService();
    Object.assign(service.albums[0], { role: "Admin", newActivity: true });
    Object.assign(service.albums[1], { role: "Contributor", newActivity: true });
    Object.assign(service.albums[2], { newActivity: true });
    service.albums.push({ ...service.albums[0], id: "closed", title: "Not shared", role: null });
    service.choices.bob = "trip";
    const page = await signIn(browser, service, "bob", { viewport: { width, height: 800 }, colorScheme, reducedMotion: "reduce" });
    const collection = page.locator(".album-results");
    const card = (id: string) => collection.locator(`[data-album-id="${id}"]`);

    // This is a collection-only display rule, not a change to membership or shared renderers.
    for (const layout of ["List", "Grid", "Timeline"]) {
      await page.locator(".albums-toolbar").getByRole("radio", { name: layout, exact: true }).check();
      await expect(card("trip").locator(".album-role")).toHaveCount(0);
      await expect(card("garden").locator(".album-role")).toHaveText("Contributor");
      await expect(card("bare").locator(".album-role")).toHaveText("Reader");
      for (const id of ["garden", "bare"]) await expect(card(id).locator(".album-role")).toBeVisible();
      for (const id of ["trip", "garden", "bare"]) {
        await expect(card(id).locator(".activity-mark")).toBeVisible();
        await expect(card(id)).toHaveAccessibleName(/New activity/);
      }
      await expect(row(page, "Trip").getByRole("button", { name: "Remove from featured" })).toHaveClass(/is-featured/);
      await expect(banner(page).getByRole("heading", { name: "Trip" })).toBeVisible();
      await expect(card("closed")).toHaveText("Not sharedNot a member · title only");
      await expect(card("closed").locator(".album-role, .activity-mark, .album-pile, img")).toHaveCount(0);
      await expect(card("closed").locator("..").getByRole("button")).toHaveCount(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }

    await card("trip").press("Enter");
    await expect(page.locator(".album-facts")).toContainText("Admin");
    await expect(page.getByRole("button", { name: "Add photos", exact: true })).toBeVisible();
    await page.context().close();
  });
}

test("unknown roles stay unlabelled and standalone album renderers retain Admin badges", async ({ page }) => {
  await page.goto(`${origin}/privacy.html`);
  await page.evaluate(async () => {
    const load = (path: string) => import(path);
    const { albumRow, albumTile, createAlbumsView } = await load("/src/albums-view.ts");
    const album = { id: "unknown", title: "Unknown access", description: "", location: "", date: "", photos: [], users: [] };
    const cover = () => document.createElement("span");
    const collection = createAlbumsView({
      albums: () => [album], state: { query: "" }, hasSearch: false, canCreate: false,
      roleOf: () => undefined, cover, onOpen: () => {}, onCopyLink: () => {}, onCreate: () => {},
    });
    const standalone = document.createElement("div");
    standalone.id = "standalone";
    const admin = { ...album, id: "admin", role: "Admin" };
    standalone.append(albumRow(admin, cover(), () => {}), albumTile(admin, cover(), () => {}));
    document.body.replaceChildren(...collection.nodes, standalone);
  });
  for (const layout of ["List", "Grid", "Timeline"]) {
    await page.getByRole("radio", { name: layout, exact: true }).check();
    await expect(page.locator('.album-results [data-album-id="unknown"]')).toBeVisible();
    await expect(page.locator(".album-results .album-role")).toHaveCount(0);
  }
  await expect(page.locator("#standalone .album-role")).toHaveText(["Admin", "Admin"]);
});

for (const mobile of [false, true]) {
  for (const colorScheme of ["light", "dark"] as const) {
    test(`the compact pin has its own top-right hit area (${mobile ? "phone" : "desktop"}, ${colorScheme})`, async ({ browser }) => {
      const service = newService();
      service.choices.bob = "trip";
      const page = await signIn(browser, service, "bob", {
        viewport: mobile ? { width: 320, height: 640 } : { width: 1280, height: 900 },
        hasTouch: mobile, isMobile: mobile, colorScheme,
      });
      const remove = banner(page).getByRole("button", { name: "Remove from featured", exact: true });
      await expect(remove).toBeVisible();
      await expect(remove).toHaveAttribute("title", "Remove from featured");
      await expect(remove).toHaveAccessibleDescription("Trip");
      await expect(remove).toHaveText("");
      await expect(remove.locator("svg[aria-hidden=true]")).toHaveCount(1);
      await remove.scrollIntoViewIfNeeded();
      const box = (await remove.boundingBox())!;
      const frame = (await banner(page).locator(".featured-banner").boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.width).toBeLessThanOrEqual(48);
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeLessThanOrEqual(48);
      expect(box.y - frame.y).toBeGreaterThanOrEqual(5);
      expect(box.y - frame.y).toBeLessThanOrEqual(20);
      expect(frame.x + frame.width - box.x - box.width).toBeGreaterThanOrEqual(5);
      expect(frame.x + frame.width - box.x - box.width).toBeLessThanOrEqual(20);
      expect(await remove.evaluate((button) => {
        const { left, top, width, height } = button.getBoundingClientRect();
        return [[1, 1], [width - 1, 1], [1, height - 1], [width - 1, height - 1], [width / 2, height / 2]]
          .every(([x, y]) => document.elementFromPoint(left + x, top + y)?.closest("button") === button);
      })).toBe(true);

      // The stretched primary target still opens the banner without changing the preference.
      const background = { x: 8, y: frame.height / 2 };
      if (mobile) await banner(page).locator(".featured-banner").tap({ position: background });
      else await banner(page).locator(".featured-banner").click({ position: background });
      await expect(page).toHaveURL(`${origin}/albums/trip`);
      expect(service.calls).toEqual([]);
      expect(service.choices.bob).toBe("trip");
      await page.goBack();
      await expect(remove).toBeVisible();
      // Exercise the edge of the target, not just its visible icon.
      if (mobile) await remove.tap({ position: { x: 1, y: 1 } });
      else await remove.click({ position: { x: 1, y: 1 } });
      await expect(banner(page)).toHaveCount(0);
      await expect(page).toHaveURL(`${origin}/`);
      await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
      expect(service.calls).toEqual(["DELETE bob"]);
      expect(service.choices.bob).toBeNull();
    });
  }
}

for (const key of ["Enter", "Space"]) {
  test(`the pin follows Open album in keyboard order and removes with ${key}`, async ({ browser }) => {
    const service = newService();
    service.choices.bob = "trip";
    const page = await signIn(browser, service);
    await banner(page).getByRole("button", { name: "Open album" }).focus();
    await page.keyboard.press("Tab");
    const remove = banner(page).getByRole("button", { name: "Remove from featured" });
    await expect(remove).toBeFocused();
    expect(await remove.evaluate((button) => {
      const style = getComputedStyle(button);
      return button.matches(":focus-visible") && style.outlineStyle !== "none" && parseFloat(style.outlineWidth) >= 2;
    })).toBe(true);
    await page.keyboard.press(key);
    await expect(banner(page)).toHaveCount(0);
    await expect(page).toHaveURL(`${origin}/`);
    await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
    expect(service.calls).toEqual(["DELETE bob"]);
  });
}

test("the pin prevents duplicate removals while busy and keeps the choice and focus after failure", async ({ browser }) => {
  const service = newService();
  service.choices.bob = "trip";
  const page = await signIn(browser, service);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  let deletes = 0;
  await page.route("**/api/featured", async (route) => {
    if (route.request().method() !== "DELETE") return route.fallback();
    deletes++;
    await pending;
    await route.fulfill({ status: 503, json: { error: "The gallery is not available right now." } });
  });
  const remove = banner(page).getByRole("button", { name: "Remove from featured" });
  await remove.click();
  await expect(remove).toHaveAttribute("aria-busy", "true");
  await remove.click();
  await remove.press("Enter");
  await remove.press("Space");
  await expect(banner(page).getByRole("heading")).toHaveText("Trip");
  await expect(page).toHaveURL(`${origin}/`);
  expect(service.choices.bob).toBe("trip");
  release();
  await expect(page.getByText("Your featured album was not changed. The gallery is not available right now.")).toBeVisible();
  await expect(remove).not.toHaveAttribute("aria-busy");
  await expect(remove).toBeFocused();
  expect(deletes).toBe(1);
  expect(service.choices.bob).toBe("trip");
  await page.unroute("**/api/featured");
  await remove.press("Space");
  await expect(banner(page)).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
  expect(service.choices.bob).toBeNull();
});

test("a reader features, replaces and removes one album, and it follows the account to other browsers", async ({ browser }) => {
  const service = newService();
  const page = await signIn(browser, service);
  await expect(banner(page)).toHaveCount(0);
  const order = await titles(page);

  // The action follows the album in the tab order.
  await row(page, "Trip").locator(".album-row").focus();
  await page.keyboard.press("Tab");
  const pin = row(page, "Trip").getByRole("button", { name: "Feature album" });
  await expect(pin).toBeFocused();
  await expect(pin).toHaveAccessibleDescription("Trip");
  await page.keyboard.press("Enter");
  await expect(banner(page).getByRole("heading", { name: "Trip" })).toBeVisible();
  await expect(banner(page)).toContainText("August 2023 · Alps · 3 photos");
  await expect(banner(page).locator("img")).toHaveJSProperty("complete", true);
  await expect(row(page, "Trip").getByRole("button", { name: "Remove from featured" })).toBeFocused();
  expect(await titles(page)).toEqual(order);
  await page.reload();
  await expect(banner(page).getByRole("heading", { name: "Trip" })).toBeVisible();

  const [other, stranger] = [await signIn(browser, service), await signIn(browser, service, "eve")];
  await expect(banner(other).getByRole("heading", { name: "Trip" })).toBeVisible();
  await expect(banner(stranger)).toHaveCount(0);
  await other.locator(".albums-toolbar").getByRole("radio", { name: "Grid" }).check();
  await row(other, "Garden").locator(".album-tile").click();
  await other.getByRole("button", { name: "Feature album" }).click();
  await expect(other.getByText("“Garden” is now featured at the top of All albums. Only you see this.")).toBeVisible();
  await expect(other.getByRole("button", { name: "Remove from featured" })).toBeVisible();

  // The first browser learns of it when the page is opened again.
  await banner(page).getByRole("button", { name: "Open album" }).click();
  await expect(page).toHaveURL(`${origin}/albums/trip`);
  await page.goBack();
  await expect(banner(page).getByRole("heading")).toHaveText("Garden");
  await banner(page).getByRole("button", { name: "Remove from featured" }).press("Enter");
  await expect(banner(page)).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
  await expect(page.getByText("“Garden” is no longer featured. The album itself did not change.")).toBeVisible();
  await other.goto(origin);
  await expect(other.locator(".album-results")).toBeVisible();
  await expect(banner(other)).toHaveCount(0);
  expect(service.calls).toEqual(["PUT bob trip", "PUT bob garden", "DELETE bob"]);
});

test("a featured album that was lost shows nothing of itself, and returns with the access", async ({ browser }) => {
  const service = newService();
  service.choices.bob = "garden";
  const page = await signIn(browser, service);
  await expect(banner(page).getByRole("heading", { name: "Garden" })).toBeVisible();
  const [garden] = service.albums.splice(1, 1);
  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  await page.reload();
  await expect(row(page, "Trip")).toBeVisible();
  await expect(banner(page)).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText("Garden");
  expect(requests.filter((url) => url.includes("garden"))).toEqual([]);
  service.albums.push(garden);
  await page.reload();
  await expect(banner(page).getByRole("heading", { name: "Garden" })).toBeVisible();
});

test("a choice that cannot be read or saved is reported, can be retried and leaves the albums usable", async ({ browser }) => {
  const service = Object.assign(newService(), { unread: true, failing: true });
  service.choices.bob = "trip";
  const page = await signIn(browser, service);
  await expect(banner(page)).toContainText("Your featured album could not be loaded. The albums below are not affected.");
  await expect(page.locator(".album-results li")).toHaveCount(3);
  const retry = banner(page).getByRole("button", { name: "Try again" });
  await retry.press("Enter");
  await expect(page.getByText("The gallery is not available right now.")).toBeVisible();
  await expect(retry).toBeFocused();
  service.failing = false;
  await retry.press("Enter");
  await expect(banner(page).getByRole("heading", { name: "Trip" })).toBeVisible();
  await expect(banner(page).getByRole("button", { name: "Open album" })).toBeFocused();
  await expect(row(page, "Trip").getByRole("button", { name: "Remove from featured" })).toBeVisible();

  service.failing = true;
  await row(page, "Garden").getByRole("button", { name: "Feature album" }).click();
  await expect(page.getByText("Your featured album was not changed. The gallery is not available right now.")).toBeVisible();
  await banner(page).getByRole("button", { name: "Remove from featured" }).click();
  await expect(banner(page).getByRole("heading", { name: "Trip" })).toBeVisible();
  service.failing = false;
  await row(page, "Garden").getByRole("button", { name: "Feature album" }).click();
  await expect(banner(page).getByRole("heading", { name: "Garden" })).toBeVisible();
});

for (const width of [320, 1280]) {
  test(`retrying an empty featured choice restores focus to All albums at ${width}px`, async ({ browser }) => {
    const service = Object.assign(newService(), { unread: true, failing: true });
    const page = await signIn(browser, service, "bob", { viewport: { width, height: 800 } });
    const retry = banner(page).getByRole("button", { name: "Try again" });
    await expect(retry).toBeVisible();
    service.failing = false;
    await retry.press("Enter");
    await expect(banner(page)).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1 })).toHaveAccessibleName("All albums");
    await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  });
}

test("on a phone the banner holds a long title, and a missing cover, date or photo is not made up", async ({ browser }) => {
  const service = newService();
  service.choices.bob = "bare";
  const page = await signIn(browser, service, "bob", { viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true });
  await expect(banner(page).locator(".featured-facts")).toHaveText("No photos");
  await expect(banner(page).locator("img")).toHaveCount(0);
  await expect(banner(page).locator(".album-cover")).toHaveText("");
  await expect(banner(page).locator(".album-cover[aria-hidden=true] svg[aria-hidden=true]")).toHaveCount(1);
  expect(await banner(page).evaluate((element) => {
    const picture = element.querySelector(".is-empty svg")!.getBoundingClientRect();
    return [...element.querySelectorAll(".featured-text > *, .featured-remove")].every((part) => {
      const box = part.getBoundingClientRect();
      return picture.right <= box.left || picture.left >= box.right || picture.bottom <= box.top || picture.top >= box.bottom;
    });
  })).toBe(true);
  const inside = await banner(page).evaluate((element) => {
    const box = element.getBoundingClientRect();
    return document.documentElement.scrollWidth <= innerWidth && [...element.querySelectorAll(".featured-banner :is(h2, .featured-facts, button)")].every((part) => {
      const { left, right, top, bottom } = part.getBoundingClientRect();
      return left >= box.left && right <= box.right && top >= box.top && bottom <= box.bottom && part.scrollWidth <= part.clientWidth + 1;
    });
  });
  expect(inside).toBe(true);
  for (const name of ["Open album", "Remove from featured"]) {
    expect((await banner(page).getByRole("button", { name }).boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }

  service.brokenCovers = true;
  await row(page, "Trip").getByRole("button", { name: "Feature album" }).tap();
  await expect(banner(page)).toContainText("Cover unavailable");
  await expect(banner(page).getByRole("heading", { name: "Trip" })).toBeVisible();
  await banner(page).getByRole("button", { name: "Open album" }).tap();
  await expect(page).toHaveURL(`${origin}/albums/trip`);
});

for (const width of [360, 1280]) {
  for (const colorScheme of ["light", "dark"] as const) {
    test(`six empty-cover icons stay assigned across layouts and reloads at ${width}px in ${colorScheme}`, async ({ browser }) => {
      const service = newService();
      const template = service.albums[2];
      service.albums = Array.from({ length: 7 }, (_, index) => ({
        ...template, id: `empty-${index}`, title: `Plans ${7 - index}`, date: `202${index}-05`,
      }));
      service.choices.bob = "empty-5";
      const page = await signIn(browser, service, "bob", {
        viewport: { width, height: 900 }, colorScheme, reducedMotion: "reduce",
      });
      const expected = ["empty-frames", "empty-book", "empty-picture", "empty-camera", "empty-film", "people", "empty-frames"];
      const card = (index: number) => page.locator(`.album-results [data-album-id="empty-${index}"]`);
      const assertIcons = async () => {
        for (const [index, name] of expected.entries()) {
          await expect(card(index).locator(".is-empty")).toHaveAttribute("data-empty-icon", name);
          await expect(card(index)).toHaveAccessibleName(new RegExp(`Plans ${7 - index}.*No\\sphotos`));
          expect((await card(index).innerText()).replaceAll("\u00a0", " ").match(/No photos/g)).toHaveLength(1);
          await expect(card(index).locator(".album-pile")).not.toHaveClass(/is-pair|is-deep/);
          await expect(card(index).locator("button, img")).toHaveCount(0);
        }
        await expect(banner(page).locator(".is-empty")).toHaveAttribute("data-empty-icon", "people");
        expect((await banner(page).innerText()).replaceAll("\u00a0", " ").match(/No photos/g)).toHaveLength(1);
      };
      for (const layout of ["List", "Grid", "Timeline"]) {
        await page.locator(".albums-toolbar").getByRole("radio", { name: layout, exact: true }).check();
        await assertIcons();
        await page.getByLabel("Sort", { exact: true }).selectOption("oldest");
        await assertIcons();
      }
      await page.locator(".albums-toolbar").getByRole("radio", { name: "Grid", exact: true }).check();
      await page.getByLabel("Search albums", { exact: true }).fill("Plans 2");
      await expect(page.locator(".album-results [data-album-id]")).toHaveCount(1);
      await expect(card(5).locator(".is-empty")).toHaveAttribute("data-empty-icon", "people");
      await page.getByLabel("Search albums", { exact: true }).fill("");
      service.albums.reverse();
      service.albums.push({ ...template, id: "aaa-new", title: "New arrival" });
      await page.reload();
      await assertIcons();
      await expect(page.locator('[data-album-id="aaa-new"] .is-empty')).toHaveAttribute("data-empty-icon", "empty-book");
      await page.getByLabel("Search albums", { exact: true }).fill("Plans");
      for (let index = 0; index < 6; index++) {
        const cover = card(index).locator(".is-empty");
        await cover.scrollIntoViewIfNeeded();
        const picture = await cover.locator("svg").boundingBox();
        const title = await card(index).locator(".album-title").boundingBox();
        const frame = await cover.boundingBox();
        expect(picture!.y + picture!.height).toBeLessThan(title!.y);
        expect(picture!.x).toBeGreaterThan(frame!.x);
        expect(picture!.x + picture!.width).toBeLessThan(frame!.x + frame!.width);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      if (process.env.EMPTY_ALBUM_SCREENSHOTS) {
        await page.screenshot({ path: `${process.env.EMPTY_ALBUM_SCREENSHOTS}\\empty-${width}-${colorScheme}.png`, fullPage: true });
      }
      // Readers use the existing open workflow, not an upload control.
      await card(5).press("Enter");
      await expect(page).toHaveURL(`${origin}/albums/empty-5`);
      await expect(page.getByRole("button", { name: "Add photos", exact: true })).toHaveCount(0);
      await page.context().close();
    });
  }
}

test("empty covers replace stale links, recover after the first photo, and keep failed covers explicit across layouts", async ({ browser }) => {
  const service = newService();
  service.choices.bob = "bare";
  const page = await signIn(browser, service, "bob", { reducedMotion: "reduce" });
  const empty = () => page.locator('[data-album-id="bare"] .is-empty');
  const assigned = await empty().getAttribute("data-empty-icon");
  // Loading the album on entry updates the store; returning uses the normal collection render.
  const revisit = async () => {
    await page.locator('[data-album-id="bare"]').press("Enter");
    await expect(page).toHaveURL(`${origin}/albums/bare`);
    await expect(page.locator("h1")).toHaveText(service.albums[2].title);
    await expect(page.getByRole("button", { name: "Copy link", exact: true })).toBeVisible();
    await page.goBack();
    await expect(page.locator(".albums-toolbar")).toBeVisible();
  };
  service.albums[2].photoCount = 1;
  await revisit();
  await expect(page.locator('[data-album-id="bare"] .album-cover')).toHaveText("Cover unavailable");
  await expect(banner(page).locator(".album-cover")).toHaveText("Cover unavailable");
  Object.assign(service.albums[2], { coverPhotoId: "cover" });
  await revisit();
  await expect(page.locator('[data-album-id="bare"] img')).toBeVisible();
  await expect(banner(page).locator("img")).toBeVisible();
  service.albums[2].photoCount = 0;
  await revisit();
  await expect(empty()).toHaveAttribute("data-empty-icon", assigned!);
  await expect(banner(page).locator(".is-empty")).toHaveAttribute("data-empty-icon", assigned!);
  await expect(page.locator('[data-album-id="bare"] img')).toHaveCount(0);

  service.brokenCovers = true;
  await page.reload();
  for (const layout of ["Grid", "Timeline", "List"]) {
    await page.locator(".albums-toolbar").getByRole("radio", { name: layout, exact: true }).check();
    await expect(page.locator('[data-album-id="trip"] .album-cover')).toHaveText("Cover unavailable");
    await expect(page.locator('[data-album-id="trip"] .is-empty')).toHaveCount(0);
  }
  await page.context().close();
});

test("cached collection and featured covers refresh when only the server photo count changes", async ({ page }) => {
  await page.goto(`${origin}/privacy.html`);
  const states = await page.evaluate(async () => {
    const load = (path: string) => import(path);
    const { createAlbumsView } = await load("/src/albums-view.ts");
    const { createFeaturedAlbum } = await load("/src/featured-album.ts");
    const { createEmptyAlbumCover } = await load("/src/empty-album-cover.ts");
    const empty = createEmptyAlbumCover();
    let album = { id: "count-only", title: "Count only", date: "", description: "", location: "", photos: [], users: [], photoCount: 0 };
    const cover = () => album.photoCount ? Object.assign(document.createElement("span"), { textContent: "Cover unavailable" }) : empty(album.id, [album]);
    const collection = createAlbumsView({
      albums: () => [album], state: { query: "" }, hasSearch: false, canCreate: false,
      roleOf: () => "Reader", cover, onOpen: () => {}, onCopyLink: () => {}, onCreate: () => {},
    });
    const featured = createFeaturedAlbum({
      featured: () => album, cover, onOpen: () => {}, onRemove: () => {}, onRetry: async () => true,
    });
    document.body.replaceChildren(featured.element, ...collection.nodes);
    return [0, 1, 0].map((photoCount) => {
      album = { ...album, photoCount };
      collection.refresh();
      featured.refresh();
      return {
        empty: document.querySelectorAll(".is-empty").length,
        unavailable: document.body.textContent!.includes("Cover unavailable"),
        variants: [...document.querySelectorAll<HTMLElement>(".is-empty")].map((element) => element.dataset.emptyIcon),
      };
    });
  });
  expect(states[0].empty).toBe(2);
  expect(states[1]).toEqual({ empty: 0, unavailable: true, variants: [] });
  expect(states[2]).toEqual(states[0]);
});

test("an API that does not know featured albums yet leaves them out", async ({ browser }) => {
  const service = Object.assign(newService(), { old: true });
  const page = await signIn(browser, service);
  await expect(page.getByRole("button", { name: "Feature album" })).toHaveCount(0);
  await expect(banner(page)).toHaveCount(0);
  await row(page, "Trip").locator(".album-row").click();
  await expect(page.getByRole("button", { name: "Copy link" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Feature album" })).toHaveCount(0);
});

for (const width of [360, 1280]) {
  for (const colorScheme of ["light", "dark"] as const) {
    test(`resting album elevation stays outside the photo surfaces in ${colorScheme} at ${width}px`, async ({ browser }, testInfo) => {
      const service = newService();
      service.choices.bob = "trip";
      service.albums[1].photoCount = 2;
      const page = await signIn(browser, service, "bob", {
        viewport: { width, height: 900 }, colorScheme, reducedMotion: "reduce",
      });
      await page.context().route("https://test.blob.core.windows.net/**", (route) =>
        route.fulfill({ path: fileURLToPath(new URL("../public/demo/sprite-fright/all-five.webp", import.meta.url)) }));
      await page.reload();
      await page.evaluate(() => { document.documentElement.dataset.accent = "teal"; });
      await expect(banner(page).locator("img")).toBeVisible();
      await banner(page).locator("img").evaluate((image: HTMLImageElement) => image.decode());
      const panel = page.locator(".featured-banner");
      const edge = await panel.evaluate((element) => getComputedStyle(element, "::after").borderTopWidth);
      expect(edge).toBe("1px");
      const shadows: string[] = [];
      for (const layout of ["Grid", "Timeline"] as const) {
        await page.getByRole("radio", { name: layout, exact: true }).check();
        await expect(page.locator(".album-tile")).toHaveCount(3);
        for (const image of await page.locator(".album-tile img").all()) {
          await image.scrollIntoViewIfNeeded();
          await image.evaluate((image: HTMLImageElement) => image.decode());
        }
        await page.evaluate(() => scrollTo(0, 0));
        const card = row(page, "Trip").locator(".album-tile");
        await expect(card.locator(".album-frame")).toHaveCSS("box-shadow", "none");
        const shadow = await card.evaluate((element) => getComputedStyle(element).boxShadow);
        shadows.push(shadow);
        const surfaces = page.locator(".featured-album, .album-tile");
        const points = await surfaces.evaluateAll((elements) => elements.map((element) => {
          const box = element.getBoundingClientRect();
          return [3, 10].flatMap((below) => [0.25, 0.5, 0.75].map((across) => ({
            x: Math.round(box.x + box.width * across + scrollX), y: Math.ceil(box.bottom + scrollY) + below,
          })));
        }));
        await testInfo.attach(`${layout} rendered surfaces`, {
          body: JSON.stringify(await surfaces.evaluateAll((elements) => elements.map((element) => {
            const style = getComputedStyle(element);
            const ancestors = [];
            for (let parent = element.parentElement; parent; parent = parent.parentElement) {
              const style = getComputedStyle(parent);
              ancestors.push({ name: parent.className || parent.tagName, overflow: style.overflow, contain: style.contain });
            }
            return { className: element.className, shadow: style.boxShadow, radius: style.borderRadius, ancestors };
          })), null, 2), contentType: "application/json",
        });
        const capture = async (mode: string) => {
          const path = testInfo.outputPath(`${layout.toLowerCase()}-${mode}.png`);
          const shot = await page.screenshot({ path, fullPage: true, scale: "css" });
          await testInfo.attach(`${layout} ${mode}`, { path, contentType: "image/png" });
          return shot.toString("base64");
        };
        const raised = await capture("default");
        await surfaces.evaluateAll((elements) => elements.forEach((element) => (element as HTMLElement).style.boxShadow = "none"));
        const flat = await capture("disabled");
        await surfaces.evaluateAll((elements) => elements.forEach((element) => (element as HTMLElement).style.removeProperty("box-shadow")));
        await page.evaluate(() => { document.documentElement.dataset.albumShadows = "stronger"; });
        const strongShadow = await card.evaluate((element) => getComputedStyle(element).boxShadow);
        const stronger = await capture("stronger");
        await page.evaluate(() => { delete document.documentElement.dataset.albumShadows; });
        // Sample two bands under each surface, not a single changed pixel.
        const depth = await page.evaluate(async ({ raised, flat, stronger, points }) => {
          const pixels = async (picture: string) => {
            const image = new Image();
            image.src = `data:image/png;base64,${picture}`;
            await image.decode();
            const canvas = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height });
            const context = canvas.getContext("2d")!;
            context.drawImage(image, 0, 0);
            return points.map((surface) => surface.map(({ x, y }) => [...context.getImageData(x, y, 1, 1).data].slice(0, 3)));
          };
          const [withShadow, withoutShadow, strong] = await Promise.all([pixels(raised), pixels(flat), pixels(stronger)]);
          const difference = (a: number[][], b: number[][]) => [0, 3].map((start) =>
            a.slice(start, start + 3).reduce((sum, color, index) =>
              sum + Math.max(...color.map((channel, c) => channel - b[start + index][c])), 0) / 3);
          return withShadow.map((surface, index) => ({
            defaultDepth: difference(withoutShadow[index], surface),
            strongerDepth: difference(withoutShadow[index], strong[index]),
            strongerDifference: difference(surface, strong[index]),
          }));
        }, { raised, flat, stronger, points });
        await testInfo.attach(`${layout} painted depth`, { body: JSON.stringify(depth, null, 2), contentType: "application/json" });
        expect(strongShadow).not.toBe(shadow);
        for (const surface of depth) {
          expect(surface.defaultDepth[0]).toBeGreaterThanOrEqual(colorScheme === "light" ? 20 : 4);
          expect(surface.defaultDepth[1]).toBeGreaterThanOrEqual(colorScheme === "light" ? 10 : 2);
          for (const difference of surface.strongerDifference) expect(difference).toBeGreaterThanOrEqual(colorScheme === "light" ? 8 : 2);
        }
        await page.keyboard.press("Tab");
        await card.focus();
        await expect(card).toHaveCSS("outline-style", "solid");
        await expect(card).toHaveCSS("outline-width", "3px");
        await card.hover();
        await expect(card).toHaveCSS("box-shadow", shadow);
        await expect(card).toHaveCSS("transform", "none");
        await expect(card.locator("img")).toHaveCSS("transform", "none");
      }
      expect(shadows[0]).toBe(shadows[1]);
      await page.getByRole("radio", { name: "List", exact: true }).check();
      await page.evaluate(() => { document.documentElement.dataset.albumShadows = "stronger"; });
      await expect(row(page, "Trip").locator(".album-row")).toHaveCSS("box-shadow", "none");
      await row(page, "An album with quite a long title").getByRole("button", { name: "Feature album" }).click();
      await expect(panel.locator(".featured-facts")).toHaveText("No photos");
      await page.reload();
      await expect(panel.locator(".featured-facts")).toHaveText("No photos");
      await expect(panel.locator("img")).toHaveCount(0);
      await page.evaluate(() => scrollTo(0, 0));
      await page.screenshot({ path: testInfo.outputPath("empty-featured.png"), fullPage: true });
      await page.emulateMedia({ forcedColors: "active" });
      await expect(panel).toHaveCSS("border-top-width", "1px");
      await page.getByRole("radio", { name: "Grid", exact: true }).check();
      await expect(page.locator(".album-tile").first()).toHaveCSS("border-top-width", "1px");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.context().close();
    });
  }
}

test("the demo has a featured album of its own, next to On this day and without the gallery service", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", (request) => {
    if (/\/api\/(albums|featured)/.test(request.url())) requests.push(request.url());
  });
  const start = async () => {
    await page.goto(origin);
    await page.locator("#demo-login").click();
    await expect(page.locator(".albums-toolbar")).toBeVisible();
  };
  const memories = page.getByRole("region", { name: "On this day" });
  await start();
  await expect(memories).toBeVisible();
  await expect(banner(page)).toHaveCount(0);
  await row(page, "Sprite Fright").getByRole("button", { name: "Feature album" }).click();
  await expect(banner(page).getByRole("heading", { name: "Sprite Fright" })).toBeVisible();
  await expect(memories).toBeVisible();
  await memories.getByRole("button", { name: "Hide" }).click();
  await expect(banner(page).getByRole("heading", { name: "Sprite Fright" })).toBeVisible();
  const [toolbar, box] = [await page.locator(".albums-toolbar").boundingBox(), await banner(page).boundingBox()];
  expect(toolbar!.y - box!.y - box!.height).toBeGreaterThan(20);
  await start();
  await expect(banner(page)).toHaveCount(0);
  expect(requests).toEqual([]);
});
