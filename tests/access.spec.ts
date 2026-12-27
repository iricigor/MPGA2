import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";

let server: ViteDevServer;
let origin: string;

test.beforeAll(async () => {
  server = await createServer({
    configFile: false,
    root: fileURLToPath(new URL("..", import.meta.url)),
    logLevel: "error",
    server: { host: "127.0.0.1", port: 0 },
  });
  await server.listen();
  origin = server.resolvedUrls!.local[0];
});
test.afterAll(() => server.close());

const member = { items: [{ id: "one", title: "Secret album", role: null }], cursor: null, canCreate: false };
const noMembership = { error: "Denied.", code: "no_membership" };

async function startGallery(page: import("@playwright/test").Page) {
  await page.goto(`${origin}privacy.html`);
  // Run the real gallery and API client without a live authentication service.
  await page.evaluate(async () => {
    document.body.innerHTML =
      '<div id="api-health-position"><span id="api-health"></span></div><div id="gallery"></div><p id="events"></p>';
    const load = (path: string) => import(path);
    const [{ startGallery }, { createApiStore }] = await Promise.all([load("/src/gallery.ts"), load("/src/gallery-api.ts")]);
    const user = { id: "user_bob", name: "Bob", email: "bob@example.com", role: "Reader" };
    const record = (event: string) => () => { document.querySelector("#events")!.textContent += `${event};`; };
    startGallery(document.querySelector("#gallery"), user, record("logout"),
      createApiStore(user, async () => "token"), { onReady: record("ready"), onDemo: record("demo") });
  });
}

test("the gallery closes when access is missing or lost, unlike an outage", async ({ page }) => {
  let status = 200;
  let body: object = member;
  await page.route("**/api/albums", (route) => route.fulfill({ status, json: body }));
  const start = () => startGallery(page);
  const denied = page.getByRole("heading", { name: "You don't have access" });
  const events = page.locator("#events");

  await start();
  await expect(page.getByText("Secret album")).toBeVisible();
  await expect(events).toHaveText("ready;");

  // Losing the last membership removes what was on screen at the next load.
  status = 403;
  body = noMembership;
  await page.getByRole("button", { name: /Open your profile/ }).click();
  await expect(denied).toBeFocused();
  await expect(page.getByText("bob@example.com")).toBeVisible();
  await expect(page.getByText("Secret album")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Open your profile|Retry/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(events).toHaveText("ready;logout;");

  await start();
  await expect(denied).toBeVisible();
  await expect(events).toBeEmpty();
  await page.getByRole("button", { name: "Sign out and try the demo" }).click();
  await expect(events).toHaveText("demo;");

  status = 503;
  body = { error: "Gallery storage is unavailable." };
  await start();
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
  await expect(denied).toHaveCount(0);
});

test("covers and grids use thumbnails; navigation uses previews and shows revoked access after refresh", async ({ page }) => {
  const album = { id: "one", title: "Trip", description: "", location: "", date: "", role: "Contributor",
    photoCount: 1, coverPhotoId: "first", etag: "v1" };
  const photos = [{ id: "first", name: "Lake.jpg" }];
  let secondReads = 0;
  await page.route("**/api/albums**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path.endsWith("/albums")) return route.fulfill({ json: { items: [album], cursor: null, canCreate: true } });
    if (path.endsWith("/one")) return route.fulfill({ json: album });
    if (path.endsWith("/users")) return route.fulfill({ json: { items: [], cursor: null } });
    if (path.endsWith("/photos")) {
      if (route.request().method() === "POST") {
        photos.push({ id: "second", name: "Hill.jpg" });
        album.photoCount++;
        return route.fulfill({ status: 201, json: { id: "second" } });
      }
      return route.fulfill({ json: { items: photos, cursor: null } });
    }
    if (path.endsWith("/second/preview") && ++secondReads > 1) {
      return route.fulfill({ status: 403, json: { error: "Access revoked" } });
    }
    return route.fulfill({ json: { url: `https://test.blob.core.windows.net${path}`, expiresOn: new Date(Date.now() + 300_000) } });
  });
  await page.route("https://test.blob.core.windows.net/**", (route) => route.request().url().endsWith("/second/preview")
    ? route.fulfill({ status: 403 }) : route.fulfill({ path: fileURLToPath(new URL("../public/favicon-16.png", import.meta.url)) }));
  await startGallery(page);
  await expect(page.locator(".album-cover")).toHaveAttribute("src", /first\/thumbnail$/);
  await page.getByRole("button", { name: /Trip/ }).click();
  await page.locator('input[type="file"]').setInputFiles({ name: "Hill.jpg", mimeType: "image/jpeg", buffer: Buffer.from("mock") });
  await expect(page.locator(".upload-history summary")).toHaveText("1 succeeded");
  await expect(page.getByAltText("Hill.jpg")).toHaveAttribute("src", /second\/thumbnail$/);
  await page.getByAltText("Lake.jpg").click();
  await expect(page.locator(".viewer-image")).toHaveAttribute("src", /first\/preview$/);
  await page.getByRole("button", { name: "View original" }).click();
  await expect(page.locator(".viewer-image")).toHaveAttribute("src", /first\/original$/);
  await page.keyboard.press("ArrowRight");
  await expect(page.locator(".viewer-caption")).toContainText("Access revoked");
  expect(secondReads).toBe(2);
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator(".viewer-image")).toHaveAttribute("src", /first\/preview$/);
});

