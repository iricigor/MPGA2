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
    logLevel: "silent",
    server: { host: "127.0.0.1", port: 0 },
  });
  await server.listen();
  origin = server.resolvedUrls!.local[0];
});
test.afterAll(() => server.close());

const albumList = (page: Page) => page.locator(".gallery-content").getByRole("button", { name: "Sample weekend" });
const tab = (page: Page, name: string) => page.getByRole("navigation", { name: "Album pages" }).getByRole("button", { name });
const entries = (page: Page) => page.locator(".activity-list li");

for (const [width, colorScheme] of [[320, "dark"], [1280, "light"]] as const) {
  test(`a photo reopened before its close navigation keeps the activity page at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await page.goto(origin);
    await page.locator("#demo-login").click();
    await albumList(page).click();
    await tab(page, "Activity").click();
    await expect(entries(page)).toHaveCount(10);
    const activityUrl = page.url();
    const picture = entries(page).nth(3).getByRole("button").last();
    await picture.click();
    const viewer = page.locator("dialog.viewer");
    await expect(viewer).toBeVisible();
    const photoUrl = page.url();

    // Hold the asynchronous history step so the next click definitely precedes it.
    await picture.evaluate(async (button: HTMLButtonElement) => {
      const back = history.back.bind(history);
      history.back = () => {};
      const dialog = document.querySelector<HTMLDialogElement>("dialog.viewer")!;
      const closed = new Promise<void>((resolve) => dialog.addEventListener("close", () => resolve(), { once: true }));
      dialog.querySelector<HTMLButtonElement>('button[title="Close"]')!.click();
      await closed;
      button.click();
      history.back = back;
      await new Promise<void>((resolve) => {
        window.addEventListener("popstate", () => resolve(), { once: true });
        back();
      });
    });

    await expect(viewer).toHaveCount(1);
    await expect(viewer).toBeVisible();
    await expect(page).toHaveURL(photoUrl);
    await expect(entries(page)).toHaveCount(10);
    await expect(tab(page, "Activity")).toHaveAttribute("aria-current", "page");
    await page.keyboard.press("Escape");
    await expect(viewer).toHaveCount(0);
    await expect(page).toHaveURL(activityUrl);
    await expect(picture).toBeFocused();
    await expect(entries(page)).toHaveCount(10);
  });

  test(`the demo's activity can be read and its photos opened by keyboard at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    const calls: string[] = [];
    page.on("request", (request) => { if (request.url().includes("/api/albums")) calls.push(request.url()); });
    await page.goto(origin);
    await page.locator("#demo-login").click();
    await expect(albumList(page)).toHaveAccessibleName(/New activity/);
    await albumList(page).press("Enter");

    await expect(tab(page, "Activity")).toHaveAccessibleName(/New activity/);
    await tab(page, "Activity").press("Enter");
    await expect(tab(page, "Activity")).toHaveAttribute("aria-current", "page");
    await expect(entries(page).locator("p")).toHaveText([
      "You added Mira Sample as Reader", "Nora Sample renamed the album from “Weekend” to “Sample weekend”", "You added 1 photo",
      "Luka Sample added 2 photos", "You changed the role of Luka Sample from Reader to Contributor", "Luka Sample joined the album",
      "Nora Sample added 2 photos", "Nora Sample joined the album", "You added Luka Sample as Reader", "You added Nora Sample as Contributor",
    ]);
    await expect(page.locator(".activity-mark")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await page.screenshot({ path: testInfo.outputPath("activity.png"), fullPage: true });

    const picture = entries(page).nth(3).getByRole("button").last();
    await picture.press("Enter");
    const viewer = page.locator("dialog.viewer");
    await expect(viewer).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(viewer).toBeHidden();
    await expect(viewer).toHaveCount(0);
    await expect(picture).toBeFocused();
    await expect(entries(page)).toHaveCount(10);

    await picture.press("Enter");
    await expect(viewer).toBeVisible();
    await page.goBack();
    await expect(viewer).toBeHidden();
    await expect(viewer).toHaveCount(0);
    await expect(entries(page)).toHaveCount(10);
    expect(calls).toEqual([]);
  });
}

