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

const picture = fileURLToPath(new URL("../public/favicon-16.png", import.meta.url));

// The real gallery and API client, without a live authentication service.
const signedIn = `<!DOCTYPE html><html lang="en"><head>
  <meta name="viewport" content="width=device-width, initial-scale=1.0, interactive-widget=resizes-content" />
  <link rel="stylesheet" href="/appearance.css"><style>* { box-sizing: border-box; } body { margin: 0; }</style></head><body class="gallery-open">
  <div id="api-health-position"><span id="api-health"></span></div><div id="gallery"></div>
  <script type="module">
    import { startGallery } from "/src/gallery.ts";
    import { createApiStore } from "/src/gallery-api.ts";
    const user = { id: "user_bob", name: "Bob", email: "bob@example.com", role: "Reader" };
    startGallery(document.querySelector("#gallery"), user, () => {}, createApiStore(user, async () => "token"));
  </script></body></html>`;

/** Bob's albums "Album 1" and so on. Each has photos from March and August of some years up to 2025, and one without a date. */
async function openAlbum(page: Page, number: number, { albums, years }: { albums: number; years: number }) {
  const album = (id: string) => ({ id, title: `Album ${id.slice(1)}`, description: "", location: "", date: "", role: "Reader",
    photoCount: 2 * years + 1, coverPhotoId: null, etag: "v1" });
  const photosOf = (albumId: string) => ["", ...Array.from({ length: years }, (_, index) => 2025 - index)
    .flatMap((year) => [`${year}-08-10 10:00`, `${year}-03-10 10:00`])].map((captured, index) => ({
    id: `${albumId}p${index}`, albumId, name: `${index}.jpg`, caption: "", tags: [], favorite: false,
    dates: captured ? { captured } : {}, properties: captured ? [["Date taken", captured]] : [],
  }));
  const context = page.context();
  await context.route((url) => url.origin === origin && (url.pathname === "/" || url.pathname.startsWith("/albums/")),
    (route) => route.fulfill({ contentType: "text/html", body: signedIn }));
  await context.route("**/api/overview**", (route) => route.fulfill({ json: { albums: [], cursor: null } }));
  await context.route("**/api/albums**", (route) => {
    const path = new URL(route.request().url()).pathname.slice("/api/albums".length);
    if (!path) {
      return route.fulfill({ json: { items: Array.from({ length: albums }, (_, index) => album(`a${index + 1}`)), cursor: null,
        canCreate: true, search: true, favorites: true, overview: true } });
    }
    const [, id, resource, photoId] = path.split("/");
    if (!resource) return route.fulfill({ json: album(id) });
    if (resource === "users") return route.fulfill({ json: { items: [], cursor: null } });
    if (!photoId) return route.fulfill({ json: { items: photosOf(id), cursor: null } });
    return route.fulfill({ json: { url: `https://test.blob.core.windows.net${path}`, expiresOn: new Date(Date.now() + 300_000) } });
  });
  await context.route("https://test.blob.core.windows.net/**", (route) => route.fulfill({ path: picture }));
  await page.goto(`${origin}/albums/a${number}`);
}

const menu = (page: Page) => page.getByRole("navigation", { name: "Gallery" });
const item = (page: Page, name: string) => menu(page).getByRole("button", { name: new RegExp(`^${name}( \\d+)?$`) });
const heading = (page: Page, name: string) => menu(page).getByRole("heading", { name }).getByRole("button");
const contents = (page: Page, name: "timeline" | "albums") => page.locator(`#gallery-nav-${name} .nav-scroll`);
const year = (page: Page, name: string) => menu(page).getByRole("group").filter({ hasText: name });
const overflow = (part: Locator) => part.evaluate((element) => element.scrollHeight - element.clientHeight);
const height = async (part: Locator) => (await part.boundingBox())!.height;

test("the timeline and the albums fold on their own from the keyboard, and the browser remembers it", async ({ page }) => {
  await openAlbum(page, 1, { albums: 3, years: 2 });
  const timeline = heading(page, "Timeline 2 years");
  const albums = heading(page, "Your albums 3 albums");
  await expect(timeline).toHaveAttribute("aria-expanded", "true");
  await timeline.press("Enter");
  await expect(timeline).toHaveAttribute("aria-expanded", "false");
  await expect(timeline).toBeFocused();
  await expect(contents(page, "timeline")).toBeHidden();
  await expect(albums).toHaveAttribute("aria-expanded", "true");
  await expect(item(page, "Album 3")).toBeVisible();

  await page.reload();
  await expect(albums).toHaveAttribute("aria-expanded", "true");
  await expect(timeline).toHaveAttribute("aria-expanded", "false");
  await expect(contents(page, "timeline")).toBeHidden();
  await albums.press("Space");
  await timeline.press("Space");

  await page.reload();
  await expect(timeline).toHaveAttribute("aria-expanded", "true");
  await expect(albums).toHaveAttribute("aria-expanded", "false");
  await expect(contents(page, "albums")).toBeHidden();
});

