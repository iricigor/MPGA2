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
  origin = server.resolvedUrls!.local[0];
});
test.afterAll(() => server.close());

const viewer = (page: Page) => page.locator("dialog.viewer");
const panel = (page: Page) => page.locator(".viewer-faces");
const draft = (page: Page) => page.locator(".face-box.is-draft");
const nameField = (page: Page) => panel(page).getByLabel("Name");
const names = (page: Page) => panel(page).locator(".face-names:visible button");
const cards = (page: Page) => page.locator(".face-card");
const heading = (page: Page) => page.getByRole("heading", { level: 1 });
const openAlbum = (page: Page, title: string) => page.locator(".gallery-content").getByRole("button", { name: title }).click();

async function openDemo(page: Page) {
  const calls: string[] = [];
  page.on("request", (request) => { if (request.url().includes("/api/albums")) calls.push(request.url()); });
  await page.goto(origin);
  await page.locator("#demo-login").click();
  await openAlbum(page, "Sample weekend");
  return calls;
}

const boxOf = async (locator: Locator) => (await locator.boundingBox())!;

/** Points inside the photo, given as shares of it. */
async function photoPoint(page: Page, x: number, y: number) {
  const layer = await boxOf(page.locator(".face-layer"));
  return { x: layer.x + x * layer.width, y: layer.y + y * layer.height };
}

/** Where a box is, as rounded percentages of the photo. */
const place = (box: Locator) => box.evaluate(({ style }) => ["left", "top", "width", "height"]
  .map((side) => Math.round(parseFloat(style.getPropertyValue(side)))));

async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 3 });
  await page.mouse.move(to.x, to.y, { steps: 3 });
  await page.mouse.up();
}

test("with a mouse, boxes are drawn, moved, resized, renamed and removed", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const calls = await openDemo(page);
  await page.getByRole("button", { name: "Way home.svg" }).click();
  await expect(panel(page)).toContainText("Nobody is tagged yet.");
  await expect(panel(page).getByRole("button", { name: "Show boxes" })).toBeHidden();
  await panel(page).getByRole("button", { name: "Tag people" }).click();
  await expect(page.locator(".viewer-description")).toBeHidden();

  await drag(page, await photoPoint(page, 0.5, 0.3), await photoPoint(page, 0.6, 0.5));
  expect(await place(draft(page))).toEqual([50, 30, 10, 20]);
  await expect(nameField(page)).toBeFocused();
  await expect(panel(page).locator(".tag-suggestion")).toHaveText(["Luka", "Nora", "Grandma Ida"]);
  await page.keyboard.type("no");
  await expect(panel(page).locator(".tag-suggestion")).toHaveText(["Nora", "Nora, also in Autumn in Šarac"]);
  // Arrow keys belong to the text.
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator(".viewer-caption")).toContainText("Way home.svg");
  await page.getByRole("button", { name: "Next photo" }).first().click();
  await expect(page.getByText("Save or cancel the person first.")).toBeVisible();
  await expect(page.locator(".viewer-caption")).toContainText("Way home.svg");
  await panel(page).getByRole("button", { name: "Nora", exact: true }).click();
  await expect(names(page)).toHaveText(["Nora"]);
  await expect(draft(page)).toHaveCount(0);

  // The box of somebody who is tagged opens again.
  await page.locator("button.face-box").click();
  await expect(nameField(page)).toHaveValue("Nora");
  await drag(page, await photoPoint(page, 0.55, 0.4), await photoPoint(page, 0.65, 0.5));
  expect(await place(draft(page))).toEqual([60, 40, 10, 20]);
  const corner = await boxOf(draft(page).locator('[data-corner="1,1"]'));
  const grip = { x: corner.x + corner.width / 2, y: corner.y + corner.height / 2 };
  const layer = await boxOf(page.locator(".face-layer"));
  await drag(page, grip, { x: grip.x + 0.1 * layer.width, y: grip.y + 0.1 * layer.height });
  expect(await place(draft(page))).toEqual([60, 40, 20, 30]);
  await nameField(page).fill("Mira");
  await panel(page).getByRole("button", { name: "Save" }).click();
  await expect(names(page)).toHaveText(["Mira"]);
  expect(await place(page.locator("button.face-box"))).toEqual([60, 40, 20, 30]);

  // Without a box, and a second box while the first one is open.
  await nameField(page).fill("Grandma Ida");
  await page.keyboard.press("Enter");
  await expect(names(page)).toHaveText(["Mira", "Grandma Ida (no box)"]);
  await names(page).first().click();
  await expect(draft(page)).toBeFocused();
  await panel(page).getByRole("button", { name: "Remove tag" }).click();
  await expect(names(page)).toHaveText(["Grandma Ida (no box)"]);
  await expect(page.locator(".face-box")).toHaveCount(0);

  await panel(page).getByRole("button", { name: "Done" }).click();
  await expect(names(page)).toHaveText(["Grandma Ida"]);
  await expect(page.locator(".viewer-description")).toBeVisible();
  await names(page).click();
  await expect(viewer(page)).toHaveCount(0);
  await expect(heading(page)).toHaveText("Grandma Ida");
  await expect(page.locator(".photo-button")).toHaveCount(2);
  expect(calls).toEqual([]);
});