test("the upload footer counts files once across retries, batches and navigation, then resets", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  const album = (id: string, title: string) => ({ id, title, description: "", location: "", date: "",
    role: "Contributor" as string | null, photoCount: 0, coverPhotoId: null, etag: "v1" });
  const trip = album("one", "Trip");
  const party = album("two", "Party");
  let denied = false;
  let release: (() => void) | undefined;
  const uploads: string[] = [];
  await page.route("**/api/albums**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (denied) return route.fulfill({ status: 403, json: noMembership });
    if (path.endsWith("/albums")) return route.fulfill({ json: { items: [trip, party], cursor: null, canCreate: true } });
    if (route.request().method() === "POST") {
      const name = decodeURIComponent(route.request().headers()["x-photo-name"]);
      uploads.push(name);
      const tries = uploads.filter((upload) => upload === name).length;
      if (name.startsWith("bad") && tries === 1) return route.fulfill({ status: 400, json: { error: "This photo is damaged." } });
      if (name.startsWith("bad") && tries === 2) await new Promise<void>((resolve) => { release = resolve; });
      return route.fulfill({ status: 201, json: { id: name } });
    }
    if (/\/(photos|users)$/.test(path)) return route.fulfill({ json: { items: [], cursor: null } });
    return route.fulfill({ json: path.endsWith("/one") ? trip : party });
  });
  const footer = page.locator(".upload-history");
  const summary = footer.locator("summary");
  const rows = footer.locator("li");
  const bad = `bad-${"x".repeat(120)}.jpg`;
  const select = (...names: string[]) => page.locator('input[type="file"]').setInputFiles(
    names.map((name) => ({ name, mimeType: "image/jpeg", buffer: Buffer.from("mock") })));

  await startGallery(page);
  await page.getByRole("button", { name: /Trip/ }).click();
  await expect(page.getByRole("heading", { name: "Trip" })).toBeFocused();
  await expect(footer).toBeHidden();
  await select("1.jpg", "2.jpg", bad, "4.jpg", "5.jpg");
  await expect(summary).toHaveText("1 failed · 4 succeeded");
  await expect(page.getByRole("status").filter({ hasText: "Photo uploads: 1 failed · 4 succeeded" })).toHaveCount(1);
  await expect(rows.first()).toBeHidden();
  await expect(page.locator(".gallery-content").getByText("1.jpg")).toHaveCount(0);

  await summary.focus();
  await page.keyboard.press("Enter");
  const failed = rows.filter({ hasText: bad });
  await expect(failed).toContainText("Trip");
  await expect(failed).toContainText("This photo is damaged.");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: `Retry ${bad}` })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(summary).toHaveText("4 succeeded · 1 in progress");
  await expect(failed).toBeFocused();
  await expect.poll(() => release !== undefined).toBe(true);
  release!();
  await expect(summary).toHaveText("5 succeeded");
  await expect(rows).toHaveCount(5);
  expect(uploads).toHaveLength(6);

  // Totals and the expanded choice survive navigation; reselecting a file counts again.
  await page.getByRole("button", { name: "All albums" }).click();
  await page.getByRole("button", { name: /Party/ }).click();
  await expect(page.getByRole("heading", { name: "Party" })).toBeFocused();
  await select("1.jpg");
  await expect(summary).toHaveText("6 succeeded");
  await expect(rows.last()).toBeVisible();
  await expect(rows.last()).toContainText("Party");

  trip.role = null;
  await page.getByRole("button", { name: "All albums" }).click();
  await expect(summary).toHaveText("1 succeeded");
  await expect(rows).toHaveCount(1);

  denied = true;
  await page.getByRole("button", { name: /Open your profile/ }).click();
  await expect(page.getByRole("heading", { name: "You don't have access" })).toBeVisible();
  await expect(footer).toBeHidden();
  await expect(rows).toHaveCount(0);

  denied = false;
  await startGallery(page);
  await page.getByRole("button", { name: /Party/ }).click();
  await select("1.jpg");
  await expect(summary).toHaveText("1 succeeded");
  await page.getByRole("button", { name: "Log out" }).click();
  await expect(footer).toHaveCount(0);
  await startGallery(page);
  await expect(page.getByRole("button", { name: /Party/ })).toBeVisible();
  await expect(footer).toBeHidden();
});

