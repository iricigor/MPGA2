import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { build, createServer, preview, type ViteDevServer } from "vite";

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
// The sidebar lists the same albums, so look in the page itself.
const openAlbum = (page: import("@playwright/test").Page, title: string) =>
  page.locator(".gallery-content").getByRole("button", { name: title });

for (const width of [360, 1280]) {
  test(`application icon stays beside the gallery name at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.route("**/api/health", (route) => route.fulfill({ json: { status: "ok" } }));
    await page.goto(origin);
    await page.locator("#demo-login").click();
    const brand = page.locator(".gallery-brand");
    const icon = brand.locator("img");
    await expect(icon).toBeVisible();
    await expect(brand).toHaveText("Galleb");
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

/** On narrow screens the entry is in the drawer. */
async function openSettings(page: import("@playwright/test").Page) {
  const settings = page.getByRole("navigation", { name: "Gallery" }).getByRole("button", { name: "Settings", exact: true });
  if (!await settings.isVisible()) await page.getByRole("button", { name: "Menu", exact: true }).click();
  await settings.click();
  await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeFocused();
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
  await openSettings(page);
  await expect(page.locator(".gallery-content #appearance")).toHaveAccessibleName("Switch to light theme");
  const profile = page.locator(".settings-group").first();
  await expect(profile).toHaveCSS("background-color", "oklch(0.275 0.046 262)");
  await appearance.click();
  await expect(profile).toHaveCSS("background-color", "oklch(0.99 0.006 250)");
  await page.getByRole("button", { name: /Open your profile/ }).click();
  await page.getByRole("button", { name: "Log out" }).click();
  await expect(page.locator(".policy-links #appearance")).toHaveAccessibleName("Switch to dark theme");
});

test("the production build keeps the gallery colors in both themes and brings its own fonts", async ({ page }, testInfo) => {
  // The build can rewrite colors that the development server passes through.
  Object.assign(process.env, {
    VITE_CLERK_ENVIRONMENT: "development",
    VITE_CLERK_PUBLISHABLE_KEY: "pk_test_ZXhhbXBsZS5jbGVyay5hY2NvdW50cy5kZXYk",
    VITE_GALLERY_API_ORIGIN: "https://func-galleb-dev.azurewebsites.net",
  });
  const outDir = testInfo.outputPath("site");
  await build({ logLevel: "error", build: { outDir, emptyOutDir: true } });
  const site = await preview({ logLevel: "error", build: { outDir }, preview: { host: "127.0.0.1", port: 0, open: false } });
  try {
    const url = site.resolvedUrls!.local[0];
    await page.route("**/*", (route) => route.request().url().startsWith(url) ? route.continue() : route.abort());
    const fonts = () => page.evaluate(async () => {
      await document.fonts.ready;
      return [...new Set([...document.fonts].filter(({ status }) => status === "loaded").map(({ family }) => family.replaceAll('"', "")))].sort();
    });
    for (const [colorScheme, sidebar, accent, onAccent] of [
      ["light", "oklch(0.935 0.026 250)", "rgb(11, 92, 173)", "rgb(255, 255, 255)"],
      ["dark", "oklch(0.25 0.043 262)", "rgb(125, 184, 245)", "rgb(14, 28, 43)"],
    ] as const) {
      await page.emulateMedia({ colorScheme });
      await page.goto(url);
      await page.evaluate(() => localStorage.clear());
      await page.reload();
      expect(await fonts()).toEqual([]);
      await page.locator("#demo-login").click();
      await expect(page.locator(".gallery-sidebar")).toHaveCSS("background-color", sidebar);
      const create = page.getByRole("button", { name: "Create album" });
      await expect(create).toHaveCSS("background-color", accent);
      await expect(create).toHaveCSS("color", onAccent);
      await expect.poll(fonts).toEqual(["Manrope Variable", "Playfair Display Variable"]);
    }
  } finally {
    await site.close();
  }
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
  await expect(page.getByRole("heading", { name: "All albums" })).toBeFocused();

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
  await openAlbum(page, "Trip").click();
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
  await openAlbum(page, "Trip").click();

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
  await openAlbum(page, "Trip").click();
  await page.getByAltText("Hill.jpg").click();
  await deletePhoto.click();
  await confirmation.getByRole("button", { name: "Delete photo" }).click();
  await expect(viewer).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Trip" })).toBeFocused();
  await expect(page.locator("[data-photo-id]")).toHaveCount(0);

  await page.getByRole("button", { name: "Details", exact: true }).click();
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
  await expect(openAlbum(page, "Trip")).toHaveCount(0);
  await expect(page.getByText("Other")).toBeVisible();

  deleted = false;
  role = "Contributor";
  await startGallery(page);
  await openAlbum(page, "Trip").click();
  await expect(page.getByAltText("New.jpg")).toBeVisible();
  await page.getByRole("button", { name: "Details", exact: true }).click();
  await expect(page.getByRole("button", { name: "Edit details" })).toBeVisible();
  await expect(deleteAlbum).toBeHidden();
});

test("in the demo, deleted photos can be restored and identical files are pointed out", async ({ page }) => {
  await page.route("**/api/albums**", (route) => route.abort());
  await page.route("**/api/health", (route) => route.fulfill({ json: { status: "ok" } }));
  await page.goto(origin);
  await page.locator("#demo-login").click();
  await page.getByRole("button", { name: "Create album" }).click();
  await page.getByLabel("Title").fill("Trip");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  const png = readFileSync(new URL("../public/favicon-16.png", import.meta.url));
  // Bytes after the end of a PNG are ignored, so these are different files that show the same picture.
  const select = (...files: [name: string, content: string][]) => page.locator('input[type="file"]').setInputFiles(
    files.map(([name, content]) => ({ name, mimeType: "image/png", buffer: Buffer.concat([png, Buffer.from(content)]) })));
  const photos = page.locator("[data-photo-id]");
  const asked = page.getByRole("dialog", { name: /Skip the duplicate/ });
  const status = page.locator(".gallery-status");

  await select(["A.png", "a"], ["B.png", "b"], ["B copy.png", "b"]);
  await expect(asked).toContainText('1 of 3 files for "Trip" is an exact copy, so it was set aside.');
  await expect(asked.getByRole("listitem")).toHaveText(['B copy.pngSame as "B.png", which you also chose']);
  await expect(asked.getByRole("button", { name: "Skip duplicate" })).toBeFocused();
  await expect(status).toHaveText("2 photos added.");
  await expect(photos).toHaveCount(2);
  await page.keyboard.press("Enter");
  await expect(status).toHaveText("1 duplicate skipped.");
  await expect(photos).toHaveCount(2);
  await select(["Again.png", "a"]);
  await expect(asked.getByRole("listitem")).toHaveText(['Again.pngAlready in the album as "A.png"']);
  await asked.getByRole("button", { name: "Cancel" }).click();
  await expect(photos).toHaveCount(2);
  await select(["Again.png", "a"]);
  await asked.getByRole("button", { name: "Upload anyway" }).click();
  await expect(photos).toHaveCount(3);

  await page.getByRole("button", { name: "Details", exact: true }).click();
  await page.getByRole("button", { name: "Find duplicates" }).click();
  await expect(page.getByRole("heading", { name: "Duplicates" })).toBeFocused();
  const group = page.getByRole("group", { name: "2 identical photos" });
  await expect(group.getByRole("radio", { name: /A\.png/ })).toBeChecked();
  await group.getByRole("radio", { name: /Again\.png/ }).check();
  await group.getByRole("button", { name: "Delete the other copy" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete extra copy" }).click();
  await expect(status).toHaveText("1 extra copy moved to the recycle bin.");
  await expect(group).toHaveCount(0);

  await page.getByRole("button", { name: "Album details" }).click();
  await page.getByRole("button", { name: "Open recycle bin" }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "A.png" })).toContainText(/Deleted by .+ on .+Removed for good on .+, in 30 days/);
  await page.getByRole("button", { name: "Restore A.png" }).click();
  await expect(status).toHaveText('"A.png" restored to "Trip".');
  await expect(page.getByText("The recycle bin is empty.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Empty recycle bin" })).toHaveCount(0);
  await page.getByRole("button", { name: "Album details" }).click();
  await page.getByRole("button", { name: "Photos", exact: true }).click();
  await expect(photos).toHaveCount(3);

  // Choosing a deleted photo again restores it instead of adding a copy.
  const remove = async (name: string) => {
    await page.locator(".photos-view").getByAltText(name, { exact: true }).click();
    await page.locator("dialog.viewer").getByRole("button", { name: "Delete photo" }).click();
    const dialog = page.getByRole("dialog", { name: "Delete photo?" });
    await expect(dialog).toContainText(`"${name}" will be moved to the recycle bin of "Trip" and can be restored for 30 days.`);
    await dialog.getByRole("button", { name: "Delete photo" }).click();
    await page.locator("dialog.viewer").getByRole("button", { name: "Close" }).click();
    // Closing goes back in the history, which finishes later.
    await expect(page).not.toHaveURL(/\/photos\//);
    await expect(status).toHaveText(`"${name}" moved to the recycle bin.`);
  };
  await page.locator(".photos-view").getByAltText("B.png", { exact: true }).click();
  const address = page.url();
  expect(address).toContain("/photos/demo-");
  await page.goBack();
  await remove("B.png");
  await page.evaluate((url) => {
    history.pushState(null, "", url);
    window.dispatchEvent(new PopStateEvent("popstate"));
  }, address);
  await expect(page.getByRole("heading", { name: "Photo not found" })).toBeFocused();
  await expect(page.getByAltText("B.png")).toHaveCount(0);
  await page.getByRole("button", { name: "Open the album" }).click();
  await select(["B.png", "b"], ["C.png", "c"]);
  await expect(asked.getByRole("listitem")).toHaveText(["B.pngIn the recycle bin"]);
  await expect(asked.getByRole("checkbox", { name: "Restore the photo from the recycle bin" })).toBeChecked();
  await expect(status).toHaveText("1 photo added.");
  await asked.getByRole("button", { name: "Skip duplicate" }).click();
  await expect(status).toHaveText('"B.png" restored from the recycle bin.');
  await expect(photos).toHaveCount(4);

  for (const name of ["A.png", "B.png", "C.png"]) await remove(name);
  await page.getByRole("button", { name: "Details", exact: true }).click();
  await page.getByRole("button", { name: "Open recycle bin" }).click();
  await page.getByRole("button", { name: "Delete B.png permanently" }).click();
  const permanently = page.getByRole("dialog", { name: "Delete permanently?" });
  await expect(permanently.getByRole("button", { name: "Cancel" })).toBeFocused();
  await permanently.getByRole("button", { name: "Delete permanently" }).click();
  await expect(status).toHaveText('"B.png" deleted.');
  await page.getByRole("button", { name: "Empty recycle bin" }).click();
  await expect(page.getByRole("dialog")).toContainText('All 2 photos in the recycle bin of "Trip" will be permanently deleted');
  await page.getByRole("dialog").getByRole("button", { name: "Empty recycle bin" }).click();
  await expect(status).toHaveText("2 photos deleted.");
  await expect(page.getByText("The recycle bin is empty.")).toBeVisible();
});

test("people see only the recycle bin their role allows, and duplicates of the album are not sent", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const album = { id: "one", title: "Trip", description: "", location: "", date: "", role: "Admin",
    photoCount: 1, coverPhotoId: "first", etag: "v1", binDays: 30 };
  const binned = (id: string) => ({ id, name: `${id}-${"long".repeat(20)}.jpg`, canDelete: true, deletedBy: "Ada",
    deletedAt: "2026-01-02T12:00:00.000Z", expiresAt: "2026-02-01T12:00:00.000Z" });
  let bin = [binned("second"), binned("third")];
  let restoring = 403;
  const calls: string[] = [];
  await page.route("**/api/albums**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace("/api/albums", "");
    if (path === "/one/duplicates") {
      const copy = createHash("sha256").update("Copy.jpg").digest("hex");
      const { digests } = request.postDataJSON();
      return route.fulfill({ status: 201, json: { items: digests.includes(copy) ? [{ digest: copy, id: "first", name: "Lake.jpg", inBin: false }] : [] } });
    }
    if (request.method() !== "GET") {
      calls.push(`${request.method()} ${path}${url.search}${path === "/one/photos" ? ` ${request.headers()["x-photo-name"]}` : ""}`.replace(/batch=[^ ]+/, "batch"));
      if (path.endsWith("/restore") && restoring === 403) return route.fulfill({ status: 403, json: { error: "Not allowed any more." } });
      bin = path === "/one/bin" ? [] : bin.filter(({ id }) => !path.includes(id));
      return route.fulfill({ status: path === "/one/photos" ? 201 : 200, json: { id: "new", cleanupPending: false, remaining: false, album } });
    }
    if (path === "") return route.fulfill({ json: { items: [album], cursor: null, canCreate: true } });
    if (path === "/one") return route.fulfill({ json: album });
    if (path === "/one/photos") return route.fulfill({ json: { items: [{ id: "first", name: "Lake.jpg", canDelete: true }], cursor: null } });
    if (path === "/one/users") return route.fulfill({ json: { items: [], cursor: null } });
    if (path === "/one/bin") return route.fulfill({ json: { items: bin, cursor: null } });
    return route.fulfill({ json: { url: `https://test.blob.core.windows.net${path}`, expiresOn: new Date(Date.now() + 300_000) } });
  });
  await page.route("https://test.blob.core.windows.net/**", (route) =>
    route.fulfill({ path: fileURLToPath(new URL("../public/favicon-16.png", import.meta.url)) }));
  const open = async () => {
    await startGallery(page);
    await openAlbum(page, "Trip").click();
    await page.getByRole("button", { name: "Details", exact: true }).click();
  };

  await open();
  await page.getByRole("button", { name: "Open recycle bin" }).click();
  await expect(page.locator(".photo-list img").first()).toHaveAttribute("src", /\/one\/bin\/second\/thumbnail$/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
  const restore = page.getByRole("button", { name: /^Restore second/ });
  await restore.click();
  await expect(page.getByText(/was not restored. Not allowed any more/)).toBeVisible();
  restoring = 200;
  await restore.click();
  await expect(page.getByRole("listitem").filter({ hasText: "Deleted by Ada" })).toHaveCount(1);
  await page.getByRole("button", { name: "Empty recycle bin" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Empty recycle bin" }).click();
  await expect(page.getByText("The recycle bin is empty.")).toBeVisible();

  album.role = "Contributor";
  bin = [binned("second")];
  await open();
  await page.getByRole("button", { name: "Open recycle bin" }).click();
  await expect(page.getByText("Trip · Photos you added")).toBeVisible();
  await expect(page.getByRole("button", { name: "Empty recycle bin" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Delete second.* permanently$/ })).toBeVisible();
  await page.getByRole("button", { name: "Album details" }).click();
  await page.getByRole("button", { name: "Photos", exact: true }).click();
  await page.locator('input[type="file"]').setInputFiles(["Copy.jpg", "New.jpg"].map((name) =>
    ({ name, mimeType: "image/jpeg", buffer: Buffer.from(name) })));
  await page.getByRole("dialog").getByRole("button", { name: "Skip duplicate" }).click();
  await expect(page.locator(".upload-history summary")).toHaveText("1 succeeded · 1 duplicate");

  album.role = "Reader";
  await open();
  await expect(page.getByRole("button", { name: /recycle bin|duplicates/ })).toHaveCount(0);
  expect(calls).toEqual(["POST /one/bin/second/restore", "POST /one/bin/second/restore",
    "DELETE /one/bin?until=2026-01-02T12%3A00%3A00.000Z", "POST /one/photos?batch New.jpg"]);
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
    if (path.endsWith("/duplicates")) return route.fulfill({ status: 201, json: { items: [] } });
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
    names.map((name) => ({ name, mimeType: "image/jpeg", buffer: Buffer.from(name) })));

  await startGallery(page);
  await openAlbum(page, "Trip").click();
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
  await openAlbum(page, "Party").click();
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
  await openAlbum(page, "Party").click();
  await select("1.jpg");
  await expect(summary).toHaveText("1 succeeded");
  await page.getByRole("button", { name: /Open your profile/ }).click();
  await page.getByRole("button", { name: "Log out" }).click();
  await expect(footer).toHaveCount(0);
  await startGallery(page);
  await expect(openAlbum(page, "Party")).toBeVisible();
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
  await openAlbum(page, "Trip").click();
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
  await expect(page.locator("dialog.viewer")).toHaveCount(0);
  await page.goBack();
  await expect(card).toHaveAttribute("src", /second\/thumbnail$/);

  album.role = "Reader";
  await startGallery(page);
  await expect(card).toHaveAttribute("src", /second\/thumbnail$/);
  await openAlbum(page, "Trip").click();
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
    { id: "one", title: "Beach", photoCount: 0, ...sizes(3 * MiB, MiB, 512) },
    { id: "two", title: "Alps", photoCount: 1, ...sizes(6 * MiB, MiB, 1024) },
  ];
  const full = { measuredAt: "2026-01-02T03:04:05.000Z", albums, unassigned: sizes(MiB, 0, 0),
    blobs: sizes(10 * MiB, 2 * MiB, 1536), tableEstimate: 2048 };
  const zero = sizes(0, 0, 0);
  let canViewStorage = false;
  let status = 503;
  let usage: object = full;
  await page.route("**/api/albums", (route) => route.fulfill({ json: { ...member, canViewStorage } }));
  await page.route("**/api/storage?*", (route) =>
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
  await expect(names).toHaveText(["Alps1 photo", "Beach0 photos", "Files outside current albums"]);
  const bars = await page.locator(".storage-bar").evaluateAll((all) =>
    all.map((bar) => Math.round(bar.firstElementChild!.getBoundingClientRect().width / bar.getBoundingClientRect().width * 100)));
  expect(bars, "each bar shows the share of all files").toEqual([58, 33, 8, 100]);
  await expect(page.locator(".storage-summary")).toContainText("Table records~2 KiB estimated");
  await expect(page.locator(".storage-summary")).not.toContainText("Costs per month/year");
  await expect(page.getByRole("columnheader", { name: "Costs per month/year" })).toHaveCount(0);
  await expect(page.locator(".storage-table tfoot")).toContainText("12 MiB");

  await table.getByRole("button", { name: "Album", exact: true }).click();
  await table.getByRole("button", { name: "Album", exact: true }).click();
  await expect(names).toHaveText(["Beach0 photos", "Alps1 photo", "Files outside current albums"]);
  await expect(page.getByRole("columnheader", { name: "Album" })).toHaveAttribute("aria-sort", "descending");
  await expect(page.getByLabel("Sort by")).toHaveValue("title:descending");
  await page.getByLabel("Find an album").fill("alp");
  await expect(names).toHaveText(["Alps1 photo"]);

  // A failed refresh keeps the earlier numbers, their time and the search.
  const measured = await page.getByText(/^Measured at/).textContent();
  status = 503;
  await page.getByRole("button", { name: "Refresh measurement" }).click();
  await expect(page.getByText(/earlier measurement is still shown/)).toBeVisible();
  await expect(names).toHaveText(["Alps1 photo"]);
  await expect(page.getByText(/^Measured at/)).toHaveText(measured!);
  status = 200;
  usage = { ...full, albums: albums.map((album) => ({ ...album, photoCount: 7 })) };
  await page.getByRole("button", { name: "Refresh measurement" }).click();
  await expect(names).toHaveText(["Alps7 photos"]);
  usage = { ...full, albums: albums.map(({ photoCount, ...album }) => album) };
  await page.getByRole("button", { name: "Refresh measurement" }).click();
  await expect(names).toHaveText(["AlpsPhoto count unavailable"]);
  await page.getByLabel("Find an album").fill("nothing");
  await expect(page.getByText("No albums match your search.")).toBeVisible();

  status = 200;
  usage = { ...full, albums: albums.map(({ id, title }) => ({ id, title, ...zero })), unassigned: zero, blobs: zero };
  await page.getByRole("button", { name: "Refresh measurement" }).click();
  await expect(page.getByText("No photo files are stored.")).toBeVisible();
  await expect(table).toBeHidden();
});