test("boxes appear only when asked for, and lie on the photo at any size", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openDemo(page);
  await page.getByRole("button", { name: "Morning hills.svg" }).click();
  await expect(names(page)).toHaveText(["Nora", "Luka"]);
  await expect(page.locator(".face-layer")).toBeHidden();
  const show = panel(page).getByRole("button", { name: "Show boxes" });
  await show.click();
  await expect(show).toHaveAttribute("aria-pressed", "true");
  for (const width of [1280, 700]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(page.locator(".face-box-name")).toHaveText(["Nora", "Luka"]);
    // The photo is 1200 by 800 pixels, and never enlarged.
    const stage = await boxOf(page.locator(".viewer-stage"));
    const scale = Math.min(1, stage.width / 1200, stage.height / 800);
    await expect.poll(async () => {
      const layer = await boxOf(page.locator(".face-layer"));
      return [layer.width, layer.height, layer.x - stage.x].map(Math.round);
    }).toEqual([1200 * scale, 800 * scale, (stage.width - 1200 * scale) / 2].map(Math.round));
  }
  // The boxes stay on for the next photo, and leave with the information.
  await page.getByRole("button", { name: "Next photo" }).click();
  await page.getByRole("button", { name: "Next photo" }).click();
  await expect(page.locator(".face-box-name")).toHaveText(["Nora", "Luka", "Grandma Ida"]);
  await page.getByRole("button", { name: "Info" }).click();
  await expect(page.locator(".face-layer")).toBeHidden();
});

