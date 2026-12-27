import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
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

const member = { items: [{ id: "one", title: "Secret album", role: null }], cursor: null, canCreate: false };
const noMembership = { error: "Denied.", code: "no_membership" };

for (const width of [360, 1280]) {
  test(`application icon stays beside the gallery name at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.route("**/api/health", (route) => route.fulfill({ json: { status: "ok" } }));
    await page.goto(origin);
    await page.locator("#demo-login").click();
    const brand = page.locator(".gallery-brand");
    const icon = brand.locator("img");
    await expect(icon).toBeVisible();
    await expect(brand).toHaveText("Photo Gallery App");
    expect(await icon.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true);
    const brandBox = (await brand.boundingBox())!;
    const iconBox = (await icon.boundingBox())!;
    expect(iconBox.x).toBe(brandBox.x);
    expect(iconBox.width).toBe(32);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.getByRole("button", { name: /Open your profile/ }).click();
    await expect(icon).toBeVisible();
  });
}

async function startGallery(page: import("@playwright/test").Page, provider?: string, providerBadgeNeeded = false) {
  await page.goto(`${origin}privacy.html`);
  // Run the real gallery and API client without a live authentication service.
  await page.evaluate(async ({ provider, providerBadgeNeeded }) => {
    document.body.innerHTML =
      '<div id="api-health-position"><span id="api-health"></span></div><div id="gallery"></div><p id="events"></p>';
    const load = (path: string) => import(path);
    const [{ startGallery }, { createApiStore }] = await Promise.all([load("/src/gallery.ts"), load("/src/gallery-api.ts")]);
    const user = { id: "user_bob", name: "Bob", email: "bob@example.com", role: "Reader", provider, providerBadgeNeeded };
    const record = (event: string) => () => { document.querySelector("#events")!.textContent += `${event};`; };
    startGallery(document.querySelector("#gallery"), user, record("logout"),
      createApiStore(user, async () => "token"), { onDemo: record("demo") });
  }, { provider, providerBadgeNeeded });
}

for (const width of [360, 1280]) {
  for (const provider of ["Google", "Microsoft"]) {
    test(`${provider} provider badge distinguishes the header at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.route("**/api/albums", (route) => route.fulfill({ json: member }));
      await startGallery(page, provider, true);
      const profile = page.getByRole("button", { name: /Open your profile/ });
      await expect(profile).toHaveAccessibleName(`Bob · Profile. ${provider}. Open your profile`);
      await expect(profile).not.toContainText("bob@example.com");
      const badge = profile.locator(`.provider-${provider.toLowerCase()}`);
      await expect(badge).toBeVisible();
      await expect(badge).toHaveAttribute("title", provider);
      await expect(badge).toHaveAttribute("aria-hidden", "true");
      if (provider === "Google") await expect(badge).toHaveText("G");
      else await expect(badge.locator("span")).toHaveCount(4);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await profile.click();
      await expect(page.getByRole("heading", { name: "Your profile" })).toBeVisible();
      await expect(badge).toBeVisible();
      await expect(page.locator(".profile-details")).toContainText(provider);
    });
  }
}

test("provider badges do not guess for linked, demo or missing providers", async ({ page }) => {
  await page.route("**/api/albums", (route) => route.fulfill({ json: member }));
  await startGallery(page, "Google / Microsoft (linked accounts)", true);
  const profile = page.getByRole("button", { name: /Open your profile/ });
  await expect(profile.locator(".provider-badge")).toHaveCount(2);
  await expect(profile).toHaveAccessibleName(/Google \/ Microsoft \(linked accounts\)/);
  for (const provider of [undefined, "Browser-local demo (no account)"]) {
    await startGallery(page, provider, true);
    await expect(profile).toBeVisible();
    await expect(profile.locator(".provider-badge")).toHaveCount(0);
  }
});

test("provider badges stay hidden unless the account opts in", async ({ page }) => {
  await page.route("**/api/albums", (route) => route.fulfill({ json: member }));
  for (const provider of ["Google", "Microsoft"]) {
    await startGallery(page, provider);
    const profile = page.getByRole("button", { name: /Open your profile/ });
    await expect(profile).toHaveAccessibleName("Bob · Profile. Open your profile");
    await expect(profile.locator(".provider-badge")).toHaveCount(0);
    await profile.click();
    await expect(page.locator(".profile-details")).toContainText(provider);
  }
});

test("appearance remains available across demo navigation and logout", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.route("**/api/health", (route) => route.fulfill({ json: { status: "ok" } }));
  await page.goto(origin);
  const appearance = page.locator("#appearance");
  await appearance.click();
  await page.locator("#demo-login").click();
  await expect(page.locator(".gallery-header #appearance")).toHaveAccessibleName("Switch to light theme");
  await page.getByRole("button", { name: /Open your profile/ }).click();
  const profile = page.locator(".profile-details");
  await expect(profile).toHaveCSS("background-color", "rgb(30, 40, 51)");
  await appearance.click();
  await expect(profile).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await page.getByRole("button", { name: "Log out" }).click();
  await expect(page.locator(".policy-links #appearance")).toHaveAccessibleName("Switch to dark theme");
});