test("the timeline marks what is in view: a month, the closed year around it, or photos without a date", async ({ page }) => {
  await openAlbum(page, 1, { albums: 2, years: 4 });
  const current = page.locator(".nav-timeline [aria-current=true]").filter({ visible: true });
  const earlier = year(page, "2023");
  const march = earlier.getByRole("button", { name: "March 1" });
  await expect(march).toBeHidden();
  await earlier.getByText("2023", { exact: true }).click();
  await march.click();
  await expect(page.getByRole("main").getByRole("heading", { name: "March 2023" })).toBeInViewport();
  await expect(march).toHaveAttribute("aria-current", "true");
  await expect(current).toHaveCount(1);
  const look = (part: Locator) => part.evaluate((element) => ({
    dot: getComputedStyle(element, "::after").width, weight: getComputedStyle(element).fontWeight,
  }));
  const [marked, other] = [await look(march), await look(earlier.getByRole("button", { name: "August 1" }))];
  expect(parseFloat(marked.dot)).toBeGreaterThan(parseFloat(other.dot));
  expect(Number(marked.weight)).toBeGreaterThan(Number(other.weight));

  await earlier.getByText("2023", { exact: true }).click();
  await expect(march).toBeHidden();
  await expect(current).toHaveText(["2023"]);
  await earlier.getByText("2023", { exact: true }).click();
  await expect(current).toHaveText([/^March/]);

  await item(page, "No date yet").click();
  await expect(current).toHaveText([/^No date yet/]);
  await item(page, "Album 2").click();
  await expect(item(page, "Album 2")).toHaveAttribute("aria-current", "page");
  await expect(item(page, "Album 1")).not.toHaveAttribute("aria-current");
});

test("long sections scroll on their own and show what is open, while everything around them stays in place", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await openAlbum(page, 30, { albums: 40, years: 15 });
  const fixed = [...["Search", "All albums", "Favorites", "Map", "Calendar", "Settings"].map((name) => item(page, name)),
    heading(page, "Timeline"), heading(page, "Your albums"), page.locator(".profile-link")];
  await expect(item(page, "Album 30")).toHaveAttribute("aria-current", "page");
  await expect(item(page, "Album 30")).toBeInViewport({ ratio: 1 });

  const latest = year(page, "2025");
  await latest.getByText("2025", { exact: true }).click();
  await expect(latest.getByRole("button", { name: "March 1" })).toBeInViewport({ ratio: 1 });
  await item(page, "Album 9").scrollIntoViewIfNeeded();
  await expect(item(page, "Album 30")).not.toBeInViewport();
  for (const part of fixed) await expect(part).toBeInViewport({ ratio: 1 });
  expect(await overflow(menu(page))).toBe(0);
  expect(await overflow(contents(page, "timeline"))).toBeGreaterThan(0);
  expect(await overflow(contents(page, "albums"))).toBeGreaterThan(0);

  const shared = await height(contents(page, "albums"));
  await heading(page, "Timeline").click();
  expect(await height(contents(page, "albums"))).toBeGreaterThan(shared + 100);
  for (const part of fixed) await expect(part).toBeInViewport({ ratio: 1 });
});

test("a short section leaves its room to the other one", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await openAlbum(page, 1, { albums: 40, years: 1 });
  await expect(item(page, "Album 1")).toBeVisible();
  expect(await overflow(contents(page, "timeline"))).toBe(0);
  expect(await overflow(contents(page, "albums"))).toBeGreaterThan(0);
  expect(await height(contents(page, "albums"))).toBeGreaterThan(await height(contents(page, "timeline")) + 50);
});

for (const [name, viewport] of [["a tall window", { width: 1280, height: 860 }], ["a phone on its side", { width: 667, height: 375 }]] as const) {
  test(`the keyboard reaches the whole menu, in ${name}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await openAlbum(page, 1, { albums: 14, years: 3 });
    const isDrawer = viewport.width <= 720;
    if (isDrawer) {
      await page.getByRole("button", { name: "Menu" }).click();
      await expect(item(page, "Search")).toBeFocused();
    } else await item(page, "Search").focus();
    const reached: string[] = [];
    for (const key of ["Tab", "Shift+Tab"]) {
      for (let step = 0; step < 60; step++) {
        const seen = await page.evaluate(() => {
          const control = document.activeElement!;
          const { left, top, width, height } = control.getBoundingClientRect();
          return { text: control.textContent, isUncovered: control.contains(document.elementFromPoint(left + width / 2, top + height / 2)) };
        });
        expect(seen.isUncovered, `${seen.text} (${key})`).toBe(true);
        reached.push(seen.text);
        if (seen.text === (key === "Tab" ? "Settings" : "Search")) break;
        await page.keyboard.press(key);
      }
    }
    // Both ways: 5 links, 2 headings, 3 years, the 2 months of the open one, photos without a date, 14 albums and the settings.
    expect(reached).toHaveLength(2 * 28);
    expect(await overflow(menu(page)) > 0, "only a low window scrolls the whole menu").toBe(isDrawer);
    if (!isDrawer) return;
    await page.keyboard.press("Escape");
    await expect(menu(page)).toBeHidden();
    await expect(page.getByRole("button", { name: "Menu" })).toBeFocused();
  });
}
