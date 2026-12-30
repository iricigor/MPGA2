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

/** Bob contributes to "Trip", where the first photo is his own, and reads "Garden". */
async function signIn(page: Page, modern = true) {
  const photo = (id: string, name: string, more = {}) => ({ id, name, ...(modern && {
    caption: "", tags: [] as string[], descriptionVersion: 0, canDescribe: false, favorite: false, ...more }) });
  const service = {
    calls: [] as string[],
    lost: false,
    albums: {
      one: { title: "Trip", role: "Contributor", photos: [
        photo("first", "Lake.jpg", { caption: "<b>Bold</b> lake", tags: ["Water"], canDescribe: true }),
        photo("second", "Hill.jpg", { caption: "On the hill", tags: ["Old town", "Water"] }),
        photo("third", "Sea.jpg"),
      ] },
      two: { title: "Garden", role: "Reader", photos: [photo("rose", "Rose.jpg", { favorite: true })] },
    },
  };
  const album = (id: "one" | "two") => ({ id, title: service.albums[id].title, description: "", location: "", date: "",
    role: service.albums[id].role, photoCount: service.albums[id].photos.length, coverPhotoId: null, etag: "v1" });
  const context = page.context();
  await context.route((url) => url.origin === origin && (["/", "/favorites"].includes(url.pathname) || url.pathname.startsWith("/albums/")),
    (route) => route.fulfill({ contentType: "text/html", body: signedIn }));
  await context.route("**/api/favorites**", (route) => {
    service.calls.push("GET /favorites");
    return route.fulfill({ json: { cursor: null, items: (["one", "two"] as const).filter((id) => id === "one" || !service.lost).flatMap((id) =>
      service.albums[id].photos.filter((item) => "favorite" in item && item.favorite)
        .map((item) => ({ ...item, albumId: id, albumTitle: service.albums[id].title }))) } });
  });
  await context.route("**/api/albums**", (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.slice("/api/albums".length);
    if (!path) return route.fulfill({ json: { items: service.lost ? [album("one")] : [album("one"), album("two")], cursor: null, canCreate: true, ...(modern && { favorites: true }) } });
    const [, id, resource, photoId, action] = path.split("/") as [string, "one" | "two", string?, string?, string?];
    if (request.method() !== "GET") service.calls.push(`${request.method()} ${path}`);
    if (!resource) return route.fulfill({ json: album(id) });
    if (resource === "users") return route.fulfill({ json: { items: [], cursor: null } });
    const { photos } = service.albums[id];
    if (!photoId) return route.fulfill({ json: { items: photos, cursor: null } });
    const item = photos.find((candidate) => candidate.id === photoId)! as ReturnType<typeof photo> & Record<string, unknown>;
    if (action === "favorite") {
      item.favorite = request.method() === "PUT";
      return route.fulfill({ json: { favorite: item.favorite } });
    }
    if (action === "description") {
      const { caption, tags, version } = request.postDataJSON();
      if (version !== item.descriptionVersion) return route.fulfill({ status: 412, json: { error: "Changed.", code: "description_changed" } });
      Object.assign(item, { caption, tags, descriptionVersion: version + 1 });
      return route.fulfill({ json: { photo: item, album: album(id) } });
    }
    if (!action) return route.fulfill({ json: { ...item, properties: [] } });
    return route.fulfill({ json: { url: `https://test.blob.core.windows.net${path}`, expiresOn: new Date(Date.now() + 300_000) } });
  });
  await context.route("https://test.blob.core.windows.net/**", (route) =>
    route.fulfill({ path: fileURLToPath(new URL("../public/favicon-16.png", import.meta.url)) }));
  return service;
}

const viewer = (page: Page) => page.locator("dialog.viewer");
const name = (page: Page) => page.locator("dialog.viewer .viewer-caption");
const button = (page: Page, label: string) => viewer(page).getByRole("button", { name: label, exact: true });
const slideshow = (page: Page) => page.getByRole("group", { name: "Slideshow" });

