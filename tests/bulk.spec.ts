import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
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

const content = (id: string) => Buffer.from(`original of ${id}`);
type Row = { id: string; name: string; size: number; canDelete: boolean; digest: string };

/** Bob added every photo of "Trip" except "c"; in "Garden" he may add photos too, and in "Archive" only look. */
async function signIn(page: Page, { role = "Contributor", size = undefined as number | undefined, modern = true } = {}) {
  const service = {
    calls: [] as string[],
    /** Photos whose original or deletion the next requests ask for in vain. "details" stands for the details of all photos. */
    failing: new Set<string>(),
    /** What the details of photos wait for. */
    details: Promise.resolve() as Promise<unknown>,
    /** Digests of photos in "Garden". */
    known: [] as string[],
    moved: new Map<string, { albumId: string; photoId: string } | null>(),
    albums: {
      one: { title: "Trip", role, photos: ["a", "b", "c", "d"].map((id): Row => ({
        id, name: "Lake.jpg", size: size ?? content(id).length, canDelete: role !== "Reader" && id !== "c",
        digest: createHash("sha256").update(content(id)).digest("hex") })) },
      two: { title: "Garden", role: "Contributor", photos: [] as Row[] },
      three: { title: "Archive", role: "Reader", photos: [] as Row[] },
    },
  };
  type Id = keyof typeof service.albums;
  const album = (id: Id) => ({ id, title: service.albums[id].title, description: "", location: "", date: "", binDays: 30,
    role: service.albums[id].role, photoCount: service.albums[id].photos.length, coverPhotoId: null, etag: "v1", ...(modern && { movePhotos: 20, photoList: 2 }) });
  const context = page.context();
  await context.route((url) => url.origin === origin && (url.pathname === "/" || url.pathname.startsWith("/albums/")),
    (route) => route.fulfill({ contentType: "text/html", body: signedIn }));
  await context.route("**/api/albums**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.slice("/api/albums".length);
    if (!path) return route.fulfill({ json: { items: (["one", "two", "three"] as const).map(album), cursor: null, canCreate: true } });
    const [, id, resource, photoId, variant] = path.split("/") as [string, Id, string?, string?, string?];
    if (request.method() !== "GET" && resource !== "photo-list") service.calls.push(`${request.method()} ${path}`);
    if (!resource) return route.fulfill({ json: album(id) });
    if (resource === "users") return route.fulfill({ json: { items: [], cursor: null } });
    const source = service.albums[id];
    if (resource === "photo-list" && request.method() === "GET") return route.fulfill({ json: { items: source.photos.map(({ id }) => ({ id })), cursor: null } });
    if (resource === "photo-list") {
      await service.details;
      if (service.failing.has("details")) return route.fulfill({ status: 503, json: { error: "The gallery is busy." } });
      const { photoIds } = request.postDataJSON() as { photoIds: string[] };
      return route.fulfill({ status: 201, json: { items: photoIds.flatMap((wanted) => source.photos.find((candidate) => candidate.id === wanted) ?? []) } });
    }
    if (resource === "duplicates") return route.fulfill({ json: { items: id === "two" ? service.known.map((digest) => ({ digest, id: "x", name: "x", inBin: false })) : [] } });
    if (resource === "move") {
      const { photoIds, targetAlbumId } = request.postDataJSON() as { photoIds: string[]; targetAlbumId: Id };
      const items = photoIds.map((wanted) => {
        const photo = source.photos.find((candidate) => candidate.id === wanted)!;
        source.photos = source.photos.filter((candidate) => candidate !== photo);
        service.albums[targetAlbumId].photos.push({ ...photo, id: `new-${wanted}` });
        service.moved.set(wanted, { albumId: targetAlbumId, photoId: `new-${wanted}` });
        return { id: wanted, status: "moved", newId: `new-${wanted}` };
      });
      return route.fulfill({ status: 201, json: { items, cleanupPending: false, album: album(id), target: album(targetAlbumId) } });
    }
    if (!photoId) return route.fulfill({ json: { items: source.photos, cursor: null } });
    if (service.moved.has(photoId)) {
      const movedTo = service.moved.get(photoId);
      return route.fulfill({ status: 404, json: { error: "Moved.", code: "photo_moved", ...(movedTo && { movedTo }) } });
    }
    if (request.method() === "DELETE") {
      if (service.failing.delete(photoId)) return route.fulfill({ status: 503, json: { error: "The gallery is busy." } });
      source.photos = source.photos.filter((candidate) => candidate.id !== photoId);
      return route.fulfill({ json: { cleanupPending: false, album: album(id) } });
    }
    if (!variant) return route.fulfill({ json: { ...source.photos.find((photo) => photo.id === photoId), properties: [] } });
    return route.fulfill({ json: {
      url: `https://test.blob.core.windows.net/${photoId}/${variant}`, expiresOn: new Date(Date.now() + 300_000) } });
  });
  await context.route("https://test.blob.core.windows.net/**", (route) => {
    const [, id, variant] = new URL(route.request().url()).pathname.split("/");
    if (variant !== "original") return route.fulfill({ path: fileURLToPath(new URL("../public/favicon-16.png", import.meta.url)) });
    if (service.failing.has(id)) return route.fulfill({ status: 503 });
    return route.fulfill({ body: content(id), headers: { "Access-Control-Allow-Origin": origin } });
  });
  return service;
}