for (const width of [360, 1280]) {
  test(`storage costs show totals, album shares and explicit pricing fallback at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    const GiB = 1024 ** 3;
    const sizes = (total: number) => ({ original: total, preview: 0, thumbnail: 0, total });
    const pricing = { currency: "USD", region: "westeurope", source: "live", checkedAt: "2026-12-28T00:00:00.000Z",
      blobTiers: [{ fromGiB: 0, perGiBMonth: 0.0196 }], tablePerGiBMonth: 0.045 };
    const full = { measuredAt: "2026-12-28T00:00:00.000Z", pricing,
      albums: [
        { id: "one", title: "Beach", photoCount: 1, ...sizes(3 * GiB) },
        { id: "two", title: "Alps", photoCount: 1234, ...sizes(GiB) },
        { id: "tiny", title: "Tiny", photoCount: 1, ...sizes(1) },
        { id: "empty", title: "Empty", photoCount: 0, ...sizes(0) },
      ],
      unassigned: sizes(GiB), blobs: sizes(5 * GiB + 1), tableEstimate: GiB };
    let usage: object = full;
    await page.route("**/api/albums", (route) => route.fulfill({ json: { ...member, canViewStorage: true } }));
    await page.route("**/api/storage?*", (route) => route.fulfill({ json: usage }));
    await startGallery(page);
    await openSettings(page);
    await page.getByLabel("Currency", { exact: true }).selectOption("USD");
    await page.getByRole("button", { name: "Return to gallery" }).click();
    if (width === 360) await page.getByRole("button", { name: "Menu", exact: true }).click();
    await page.getByRole("button", { name: "Storage overview" }).click();
    const summary = page.locator(".storage-summary");
    await expect(summary).toContainText("Costs per month/year~$0.14 / ~1.72");
    await expect(summary).not.toContainText("Blob account capacity");
    await expect(page.getByText(/Azure publishes no fixed maximum/)).toHaveCount(0);
    await expect(page.getByText("Account capacity is not measured.")).toBeHidden();
    await expect(page.getByRole("columnheader", { name: "Costs per month/year", exact: true })).toBeVisible();
    await expect(page.getByRole("columnheader")).toHaveCount(6);
    const rows = page.locator(".storage-table tbody tr");
    await expect(rows.filter({ hasText: "Beach" }).locator("td").last()).toHaveText("~$0.06 / ~0.71");
    await expect(rows.filter({ hasText: "Alps" }).locator("td").last()).toHaveText("~$0.02 / ~0.24");
    await expect(rows.filter({ hasText: "Tiny" }).locator("td").last()).toHaveText("<$0.01 / <0.01");
    await expect(rows.filter({ hasText: "Empty" }).locator("td").last()).toHaveText("~$0.00 / ~0.00");
    await expect(page.locator(".storage-table tfoot td").last()).toHaveText("~$0.10 / ~1.18");
    const notes = page.locator(".storage-panel > p:visible");
    await expect(notes).toHaveCount(2);
    await expect(notes.first()).toContainText("~$0.05 / ~0.54 per month/year; not in album costs");
    await expect(notes.first()).toContainText("Counts exclude recycle bins; sizes include them and unfinished uploads.");
    await expect(page.getByText(/^Online retail rates:/)).toContainText("westeurope");
    await expect(page.getByText(/^Online retail rates:/)).toContainText("Estimates, not a bill.");
    await expect(rows.filter({ hasText: "Alps" }).locator("th")).toHaveText("Alps1,234 photos");
    await expect(rows.filter({ hasText: "Empty" }).locator("th")).toHaveText("Empty0 photos");
    expect((await rows.first().boundingBox())!.height).toBeLessThanOrEqual(48);
    expect(await page.locator(".storage-scroll").evaluate((node) =>
      getComputedStyle(node).overflowX)).toBe("auto");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: testInfo.outputPath("storage-costs.png"), fullPage: true });
    if (width === 360) {
      await page.locator(".storage-scroll").evaluate((node) => { node.scrollLeft = node.scrollWidth; });
      await page.screenshot({ path: testInfo.outputPath("storage-cost-column.png"), fullPage: true });
      await page.locator(".storage-scroll").evaluate((node) => { node.scrollLeft = 0; });
    }
    usage = { ...full, albums: full.albums.map((album) => album.id === "one" ? {
      ...album, title: "Beach holidays with an exceptionally long album name that must wrap without widening the page",
    } : album) };
    await page.getByRole("button", { name: "Refresh measurement" }).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await expect(rows.first().getByRole("button")).toContainText("Beach holidays");
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: testInfo.outputPath("storage-long-title.png"), fullPage: true });
    await page.getByLabel("Find an album").fill("no match");
    await expect(page.getByRole("cell", { name: "No albums match your search." })).toHaveAttribute("colspan", "6");
    await page.getByLabel("Find an album").fill("");
    usage = { ...full, pricing: { ...pricing, source: "estimate",
      warning: "Azure retail pricing is unavailable. Using the saved West Europe price estimate." } };
    await page.getByRole("button", { name: "Refresh measurement" }).click();
    await expect(page.getByText(/^Saved price estimate:/)).toContainText("Azure retail pricing is unavailable.");
    await expect(summary).toContainText("~$0.14 / ~1.72");
    usage = { ...full, pricing: undefined };
    await page.getByRole("button", { name: "Refresh measurement" }).click();
    await expect(summary).toContainText("Costs per month/yearUnavailable");
    await expect(rows.filter({ hasText: "Beach" }).locator("td").last()).toHaveText("Unavailable");
    usage = { ...full, pricing: { ...pricing, currency: "EUR" } };
    await page.getByRole("button", { name: "Refresh measurement" }).click();
    await expect(summary).toContainText("Costs per month/yearUnavailable");
    usage = { ...full, albums: [], unassigned: sizes(0), blobs: sizes(0), tableEstimate: 0 };
    await page.getByRole("button", { name: "Refresh measurement" }).click();
    await expect(summary).toContainText("Costs per month/year~$0.00 / ~0.00");
    await expect(page.getByText("No photo files are stored.")).toBeVisible();
  });
}

test("storage currency defaults to None, persists, and displays only the selected short symbol", async ({ page }) => {
  const GiB = 1024 ** 3;
  const sizes = { original: GiB, preview: 0, thumbnail: 0, total: GiB };
  const requests: string[] = [];
  await page.route("**/api/albums", (route) => route.fulfill({ json: { ...member, canViewStorage: true } }));
  await page.route("**/api/storage?*", (route) => {
    const currency = new URL(route.request().url()).searchParams.get("currency")!;
    requests.push(currency);
    const price = currency === "EUR" ? 0.0179 : currency === "CZK" ? 0.4362 : 0.0196;
    return route.fulfill({ json: {
      measuredAt: "2026-12-28T00:00:00Z", albums: [{ id: "one", title: "Beach", photoCount: 1, ...sizes }],
      blobs: sizes, unassigned: { original: 0, preview: 0, thumbnail: 0, total: 0 }, tableEstimate: 0,
      // An older service may send prices even when None was requested.
      pricing: { currency: currency === "none" ? "USD" : currency, source: "live", region: "westeurope",
        checkedAt: "2026-12-28T00:00:00Z", blobTiers: [{ fromGiB: 0, perGiBMonth: price }], tablePerGiBMonth: 0.045 },
    } });
  });
  await startGallery(page);
  await openSettings(page);
  const selector = page.getByLabel("Currency", { exact: true });
  await expect(selector).toHaveValue("none");
  await expect(selector.locator("option")).toHaveText(["None", "USD ($)", "EUR (\u20ac)", "CZK (K\u010d)"]);
  await page.getByRole("button", { name: "Return to gallery" }).click();
  const open = page.getByRole("button", { name: "Storage overview" });
  await open.click();
  const summary = page.locator(".storage-summary");
  await expect(summary).not.toContainText("Costs per month/year");
  await expect(page.getByRole("columnheader", { name: "Costs per month/year" })).toHaveCount(0);
  await expect(page.getByText(/^Online retail rates:/)).toBeHidden();
  await expect(page.getByText(/^Counts exclude recycle bins/)).not.toContainText("per month/year");
  await expect(page.getByText(/^Blob rates/)).toBeHidden();
  expect(requests.at(-1)).toBe("none");

  for (const [currency, expected] of [
    ["USD", "~$0.02 / ~0.24"], ["EUR", "~\u20ac0.02 / ~0.21"], ["CZK", "~0.44 / ~5.23 K\u010d"],
  ]) {
    await openSettings(page);
    await selector.selectOption(currency);
    // A real navigation reloads the module and its browser preference.
    await startGallery(page);
    await openSettings(page);
    await expect(selector).toHaveValue(currency);
    await page.getByRole("button", { name: "Return to gallery" }).click();
    await open.click();
    await expect(summary).toContainText(`Costs per month/year${expected}`);
    await expect(page.locator(".storage-table tbody td").last()).toHaveText(expected);
    await expect(summary).not.toContainText(currency);
    expect(requests.at(-1)).toBe(currency);
  }
  await openSettings(page);
  await selector.selectOption("none");
  await page.getByRole("button", { name: "Return to gallery" }).click();
  await expect(summary).not.toContainText("Costs per month/year");
  await expect(page.getByRole("columnheader", { name: "Costs per month/year" })).toHaveCount(0);
  expect(requests.at(-1)).toBe("none");
});

async function mockLibrary(page: import("@playwright/test").Page, { role = "Contributor", date = "2024-07" } = {}) {
  const albums = [
    { id: "one", title: "Trip", description: "", location: "Italy", date, role, photoCount: 3, coverPhotoId: "a", etag: "v1" },
    { id: "two", title: "Garden", description: "", location: "", date: "2021", role, photoCount: 0, coverPhotoId: null, etag: "v1" },
  ];
  const photos = [
    { id: "a", name: "Lake.jpg", width: 400, height: 300, date: "", properties: [["Date taken", "2024-07-09 10:00"]],
      uploadedAt: "2026-02-03T10:00:00.000Z", uploader: { id: "u1", name: "Ana Kova", imageUrl: "", isSelf: false } },
    { id: "b", name: "Scan 1.jpg", width: 300, height: 400, date: "", uploadedAt: "2026-02-03T10:00:00.000Z",
      uploader: { id: "u2", name: "Bob", imageUrl: "", isSelf: true } },
    { id: "c", name: "Scan 2.jpg", width: 300, height: 400, date: "", uploadedAt: "2026-02-03T10:00:00.000Z" },
  ];
  const changes: unknown[] = [];
  await page.route("**/api/albums**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const album = albums.find(({ id }) => path.includes(`/${id}`));
    if (path.endsWith("/albums")) return route.fulfill({ json: { items: albums, cursor: null, canCreate: true } });
    if (route.request().method() === "PATCH") {
      const { photoIds, date } = route.request().postDataJSON();
      changes.push({ photoIds, date });
      const items = photos.filter(({ id }) => photoIds.includes(id));
      for (const photo of items) photo.date = date;
      return route.fulfill({ json: { items, album } });
    }
    if (path.endsWith("/users")) return route.fulfill({ json: { items: [], cursor: null } });
    if (path.endsWith("/photos")) return route.fulfill({ json: { items: album?.id === "one" ? photos : [], cursor: null } });
    if (album && path.endsWith(album.id)) return route.fulfill({ json: album });
    return route.fulfill({ json: { url: `https://test.blob.core.windows.net${path}`, expiresOn: new Date(Date.now() + 300_000) } });
  });
  await page.route("https://test.blob.core.windows.net/**", (route) =>
    route.fulfill({ path: fileURLToPath(new URL("../public/favicon-16.png", import.meta.url)) }));
  return changes;
}