test("with the keyboard alone, a box is added, moved, resized and removed", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openDemo(page);
  await page.getByRole("button", { name: "Old postcard.svg" }).focus();
  await page.keyboard.press("Enter");
  await panel(page).getByRole("button", { name: "Tag people" }).focus();
  await page.keyboard.press("Enter");
  await expect(panel(page).getByRole("heading", { name: "Tag people" })).toBeFocused();
  await panel(page).getByRole("button", { name: "Add a box" }).focus();
  await page.keyboard.press("Enter");
  await expect(draft(page)).toBeFocused();
  await expect(panel(page)).toContainText("Arrow keys move the box");
  const [left, top, width, height] = await place(draft(page));
  for (let index = 0; index < 5; index++) await page.keyboard.press("ArrowLeft");
  for (let index = 0; index < 5; index++) await page.keyboard.press("Shift+ArrowDown");
  expect(await place(draft(page))).toEqual([left - 5, top, width, height + 5]);
  await expect(panel(page).getByRole("status")).toContainText("from the left");
  await expect(page.locator(".viewer-caption")).toContainText("Old postcard.svg");
  await page.keyboard.press("Enter");
  await expect(nameField(page)).toBeFocused();
  await page.keyboard.type("Grandma Ida");
  await page.keyboard.press("Enter");
  await expect(names(page)).toHaveText(["Grandma Ida"]);
  await expect(panel(page).getByRole("status")).toHaveText("Grandma Ida added.");

  await names(page).focus();
  await page.keyboard.press("Enter");
  await expect(draft(page)).toHaveAccessibleName("Box of Grandma Ida");
  await page.keyboard.press("ArrowUp");
  // Escape takes back the change, then ends tagging, and only then closes the photo.
  await page.keyboard.press("Escape");
  await expect(draft(page)).toHaveCount(0);
  expect(await place(page.locator("button.face-box"))).toEqual([left - 5, top, width, height + 5]);
  await names(page).focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Delete");
  await expect(names(page)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(panel(page).getByRole("button", { name: "Tag people" })).toBeFocused();
  await expect(viewer(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(viewer(page)).toHaveCount(0);
});

test("on a phone, a finger draws and moves a box without turning the page", async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 360, height: 740 } });
  const page = await context.newPage();
  await openDemo(page);
  const tabs = page.locator(".tabs button");
  await expect(tabs).toHaveText(["Photos", "Faces", "People", /Activity/, "Details"]);
  expect(new Set(await tabs.evaluateAll((all) => all.map((tab) => tab.getBoundingClientRect().top))).size).toBe(1);
  await page.getByRole("button", { name: "Way home.svg" }).tap();
  await page.getByRole("button", { name: "Info" }).tap();
  await panel(page).getByRole("button", { name: "Tag people" }).tap();

  const touch = await context.newCDPSession(page);
  const swipe = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
    await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [from] });
    for (const share of [0.3, 0.6, 1]) {
      await touch.send("Input.dispatchTouchEvent", { type: "touchMove",
        touchPoints: [{ x: from.x + share * (to.x - from.x), y: from.y + share * (to.y - from.y) }] });
    }
    // A finger that rests before it leaves. The browser ignores a tap right after a fling.
    await page.waitForTimeout(200);
    await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [to] });
    await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  await swipe(await photoPoint(page, 0.7, 0.3), await photoPoint(page, 0.4, 0.7));
  await expect(page.locator(".viewer-caption")).toContainText("Way home.svg");
  expect(await place(draft(page))).toEqual([40, 30, 30, 40]);
  // The keyboard would cover the photo.
  await expect(nameField(page)).not.toBeFocused();
  await expect(nameField(page)).toBeInViewport();
  await swipe(await photoPoint(page, 0.55, 0.5), await photoPoint(page, 0.45, 0.55));
  expect(await place(draft(page))).toEqual([30, 35, 30, 40]);
  const corner = await boxOf(draft(page).locator('[data-corner="-1,-1"]'));
  expect(Math.min(corner.width, corner.height)).toBeGreaterThanOrEqual(36);
  const layer = await boxOf(page.locator(".face-layer"));
  // The part of a corner that a finger finds outside the box.
  const grip = { x: corner.x + 8, y: corner.y + 8 };
  await swipe(grip, { x: grip.x - 0.1 * layer.width, y: grip.y - 0.1 * layer.height });
  expect(await place(draft(page))).toEqual([20, 25, 40, 50]);
  await panel(page).getByRole("button", { name: "Luka" }).tap();
  await expect(names(page)).toHaveText(["Luka"]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
  await context.close();
});

