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
  await expect(page.getByText("Hill.jpg: Uploaded")).toBeVisible();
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

test("photos and albums are deleted only after confirmation, and only where permitted", async ({ page }) => {
  let photos = [{ id: "first", name: "Lake.jpg", canDelete: true }, { id: "second", name: "Hill.jpg", canDelete: false },
    { id: "third", name: "Sea.jpg", canDelete: true }];
  let version = 1;
  let role = "Admin";
  let deleted = false;
  const deletes: string[] = [];
  const album = () => ({ id: "one", title: "Trip", description: "", location: "", date: "", role,
    photoCount: photos.length, coverPhotoId: photos[0]?.id ?? null, etag: `v${version}` });
  const other = { id: "two", title: "Other", role: null };
  await page.route("**/api/albums**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === "DELETE") {
      deletes.push(path);
      if (path.endsWith("/one")) {
        if (await request.headerValue("if-match") !== `v${version}`) return route.fulfill({ status: 412, json: { error: "Changed." } });
        deleted = true;
        return route.fulfill({ status: 204 });
      }
      photos = photos.filter(({ id }) => !path.endsWith(`/${id}`));
      version++;
      return route.fulfill({ json: { cleanupPending: path.endsWith("/third"), album: album() } });
    }
    if (path.endsWith("/albums")) return route.fulfill({ json: { items: deleted ? [other] : [album(), other], cursor: null, canCreate: true } });
    if (path.endsWith("/one")) return route.fulfill({ json: album() });
    if (path.endsWith("/users")) return route.fulfill({ json: { items: [], cursor: null } });
    if (path.endsWith("/photos")) return route.fulfill({ json: { items: photos, cursor: null } });
    return route.fulfill({ json: { url: `https://test.blob.core.windows.net${path}`, expiresOn: new Date(Date.now() + 300_000) } });
  });
  await page.route("https://test.blob.core.windows.net/**", (route) =>
    route.fulfill({ path: fileURLToPath(new URL("../public/favicon-16.png", import.meta.url)) }));
  await startGallery(page);
  await page.getByRole("button", { name: /Trip/ }).click();

  const viewer = page.locator("dialog.viewer");
  const caption = page.locator(".viewer-caption");
  const deletePhoto = viewer.getByRole("button", { name: "Delete photo" });
  const confirmation = page.getByRole("dialog", { name: "Delete photo?" });
  await page.getByAltText("Lake.jpg").click();
  await deletePhoto.click();
  await expect(confirmation).toContainText('"Lake.jpg" will be permanently deleted from "Trip"');
  await expect(confirmation.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(confirmation).toHaveCount(0);
  await expect(caption).toContainText("Lake.jpg");
  expect(deletes).toEqual([]);

  await deletePhoto.click();
  await confirmation.getByRole("button", { name: "Delete photo" }).click();
  await expect(caption).toContainText("Hill.jpg");
  await expect(deletePhoto).toBeHidden();
  await expect(viewer.getByRole("button", { name: "Close" })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await deletePhoto.click();
  await confirmation.getByRole("button", { name: "Delete photo" }).click();
  await expect(caption).toContainText("Hill.jpg");
  await viewer.getByRole("button", { name: "Close" }).click();
  await expect(page.getByText(/"Sea.jpg" deleted. Some stored files could not be removed yet/)).toBeVisible();
  await expect(page.locator("[data-photo-id]")).toHaveCount(1);

  // Deleting the only photo leaves the viewer.
  photos = [{ ...photos[0], canDelete: true }];
  await page.getByRole("button", { name: "← All albums" }).click();
  await page.getByRole("button", { name: /Trip/ }).click();
  await page.getByAltText("Hill.jpg").click();
  await deletePhoto.click();
  await confirmation.getByRole("button", { name: "Delete photo" }).click();
  await expect(viewer).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Trip" })).toBeFocused();
  await expect(page.locator("[data-photo-id]")).toHaveCount(0);

  const deleteAlbum = page.getByRole("button", { name: "Delete album" });
  const albumConfirmation = page.getByRole("dialog", { name: "Delete album?" });
  await deleteAlbum.click();
  await expect(albumConfirmation).toContainText("0 photos");
  // Someone uploads while the question is open: ask again with the new count.
  photos = [{ id: "new", name: "New.jpg", canDelete: true }];
  version++;
  await albumConfirmation.getByRole("button", { name: "Delete album" }).click();
  await expect(albumConfirmation.getByRole("alert")).toContainText("This album changed");
  await expect(albumConfirmation).toContainText("1 photo ");
  await albumConfirmation.getByRole("button", { name: "Delete album" }).click();
  await expect(page.getByText('"Trip" deleted.')).toBeVisible();
  await expect(page.getByRole("button", { name: /Trip/ })).toHaveCount(0);
  await expect(page.getByText("Other")).toBeVisible();

  deleted = false;
  role = "Contributor";
  await startGallery(page);
  await page.getByRole("button", { name: /Trip/ }).click();
  await expect(page.getByAltText("New.jpg")).toBeVisible();
  await expect(deleteAlbum).toBeHidden();
});