test("in the demo an invitation is copied, cancelled and written down", async ({ page }) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto(origin);
  await page.locator("#demo-login").click();
  await albumList(page).click();
  await tab(page, "People").click();
  const people = page.locator(".user-list li");
  const mira = people.filter({ hasText: "Mira Sample" });
  await expect(people.filter({ hasText: "Invited" })).toHaveCount(1);
  await expect(mira).toContainText(/Invited on \w/);
  await expect(page.locator(".gallery-content")).toContainText("Galleb sends no email");

  await mira.getByRole("button", { name: /Copy message/ }).press("Enter");
  await expect(page.locator(".gallery-status")).toContainText("Send it to Mira Sample yourself.");
  const message = await page.evaluate(() => navigator.clipboard.readText());
  expect(message).toContain("sign in as mira@example.com");
  expect(message).toContain(page.url());

  await page.getByLabel("Name (optional)").fill("Ivo Sample");
  await page.getByLabel("Email").fill("ivo@example.com");
  await page.getByRole("button", { name: "Give access" }).click();
  await expect(page.locator(".gallery-status")).toContainText("Galleb sends no email");
  await expect(people.filter({ hasText: "Ivo Sample" })).toContainText("Invited");

  page.on("dialog", (dialog) => dialog.accept());
  await mira.getByRole("button", { name: /Cancel invitation/ }).click();
  await expect(mira).toHaveCount(0);
  await tab(page, "Activity").click();
  await expect(entries(page).locator("p").nth(0)).toHaveText("You cancelled the invitation for Mira Sample");
  await expect(entries(page).locator("p").nth(1)).toHaveText("You added Ivo Sample as Reader");
  await expect(page.locator(".activity-list")).not.toContainText("@");
});

test("members see who is invited; older activity loads on request, and older services offer none", async ({ page }) => {
  const album = { id: "one", title: "Trip", description: "", location: "", date: "", role: "Reader", photoCount: 0,
    coverPhotoId: null, etag: "v1", activityDays: 90 as number | undefined, newActivity: true };
  const ana = { id: "a", name: "Ana", imageUrl: "", isSelf: false };
  const seen: unknown[] = [];
  await page.route("**/api/albums**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/activity")) {
      if (route.request().method() === "PUT") {
        seen.push(route.request().postDataJSON());
        return route.fulfill({ json: { ...album, newActivity: album.newActivity = false } });
      }
      const older = url.searchParams.has("cursor");
      return route.fulfill({ json: { items: [{ id: older ? "1" : "2", type: older ? "member-joined" : "album-date", at: "2026-12-01T10:00:00.000Z",
        actor: ana, person: ana, date: "" }], cursor: older ? null : "more", latest: "2026-12-01T10:00:00.000Z" } });
    }
    if (url.pathname.endsWith("/users")) {
      return route.fulfill({ json: { items: [
        { id: "u1", name: "Bob", email: "bob@example.com", role: "Reader", isSelf: true, etag: "u1", pending: false, addedAt: "" },
        { id: "u2", name: "Cy", email: "cy@example.com", role: "Reader", isSelf: false, etag: "u2", pending: true, addedAt: "" },
      ], cursor: null } });
    }
    if (url.pathname.endsWith("/photos")) return route.fulfill({ json: { items: [], cursor: null } });
    return route.fulfill({ json: url.pathname.endsWith("/albums") ? { items: [album], cursor: null, canCreate: true } : album });
  });
  const start = async () => {
    await page.goto(`${origin}privacy.html`);
    await page.evaluate(async () => {
      document.body.innerHTML = '<div id="api-health-position"><span id="api-health"></span></div><div id="gallery"></div>';
      const load = (path: string) => import(path);
      const [{ startGallery }, { createApiStore }] = await Promise.all([load("/src/gallery.ts"), load("/src/gallery-api.ts")]);
      const user = { id: "user_bob", name: "Bob", email: "bob@example.com", role: "Reader" };
      startGallery(document.querySelector("#gallery"), user, () => {}, createApiStore(user, async () => "token"), {});
    });
    await page.locator(".gallery-content").getByRole("button", { name: "Trip" }).click();
  };
  await start();
  await tab(page, "Activity").click();
  await expect(entries(page).locator("p")).toHaveText(["Ana removed the album date"]);
  await expect(page.locator(".activity-mark")).toHaveCount(0);
  await page.getByRole("button", { name: "Show older activity" }).press("Enter");
  await expect(entries(page).locator("p")).toHaveText(["Ana removed the album date", "Ana joined the album"]);
  await expect(entries(page).nth(1)).toBeFocused();
  expect(seen).toEqual([{ seen: "2026-12-01T10:00:00.000Z" }]);

  await tab(page, "People").click();
  const cy = page.locator(".user-list li").filter({ hasText: "Cy" });
  await expect(cy).toContainText("Invited");
  await expect(cy).not.toContainText("Invited on");
  await expect(cy.getByRole("button")).toHaveCount(0);

  album.activityDays = undefined;
  await start();
  await expect(tab(page, "People")).toBeVisible();
  await expect(tab(page, "Activity")).toHaveCount(0);
});
