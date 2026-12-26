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
