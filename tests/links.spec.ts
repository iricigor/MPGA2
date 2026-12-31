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

// The real gallery and API client at every address, without a live authentication service.
const signedIn = `<!DOCTYPE html><html lang="en"><head><link rel="stylesheet" href="/appearance.css"></head><body>
  <div id="api-health-position"><span id="api-health"></span></div><div id="gallery"></div>
  <script type="module">
    import { startGallery } from "/src/gallery.ts";
    import { createApiStore } from "/src/gallery-api.ts";
    const user = { id: "user_bob", name: "Bob", email: "bob@example.com", role: "Reader" };
    startGallery(document.querySelector("#gallery"), user, () => {}, createApiStore(user, async () => "token"));
  </script></body></html>`;

/** Serves one album of three photos on two pages, and one that belongs to others. */
async function signIn(page: Page, alias?: string) {
  const service = { deleted: false, reads: [] as string[] };
  const album = { id: "one", title: "Trip", description: "", location: "", date: "", role: "Contributor",
    photoCount: 3, coverPhotoId: "first", etag: "v1", alias };
  const other = { id: "two", title: "Secret", role: null };
  const context = page.context();
  await context.route((url) => url.origin === origin && (url.pathname === "/" || /^\/(a|albums)\//.test(url.pathname)),
    (route) => route.fulfill({ contentType: "text/html", body: signedIn }));
  await context.route("**/api/a/*", (route) => {
    const path = new URL(route.request().url()).pathname;
    service.reads.push(path);
    if (path === `/api/a/${alias}` && !service.deleted) return route.fulfill({ json: { id: album.id } });
    return route.fulfill({ status: 404, json: { error: "Album not found." } });
  });
  await context.route("**/api/albums**", (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.slice("/api/albums".length);
    service.reads.push(path);
    if (!path) return route.fulfill({ json: { items: service.deleted ? [other] : [album, other], cursor: null, canCreate: true } });
    if (path === "/two") return route.fulfill({ json: other });
    if (service.deleted || !path.startsWith("/one")) return route.fulfill({ status: 404, json: { error: "Album not found." } });
    if (path === "/one") return route.fulfill({ json: album });
    if (path === "/one/users") return route.fulfill({ json: { items: [], cursor: null } });
    const photos = [{ id: "first", name: "Lake.jpg" }, { id: "second", name: "Hill.jpg" }, { id: "third", name: "Sea.jpg" }];
    if (path === "/one/photos") {
      return route.fulfill({ json: url.searchParams.get("cursor")
        ? { items: photos.slice(2), cursor: null } : { items: photos.slice(0, 2), cursor: "more" } });
    }
    const [, , , photoId, variant] = path.split("/");
    const photo = photos.find(({ id }) => id === photoId);
    if (!photo) return route.fulfill({ status: 404, json: { error: "Photo not found." } });
    if (!variant) return route.fulfill({ json: photo });
    return route.fulfill({ json: { url: `https://test.blob.core.windows.net${path}`, expiresOn: new Date(Date.now() + 300_000) } });
  });
  await context.route("https://test.blob.core.windows.net/**", (route) =>
    route.fulfill({ path: fileURLToPath(new URL("../public/favicon-16.png", import.meta.url)) }));
  return service;
}

const heading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name });
const caption = (page: Page) => page.locator("dialog.viewer .viewer-caption");

