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
  origin = server.resolvedUrls!.local[0];
});
test.afterAll(() => server.close());

const content = (page: Page) => page.locator(".gallery-content");
const dialog = (page: Page) => page.locator("dialog[open]").last();

/** Opens the details of an album. `setting` is what the service says about photo search. */
async function openDetails(page: Page, role: string, setting: { on: boolean } | undefined) {
  const state = { setting, progress: { total: 3, done: 1, failed: 0 }, changes: [] as unknown[], reads: 0 };
  const album = () => ({
    id: "one", title: "Trip", role, description: "", location: "", date: "", etag: '"1"', photoCount: 3, coverPhotoId: null,
    ...(state.setting && { photoSearch: state.setting }),
  });
  // The website also imports a few source files from the folder of the API.
  await page.route((url) => /^\/api\/[^.]+$/.test(url.pathname), (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname.endsWith("/albums")) return route.fulfill({ json: { items: [album()], cursor: null, canCreate: false } });
    if (pathname.endsWith("/albums/one")) return route.fulfill({ json: album() });
    if (pathname.endsWith("/photo-search")) {
      if (route.request().method() === "GET") {
        state.reads++;
        return route.fulfill({ json: state.progress });
      }
      const change = route.request().postDataJSON();
      state.changes.push(change);
      state.setting = { on: change.enabled };
      return route.fulfill({ json: { cleanupPending: false, album: album() } });
    }
    return route.fulfill({ json: { items: [], cursor: null } });
  });
  await page.clock.install();
  await page.goto(`${origin}privacy.html`);
  await page.evaluate(async (role) => {
    document.body.innerHTML = '<div id="api-health-position"><span id="api-health"></span></div><div id="gallery"></div>';
    const load = (path: string) => import(path);
    const [{ startGallery }, { createApiStore }] = await Promise.all([load("/src/gallery.ts"), load("/src/gallery-api.ts")]);
    const user = { id: "user_bob", name: "Bob", email: "bob@example.com", role };
    startGallery(document.querySelector("#gallery"), user, () => {}, createApiStore(user, async () => "token"));
  }, role);
  await content(page).getByRole("button", { name: "Trip" }).first().click();
  await content(page).getByRole("button", { name: "Details", exact: true }).or(content(page).getByRole("link", { name: "Details", exact: true })).first().click();
  await expect(content(page).getByRole("heading", { name: "Details", exact: true })).toBeVisible();
  return state;
}

test("an Admin turns photo search on, sees the progress until it is done, and turns it off", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const state = await openDetails(page, "Admin", { on: false });
  expect(state.reads).toBe(0);
  await content(page).getByRole("button", { name: "Turn on photo search" }).click();
  await expect(dialog(page)).toContainText("Photos are not sent to any other service.");
  expect(state.changes).toEqual([]);
  await dialog(page).getByRole("button", { name: "Turn on" }).click();
  await expect(content(page)).toContainText("1 of 3 photos processed.");
  await expect(page.getByRole("progressbar", { name: "Processed photos" })).toHaveAttribute("value", "1");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);

  state.progress = { total: 3, done: 2, failed: 1 };
  await page.clock.runFor(6_000);
  await expect(content(page)).toContainText("2 of 3 photos processed. 1 photo could not be processed.");
  const { reads } = state;
  await page.clock.runFor(60_000);
  expect(state.reads, "nothing is asked once all are done").toBe(reads);

  await content(page).getByRole("button", { name: "Turn off photo search" }).click();
  await dialog(page).getByRole("button", { name: "Turn off and delete" }).click();
  await expect(content(page).getByRole("button", { name: "Turn on photo search" })).toBeVisible();
  expect(state.changes).toEqual([{ enabled: true }, { enabled: false }]);
});

test("other members see the setting only while it is on, and cannot change it", async ({ page }) => {
  const state = await openDetails(page, "Contributor", { on: true });
  await expect(content(page)).toContainText("An Admin can turn it off");
  await expect(content(page)).toContainText("1 of 3 photos processed.");
  await expect(content(page).getByRole("button", { name: /photo search/ })).toHaveCount(0);
  // The page is left, so nobody needs the progress any more.
  await page.goBack();
  await expect(content(page).getByRole("heading", { name: "Details", exact: true })).toHaveCount(0);
  const { reads } = state;
  await page.clock.runFor(30_000);
  expect(state.reads).toBe(reads);
});

for (const [name, role, setting] of [["is off", "Contributor", { on: false }], ["is unknown to the service", "Admin", undefined]] as const) {
  test(`nothing is shown when photo search ${name}`, async ({ page }) => {
    const state = await openDetails(page, role, setting);
    await expect(content(page)).not.toContainText("Photo search");
    expect(state.reads).toBe(0);
  });
}