test("captions and tags are shown as text, and edited where the person may, without losing someone else's", async ({ page }) => {
  const service = await signIn(page);
  await page.goto(`${origin}/albums/one/photos/second`);
  const panel = page.locator(".viewer-description");
  await expect(panel).toContainText("On the hill");
  await expect(panel.locator(".tag-list li")).toHaveText(["Old town", "Water"]);
  await expect(panel.getByRole("button")).toHaveCount(0);

  await expect(button(page, "Previous photo")).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  await expect(panel).toContainText("<b>Bold</b> lake");
  await expect(panel.locator("b")).toHaveCount(0);
  await panel.getByRole("button", { name: "Edit caption and tags" }).click();
  await expect(panel.getByRole("textbox", { name: "Caption" })).toBeFocused();
  await panel.getByRole("textbox", { name: "Caption" }).fill("My lake");
  await page.keyboard.press("ArrowRight");
  await expect(name(page)).toContainText("Lake.jpg");
  await panel.getByRole("textbox", { name: "Tags" }).fill(" OLD");
  await expect(panel.locator(".tag-suggestion")).toHaveText(["Old town"]);
  await panel.locator(".tag-suggestion").click();
  await panel.getByRole("button", { name: "Remove tag Water" }).click();

  Object.assign(service.albums.one.photos[0], { caption: "Their lake", descriptionVersion: 7 });
  await panel.getByRole("button", { name: "Save" }).click();
  await expect(panel.locator(".description-theirs")).toContainText("Their lake");
  await expect(panel.getByRole("textbox", { name: "Caption" })).toHaveValue("My lake");
  expect(service.albums.one.photos[0]).toMatchObject({ caption: "Their lake" });
  await panel.getByRole("button", { name: "Save" }).click();
  await expect(panel.getByRole("button", { name: "Edit caption and tags" })).toBeFocused();
  expect(service.albums.one.photos[0]).toMatchObject({ caption: "My lake", tags: ["Old town"], descriptionVersion: 8 });
});

test("the star keeps a photo on the person's own Favorites page across albums", async ({ page }) => {
  const service = await signIn(page);
  await page.goto(`${origin}/albums/one/photos/third`);
  await expect(button(page, "Favorite")).toHaveAttribute("aria-pressed", "false");
  await button(page, "Favorite").click();
  await expect(button(page, "Favorite")).toHaveAttribute("aria-pressed", "true");
  await button(page, "Close").click();
  await expect(page.locator(".photo-star:visible")).toHaveCount(1);

  await page.getByRole("navigation").getByRole("button", { name: "Favorites" }).click();
  await expect(page).toHaveURL(`${origin}/favorites`);
  await expect(page.getByRole("heading", { level: 1, name: "Favorites" })).toBeFocused();
  await expect(page.locator(".gallery-content")).toContainText("2 photos from 2 albums · Only you can see this page");
  await page.reload();
  await page.getByAltText("Rose.jpg").click();
  await button(page, "Favorite").click();
  await expect(button(page, "Favorite")).toHaveAttribute("aria-pressed", "false");
  await expect(name(page)).toContainText("Rose.jpg");
  await button(page, "Close").click();
  await expect(page.locator("[data-photo-id]")).toHaveCount(1);
  expect(service.calls.filter((call) => !call.startsWith("GET"))).toEqual([
    "PUT /one/photos/third/favorite", "DELETE /two/photos/rose/favorite"]);

  Object.assign(service.albums.two.photos[0], { favorite: true });
  await page.reload();
  await expect(page.locator("[data-photo-id]")).toHaveCount(2);
  service.lost = true;
  await page.reload();
  await expect(page.locator("[data-photo-id]")).toHaveCount(1);
  await expect(page.getByAltText("Rose.jpg")).toHaveCount(0);
  await page.getByAltText("Sea.jpg").click();
  await button(page, "Show in album").click();
  await expect(page).toHaveURL(/\/albums\/one/);
});

