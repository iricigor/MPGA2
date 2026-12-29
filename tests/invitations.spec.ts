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

const people = (page: Page) => page.locator(".user-list li");
const openPeople = (page: Page) =>
  page.getByRole("navigation", { name: "Album pages" }).getByRole("button", { name: "People" }).press("Enter");

test("in the demo a person is added with only an email address, and another role is confirmed first", async ({ page }, testInfo) => {
  await page.goto(origin);
  await page.locator("#demo-login").click();
  await page.locator(".gallery-content").getByRole("button", { name: "Sample weekend" }).click();
  await openPeople(page);
  await page.getByLabel("Email").fill("ivo@example.com");
  await page.getByLabel("Email").press("Enter");
  const ivo = people(page).filter({ hasText: "ivo@example.com" });
  await expect(ivo.getByText("ivo@example.com")).toHaveCount(1);
  await expect(ivo.getByRole("button", { name: "Cancel invitation for ivo@example.com" })).toBeVisible();
  await expect(page.getByLabel("Email")).toBeFocused();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.getByLabel("Email").fill("IVO@example.com");
  await page.getByLabel("Role", { exact: true }).selectOption("Contributor");
  const count = await people(page).count();
  const give = page.getByRole("button", { name: "Give access" });
  const dialog = page.getByRole("dialog", { name: "Change the role of ivo@example.com?" });
  await give.press("Enter");
  await expect(dialog).toContainText("The role changes from Reader to Contributor.");
  await dialog.getByRole("button", { name: "Cancel" }).press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByLabel("Email")).toHaveValue("IVO@example.com");
  await expect(ivo.getByRole("combobox")).toHaveValue("Reader");
  await expect(give).toBeEnabled();
  await give.press("Enter");
  await expect(dialog).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("role-change.png") });
  await dialog.getByRole("button", { name: "Change role" }).press("Enter");
  await expect(ivo.getByRole("combobox")).toHaveValue("Contributor");
  await expect(people(page)).toHaveCount(count);
  await expect(page.getByLabel("Email")).toHaveValue("");
});

test("both buttons for adding a person share a row, and wrap where they do not fit", async ({ page }, testInfo) => {
  await page.goto(origin);
  await page.locator("#demo-login").click();
  await page.locator(".gallery-content").getByRole("button", { name: "Sample weekend" }).click();
  await openPeople(page);
  await page.getByLabel("Email").press("Enter");
  const give = page.getByRole("button", { name: "Give access" });
  const several = page.getByRole("button", { name: "Add to several albums…" });
  const alert = page.locator(".user-form").getByRole("alert");
  await expect(alert).not.toHaveText("");

  for (const [width, textSize, sameRow] of [
    [1920, 100, true], [1280, 100, true], [960, 100, true], [721, 100, true], [412, 100, true], [320, 100, false], [320, 200, false],
  ] as const) {
    await page.setViewportSize({ width, height: 800 });
    await page.evaluate((size) => { document.documentElement.style.fontSize = `${size}%`; }, textSize);
    await several.scrollIntoViewIfNeeded();
    const [first, second, message] = await Promise.all([give, several, alert].map(async (item) => (await item.boundingBox())!));
    const label = `${width}px, text ${textSize}%`;
    if (sameRow) expect(second!.y, label).toBe(first!.y);
    else expect(second!.y, label).toBeGreaterThanOrEqual(first!.y + first!.height);
    expect(second!.x + second!.width, label).toBeLessThanOrEqual(width);
    expect(message!.y - second!.y - second!.height, label).toBeLessThanOrEqual(16);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), label).toBe(width);
    await page.screenshot({ path: testInfo.outputPath(`row-${width}-${textSize}.png`) });
  }
});

