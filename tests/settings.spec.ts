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
async function signIn(page: Page, albums: { status?: number; json: object }, profile: { firstName?: string; lastName?: string } = {}) {
  await page.route("**/api/albums", (route) => route.fulfill(albums));
  await page.goto(`${origin}privacy.html`);
  await page.evaluate(async (profile) => {
    document.body.innerHTML = '<div id="api-health-position"><span id="api-health"></span></div><div id="gallery"></div>';
    const load = (path: string) => import(path);
    const [{ startGallery }, { createApiStore }] = await Promise.all([load("/src/gallery.ts"), load("/src/gallery-api.ts")]);
    const user = { id: "user_bob", name: "Bob", email: "bob@example.com", role: "Reader", ...profile };
    startGallery(document.querySelector("#gallery"), user, () => {}, createApiStore(user, async () => "token"));
  }, profile);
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
    await page.getByRole("button", { name: "Return to gallery" }).click();
    await expect(heading(page)).toHaveText("All albums");
    await expect(page.getByRole("button", { name: "Create album" })).toHaveCSS("background-color", "rgb(111, 207, 200)");

    const background = await page.locator("body").evaluate((body) => getComputedStyle(body).backgroundColor);
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-accent", "teal");
    await page.locator("#demo-login").click();
    await expect(page.locator("body")).toHaveCSS("background-color", background);
    await open("Settings");
    await expect(page.getByRole("radio", { name: "Teal" })).toBeChecked();
    await expect(page.getByRole("radio", { name: "yyyy-mm-dd" })).toBeChecked();
    await page.goBack();
    await expect(heading(page)).toHaveText("All albums");
  });
}

test("the greeting is no setting, has the first name and stays during a visit", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("galleb.greeting", "off"));
  await signIn(page, { json: members }, { firstName: "Igor", lastName: "Iric" });
  const greeting = page.locator(".greeting");
  await expect(greeting).toHaveText(/^(Hello|Welcome back|Good morning) Igor!$/);
  const text = await greeting.textContent();
  // A new pick would now give another greeting.
  await page.evaluate((next) => { Math.random = () => next; }, text!.startsWith("Hello") ? 0.5 : 0);
  await nav(page, "Settings").click();
  await expect(page.getByRole("heading", { name: "Dates", exact: true })).toBeVisible();
  await expect(page.locator(".gallery-content").getByText(/greeting/i)).toHaveCount(0);
  await page.goBack();
  await expect(greeting).toHaveText(text!);
});

test("a greeting without a first name has no email, and a very long name fits a phone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await signIn(page, { json: members });
  const greeting = page.locator(".greeting");
  await expect(greeting).toHaveText(/^(Hello|Welcome back|Good morning)!$/);
  await signIn(page, { json: members }, { firstName: "Wolfeschlegelsteinhausen".repeat(5), lastName: "Iric" });
  await expect(greeting).toContainText("Wolfeschlegelsteinhausen");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  expect((await greeting.boundingBox())!.height).toBeLessThan(80);
});

test("every accent gives its own readable palette in both themes", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await demo(page);
  await nav(page, "Settings").click();
  // What the browser paints, so that mixed and OKLCH colors count as people see them.
  const paint = () => page.evaluate(() => {
    const context = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true })!;
    const probe = document.querySelector("#gallery-nav")!.appendChild(document.createElement("i"));
    const names = ["page", "sidebar", "surface", "subtle", "hover", "active", "selected", "nav-bar", "text", "heading", "muted", "error",
      "accent", "accent-hover", "on-accent", "control-border"];
    const colors = names.map((name) => {
      probe.style.color = `var(--${name})`;
      context.fillStyle = getComputedStyle(probe).color;
      context.fillRect(0, 0, 1, 1);
      return [name, [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)]] as const;
    });
    probe.remove();
    return Object.fromEntries(colors);
  });
  const luminance = (color: number[]) => color.map((value) => value / 255)
    .map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
    .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
  const contrast = (a: number[], b: number[]) => {
    const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (high + 0.05) / (low + 0.05);
  };
  const plain = ["page", "sidebar", "surface", "subtle"];
  const surfaces = [...plain, "hover", "active", "selected", "nav-bar"];
  const pairs: [string, string[], number][] = [
    ["text", surfaces, 4.5], ["muted", surfaces, 4.5], ["accent", surfaces, 4.5], ["accent-hover", plain, 4.5],
    ["heading", plain, 4.5], ["error", plain, 4.5], ["on-accent", ["accent", "accent-hover"], 4.5], ["control-border", plain, 3],
  ];
  for (const theme of ["light", "dark"]) {
    if (theme === "dark") await page.locator("#appearance").click();
    await expect(page.locator("html")).toHaveAttribute("data-appearance", theme);
    const backgrounds = new Set<string>();
    for (const accent of ["Blue", "Teal", "Green", "Amber", "Rose", "Violet"]) {
      await page.getByRole("radio", { name: accent }).check({ force: true });
      const colors = await paint();
      for (const [front, backs, minimum] of pairs) {
        for (const back of backs) {
          expect(contrast(colors[front], colors[back]), `${front} on ${back}, ${accent} ${theme}`).toBeGreaterThanOrEqual(minimum);
        }
      }
      for (const name of ["page", "sidebar"]) backgrounds.add(`${name} ${colors[name]}`);
    }
    expect(backgrounds.size, `different backgrounds in ${theme}`).toBe(12);
  }
});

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