test("editors choose the album cover in the photo viewer; readers only see it", async ({ page }) => {
  const album = { id: "one", title: "Trip", description: "", location: "", date: "", role: "Contributor",
    photoCount: 2, coverPhotoId: "first", etag: "v1" };
  const photos = [{ id: "first", name: "Lake.jpg" }, { id: "second", name: "Hill.jpg" }];
  let fail = true;
  let puts = 0;
  await page.route("**/api/albums**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/cover")) {
      puts++;
      if (fail) return route.fulfill({ status: 503, json: { error: "Storage is unavailable." } });
      album.coverPhotoId = route.request().postDataJSON().photoId;
      return route.fulfill({ json: album });
    }
    if (path.endsWith("/albums")) return route.fulfill({ json: { items: [album], cursor: null, canCreate: true } });
    if (path.endsWith("/one")) return route.fulfill({ json: album });
    if (path.endsWith("/users")) return route.fulfill({ json: { items: [], cursor: null } });
    if (path.endsWith("/photos")) return route.fulfill({ json: { items: photos, cursor: null } });
    return route.fulfill({ json: { url: `https://test.blob.core.windows.net${path}`, expiresOn: new Date(Date.now() + 300_000) } });
  });
  await page.route("https://test.blob.core.windows.net/**", (route) =>
    route.fulfill({ path: fileURLToPath(new URL("../public/favicon-16.png", import.meta.url)) }));
  const button = page.getByRole("button", { name: "Set as album cover" });
  const status = page.locator(".viewer-cover");
  const card = page.locator(".album-cover");

  await startGallery(page);
  await page.getByRole("button", { name: /Trip/ }).click();
  await page.getByAltText("Lake.jpg").click();
  await expect(status).toHaveText("Album cover");
  await expect(button).toBeHidden();
  await page.keyboard.press("ArrowRight");
  await expect(status).toBeEmpty();
  await button.click();
  await expect(status).toHaveText("Hill.jpg was not set as the album cover. Storage is unavailable.");
  await expect(button).toBeVisible();

  fail = false;
  await button.click();
  await expect(status).toHaveText("Album cover");
  await expect(button).toBeHidden();
  expect(puts).toBe(2);
  // The keyboard still works after the focused button is hidden.
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator(".viewer-image")).toHaveAttribute("src", /first\/preview$/);
  await expect(button).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".viewer-image")).toHaveCount(0);
  await page.goBack();
  await expect(card).toHaveAttribute("src", /second\/thumbnail$/);

  album.role = "Reader";
  await startGallery(page);
  await expect(card).toHaveAttribute("src", /second\/thumbnail$/);
  await page.getByRole("button", { name: /Trip/ }).click();
  await page.getByAltText("Lake.jpg").click();
  await expect(button).toBeHidden();
  await page.keyboard.press("ArrowRight");
  await expect(status).toHaveText("Album cover");
});