test("an Admin renames, merges and deletes people, and going back finds the way", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openDemo(page);
  await page.getByRole("button", { name: "Faces", exact: true }).click();
  await expect(cards(page)).toHaveText([/Luka\s*3 photos/, /Nora\s*3 photos/, /Grandma Ida\s*1 photo/]);
  await expect(cards(page).first().locator("img")).toBeVisible();
  await cards(page).nth(1).click();
  await expect(heading(page)).toHaveText("Nora");
  await expect(page.locator(".photo-button")).toHaveCount(3);

  await page.getByRole("button", { name: "Rename" }).click();
  const rename = page.getByRole("dialog", { name: "Rename person" });
  await rename.getByLabel("Name").fill("luka");
  await rename.getByRole("button", { name: "Save" }).click();
  await expect(rename.getByText("“Luka” is already a person in this album. Merge the two people instead.")).toBeVisible();
  await expect(rename.getByLabel("Name")).toBeFocused();
  await rename.getByLabel("Name").fill("Nora Reed");
  await page.keyboard.press("Enter");
  await expect(rename).toHaveCount(0);
  await expect(heading(page)).toHaveText("Nora Reed");
  await expect(heading(page)).toBeFocused();

  // Photos of the person only, and a tag that is removed there takes the photo off the page.
  await page.getByRole("button", { name: "Pine ridge.svg" }).click();
  await expect(page.locator(".viewer-caption")).toContainText("Photo 2 of 3 · Nora Reed · Sample weekend");
  await panel(page).getByRole("button", { name: "Tag people" }).click();
  await names(page).click();
  await panel(page).getByRole("button", { name: "Remove tag" }).click();
  await panel(page).getByRole("button", { name: "Done" }).click();
  await page.getByRole("button", { name: "Close" }).click();
  await expect(page.locator(".photo-button")).toHaveCount(2);
  await expect(page.locator(".album-facts")).toHaveText("2 photos · Sample weekend");

  await page.getByRole("button", { name: "Merge" }).click();
  const merge = page.getByRole("dialog", { name: "Merge with another person" });
  await expect(merge.getByText("“Nora Reed” is in 2 photos.")).toBeVisible();
  await merge.getByRole("button", { name: "Merge" }).click();
  await expect(merge.getByText("Choose the other person first.")).toBeVisible();
  await merge.getByLabel(/Grandma Ida/).check();
  await expect(merge.getByText(/2 photos of “Nora Reed” will show “Grandma Ida” instead/)).toBeVisible();
  await merge.getByRole("button", { name: "Merge" }).click();
  await expect(heading(page)).toHaveText("Grandma Ida");
  await expect(page.locator(".gallery-status")).toHaveText("“Nora Reed” is now “Grandma Ida”.");
  await expect(page.locator(".photo-button")).toHaveCount(2);

  await page.goBack();
  await expect(cards(page)).toHaveText([/Luka\s*3 photos/, /Grandma Ida\s*2 photos/]);
  await cards(page).first().click();
  await page.getByRole("button", { name: "Delete" }).click();
  const remove = page.getByRole("dialog", { name: "Delete person" });
  await expect(remove).toContainText("The name “Luka” and its boxes will be removed from 3 photos");
  await expect(remove).toContainText("The photos stay in the album.");
  await remove.getByRole("button", { name: "Delete" }).click();
  await expect(cards(page)).toHaveText([/Grandma Ida/]);
  await expect(page.locator(".gallery-status")).toHaveText("“Luka” was removed from the photos.");
  await page.getByRole("button", { name: "Photos", exact: true }).click();
  await expect(page.locator(".photo-button")).toHaveCount(6);
});