test("the album view is remembered, and a search lasts through a visit to an album", async ({ page }) => {
  await mockLibrary(page);
  await startGallery(page);
  const titles = page.locator(".gallery-content .album-title");
  await expect(page.getByRole("radio", { name: "List" })).toBeChecked();
  await expect(titles).toHaveText(["Trip", "Garden"]);
  await page.getByRole("radio", { name: "Timeline" }).check({ force: true });
  await expect(page.locator(".timeline-period h2")).toHaveText(["July 2024", "2021"]);
  await page.getByLabel("Sort", { exact: true }).selectOption("oldest");
  await expect(titles).toHaveText(["Garden", "Trip"]);

  await startGallery(page);
  await expect(page.getByRole("radio", { name: "Timeline" })).toBeChecked();
  await expect(titles).toHaveText(["Garden", "Trip"]);
  await page.getByLabel("Search albums").fill("ital");
  await expect(titles).toHaveText(["Trip"]);
  await openAlbum(page, "Trip").click();
  await page.goBack();
  await expect(page.getByLabel("Search albums")).toHaveValue("ital");
  await expect(titles).toHaveText(["Trip"]);
});

/** Albums of every kind: dated by month and by year, without a date, and closed to the person. */
async function mockCollection(page: import("@playwright/test").Page, view: string, titles: Record<string, string> = {}) {
  const album = (id: string, date: string, photoCount: number) => ({
    id, title: titles[id] ?? id, description: "", location: "", date, role: "Contributor", photoCount, coverPhotoId: "a", etag: "v1",
  });
  const items = [album("Garden", "2026-05", 1), album("Lake", "2026-06", 1200), album("Scans", "", 4), album("Trip", "2024", 2),
    { id: "closed", title: "Closed album", role: null }];
  await page.addInitScript((value) => localStorage.setItem("galleb.albums-view", value), view);
  await page.route("**/api/albums**", (route) => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({ json: path.endsWith("/albums") ? { items, cursor: null, canCreate: true }
      : { url: `https://test.blob.core.windows.net${path}`, expiresOn: new Date(Date.now() + 300_000) } });
  });
  await page.route("https://test.blob.core.windows.net/**", (route) => route.fulfill({
    contentType: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#fff"/></svg>',
  }));
}

