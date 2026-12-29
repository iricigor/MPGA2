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
    logLevel: "silent",
    server: { host: "127.0.0.1", port: 0 },
  });
  await server.listen();
  origin = server.resolvedUrls!.local[0];
});
test.afterAll(() => server.close());

const people = (page: Page) => page.locator(".access-list > li");
const summary = (page: Page) => page.locator(".search-status").getByRole("status");
const openPage = async (page: Page) => {
  const open = page.getByRole("button", { name: "Who has access" });
  if (!await open.isVisible()) await page.getByRole("button", { name: /menu/i }).click();
  await open.press("Enter");
};

for (const [width, colorScheme] of [[320, "dark"], [1280, "light"]] as const) {
  test(`the demo shows and filters people across albums at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await page.goto(origin);
    await page.locator("#demo-login").click();
    await openPage(page);
    await expect(page.getByRole("heading", { name: "Who has access" })).toBeFocused();
    const nora = people(page).filter({ hasText: "nora@example.com" });
    await expect(nora).toHaveCount(1);
    expect(await nora.getByRole("button").count()).toBeGreaterThan(1);
    await expect(people(page).filter({ hasText: "(you)" })).toHaveCount(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await page.screenshot({ path: testInfo.outputPath("all.png"), fullPage: true });

    await page.getByLabel("Invited only").press("Space");
    await expect(summary(page)).toHaveText(/^1 of \d+ people matches\.$/);
    await expect(people(page)).toContainText("Mira Sample");
    await page.getByLabel("Role").selectOption("Admin");
    await expect(summary(page)).toHaveText("Nobody matches.");
    await page.getByRole("button", { name: "Clear filters" }).press("Enter");
    await expect(page.getByLabel("Name or email")).toBeFocused();

    await page.keyboard.type("nora");
    await page.getByLabel("Album", { exact: true }).selectOption({ label: "Sample weekend" });
    await expect(people(page)).toContainText(/Showing 1 of \d+ albums/);
    await page.screenshot({ path: testInfo.outputPath("filtered.png"), fullPage: true });
    await people(page).getByRole("button", { name: "Sample weekend" }).press("Enter");
    await expect(page.locator(".user-list")).toContainText("nora@example.com");
    await page.goBack();
    await expect(page.getByLabel("Name or email")).toHaveValue("nora");
    await expect(people(page)).toHaveCount(1);
  });
}

async function openGallery(page: Page, roles: Record<string, string>,
  answer: (id: string, cursor: string | null) => object | Promise<object>): Promise<void> {
  const albums = Object.entries(roles).map(([id, role]) => ({
    id, title: `Album ${id}`, description: "", location: "", date: "", role, photoCount: 0, coverPhotoId: null, etag: "v1",
  }));
  await page.route("**/api/albums**", async (route) => {
    const { pathname, searchParams } = new URL(route.request().url());
    const [, , , id, resource] = pathname.split("/");
    if (resource === "users") return route.fulfill(await answer(id!, searchParams.get("cursor")));
    if (resource) return route.fulfill({ json: { items: [], cursor: null } });
    return route.fulfill({ json: id ? albums.find((album) => album.id === id) : { items: albums, cursor: null, canCreate: true } });
  });
  await page.goto(`${origin}privacy.html`);
  await page.evaluate(async () => {
    document.body.innerHTML = '<div id="api-health-position"><span id="api-health"></span></div><div id="gallery"></div>';
    const load = (path: string) => import(path);
    const [{ startGallery }, { createApiStore }] = await Promise.all([load("/src/gallery.ts"), load("/src/gallery-api.ts")]);
    const user = { id: "user_ada", name: "Ada", email: "ada@example.com", role: "Reader" };
    startGallery(document.querySelector("#gallery"), user, () => {}, createApiStore(user, async () => "token"), {});
  });
  await expect(page.locator(".gallery-content")).toContainText("Album one");
}
const member = (name: string, role: string) =>
  ({ id: `id-${name}`, name, email: `${name}@example.com`, role, isSelf: name === "ada", etag: "u", pending: false, addedAt: "" });

test("all pages of people are loaded, a failed album is named and retried, and albums only for reading stay out", async ({ page }, testInfo) => {
  let isBusy = true;
  const asked: string[] = [];
  let requestsForAlbumTwo = 0;
  let markFirstRetryStarted!: () => void;
  const firstRetryStarted = new Promise<void>((resolve) => { markFirstRetryStarted = resolve; });
  let finishFirstRetry!: () => void;
  const firstRetry = new Promise<void>((resolve) => { finishFirstRetry = resolve; });
  await openGallery(page, { one: "Admin", two: "Contributor", secret: "Reader" }, async (id, cursor) => {
    asked.push(id);
    if (id === "two") {
      if (++requestsForAlbumTwo === 2) {
        markFirstRetryStarted();
        await firstRetry;
      }
      return isBusy ? { status: 503, json: { error: "The gallery is busy." } }
        : { json: { items: [member("ada", "Contributor"), member("eve", "Admin")], cursor: null } };
    }
    return { json: cursor ? { items: [member("bob", "Reader")], cursor: null } : { items: [member("ada", "Admin")], cursor: "next" } };
  });
  await openPage(page);
  await expect(summary(page)).toHaveText("2 people in the albums that could be loaded.");
  await expect(page.locator(".access-problem")).toContainText("Album two: The gallery is busy.");
  await page.screenshot({ path: testInfo.outputPath("failed.png"), fullPage: true });
  const retry = page.getByRole("button", { name: "Retry" });
  await retry.press("Enter");
  await firstRetryStarted;
  finishFirstRetry();
  await expect(retry).not.toHaveAttribute("aria-disabled");
  await expect(page.locator(".access-problem")).toContainText("Album two");
  await expect(retry).toBeFocused();
  isBusy = false;
  await retry.press("Enter");
  await expect(summary(page)).toHaveText("3 people.");
  await expect(summary(page)).toBeFocused();
  await expect(page.locator(".access-problem")).toBeEmpty();
  expect(asked).not.toContain("secret");
  await expect(page.locator(".gallery-content")).not.toContainText("Album secret");
});

test("somebody who only reads is not offered the page", async ({ page }) => {
  await openGallery(page, { one: "Reader" }, () => ({ json: { items: [], cursor: null } }));
  await expect(page.getByRole("button", { name: "Who has access", includeHidden: true })).toBeHidden();
});