test("a person is connected across albums, shown on one page and separated again", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openDemo(page);
  await page.getByRole("button", { name: "Faces", exact: true }).click();
  await cards(page).filter({ hasText: "Nora" }).click();
  await expect(page.locator(".photo-button")).toHaveCount(3);
  await expect(page.getByRole("button", { name: "Not the same person" })).toHaveCount(0);
  await page.getByRole("button", { name: "Rename" }).click();
  const rename = page.getByRole("dialog", { name: "Rename person" });
  await rename.getByLabel("Name").fill("Mum");
  await rename.getByRole("button", { name: "Save" }).click();
  await expect(heading(page)).toHaveText("Mum");

  await page.getByRole("button", { name: "Connect with another album" }).click();
  const connect = page.getByRole("dialog", { name: "Connect with another album" });
  await connect.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(connect.getByText("Choose the other person first.")).toBeVisible();
  await connect.getByLabel(/Nora/).check();
  await connect.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(connect).toHaveCount(0);
  await expect(page.locator(".gallery-status")).toHaveText("“Mum” is now connected with “Nora” in Autumn in Šarac.");
  await expect(heading(page)).toHaveText("Mum");
  await expect(page.locator(".photo-button")).toHaveCount(4);
  await expect(page.locator(".album-facts")).toContainText("4 photos · Sample weekend, Autumn in Šarac");
  await expect(page.locator(".album-facts")).toContainText("Also Nora in Autumn in Šarac");
  const timeline = page.locator(".gallery-nav [data-nav^=period-] .nav-label");
  await expect(timeline.first()).toHaveText(/^\d{4}$/);
  await expect(timeline).toHaveText(await page.locator(".photo-period h2").allTextContents());

  await page.getByRole("button", { name: "Chestnut woods.svg" }).click();
  await expect(page.locator(".viewer-caption")).toContainText("Autumn in Šarac");
  await page.keyboard.press("Escape");
  await expect(viewer(page)).toHaveCount(0);
  await expect(heading(page)).toHaveText("Mum");

  await page.getByRole("button", { name: "Not the same person" }).click();
  await page.getByRole("dialog", { name: "Not the same person" }).getByRole("button", { name: "Separate" }).click();
  await expect(page.locator(".photo-button")).toHaveCount(3);
  await expect(page.locator(".album-facts")).toHaveText("3 photos · Sample weekend");
});

test("wrong photos are given to somebody else or taken off a person together", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openDemo(page);
  await page.getByRole("button", { name: "Faces", exact: true }).click();
  await cards(page).filter({ hasText: "Nora" }).click();
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await page.locator(".photo-button").first().click();
  await page.getByRole("button", { name: "This is someone else" }).click();
  const correct = page.getByRole("dialog", { name: "This is someone else" });
  await correct.getByLabel("Name").fill("Mira");
  await correct.getByRole("button", { name: "Save" }).click();
  await expect(page.locator(".gallery-status")).toContainText("“Mira” replaced “Nora” in 1 photo.");
  await expect(page.locator(".photo-button")).toHaveCount(2);

  await page.getByRole("button", { name: "Select", exact: true }).click();
  await page.locator(".photo-button").nth(0).click();
  await page.locator(".photo-button").nth(1).click();
  await page.getByRole("button", { name: "Remove from this person" }).click();
  await page.getByRole("dialog", { name: "Remove from this person" }).getByRole("button", { name: "Remove" }).click();
  await expect(page.locator(".gallery-status")).toContainText("“Nora” was removed from 2 photos.");
  await expect(cards(page)).toHaveText([/Luka/, /Grandma Ida/, /Mira/]);
  await page.getByRole("button", { name: "Photos", exact: true }).click();
  await expect(page.locator(".photo-button")).toHaveCount(6);
});

test("tagging with an offer connects the person, and typing the same name does not", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openDemo(page);
  await page.getByRole("button", { name: "Way home.svg" }).click();
  await panel(page).getByRole("button", { name: "Tag people" }).click();
  await nameField(page).fill("Nora");
  await page.keyboard.press("Enter");
  await expect(names(page)).toHaveText(["Nora (no box)"]);
  await names(page).click();
  await panel(page).getByRole("button", { name: "Remove tag" }).click();
  await panel(page).getByRole("button", { name: "Add a box" }).click();
  await nameField(page).fill("no");
  await panel(page).getByRole("button", { name: "Nora, also in Autumn in Šarac" }).click();
  await expect(names(page)).toHaveText(["Nora"]);
  await panel(page).getByRole("button", { name: "Done" }).click();
  await names(page).click();
  await expect(heading(page)).toHaveText("Nora");
  await expect(page.locator(".album-facts")).toHaveText("5 photos · Sample weekend, Autumn in Šarac");
});