test("the gallery closes when access is missing or lost, unlike an outage", async ({ page }) => {
  let status = 200;
  let body: object = member;
  await page.route("**/api/albums", (route) => route.fulfill({ status, json: body }));
  const start = () => startGallery(page);
  const denied = page.getByRole("heading", { name: "You don't have access" });
  const events = page.locator("#events");

  await start();
  await expect(page.getByText("Secret album")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Albums", exact: true })).toBeFocused();

  // Losing the last membership removes what was on screen at the next load.
  status = 403;
  body = noMembership;
  await page.getByRole("button", { name: /Open your profile/ }).click();
  await expect(denied).toBeFocused();
  await expect(page.getByText("bob@example.com")).toBeVisible();
  await expect(page.getByText("Secret album")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Open your profile|Retry/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(events).toHaveText("logout;");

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
    photoCount: 2, coverPhotoId: "first", etag: "v1" };
  const photos = [{ id: "first", name: "Lake.jpg" }, { id: "phone", name: "Phone.jpg", contentType: "image/heic" }];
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
  await page.route("https://test.blob.core.windows.net/**/phone/original", (route) => route.fulfill({
    headers: { "Content-Disposition": 'attachment; filename="photo.heic"' }, contentType: "image/heic",
    path: fileURLToPath(new URL("./synthetic.heic", import.meta.url)),
  }));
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
  await expect(page.locator(".viewer-image")).toHaveAttribute("src", /phone\/preview$/);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download original" }).click();
  expect((await download).suggestedFilename()).toBe("photo.heic");
  await expect(page.locator(".viewer-image")).toHaveAttribute("src", /phone\/preview$/);
  await page.keyboard.press("ArrowRight");
  await expect(page.locator(".viewer-caption")).toContainText("Access revoked");
  expect(secondReads).toBe(2);
  await page.keyboard.press("ArrowLeft");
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
  let chosen: string | null = null;
  const album = () => ({ id: "one", title: "Trip", description: "", location: "", date: "", role,
    photoCount: photos.length, coverPhotoId: photos.find(({ id }) => id === chosen)?.id ?? photos[0]?.id ?? null, etag: `v${version}` });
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
    if (path.endsWith("/cover")) {
      chosen = request.postDataJSON().photoId;
      version++;
      return route.fulfill({ json: album() });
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
  await viewer.getByRole("button", { name: "Set as album cover" }).click();
  await expect(viewer.locator(".viewer-cover")).toHaveText("Album cover");
  await deletePhoto.click();
  await confirmation.getByRole("button", { name: "Delete photo" }).click();
  await expect(caption).toContainText("Hill.jpg");
  await expect(viewer.locator(".viewer-cover")).toHaveText("Album cover");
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

test("the storage overview is for the global administrator and never replaces a measurement with a failure", async ({ page }) => {
  const MiB = 1024 ** 2;
  const sizes = (original: number, preview: number, thumbnail: number) =>
    ({ original, preview, thumbnail, total: original + preview + thumbnail });
  const albums = [
    { id: "one", title: "Beach", ...sizes(3 * MiB, MiB, 512) },
    { id: "two", title: "Alps", ...sizes(6 * MiB, MiB, 1024) },
  ];
  const full = { measuredAt: "2026-01-02T03:04:05.000Z", albums, unassigned: sizes(MiB, 0, 0),
    blobs: sizes(10 * MiB, 2 * MiB, 1536), tableEstimate: 2048 };
  const zero = sizes(0, 0, 0);
  let canViewStorage = false;
  let status = 503;
  let usage: object = full;
  await page.route("**/api/albums", (route) => route.fulfill({ json: { ...member, canViewStorage } }));
  await page.route("**/api/storage", (route) =>
    route.fulfill({ status, json: status === 200 ? usage : { error: "Gallery storage is unavailable." } }));
  const open = page.getByRole("button", { name: "Storage overview" });
  const table = page.getByRole("table");
  const names = page.locator(".storage-table tbody th");

  await startGallery(page);
  await expect(page.getByText("Secret album")).toBeVisible();
  await expect(open).toBeHidden();

  canViewStorage = true;
  await startGallery(page);
  await open.click();
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
  await expect(table).toHaveCount(0);
  await expect(page.getByText(/0 B/)).toHaveCount(0);

  status = 200;
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByRole("heading", { name: "Storage by album" })).toBeVisible();
  await expect(names).toHaveText(["Alps", "Beach", "Files outside current albums"]);
  const bars = await page.locator(".storage-bar").evaluateAll((all) =>
    all.map((bar) => Math.round(bar.firstElementChild!.getBoundingClientRect().width / bar.getBoundingClientRect().width * 100)));
  expect(bars, "each bar shows the share of all files").toEqual([58, 33, 8, 100]);
  await expect(page.locator(".storage-summary")).toContainText("Table records~2 KiB estimated");
  await expect(page.locator(".storage-table tfoot")).toContainText("12 MiB");

  await table.getByRole("button", { name: "Album", exact: true }).click();
  await table.getByRole("button", { name: "Album", exact: true }).click();
  await expect(names).toHaveText(["Beach", "Alps", "Files outside current albums"]);
  await expect(page.getByRole("columnheader", { name: "Album" })).toHaveAttribute("aria-sort", "descending");
  await expect(page.getByLabel("Sort by")).toHaveValue("title:descending");
  await page.getByLabel("Find an album").fill("alp");
  await expect(names).toHaveText(["Alps"]);

  // A failed refresh keeps the earlier numbers, their time and the search.
  const measured = await page.getByText(/^Measured at/).textContent();
  status = 503;
  await page.getByRole("button", { name: "Refresh measurement" }).click();
  await expect(page.getByText(/earlier measurement is still shown/)).toBeVisible();
  await expect(names).toHaveText(["Alps"]);
  await expect(page.getByText(/^Measured at/)).toHaveText(measured!);
  await page.getByLabel("Find an album").fill("nothing");
  await expect(page.getByText("No albums match your search.")).toBeVisible();

  status = 200;
  usage = { ...full, albums: albums.map(({ id, title }) => ({ id, title, ...zero })), unassigned: zero, blobs: zero };
  await page.getByRole("button", { name: "Refresh measurement" }).click();
  await expect(page.getByText("No photo files are stored.")).toBeVisible();
  await expect(table).toBeHidden();
});