for (const width of [360, 1280]) {
  for (const colorScheme of ["light", "dark"] as const) {
    test(`album stacks stay painted across collection layouts in ${colorScheme} at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      const counts = [0, 1, 2, 3, 1200];
      const items = ["2026-06", "2026-05", ""].flatMap((date, period) => counts.map((photoCount) => ({
        id: `${period}-${photoCount}`, title: `Album ${period}-${photoCount}`, date, photoCount,
        description: "", location: "", role: "Contributor", coverPhotoId: photoCount ? "a" : null, etag: "v1",
      })));
      const photoRequests: string[] = [];
      page.on("request", (request) => {
        if (/\/photos(?:\/|\?|$)/.test(new URL(request.url()).pathname)) photoRequests.push(request.url());
      });
      await mockCollection(page, "grid");
      await page.route("**/api/albums", (route) => route.fulfill({ json: { items, cursor: null, canCreate: true } }));
      await startGallery(page);
      await page.locator("body").evaluate((body) => body.classList.add("gallery-open"));
      await expect(page.locator(".album-results [data-album-id]")).toHaveCount(items.length);
      for (const image of await page.locator(".album-results img").all()) {
        await image.scrollIntoViewIfNeeded();
        await expect(image).toHaveAttribute("src", /thumbnail$/);
        await image.evaluate((image: HTMLImageElement) => image.decode());
      }
      const loadedPhotoRequests = [...photoRequests];

      const expectStacks = async (layout: "Grid" | "Timeline" | "List") => {
        await page.getByRole("radio", { name: layout, exact: true }).check({ force: true });
        await expect(page.getByRole("radio", { name: layout, exact: true })).toBeChecked();
        await page.evaluate(() => window.scrollTo(0, 0));
        const geometry = await page.locator(".album-results [data-album-id]").evaluateAll((cards) => cards.map((card) => {
          const pile = card.querySelector(".album-pile")!;
          const { x, y, width, height } = pile.getBoundingClientRect();
          const grid = card.closest("ul")!.getBoundingClientRect();
          const period = card.closest(".timeline-period");
          const heading = period?.querySelector("h2")?.getBoundingClientRect();
          const previous = period?.previousElementSibling?.getBoundingClientRect();
          return {
            id: (card as HTMLElement).dataset.albumId!, x: x + scrollX, y: y + scrollY, width, height,
            aspectRatio: getComputedStyle(card).aspectRatio,
            gridTop: grid.top + scrollY, headingBottom: heading ? heading.bottom + scrollY : null,
            previousBottom: previous ? previous.bottom + scrollY : null,
            layers: ["::before", "::after"].map((pseudo) => {
              const style = getComputedStyle(pile, pseudo);
              return { shown: style.content !== "none" && style.display !== "none",
                top: parseFloat(style.top), left: parseFloat(style.left), width: parseFloat(style.width),
                height: parseFloat(style.height), color: style.backgroundColor };
            }),
          };
        }));
        const step = layout === "List" ? 3 : 5;
        for (const card of geometry) {
          const count = Number(card.id.split("-")[1]);
          const sheets = count > 2 ? 2 : count > 1 ? 1 : 0;
          expect(card.layers.map(({ shown }) => shown), card.id).toEqual([sheets > 0, sheets > 1]);
          for (const [index, layer] of card.layers.slice(0, sheets).entries()) {
            expect(layer.top).toBe(-step * (index + 1));
            expect(layer.left / card.width).toBeCloseTo(0.04 * (index + 1), 2);
            expect(layer.width / card.width).toBeCloseTo(1 - 0.08 * (index + 1), 2);
            expect(layer.height).toBe(24);
          }
          if (layout !== "List") {
            expect(card.aspectRatio).toBe("16 / 9");
          }
          if (layout === "Timeline") {
            expect(card.y - sheets * step, card.id).toBeGreaterThanOrEqual(card.gridTop);
            expect(card.y - sheets * step).toBeGreaterThanOrEqual(card.previousBottom ?? 0);
            if (width === 360) expect(card.y - sheets * step).toBeGreaterThan(card.headingBottom!);
          }
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        if (layout === "List") return;
        // Sample actual painted pixels, not just pseudo-element styles: negative z-index layers
        // can exist with correct geometry yet be clipped or hidden by an ancestor.
        const picture = (await page.screenshot({ fullPage: true, scale: "css" })).toString("base64");
        const painted = await page.evaluate(async ({ picture, geometry, step }) => {
          const image = new Image();
          image.src = `data:image/png;base64,${picture}`;
          await image.decode();
          const canvas = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height });
          const context = canvas.getContext("2d", { willReadFrequently: true })!;
          return geometry.flatMap((card) => card.layers.filter(({ shown }) => shown).map((layer, index) => {
            context.fillStyle = layer.color;
            context.fillRect(0, 0, 1, 1);
            const expected = [...context.getImageData(0, 0, 1, 1).data];
            context.drawImage(image, 0, 0);
            const actual = [...context.getImageData(Math.round(card.x + card.width / 2),
              Math.round(card.y - step * (index + 0.5)), 1, 1).data];
            return { id: card.id, index, difference: Math.max(...actual.map((value, channel) => Math.abs(value - expected[channel]))) };
          }));
        }, { picture, geometry, step });
        for (const { id, index, difference } of painted) expect(difference, `${layout} ${id} sheet ${index}`).toBeLessThanOrEqual(1);
      };

      for (const strength of ["default", "stronger"]) {
        await page.evaluate((strength) => { document.documentElement.dataset.albumShadows = strength; }, strength);
        for (const layout of ["Grid", "Timeline", "List", "Grid", "Timeline"] as const) await expectStacks(layout);
      }
      await expect(page.locator(".timeline-period h2")).toHaveText(["June 2026", "May 2026", "No date yet"]);
      // Switching layouts keeps the existing covers; decorative sheets never load photos.
      expect(photoRequests.filter((url) => new URL(url).pathname.endsWith("/photos"))).toEqual([]);
      expect(photoRequests).toEqual(loadedPhotoRequests);
      if (width === 360) {
        await page.getByLabel("Jump to date", { exact: true }).selectOption("");
      } else {
        await page.getByRole("navigation", { name: "Gallery" }).getByRole("button", { name: /^No date yet( \d+)?$/ }).click();
      }
      await expect(page.locator(".timeline-period.is-undated h2")).toBeFocused();
      await page.emulateMedia({ reducedMotion: "no-preference" });
      const card = page.locator('.album-tile[data-album-id="0-3"]');
      await card.hover();
      await expect(card.locator(".album-cover")).toHaveCSS("transform", "matrix(1.03, 0, 0, 1.03, 0, 0)");
      await card.focus();
      await expect(card).toBeFocused();
    });
  }
}

async function mockTimelineDensity(page: import("@playwright/test").Page) {
  await mockCollection(page, "timeline");
  const items = ([["2026-12", 2], ["2026-11", 1], ["2026-09", 6], ["2025", 1], ["", 1]] as const)
    .flatMap(([date, count]) => Array.from({ length: count }, (_, index) => ({
      id: `${date || "undated"}-${index}`, date, role: "Contributor", description: "", location: "",
      title: date === "2026-09" && index === 0
        ? "Three generations together for a September holiday at the lake and the old family house"
        : `Album ${date || "without a date"} ${index + 1}`,
      photoCount: 3, coverPhotoId: "a", etag: "v1",
    })));
  await page.route("**/api/albums", (route) => route.fulfill({ json: { items, cursor: null, canCreate: true } }));
  await startGallery(page);
  await page.evaluate(async () => { document.body.classList.add("gallery-open"); await document.fonts.ready; });
  await expect(page.locator(".timeline-period")).toHaveCount(5);
}

for (const [width, expandedColumns, collapsedColumns] of [
  [901, 1, 1], [1100, 1, 2], [1280, 2, 2], [1536, 3, 3], [1846, 3, 4], [2560, 4, 4],
]) {
  test(`timeline density follows available width and aligns sparse periods at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await mockTimelineDensity(page);
    await expect(page.locator(".timeline-period h2")).toHaveText([
      "December 2026", "November 2026", "September 2026", "2025", "No date yet",
    ]);

    for (const [collapsed, columns] of [[false, expandedColumns], [true, collapsedColumns]] as const) {
      if (collapsed) await page.getByRole("button", { name: "Menu", exact: true }).click();
      const periods = await page.locator(".timeline-period").evaluateAll((sections) => sections.map((section) => {
        const grid = section.querySelector(".album-grid")!;
        const bounds = grid.getBoundingClientRect();
        const heading = section.querySelector("h2")!;
        const headingBounds = heading.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(heading);
        const labels = [...range.getClientRects()].filter(({ width }) => width > 0).map(({ left, right }) => ({ left, right }));
        return {
          left: bounds.left, right: bounds.right, headingRight: headingBounds.right,
          labels,
          cards: [...grid.querySelectorAll(".album-tile")].map((card) => {
            const { x, y, width, height } = card.getBoundingClientRect();
            return { x, y, width, height, whole: card.scrollWidth <= card.clientWidth + 1 };
          }),
        };
      }));
      const dense = periods[2].cards;
      expect(dense.filter(({ y }) => Math.abs(y - dense[0].y) < 1)).toHaveLength(columns);
      for (const period of periods) {
        expect(period.left).toBeCloseTo(periods[0].left, 1);
        expect(period.headingRight + 24).toBeLessThanOrEqual(period.left);
        for (const label of period.labels) expect(label.right).toBeLessThanOrEqual(period.headingRight + 1);
        for (const [index, card] of period.cards.entries()) {
          expect(card.width).toBeCloseTo(dense[0].width, 1);
          expect(card.x).toBeCloseTo(dense[index % columns].x, 1);
          expect(card.x + card.width).toBeLessThanOrEqual(period.right + 1);
          expect(card.width).toBeGreaterThanOrEqual(336);
          expect(card.height).toBeGreaterThanOrEqual(card.width * 9 / 16 - 1);
          expect(card.whole).toBe(true);
        }
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({ path: testInfo.outputPath(collapsed ? "collapsed.png" : "expanded.png"), fullPage: true });
    }

    await page.getByLabel("Jump to date", { exact: true }).selectOption("2026-09");
    await expect(page.locator('[data-period="2026-09"] h2')).toBeFocused();
    const heading = page.locator('[data-period="2026-09"] h2');
    await page.evaluate(() => window.scrollBy(0, 60));
    expect((await heading.boundingBox())!.y).toBeCloseTo(20, 0);
    await page.getByLabel("Sort", { exact: true }).selectOption("oldest");
    await expect(page.locator(".timeline-period h2")).toHaveText([
      "2025", "September 2026", "November 2026", "December 2026", "No date yet",
    ]);
  });
}

for (const width of [320, 360]) {
  for (const enlargedText of [false, true]) {
    test(`timeline sparse and dense periods stay usable at ${width}px${enlargedText ? " with 200% text" : ""}`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: 800 });
      await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
      await mockTimelineDensity(page);
      if (enlargedText) await page.locator("html").evaluate((root) => { root.style.fontSize = "200%"; });
      const periods = await page.locator(".timeline-period").evaluateAll((sections) => sections.map((section) => {
        const heading = section.querySelector("h2")!.getBoundingClientRect();
        return [...section.querySelectorAll(".album-tile")].map((card) => {
          const bounds = card.getBoundingClientRect();
          const title = card.querySelector(".album-title")!;
          return { width: bounds.width, left: bounds.left, right: bounds.right,
            above: bounds.top - heading.bottom, whole: title.scrollWidth <= title.clientWidth + 1 };
        });
      }));
      for (const [index, cards] of periods.entries()) {
        for (const card of cards) {
          if (index < periods.length - 1) expect(card.width).toBeCloseTo(periods[0][0].width, 1);
          expect(card.left).toBeGreaterThanOrEqual(0);
          expect(card.right).toBeLessThanOrEqual(width);
          expect(card.above).toBeGreaterThanOrEqual(10);
          expect(card.whole).toBe(true);
        }
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.getByLabel("Jump to date", { exact: true }).selectOption("");
      await expect(page.locator(".is-undated h2")).toBeFocused();
      await page.locator('.is-undated .album-tile').focus();
      await expect(page.locator('.is-undated .album-tile')).toBeFocused();
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: testInfo.outputPath("mobile.png"), fullPage: true });
    });
  }
}