test("a slideshow plays from the keyboard, waits in a hidden tab, ends after the last photo and is easy to leave", async ({ page }) => {
  await page.clock.install();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await signIn(page);
  await page.goto(`${origin}/albums/one`);
  await page.getByRole("button", { name: "Slideshow" }).press("Enter");
  await expect(slideshow(page).getByRole("button", { name: "Pause" })).toBeFocused();
  await expect(page.locator(".slideshow-caption")).toHaveText("<b>Bold</b> lake");
  const shown = viewer(page).locator("img").first();
  expect(await shown.evaluate((image) => getComputedStyle(image).animationName)).toBe("none");
  const play = async (seconds: number) => {
    await expect.poll(() => shown.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true);
    await page.clock.runFor(seconds * 1000);
  };

  await slideshow(page).getByLabel("3 s").press("Space");
  await play(3.2);
  await expect(name(page)).toContainText("Hill.jpg");
  await page.keyboard.press("Space");
  await slideshow(page).getByRole("button", { name: "Captions" }).click();
  await expect(page.locator(".slideshow-caption")).toBeHidden();
  await page.clock.runFor(30_000);
  await expect(name(page)).toContainText("Hill.jpg");

  const setHidden = (hidden: boolean) => page.evaluate((value) => {
    Object.defineProperty(document, "hidden", { configurable: true, value });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
  await slideshow(page).getByRole("button", { name: "Play" }).click();
  await setHidden(true);
  await page.clock.runFor(30_000);
  await expect(name(page)).toContainText("Hill.jpg");
  await setHidden(false);
  await play(3.2);
  await expect(name(page)).toContainText("Sea.jpg");
  await play(3.2);
  await expect(page.locator(".viewer-notice")).toHaveText("That was the last photo.");
  await expect(slideshow(page).getByRole("button", { name: "Play" })).toBeVisible();

  await slideshow(page).getByRole("button", { name: "Repeat" }).click();
  await page.keyboard.press("ArrowRight");
  await expect(name(page)).toContainText("Lake.jpg");
  await page.keyboard.press("Escape");
  await expect(slideshow(page)).toBeHidden();
  await expect(name(page)).toContainText("Lake.jpg");
});

test("on a phone the viewer and slideshow fit, and a tap brings the way out back", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 360, height: 640 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await page.clock.install();
  await signIn(page);
  await page.goto(`${origin}/albums/one/photos/second`);
  const fits = (selector: string) => page.locator(selector).evaluate((element) =>
    element.scrollWidth <= element.clientWidth && element.getBoundingClientRect().right <= innerWidth);
  expect(await fits(".viewer-bar")).toBe(true);
  await button(page, "Slideshow").tap();
  await expect(name(page)).toContainText("Hill.jpg");
  expect(await fits(".slideshow-controls")).toBe(true);
  await page.clock.runFor(3000);
  await expect(page.locator(".is-idle")).toHaveCount(1);
  await page.touchscreen.tap(180, 320);
  await expect(page.locator(".is-idle")).toHaveCount(0);
  await page.getByRole("button", { name: "Exit slideshow" }).tap();
  await expect(slideshow(page)).toBeHidden();

  // The open keyboard leaves the fields in view, and one tap saves although the photo comes back.
  await button(page, "Previous photo").tap();
  await button(page, "Info").tap();
  await page.getByRole("button", { name: "Edit caption and tags" }).tap();
  await page.setViewportSize({ width: 360, height: 360 });
  await page.getByRole("textbox", { name: "Caption" }).fill("From the phone");
  await expect(page.getByRole("textbox", { name: "Caption" })).toBeInViewport({ ratio: 0.9 });
  await expect(page.locator(".viewer-main")).toBeHidden();
  await page.getByRole("textbox", { name: "Tags" }).tap();
  await expect(page.getByRole("textbox", { name: "Tags" })).toBeInViewport({ ratio: 0.9 });
  await page.getByRole("button", { name: "Save" }).tap();
  await expect(page.locator(".description-caption")).toHaveText("From the phone");
  await context.close();
});

test("an API that does not know captions, tags and favorites yet leaves them out", async ({ page }) => {
  const service = await signIn(page, false);
  await page.goto(`${origin}/albums/one/photos/first`);
  await expect(button(page, "Slideshow")).toBeVisible();
  await expect(button(page, "Favorite")).toHaveCount(0);
  await expect(page.locator(".viewer-description")).toBeHidden();
  await button(page, "Close").click();
  await expect(page.getByRole("button", { name: "Favorites" })).toHaveCount(0);
  expect(service.calls).toEqual([]);
});

test("the demo has captions, tags and favorites of its own, without the gallery service", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", (request) => {
    if (/\/api\/(albums|favorites)/.test(request.url())) requests.push(request.url());
  });
  await page.goto(origin);
  await page.locator("#demo-login").click();
  await page.getByRole("button", { name: "Favorites" }).click();
  await expect(page.locator("[data-photo-id]")).toHaveCount(1);
  await page.locator(".photo-button").click();
  await expect(page.locator(".viewer-description .tag-list li")).not.toHaveCount(0);
  await button(page, "Show in album").click();
  await page.keyboard.press("ArrowRight");
  await page.locator(".viewer-description").getByRole("button", { name: /caption and tags/ }).click();
  await page.getByRole("textbox", { name: "Caption" }).fill("Only in this browser");
  await page.locator(".viewer-description").getByRole("button", { name: "Save" }).click();
  await expect(page.locator(".viewer-description")).toContainText("Only in this browser");
  expect(requests).toEqual([]);
});