type Tag = { id: string; person: { id: string; name: string }; area: object | null };

/** A small service with one album of one photo. */
async function openService(page: Page, { modern = true, canDescribe = true, role = "Contributor", connect = false } = {}) {
  const service = { tags: [] as Tag[], posts: [] as string[], loseAnswer: false, refuse: "", gone: false };
  const album = { id: "one", title: "Trip", description: "", location: "", date: "", role, photoCount: 1, coverPhotoId: "a", etag: "v1",
    ...(modern && { faces: { nameLength: 80, ...(connect && { connect }) } }) };
  await page.route("**/api/albums**", async (route) => {
    const { pathname } = new URL(route.request().url());
    const method = route.request().method();
    const json = (value: unknown, status = 200) => route.fulfill({ status, json: value });
    const everybody = [...new Map(service.tags.map(({ person }) => [person.id, person])).values()]
      .map((person) => ({ ...person, photoCount: 1, face: { photoId: "a", area: service.tags.find((tag) => tag.person.id === person.id)!.area }, photoIds: ["a"] }));
    if (pathname.endsWith("/faces")) return json({ items: everybody });
    if (pathname.endsWith("/people")) return json({ items: [] });
    if (pathname.endsWith("/correct")) {
      const { photoIds } = route.request().postDataJSON();
      return json({ items: photoIds.map((photoId: string) => ({ photoId, status: "skipped", reason: "untagged" })), album });
    }
    if (pathname.includes("/faces/")) {
      const person = !service.gone && everybody.find(({ id }) => pathname.endsWith(`/${id}`));
      return person ? json(person) : json({ error: "This person is no longer in the album." }, 404);
    }
    if (pathname.includes("/face-tags/")) {
      if (method === "GET") return json({ items: service.tags });
      if (service.refuse) return json({ error: service.refuse }, 403);
      const { name, area = null, requestId } = route.request().postDataJSON();
      service.posts.push(requestId);
      if (!service.tags.some(({ id }) => id === requestId)) service.tags.push({ id: requestId, person: { id: name.toLowerCase(), name }, area });
      if (service.loseAnswer) {
        service.loseAnswer = false;
        return route.abort();
      }
      return json({ items: service.tags, album: { ...album, etag: `v${service.posts.length + 1}` } }, 201);
    }
    if (pathname.endsWith("/albums")) return json({ items: [album], cursor: null, canCreate: false });
    if (pathname.endsWith("/users")) return json({ items: [], cursor: null });
    if (pathname.endsWith("/photos")) {
      return json({ items: [{ id: "a", name: "Lake.jpg", caption: "", tags: [], descriptionVersion: 0, canDescribe }], cursor: null });
    }
    if (pathname.endsWith("/one")) return json(album);
    return json({ url: `https://test.blob.core.windows.net${pathname}`, expiresOn: new Date(Date.now() + 300_000) });
  });
  await page.route("https://test.blob.core.windows.net/**", (route) =>
    route.fulfill({ path: fileURLToPath(new URL("../public/favicon-16.png", import.meta.url)) }));
  await page.goto(`${origin}privacy.html`);
  // The real gallery and API client, without a live authentication service.
  await page.evaluate(async () => {
    document.body.innerHTML = '<div id="api-health-position"><span id="api-health"></span></div><div id="gallery"></div>';
    const load = (path: string) => import(path);
    const [{ startGallery }, { createApiStore }] = await Promise.all([load("/src/gallery.ts"), load("/src/gallery-api.ts")]);
    const user = { id: "ana", name: "Ana Kova", email: "ana@example.com", role: "Reader" };
    startGallery(document.querySelector("#gallery"), user, () => {}, createApiStore(user, async () => "token"), { onDemo: () => {} });
  });
  await openAlbum(page, "Trip");
  return service;
}