for (const width of [360, 1280]) {
  test(`one line joins the dated periods of the album timeline, with a circle at each, at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ forcedColors: "active" });
    await mockCollection(page, "timeline");
    await startGallery(page);
    const headings = page.locator(".timeline-period h2");
    const drawn = () => page.locator(".timeline-period").evaluateAll((periods) => periods.map((period) => {
      const heading = period.querySelector("h2")!;
      const line = getComputedStyle(period, "::before");
      const circle = getComputedStyle(heading, "::after");
      const top = period.getBoundingClientRect().top + parseFloat(line.top);
      return {
        line: line.content !== "none" && line.borderLeftStyle === "solid" ? [top, top + parseFloat(line.height)] : null,
        circle: circle.content !== "none" && circle.borderTopStyle === "solid"
          ? heading.getBoundingClientRect().top + parseFloat(circle.top) : null,
        lineX: period.getBoundingClientRect().left + parseFloat(line.left) + parseFloat(line.borderLeftWidth) / 2,
        circleX: heading.getBoundingClientRect().left + parseFloat(circle.left),
        newYear: parseFloat(getComputedStyle(heading.querySelector(".timeline-year") ?? heading).fontSize)
          > parseFloat(getComputedStyle(heading).fontSize),
      };
    }));
    const expectOneLine = async (newYears: boolean[]) => {
      const periods = await drawn();
      const dated = periods.slice(0, newYears.length);
      expect(dated.map(({ newYear }) => newYear)).toEqual(newYears);
      for (const [index, { line, circle, lineX, circleX }] of dated.entries()) {
        expect(circleX).toBeCloseTo(lineX, 1);
        expect(circle).toBeGreaterThanOrEqual(line![0]);
        expect(circle).toBeLessThan(line![1]);
        if (index) expect(Math.abs(line![0] - dated[index - 1].line![1])).toBeLessThan(1);
      }
      // Albums without a date are not a place in time.
      for (const { line, circle, newYear } of periods.slice(newYears.length)) expect([line, circle, newYear]).toEqual([null, null, false]);
    };

    await expect(headings).toHaveText(["June 2026", "May 2026", "2024", "No date yet"]);
    await expectOneLine([true, false, true]);
    await page.getByLabel("Sort", { exact: true }).selectOption("oldest");
    await expect(headings).toHaveText(["2024", "May 2026", "June 2026", "No date yet"]);
    await expectOneLine([true, true, false]);
    await page.getByLabel("Search albums").fill("trip");
    await expect(headings).toHaveText(["2024"]);
    await expectOneLine([true]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

test("the albums page counts only what is shared with the person, and ends only once it has loaded", async ({ page }) => {
  await mockCollection(page, "list");
  let answer = () => {};
  const held = new Promise<void>((resolve) => { answer = resolve; });
  await page.route("**/api/albums", async (route) => { await held; await route.fallback(); });
  await startGallery(page);
  const content = page.locator(".gallery-content");
  await expect(page.locator(".album-skeletons")).toBeAttached();
  await expect(content).not.toContainText("End of collection");
  answer();
  await expect(page.locator(".albums-summary")).toHaveText(`4 albums · ${(1207).toLocaleString()} photos`);
  const footer = page.locator(".collection-footer");
  await expect(footer).toHaveText("4 albums · 1 not shared with youEnd of collection");
  await expect(openAlbum(page, "Closed album")).toHaveText("Closed albumNot a member · title only");
  await page.getByLabel("Search albums").fill("a");
  await expect(footer).toHaveText("4 of 5 albums shown");
  await page.getByLabel("Search albums").fill("nothing like this");
  await expect(footer).toBeHidden();
  await page.getByRole("button", { name: "Clear search" }).click();
  await expect(footer).toContainText("End of collection");
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`the text on an album card stays whole and readable over a white cover in ${colorScheme}`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 900 });
    await page.emulateMedia({ colorScheme });
    await mockCollection(page, "grid", { Lake: "Three generations at the lake, with everybody who could make it to the old house this summer" });
    await startGallery(page);
    // The palette is on the page body, which this page did not get from index.html.
    await page.locator("body").evaluate((body) => body.classList.add("gallery-open"));
    const card = page.locator(".album-tile").first();
    await expect(card.locator("img")).toHaveJSProperty("complete", true);
    await expect(card.locator("img")).toHaveAttribute("src", /thumbnail$/);
    const parts = card.locator(".album-title, .album-meta, .album-role");
    await expect(parts).toHaveCount(3);
    const outer = (await card.boundingBox())!;
    const text = await parts.evaluateAll((elements) => elements.map((element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      const color = getComputedStyle(element).color;
      element.setAttribute("style", "color: transparent");
      return { name: element.className, x, y, width, height, color,
        whole: element.scrollWidth <= element.clientWidth + 1 };
    }));
    for (const { name, x, y, width, height, whole } of text) {
      expect(whole, name).toBe(true);
      expect(x, name).toBeGreaterThanOrEqual(outer.x);
      expect(y, name).toBeGreaterThanOrEqual(outer.y);
      expect(x + width, name).toBeLessThanOrEqual(outer.x + outer.width);
      expect(y + height, name).toBeLessThanOrEqual(outer.y + outer.height);
    }
    const picture = (await page.screenshot({ scale: "css" })).toString("base64");
    const contrasts = await page.evaluate(async ({ picture, text }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${picture}`;
      await image.decode();
      const canvas = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height });
      const context = canvas.getContext("2d", { willReadFrequently: true })!;
      const luminance = ([...color]: ArrayLike<number> & Iterable<number>) => color.slice(0, 3).map((value) => value / 255)
        .map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
        .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
      return text.map(({ name, x, y, width, height, color }) => {
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
        const front = luminance(context.getImageData(0, 0, 1, 1).data);
        context.drawImage(image, 0, 0);
        let lowest = 21;
        // The middle of the text: the corners of the role mark are round.
        for (let row = Math.ceil(y) + 1; row < y + height - 1; row++) {
          const back = luminance(context.getImageData(Math.round(x + width / 2), row, 1, 1).data);
          lowest = Math.min(lowest, (Math.max(front, back) + 0.05) / (Math.min(front, back) + 0.05));
        }
        return { name, lowest };
      });
    }, { picture, text });
    for (const { name, lowest } of contrasts) expect(lowest, name).toBeGreaterThanOrEqual(4.5);
  });
}
test("editors date the photos without a camera date together; readers are not asked", async ({ page }) => {
  const changes = await mockLibrary(page, { date: "" });
  await startGallery(page);
  await openAlbum(page, "Trip").click();
  const periods = page.locator(".photo-period h2");
  await expect(page.locator(".date-prompt")).toContainText("2 photos have no date from the camera");
  await page.getByRole("button", { name: "Set a date" }).click();
  await expect(page.locator(".selection-count")).toHaveText("2 selected");
  await page.getByRole("button", { name: "Change date" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Year").fill("3024");
  await dialog.getByRole("button", { name: "Save date" }).click();
  await expect(dialog.getByRole("alert")).not.toBeEmpty();
  expect(changes).toEqual([]);
  await dialog.getByLabel("Year").fill("1998");
  await dialog.getByLabel("Month").selectOption({ label: "August" });
  await dialog.getByRole("button", { name: "Save date" }).click();
  await expect(dialog).toHaveCount(0);
  expect(changes).toEqual([{ photoIds: ["b", "c"], date: "1998-08" }]);
  await expect(periods).toHaveText(["August 1998", "July 2024"]);
  await expect(page.locator(".date-prompt")).toBeHidden();

  await mockLibrary(page, { role: "Reader", date: "" });
  await startGallery(page);
  await openAlbum(page, "Trip").click();
  await expect(page.getByAltText("Lake.jpg")).toBeVisible();
  await expect(page.locator(".date-prompt")).toBeHidden();
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await expect(page.locator(".selection-actions").getByRole("button")).toHaveText(["Download"]);
});

test("full screen leaves only the photo, and Escape steps back one level at a time", async ({ page }) => {
  await mockLibrary(page);
  await startGallery(page);
  await openAlbum(page, "Trip").click();
  await page.getByAltText("Lake.jpg").click();
  const viewer = page.locator("dialog.viewer");
  const fullScreen = viewer.getByRole("button", { name: "Full screen", exact: true });
  await fullScreen.click();
  await expect(viewer.getByRole("button", { name: "Exit full screen" })).toBeFocused();
  for (const part of [".viewer-bar", ".viewer-strip", ".viewer-panel"]) await expect(viewer.locator(part)).toBeHidden();
  await page.keyboard.press("ArrowRight");
  await expect(viewer.locator(".viewer-image")).toHaveAttribute("alt", "Scan 1.jpg");
  await page.keyboard.press("Escape");
  await expect(viewer.locator(".viewer-caption")).toContainText("Scan 1.jpg");
  await expect(viewer.locator(".viewer-panel")).toBeVisible();
  await expect(fullScreen).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Scan 1.jpg" })).toBeFocused();
});

test("each setting changes which photos show their uploader; the photo information always does", async ({ page }) => {
  await mockLibrary(page);
  await startGallery(page);
  await openAlbum(page, "Trip").click();
  const uploaders = page.locator(".photo-uploader");
  const lake = page.locator('[data-photo-id="a"]');
  await expect(uploaders.locator(".uploader-name")).toHaveText(["Ana Kova"]);
  await expect(uploaders).toHaveCSS("opacity", "0");
  await expect(lake).toHaveAccessibleName("Lake.jpg Uploaded by Ana Kova");
  await lake.hover();
  await expect(uploaders).toHaveCSS("opacity", "1");
  await page.mouse.move(0, 0);
  await expect(uploaders).toHaveCSS("opacity", "0");
  await lake.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(lake).toBeFocused();
  await expect(uploaders).toHaveCSS("opacity", "1");

  await openSettings(page);
  const others = page.getByLabel("Only for other people's photos");
  await expect(page.getByRole("radio", { name: "On hover or focus" })).toBeChecked();
  await expect(others).toBeChecked();
  await page.getByRole("radio", { name: "Always" }).check({ force: true });
  await others.uncheck();

  await startGallery(page);
  await openAlbum(page, "Trip").click();
  await expect(uploaders.locator(".uploader-name")).toHaveText(["You", "Ana Kova"]);
  for (const uploader of await uploaders.all()) await expect(uploader).toHaveCSS("opacity", "1");

  await openSettings(page);
  await page.getByRole("radio", { name: "Never" }).check({ force: true });
  await expect(others).toBeDisabled();
  await page.goBack();
  await expect(lake).toHaveAccessibleName("Lake.jpg");
  await expect(uploaders).toHaveCount(0);
  await lake.click();
  const upload = page.locator(".viewer-upload dd");
  await expect(upload).toHaveText([/Ana Kova$/, /2026/]);
  await page.keyboard.press("ArrowLeft");
  await expect(upload).toHaveText(["Unknown", /2026/]);
  await page.keyboard.press("ArrowLeft");
  await expect(upload.first()).toHaveText(/You$/);
});

test("on a touch screen only the Always setting shows uploaders in the grid", async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 360, height: 640 } });
  const page = await context.newPage();
  await mockLibrary(page);
  await startGallery(page);
  await openAlbum(page, "Trip").tap();
  await expect(page.locator('[data-photo-id="a"]')).toBeVisible();
  await expect(page.locator(".photo-uploader")).toBeHidden();
  await openSettings(page);
  await page.getByRole("radio", { name: "Always" }).check({ force: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
  await page.goBack();
  await expect(page.locator(".photo-uploader")).toBeVisible();
  await context.close();
});

