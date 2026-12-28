import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";

let server: ViteDevServer;
let origin: string;

test.beforeAll(async () => {
  server = await createServer({
    configFile: false,
    define: {
      "import.meta.env.VITE_CLERK_PUBLISHABLE_KEY": '""',
      __GALLEB_BUILD__: JSON.stringify({ version: "1.0.0", environment: "preview", builtAt: "2026-12-28T10:00:00.000Z",
        commit: "0123456789abcdef0123456789abcdef01234567", run: "42", pullRequest: "7",
        runUrl: "https://github.com/iricigor/MPGA2/actions/runs/123" }),
    },
    root: fileURLToPath(new URL("..", import.meta.url)),
    logLevel: "error",
    server: { host: "127.0.0.1", port: 0 },
  });
  await server.listen();
  origin = server.resolvedUrls!.local[0];
});
test.afterAll(() => server.close());

const nav = (page: Page, name: string) => page.getByRole("navigation", { name: "Gallery" }).getByRole("button", { name, exact: true });
const heading = (page: Page) => page.locator(".gallery-content h1");

/** A signed-in reader, unless the albums service answers otherwise. */
async function signIn(page: Page, albums: { status?: number; json: object }) {
  await page.route("**/api/albums", (route) => route.fulfill(albums));
  await page.goto(`${origin}privacy.html`);
  await page.evaluate(async () => {
    document.body.innerHTML = '<div id="api-health-position"><span id="api-health"></span></div><div id="gallery"></div>';
    const load = (path: string) => import(path);
    const [{ startGallery }, { createApiStore }] = await Promise.all([load("/src/gallery.ts"), load("/src/gallery-api.ts")]);
    const user = { id: "user_bob", name: "Bob", email: "bob@example.com", role: "Reader" };
    startGallery(document.querySelector("#gallery"), user, () => {}, createApiStore(user, async () => "token"));
  });
}

async function demo(page: Page) {
  await page.route("**/api/health", (route) => route.fulfill({ json: { status: "ok" } }));
  await page.goto(origin);
  await page.locator("#demo-login").click();
}

const members = { items: [{ id: "one", title: "Trip", role: null }], cursor: null, canCreate: false };

for (const width of [360, 1280]) {
  test(`choices apply at once and survive a reload at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ colorScheme: "dark" });
    await demo(page);
    const open = async (name: string) => {
      if (width === 360) await page.getByRole("button", { name: "Menu", exact: true }).click();
      await nav(page, name).click();
    };
    await open("Settings");
    await expect(heading(page)).toBeFocused();
    await expect(page.getByRole("radio", { name: "Blue" })).toBeChecked();
    await expect(page.getByRole("radio", { name: "dd.mm.yyyy" })).toBeChecked();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

    // The keyboard is enough.
    await page.getByRole("radio", { name: "Blue" }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("radio", { name: "Teal" })).toBeChecked();
    await expect(page.locator("html")).toHaveAttribute("data-accent", "teal");
    await page.getByRole("radio", { name: "yyyy-mm-dd" }).check({ force: true });
    await expect(page.getByText(/^Today is \d{4}-\d\d-\d\d\./)).toBeVisible();
    await page.getByRole("radio", { name: "Hello" }).check({ force: true });
    await page.getByRole("button", { name: "Return to gallery" }).click();
    await expect(heading(page)).toHaveText("Albums");
    await expect(page.locator(".greeting")).toHaveText("Hello");
    await expect(page.getByRole("button", { name: "Create album" })).toHaveCSS("background-color", "rgb(111, 207, 200)");

    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-accent", "teal");
    await page.locator("#demo-login").click();
    await open("Settings");
    await expect(page.getByRole("radio", { name: "Teal" })).toBeChecked();
    await expect(page.getByRole("radio", { name: "yyyy-mm-dd" })).toBeChecked();
    await page.getByRole("radio", { name: "Off" }).check({ force: true });
    await page.goBack();
    await expect(heading(page)).toHaveText("Albums");
    await expect(page.locator(".greeting")).toHaveCount(0);
  });
}

test("settings and profile both lead back to the album they were opened from", async ({ page }) => {
  await demo(page);
  await page.locator(".gallery-content").getByRole("button", { name: "Sample weekend" }).click();
  await expect(heading(page)).toHaveText("Sample weekend");
  await expect(page.locator(".album-imprint")).toHaveCount(1);
  await page.getByRole("button", { name: /Open your profile/ }).click();
  await page.getByRole("button", { name: "Open settings" }).click();
  await expect(nav(page, "Settings")).toHaveAttribute("aria-current", "page");
  await expect(page.locator(".album-imprint")).toHaveCount(0);
  await page.getByRole("button", { name: "Return to gallery" }).click();
  await expect(heading(page)).toHaveText("Sample weekend");
});

test("choices saved before settings moved here are kept, and the profile has no second copy", async ({ page }) => {
  await page.addInitScript(() => {
    for (const [name, value] of [["uploader", "always"], ["uploader-others-only", "off"], ["storage-currency", "EUR"], ["on-this-day", "hidden"]]) {
      localStorage.setItem(`galleb.${name}`, value);
    }
  });
  await signIn(page, { json: { ...members, canViewStorage: true } });
  await nav(page, "Settings").click();
  await expect(page.getByRole("radio", { name: "Always" })).toBeChecked();
  await expect(page.getByLabel("Only for other people's photos")).not.toBeChecked();
  await expect(page.getByLabel("Currency", { exact: true })).toHaveValue("EUR");
  await page.getByRole("button", { name: /Open your profile/ }).click();
  await expect(heading(page)).toHaveText("Your profile");
  await expect(page.locator(".gallery-content").getByRole("radio")).toHaveCount(0);
});

test("the version names this build, and storage stays with people who may see it", async ({ page }) => {
  await signIn(page, { json: members });
  await nav(page, "Settings").click();
  const about = page.locator(".account-version");
  await expect(about).toContainText("Preview of pull request #7");
  await expect(about.getByRole("link", { name: "0123456" }))
    .toHaveAttribute("href", "https://github.com/iricigor/MPGA2/commit/0123456789abcdef0123456789abcdef01234567");
  await expect(about.getByRole("link", { name: "#42" })).toHaveAttribute("href", "https://github.com/iricigor/MPGA2/actions/runs/123");
  await expect(about).toContainText("28.12.2026");
  await expect(page.getByRole("button", { name: "Open storage overview" })).toHaveCount(0);
  await expect(page.getByLabel("Currency", { exact: true })).toHaveCount(0);
});

test("settings and the version stay readable when the service is unreachable", async ({ page }) => {
  await signIn(page, { status: 503, json: { error: "Down.", code: "unavailable" } });
  await nav(page, "Settings").click();
  await expect(heading(page)).toHaveText("Settings");
  await expect(page.locator(".account-version")).toContainText("1.0.0");
});

test("an album cover offers its link to the keyboard", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("galleb.albums-view", "grid"));
  await demo(page);
  const copy = page.locator(".album-action").first();
  await expect(copy).toHaveCSS("opacity", "0");
  await page.locator(".album-tile").first().focus();
  await page.keyboard.press("Tab");
  await expect(copy).toBeFocused();
  await expect(copy).toHaveCSS("opacity", "1");
});