test("a lost answer does not tag somebody twice, and a refusal keeps what was typed", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const service = await openService(page);
  await page.getByAltText("Lake.jpg").click();
  await panel(page).getByRole("button", { name: "Tag people" }).click();
  await panel(page).getByRole("button", { name: "Add a box" }).click();
  await nameField(page).fill("Eva");
  service.loseAnswer = true;
  await page.keyboard.press("Enter");
  await expect(panel(page).getByRole("alert").first()).not.toBeEmpty();
  await expect(nameField(page)).toHaveValue("Eva");
  await panel(page).getByRole("button", { name: "Add", exact: true }).click();
  await expect(names(page)).toHaveText(["Eva"]);
  await expect(nameField(page)).toHaveValue("");
  expect(service.posts).toHaveLength(2);
  expect(new Set(service.posts).size).toBe(1);

  service.refuse = "Contributors can tag people only in photos they uploaded.";
  await nameField(page).fill("Filip");
  await page.keyboard.press("Enter");
  await expect(panel(page).getByText(service.refuse)).toBeVisible();
  await expect(nameField(page)).toHaveValue("Filip");
});

test("a Reader sees names and boxes but cannot change them, and a person who is gone is explained", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const service = await openService(page, { canDescribe: false, role: "Reader" });
  service.tags.push({ id: "t1", person: { id: "eva", name: "Eva" }, area: { x: 0.2, y: 0.2, width: 0.3, height: 0.3 } });
  await page.getByAltText("Lake.jpg").click();
  await expect(names(page)).toHaveText(["Eva"]);
  await expect(panel(page).getByRole("button", { name: "Show boxes" })).toBeVisible();
  await expect(panel(page).getByRole("button", { name: "Tag people" })).toBeHidden();
  await names(page).click();
  await expect(heading(page)).toHaveText("Eva");
  await expect(page.locator(".photo-button")).toHaveCount(1);
  await expect(page.getByRole("button", { name: /^(Rename|Merge|Delete)$/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Faces" }).click();
  await expect(cards(page)).toHaveText([/Eva\s*1 photo/]);
  service.gone = true;
  await cards(page).click();
  await expect(heading(page)).toHaveText("Person not found");
});

test("a Contributor corrects every photo but cannot rename or delete, and is told what did not change", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const service = await openService(page, { canDescribe: false, connect: true });
  service.tags.push({ id: "t1", person: { id: "eva", name: "Eva" }, area: null });
  await page.getByAltText("Lake.jpg").click();
  await expect(panel(page).getByRole("button", { name: "Tag people" })).toBeVisible();
  await names(page).click();
  await expect(heading(page)).toHaveText("Eva");
  await expect(page.getByRole("button", { name: /^(Merge|Connect with another album)$/ })).toHaveCount(2);
  await expect(page.getByRole("button", { name: /^(Rename|Delete|Not the same person)$/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Connect with another album" }).click();
  await expect(page.locator(".gallery-status")).toContainText("There is nobody to connect with");
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await page.locator(".photo-button").click();
  await page.getByRole("button", { name: "Remove from this person" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Remove" }).click();
  await expect(page.locator(".gallery-status")).toHaveText("1 photo not changed: the person is not tagged there any more.");
});

test("an older service shows neither faces nor tags", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openService(page, { modern: false });
  await expect(page.locator(".tabs button")).toHaveText(["Photos", "People", "Details"]);
  await page.getByAltText("Lake.jpg").click();
  await expect(page.locator(".viewer-panel")).toBeVisible();
  await expect(panel(page)).toHaveCount(0);
});