test("short album links open and copy without replacing UUID photo links", async ({ page }) => {
  const service = await signIn(page, "k7m4");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto(`${origin}/a/k7m4`);
  await expect(heading(page, "Trip")).toBeVisible();
  await expect(page).toHaveURL(`${origin}/a/k7m4`);
  expect(service.reads, "the list of albums has the short address already").not.toContain("/api/a/k7m4");
  expect(service.reads).toContain("/one/photos");
  await page.getByRole("button", { name: "Copy link" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`${origin}/a/k7m4`);
  await page.getByRole("button", { name: "People", exact: true }).click();
  await page.reload();
  await expect(page.getByRole("button", { name: "People", exact: true })).toHaveAttribute("aria-current", "page");
  await page.goto(`${origin}/albums/one/photos/third`);
  await expect(caption(page)).toContainText("Sea.jpg");
  await page.goto(`${origin}/a/xxxx`);
  await expect(heading(page, "Album not found")).toBeVisible();
});

test("a short link to an album that isn't in the list says why, and never replaces a page opened meanwhile", async ({ page }) => {
  const service = await signIn(page, "k7m4");
  const denied = "Your album role does not permit this action.";
  await page.context().route("**/api/a/hjkm", (route) => route.fulfill({ status: 403, json: { error: denied } }));
  await page.goto(`${origin}/a/hjkm`);
  await expect(page.locator(".gallery-status")).toHaveText(denied);
  await expect(page.locator(".gallery-content")).toContainText("This page could not be loaded. Nothing was changed.");

  service.deleted = true;
  await page.goto(`${origin}/a/k7m4`);
  await expect(heading(page, "Album not found")).toBeFocused();
  await expect(page).toHaveURL(`${origin}/a/k7m4`);
  service.deleted = false;

  // The list for the link is slow, and the person opens the settings.
  let answer!: () => void;
  const slow = new Promise<void>((resolve) => { answer = resolve; });
  await page.context().route("**/api/albums", async (route) => { await slow; await route.fallback(); }, { times: 1 });
  await page.goto(`${origin}/a/k7m4`);
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(heading(page, "Settings")).toBeFocused();
  service.reads.length = 0;
  answer();
  await expect.poll(() => service.reads).toContain("");
  await page.waitForTimeout(200);
  await expect(heading(page, "Settings")).toBeFocused();
  expect(service.reads, "the album isn't loaded any more").not.toContain("/one");
  await page.goBack();
  await expect(heading(page, "Trip")).toBeVisible();

  await page.context().route("**/api/{a,albums}{,/**}", (route) =>
    route.fulfill({ status: 403, json: { error: "Denied.", code: "no_membership" } }));
  await page.goto(`${origin}/a/k7m4`);
  await expect(heading(page, "You don't have access")).toBeVisible();
});

test("albums and photos open from their addresses, and the address follows the gallery", async ({ page }) => {
  await signIn(page);

  // The photo is on the second page of the album.
  await page.goto(`${origin}/albums/one/photos/third`);
  await expect(caption(page)).toContainText("Sea.jpg");
  await page.getByRole("button", { name: "Close" }).click();
  await expect(caption(page)).toHaveCount(0);
  await expect(page).toHaveURL(`${origin}/albums/one`);
  await expect(page.locator("[data-photo-id]")).toHaveCount(3);

  await page.goForward();
  await expect(caption(page)).toContainText("Sea.jpg");
  await page.reload();
  await expect(caption(page)).toHaveText("Sea.jpgPhoto 3 of 3 · Trip");
  await page.keyboard.press("ArrowRight");
  await expect(caption(page)).not.toContainText("Sea.jpg");
  await expect(page).toHaveURL(/\/albums\/one\/photos\/(first|second)$/);
  await page.goBack();
  await expect(caption(page)).toHaveCount(0);
  await expect(page).toHaveURL(`${origin}/albums/one`);

  await page.getByRole("button", { name: "People", exact: true }).click();
  await page.reload();
  await expect(page.getByRole("button", { name: "People", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page).toHaveURL(`${origin}/albums/one`);
  await page.getByRole("button", { name: "← All albums" }).click();
  await expect(heading(page, "All albums")).toBeFocused();
  await expect(page).toHaveURL(`${origin}/`);
  await page.locator(".gallery-content").getByRole("button", { name: "Trip" }).click();
  await page.getByAltText("Hill.jpg").click();
  await expect(page).toHaveURL(`${origin}/albums/one/photos/second`);

  const tab = await page.context().newPage();
  await tab.goto(page.url());
  await expect(caption(tab)).toContainText("Hill.jpg");
});

test("a link to something missing or private says so and leads back", async ({ page }) => {
  const service = await signIn(page);
  const back = page.getByRole("button", { name: "← All albums" });

  await page.goto(`${origin}/albums/one/photos/gone`);
  await expect(heading(page, "Photo not found")).toBeFocused();
  await expect(page.locator(".gallery-content")).toContainText('This photo is not in "Trip".');
  await page.goBack();
  await expect(heading(page, "Trip")).toBeVisible();
  await page.goForward();
  await page.getByRole("button", { name: "Open the album" }).click();
  await expect(page.locator("[data-photo-id]")).toHaveCount(3);
  await expect(page).toHaveURL(`${origin}/albums/one`);

  service.reads.length = 0;
  await page.goto(`${origin}/albums/two/photos/first`);
  await expect(page.getByText("You are not a member of this album.")).toBeVisible();
  expect(service.reads.filter((path) => path.startsWith("/two/"))).toEqual([]);

  await page.goto(`${origin}/albums/gone`);
  await expect(heading(page, "Album not found")).toBeFocused();
  await expect(page.locator(".gallery-content")).toContainText("may have been deleted");
  await page.goto(`${origin}/albums/demo-6f1f3b0a-7a55-4b0c-9d0e-0d6f3f1b2a11`);
  await expect(page.locator(".gallery-content")).toContainText("demo content, which is temporary");
  await back.click();
  await expect(page).toHaveURL(`${origin}/`);

  // Deleted by someone else while this list was open.
  service.deleted = true;
  await page.locator(".gallery-content").getByRole("button", { name: "Trip" }).click();
  await expect(heading(page, "Album not found")).toBeFocused();
  await expect(page.getByText("Trip")).toHaveCount(0);
});

for (const width of [360, 1280]) {
  test(`Copy link copies the address of an album or photo at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 800 });
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await signIn(page);
    const copied = () => page.evaluate(() => navigator.clipboard.readText());

    await page.goto(`${origin}/albums/one`);
    await page.getByRole("button", { name: "Copy link" }).click();
    await expect(page.locator(".gallery-status")).toHaveText("Link copied. Only members of the album can open it.");
    expect(await copied()).toBe(`${origin}/albums/one`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: testInfo.outputPath("album.png") });

    await page.getByAltText("Lake.jpg").click();
    await page.keyboard.press("ArrowRight");
    await page.locator("dialog.viewer").getByRole("button", { name: "Copy link" }).click();
    const notice = page.locator(".viewer-notice");
    await expect(notice).toHaveText("Link copied. Only members of the album can open it.");
    expect(await copied()).toBe(page.url());
    await page.screenshot({ path: testInfo.outputPath("photo.png") });
    await page.keyboard.press("ArrowLeft");
    await expect(notice).toBeEmpty();

    await page.evaluate(() => { navigator.clipboard.writeText = () => Promise.reject(new Error("Blocked.")); });
    await page.locator("dialog.viewer").getByRole("button", { name: "Copy link" }).click();
    await expect(notice).toContainText("Copy it from the address bar");
  });
}

test("the start page explains a link, and demo addresses work until the demo ends", async ({ page }) => {
  await page.route("**/api/health", (route) => route.fulfill({ json: { status: "ok" } }));
  const note = page.locator("#link-note");
  await page.goto(origin);
  await expect(page.locator("#login-section")).toBeVisible();
  await expect(note).toBeHidden();
  await page.goto(`${origin}/a/k7m4`);
  await expect(note).toHaveText("Sign in to open the linked album. Only members of the album can see it.");
  await page.goto(`${origin}/albums/one/photos/third`);
  await expect(note).toHaveText("Sign in to open the linked photo. Only members of the album can see it.");
  await expect(page).toHaveURL(`${origin}/albums/one/photos/third`);

  await page.locator("#demo-login").click();
  await expect(page).toHaveURL(`${origin}/`);
  await page.getByRole("button", { name: "Create album" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Title").fill("Demo trip");
  await dialog.getByRole("button", { name: "Create" }).click();
  await expect(heading(page, "Demo trip")).toBeVisible();
  await expect(page).toHaveURL(/\/albums\/demo-[\da-f-]{36}$/);
  await page.locator('input[type="file"]').setInputFiles(fileURLToPath(new URL("../public/favicon-128.png", import.meta.url)));
  await page.getByAltText("favicon-128.png").click();
  await expect(page).toHaveURL(/\/albums\/demo-[\da-f-]{36}\/photos\/demo-[\da-f-]{36}$/);
  await page.goBack();
  await page.goForward();
  await expect(caption(page)).toContainText("favicon-128.png");

  await page.reload();
  await expect(note).toContainText("demo content, which is temporary");
  await page.locator("#demo-login").click();
  await expect(heading(page, "All albums")).toBeVisible();
  await page.goBack();
  await expect(heading(page, "Album not found")).toBeVisible();
  await expect(page.locator(".gallery-content")).toContainText("demo content, which is temporary");
});