const photo = (page: Page, index: number) => page.locator("[data-photo-id]").nth(index);
const action = (page: Page, name: string) => page.locator(".selection-actions").getByRole("button", { name, exact: true });
const count = (page: Page) => page.locator(".selection-count");
const download = (page: Page) => page.getByRole("region", { name: "Photo download" });
const dialog = (page: Page) => page.getByRole("dialog");
const status = (page: Page) => page.locator(".gallery-status");

/** The files in a ZIP without compression, found by their headers. */
function files(zip: Buffer): [name: string, data: string][] {
  const found: [string, string][] = [];
  for (let at = 0; zip.readUInt32LE(at) === 0x04034b50;) {
    const [size, nameLength, extraLength] = [zip.readUInt32LE(at + 18), zip.readUInt16LE(at + 26), zip.readUInt16LE(at + 28)];
    const start = at + 30 + nameLength + extraLength;
    found.push([zip.toString("utf8", at + 30, at + 30 + nameLength), zip.toString("utf8", start, start + size)]);
    at = start + size;
  }
  return found.sort(([first], [second]) => first.localeCompare(second));
}

test("in the demo, photos are chosen, tagged, moved and deleted with the keyboard alone", async ({ page }) => {
  await page.goto(origin);
  await page.locator("#demo-login").click();
  await page.locator(".gallery-content").getByRole("button", { name: "Sample weekend" }).click();
  await page.getByRole("button", { name: "Select", exact: true }).press("Enter");
  await expect(page.locator(".selection-bar")).toContainText("Hold Shift for a range");
  await expect(action(page, "Delete")).toBeDisabled();
  await photo(page, 1).press("Space");
  await photo(page, 3).press("Shift+Space");
  await expect(count(page)).toHaveText("3 selected");
  await page.keyboard.press("Control+a");
  await expect(count(page)).toHaveText("6 selected");
  await photo(page, 0).press("Space");
  await expect(count(page)).toHaveText("5 selected");
  await action(page, "Edit tags").press("Enter");
  await expect(dialog(page).getByRole("textbox", { name: "Add tags" })).toBeFocused();
  await page.keyboard.type("Shared trip");
  await page.keyboard.press("Enter");
  await expect(dialog(page).getByRole("list", { name: "Tags to add" })).toContainText("Shared trip");
  await page.keyboard.press("Enter");
  await expect(status(page)).toHaveText("Tags of 5 photos saved.");
  await expect(page.locator(".selection-bar")).toBeHidden();

  await page.getByRole("button", { name: "Select", exact: true }).press("Enter");
  await photo(page, 1).press("Space");
  await photo(page, 2).press("Shift+Space");
  await action(page, "Move").press("Enter");
  await expect(dialog(page)).toContainText("Reactions, comments, favorites and the names of people in the photos do not, and are removed.");
  await dialog(page).getByRole("button", { name: "Move 2 photos" }).click();
  await expect(dialog(page).getByRole("alert")).toHaveText("Choose an album.");
  await dialog(page).getByLabel("Move to").selectOption({ label: "Autumn in Šarac" });
  await expect(dialog(page)).toContainText('Everyone in "Autumn in Šarac" will see the photos');
  await dialog(page).getByRole("button", { name: "Move 2 photos" }).press("Enter");
  await expect(status(page)).toHaveText('2 photos moved to "Autumn in Šarac".');
  await expect(page.locator("[data-photo-id]")).toHaveCount(4);

  await page.getByRole("button", { name: "Select", exact: true }).press("Enter");
  await photo(page, 0).press("Space");
  await page.keyboard.press("Escape");
  await expect(page.locator(".selection-bar")).toBeHidden();
  await page.getByRole("button", { name: "Select", exact: true }).press("Enter");
  await photo(page, 0).press("Space");
  await action(page, "Delete").press("Enter");
  await expect(dialog(page)).toContainText("30 days");
  await dialog(page).getByRole("button", { name: "Delete 1 photo" }).press("Enter");
  await expect(status(page)).toHaveText("1 photo moved to the recycle bin.");
  await expect(page.locator("[data-photo-id]")).toHaveCount(3);
});