test("the demo has photos from several people and does not call the API for them", async ({ page }) => {
  const calls: string[] = [];
  page.on("request", (request) => { if (request.url().includes("/api/albums")) calls.push(request.url()); });
  await page.goto(origin);
  await page.locator("#demo-login").click();
  await openAlbum(page, "Sample weekend").click();
  await expect(page.locator(".photo-button")).toHaveCount(6);
  expect(new Set(await page.locator(".photo-uploader .uploader-name").allTextContents()))
    .toEqual(new Set(["Nora Sample", "Luka Sample"]));
  expect(calls).toEqual([]);
});

test("on a phone the menu is a drawer that keeps focus and opens albums", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await mockLibrary(page, { date: "" });
  await startGallery(page);
  const menu = page.getByRole("button", { name: "Menu" });
  const nav = page.getByRole("navigation", { name: "Gallery" });
  await expect(nav).toBeHidden();
  await menu.click();
  await expect(nav.getByRole("button", { name: /All albums/ })).toBeFocused();
  await expect(page.locator(".gallery-main")).toHaveAttribute("inert");
  await page.keyboard.press("Escape");
  await expect(nav).toBeHidden();
  await expect(menu).toBeFocused();
  await menu.click();
  await nav.getByRole("button", { name: /Trip/ }).click();
  await expect(nav).toBeHidden();
  await expect(page.getByRole("heading", { name: "Trip" })).toBeFocused();
  await expect(page.getByLabel("Jump to date")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
});