for (const [width, colorScheme] of [[320, "dark"], [1280, "light"]] as const) {
  test(`several albums get a person by keyboard, with a result for each and a retry, at ${width}px`, async ({ page }, testInfo) => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.setViewportSize({ width, height: 700 });
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    const albumOf = (id: string, title: string, role: string) => ({ id, title, description: "", location: "", date: "", role,
      photoCount: 0, coverPhotoId: null, etag: "v1" });
    const albums = [albumOf("one", "Trip", "Admin"), albumOf("two", "Home", "Admin"), albumOf("five", "Office", "Admin"),
      albumOf("three", "A garden with a very long name that needs more than one line", "Admin"), albumOf("four", "Only looking", "Reader")];
    const sent: { path: string; body: unknown }[] = [];
    let isBusy = true;
    const bob = (id: string, role: string) => ({ id: `bob-${id}`, name: "bob@example.com", email: "bob@example.com", role, isSelf: false,
      etag: "u", pending: true, addedAt: "" });
    const added = new Map<string, unknown[]>([["two", [bob("two", "Admin")]], ["five", [bob("five", "Reader")]]]);
    await page.route("**/api/albums**", (route) => {
      const { pathname } = new URL(route.request().url());
      const [, , , id, resource] = pathname.split("/");
      if (resource === "users" && route.request().method() === "POST") {
        const body = route.request().postDataJSON();
        sent.push({ path: pathname, body });
        if (id === "five") {
          return route.fulfill({ status: 409, json: { error: "Known.", field: "email", code: "already_member" } });
        }
        if (id === "three" && isBusy) return route.fulfill({ status: 503, json: { error: "The gallery is busy." } });
        const user = bob(id!, body.role);
        added.set(id!, [user]);
        return route.fulfill({ status: 201, json: id === "two" ? { ...user, previousRole: "Admin" } : user });
      }
      if (resource === "users") return route.fulfill({ json: { items: added.get(id!) ?? [], cursor: null } });
      if (resource) return route.fulfill({ json: { items: [], cursor: null } });
      return route.fulfill({ json: id ? albums.find((album) => album.id === id) : { items: albums, cursor: null, canCreate: true } });
    });
    await page.goto(`${origin}privacy.html`);
    await page.evaluate(async () => {
      document.body.innerHTML = '<div id="api-health-position"><span id="api-health"></span></div><div id="gallery"></div>';
      const load = (path: string) => import(path);
      const [{ startGallery }, { createApiStore }] = await Promise.all([load("/src/gallery.ts"), load("/src/gallery-api.ts")]);
      const user = { id: "user_ada", name: "Ada", email: "ada@example.com", role: "Reader" };
      startGallery(document.querySelector("#gallery"), user, () => {}, createApiStore(user, async () => "token"), {});
    });
    await page.locator(".gallery-content").getByRole("button", { name: "Trip" }).click();
    await openPeople(page);
    await page.getByLabel("Email").fill("ada@example.com");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await page.screenshot({ path: testInfo.outputPath("people.png"), fullPage: true });
    await page.getByRole("button", { name: "Add to several albums…" }).press("Enter");

    const dialog = page.getByRole("dialog");
    const email = dialog.getByLabel("Email");
    const boxes = dialog.getByRole("checkbox");
    await expect(email).toBeFocused();
    await expect(email).toHaveValue("ada@example.com");
    await expect(boxes).toHaveCount(5);
    await expect(dialog.getByRole("checkbox", { checked: true })).toHaveCount(1);
    await expect(dialog.getByLabel("Trip")).toBeChecked();
    await expect(dialog).not.toContainText("Only looking");

    await page.keyboard.press("Enter");
    await expect(dialog.getByRole("alert")).toContainText("your own email address");
    await expect(email).toBeFocused();
    await email.fill("bob@example.com");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(boxes.first()).toBeFocused();
    await page.keyboard.press("Space");
    await expect(dialog).toContainText("4 of 4 albums selected");
    await page.keyboard.press("Space");
    await page.keyboard.press("Enter");
    await expect(dialog.getByRole("alert")).toHaveText("Select at least one album.");
    await page.keyboard.press("Space");
    await expect(dialog.getByRole("alert")).toHaveText("");
    await page.screenshot({ path: testInfo.outputPath("form.png") });
    await page.keyboard.press("Enter");

    await expect(dialog.getByRole("heading")).toHaveText("Give access to 4 albums?");
    await expect(dialog.getByRole("heading")).toBeFocused();
    await expect(dialog).toContainText("bob@example.com gets the role Reader in each of these albums:");
    await expect(dialog.getByRole("listitem")).toHaveCount(4);
    for (const [title, now] of [["Trip", "New in this album"], ["Home", "Role changes from Admin to Reader"], ["Office", "Already has the role Reader"]]) {
      await expect(dialog.getByRole("listitem").filter({ hasText: title })).toContainText(now!);
    }
    await expect(dialog).toContainText("the new role replaces the existing one");
    expect(sent).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath("confirmation.png") });
    await dialog.getByRole("button", { name: "Back" }).press("Enter");
    await expect(dialog.getByLabel("Home")).toBeChecked();
    await page.keyboard.press("Enter");
    await dialog.getByRole("button", { name: "Give access" }).press("Enter");

    await expect(dialog.getByRole("heading")).toHaveText("Not everything is done");
    const results = dialog.getByRole("listitem");
    await expect(results.nth(0)).toContainText("Not done: The gallery is busy.");
    await expect(results.nth(1)).toContainText("Added as Reader");
    await expect(results.nth(2)).toContainText("Role changed from Admin to Reader");
    await expect(results.nth(3)).toContainText("Already had the role Reader");
    await expect(people(page)).toHaveCount(1);
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath("result.png") });

    isBusy = false;
    await dialog.getByRole("button", { name: "Retry 1 album" }).press("Enter");
    await expect(dialog.getByRole("heading")).toHaveText("Access updated");
    expect(sent.map(({ path }) => path.split("/")[3]).sort()).toEqual(["five", "one", "three", "three", "two"]);
    expect(sent[0]!.body).toEqual({ name: "", email: "bob@example.com", role: "Reader" });
    await dialog.getByRole("button", { name: "Copy message" }).press("Enter");
    await expect(dialog.getByRole("status")).toContainText("Send it to bob@example.com yourself.");
    const message = await page.evaluate(() => navigator.clipboard.readText());
    expect(message.split(/\r?\n/)).toEqual([
      "Hi,",
      "",
      "I shared these albums with you on Galleb. Open any link below and sign in with bob@example.com.",
      "",
      expect.stringMatching(/^- Trip: https?:\/\/\S+$/),
      expect.stringMatching(/^- A garden with a very long name that needs more than one line: https?:\/\/\S+$/),
    ]);
    expect(message).toContain("/albums/one");
    expect(message).toContain("/albums/three");
    expect(message).not.toContain("/albums/two");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByLabel("Email")).toHaveValue("");
    await expect(page.getByRole("button", { name: "Add to several albums…" })).toBeFocused();
  });
}