test("a partly failed delete says what happened and retries only the photos that are left", async ({ page }) => {
  const service = await signIn(page);
  service.failing.add("b");
  await page.goto(`${origin}/albums/one`);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await page.getByRole("button", { name: "Select all" }).click();
  await action(page, "Delete").click();
  await expect(dialog(page)).toContainText("1 photo will be skipped, because you can delete only photos that you added.");
  await dialog(page).getByRole("button", { name: "Delete 3 photos" }).click();
  await expect(dialog(page).getByRole("alert").filter({ hasText: "photo" })).toHaveText(
    "2 photos moved to the recycle bin.1 photo skipped: you can delete only photos that you added.1 photo left unchanged: The gallery is busy.");
  await expect(count(page)).toHaveText("1 selected");
  await expect(dialog(page).getByRole("button", { name: "Retry 1 photo" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(status(page)).toHaveText("3 photos moved to the recycle bin. 1 photo skipped: you can delete only photos that you added.");
  expect(service.calls).toEqual(["a", "b", "d", "b"].map((id) => `DELETE /one/photos/${id}`));
  await expect(page.locator("[data-photo-id]")).toHaveCount(1);
});

test("photos move only to albums that take them, and an old link leads to the new place", async ({ page }) => {
  const service = await signIn(page);
  service.known.push(service.albums.one.photos[1].digest);
  await page.goto(`${origin}/albums/one`);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await photo(page, 0).click();
  await photo(page, 1).click();
  await action(page, "Move").click();
  await expect(dialog(page).getByLabel("Move to").getByRole("option")).toHaveText(["Choose an album", "Garden"]);
  await dialog(page).getByLabel("Move to").selectOption({ label: "Garden" });
  await expect(dialog(page).getByLabel('Leave out 1 photo already in "Garden"')).toBeChecked();
  await dialog(page).getByRole("button", { name: "Move 1 photo" }).click();
  await expect(status(page)).toHaveText('1 photo moved to "Garden". 1 photo skipped: already in "Garden".');

  await page.goto(`${origin}/albums/one/photos/a`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("This photo was moved");
  await expect(page.locator(".gallery-content")).toContainText('It is now in "Garden".');
  await page.getByRole("button", { name: "Open the photo" }).click();
  await expect(page).toHaveURL(`${origin}/albums/two/photos/new-a`);
  await expect(page.locator("dialog.viewer")).toBeVisible();

  service.moved.set("a", null);
  await page.goto(`${origin}/albums/one/photos/a`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("This photo was moved");
  await expect(page.getByRole("button", { name: "Open the photo" })).toHaveCount(0);
});

/** Lets the browser write files, which then stay in the page. */
const offerFiles = (page: Page) => page.addInitScript(() => {
  const saved: number[] = [];
  Object.assign(window, { saved, showSaveFilePicker: async ({ suggestedName }: { suggestedName: string }) => ({
    name: suggestedName,
    getFile: async () => new File([], suggestedName),
    createWritable: async () => ({
      write: async (data: Uint8Array) => { saved.push(...data); },
      close: async () => { document.body.dataset.saved = suggestedName; },
      abort: async () => { document.body.dataset.saved = "aborted"; },
    }),
  }) });
});
const savedFiles = async (page: Page) => files(Buffer.from(await page.evaluate(() => (window as unknown as { saved: number[] }).saved)));

test("a Reader saves originals in one ZIP file, and a photo that failed is added by a retry", async ({ page }) => {
  await offerFiles(page);
  const service = await signIn(page, { role: "Reader" });
  service.failing.add("b");
  await page.goto(`${origin}/albums/one`);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await expect(page.locator(".selection-actions").getByRole("button")).toHaveText(["Download"]);
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.getByRole("button", { name: "Download album" }).click();
  await expect(download(page)).toContainText("1 photo could not be downloaded.", { timeout: 15_000 });
  service.failing.clear();
  await download(page).getByRole("button", { name: "Retry 1 photo" }).click();
  await expect(download(page)).toContainText('Download complete.4 photos saved in "Trip.zip".');
  await expect(page.locator("body")).toHaveAttribute("data-saved", "Trip.zip");
  expect(await savedFiles(page)).toEqual([
    ["Lake (2).jpg", "original of b"], ["Lake (3).jpg", "original of c"], ["Lake (4).jpg", "original of d"], ["Lake.jpg", "original of a"]]);
  expect(service.calls).toEqual([]);

  service.failing.add("a");
  await page.getByRole("button", { name: "Download album" }).click();
  await download(page).getByRole("button", { name: "Cancel" }).click();
  await expect(download(page)).toBeHidden();
  await expect(page.locator("body")).toHaveAttribute("data-saved", "aborted");
});

test("a download waits until the names of all photos are known, and leaves out a photo that is gone by then", async ({ page }) => {
  await offerFiles(page);
  const service = await signIn(page, { role: "Reader" });
  const details = Promise.withResolvers<void>();
  service.details = details.promise;
  await page.goto(`${origin}/albums/one`);
  const start = page.getByRole("button", { name: "Download album" });
  await start.click();
  await expect(download(page)).toContainText("Preparing the download of Trip");
  await download(page).getByRole("button", { name: "Cancel" }).click();
  await expect(download(page)).toBeHidden();
  await expect(page.locator("body")).toHaveAttribute("data-saved", "aborted");

  service.failing.add("details");
  details.resolve();
  await start.click();
  await expect(download(page)).toContainText("Download stopped.The gallery is busy.");
  await download(page).getByRole("button", { name: "Close" }).click();

  service.failing.clear();
  service.albums.one.photos.splice(2, 1);
  await start.click();
  await expect(download(page)).toContainText('Download complete.3 photos saved in "Trip.zip". 1 photo is no longer in the album.');
  expect(await savedFiles(page)).toEqual([["Lake (2).jpg", "original of b"], ["Lake (3).jpg", "original of d"], ["Lake.jpg", "original of a"]]);
  await expect(page.locator("[data-photo-id]")).toHaveCount(3);
});

test("a selection ends with its download, but one that was changed meanwhile stays, and so does the focus", async ({ page }) => {
  await offerFiles(page);
  const service = await signIn(page, { role: "Reader" });
  const start = page.getByRole("button", { name: "Select", exact: true });
  const prepare = async () => {
    const details = Promise.withResolvers<void>();
    service.details = details.promise;
    await page.goto(`${origin}/albums/one`);
    await start.click();
    await photo(page, 0).click();
    await action(page, "Download").press("Enter");
    await expect(download(page)).toContainText("Preparing the download of Trip");
    return details;
  };
  (await prepare()).resolve();
  await expect(download(page)).toContainText('Download complete.1 photo saved in "Trip - 1 photo.zip".');
  await expect(page.locator(".selection-bar")).toBeHidden();
  await expect(start).toBeFocused();

  let details = await prepare();
  await photo(page, 1).press("Space");
  details.resolve();
  await expect(download(page)).toContainText('Download complete.1 photo saved in "Trip - 1 photo.zip".');
  await expect(count(page)).toHaveText("2 selected");
  await expect(photo(page, 1)).toBeFocused();

  details = await prepare();
  await page.getByRole("slider", { name: "Thumbnail size" }).focus();
  details.resolve();
  await expect(download(page)).toContainText("Download complete.");
  await expect(page.locator(".selection-bar")).toBeHidden();
  await expect(page.getByRole("slider", { name: "Thumbnail size" })).toBeFocused();

  // This button is only there during a selection.
  details = await prepare();
  await page.locator(".period-select").focus();
  details.resolve();
  await expect(page.locator(".selection-bar")).toBeHidden();
  await expect(start).toBeFocused();

  details = await prepare();
  await page.locator(".tabs").getByRole("button", { name: "People" }).click();
  await expect(photo(page, 0)).toHaveCount(0);
  details.resolve();
  await expect(download(page)).toContainText("Download complete.");
  await page.locator(".tabs").getByRole("button", { name: "Photos" }).click();
  await expect(photo(page, 0)).toBeVisible();
  await expect(page.locator(".selection-bar")).toBeHidden();
});

test("a browser that keeps the ZIP in memory offers smaller parts before it starts", async ({ page }) => {
  await page.addInitScript(() => Object.assign(window, { showSaveFilePicker: undefined }));
  const large = 200 * 1024 * 1024;
  const service = await signIn(page, { size: large });
  const details = Promise.withResolvers<void>();
  service.details = details.promise;
  await page.goto(`${origin}/albums/one`);
  await page.getByRole("button", { name: "Download album" }).click();
  await expect(download(page)).toContainText("Preparing the download of Trip");
  details.resolve();
  await expect(dialog(page)).toContainText("Download in 2 parts?");
  await expect(dialog(page)).toContainText("This browser can save up to 500.0 MB at once");
  await dialog(page).getByRole("button", { name: "Cancel" }).click();
  await expect(download(page)).toBeHidden();

  for (const item of service.albums.one.photos) item.size = content(item.id).length;
  await page.reload();
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await photo(page, 0).click();
  await photo(page, 1).click();
  const saving = page.waitForEvent("download");
  await action(page, "Download").click();
  const saved = await saving;
  expect(saved.suggestedFilename()).toBe("Trip - 2 photos.zip");
  expect(files(await readFile(await saved.path()))).toEqual([["Lake (2).jpg", "original of b"], ["Lake.jpg", "original of a"]]);
  await expect(page.locator(".selection-bar")).toBeHidden();
});

test("a service that cannot move photos yet does not offer it", async ({ page }) => {
  await signIn(page, { modern: false });
  await page.goto(`${origin}/albums/one`);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await expect(action(page, "Delete")).toBeVisible();
  await expect(action(page, "Move")).toHaveCount(0);
});
