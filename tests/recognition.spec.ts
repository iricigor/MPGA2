import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";
import { fetchModels } from "../scripts/recognition-models.mjs";

let server: ViteDevServer;
let origin: string;

test.beforeAll(async () => {
  test.setTimeout(180_000);
  await fetchModels();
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
test.setTimeout(180_000);

const content = (page: Page) => page.locator(".gallery-content");
const notices = (page: Page) => page.locator(".gallery-notices");
const dialog = (page: Page) => page.locator("dialog[open]").last();
const cards = (page: Page) => page.locator(".face-card-name");
const tab = (page: Page, name: string) => content(page).getByRole("button", { name, exact: true }).or(content(page).getByRole("link", { name, exact: true })).first();
const complete = (page: Page) => expect(notices(page)).toContainText("Face scan complete.", { timeout: 120_000 });

async function openDemo(page: Page) {
  const calls: string[] = [];
  page.on("request", (request) => { if (/\/api\/albums|\.onnx$|\.wasm$/.test(request.url())) calls.push(request.url()); });
  await page.goto(origin);
  await page.locator("#demo-login").click();
  await content(page).getByRole("button", { name: "Sprite Fright" }).click();
  return calls;
}

/** Moves with the Tab key only, then presses Enter or Space. */
async function press(page: Page, target: Locator, key = "Enter") {
  await expect(target).toBeVisible();
  for (let step = 0; step < 120 && !(await target.evaluate((element) => element === document.activeElement)); step++) await page.keyboard.press("Tab");
  await expect(target).toBeFocused();
  await page.keyboard.press(key);
}

test("with the keyboard only, faces are scanned on this device, suggested, corrected, grouped and named", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const calls = await openDemo(page);
  await press(page, tab(page, "Faces"));
  await expect(cards(page)).toHaveText(["Victoria"]);
  await press(page, page.getByRole("button", { name: "Set up face recognition" }));
  await expect(dialog(page)).toContainText("never sent");
  await press(page, dialog(page).getByRole("button", { name: /turn on/i }));
  await expect(content(page)).toContainText("8 photos are not scanned for faces yet.");
  expect(calls, "nothing is downloaded before a scan").toEqual([]);
  await press(page, page.getByRole("button", { name: "Scan photos" }));
  await expect(dialog(page)).toContainText("Scan 8 photos for faces?");
  await press(page, dialog(page).getByRole("button", { name: /^Download \d+(\.\d+)? MB and scan$/ }));
  await complete(page);
  await expect(notices(page)).toContainText("18 faces found in 8 photos.");
  expect(calls.filter((url) => url.includes("/api/"))).toEqual([]);

  await expect(cards(page)).toHaveText(["Victoria", "Victoria?", "Add a name", "Add a name", "Add a name", "Add a name"]);
  await press(page, page.locator(".face-card.is-unnamed").first());
  await expect(dialog(page)).toContainText("Who is this?");
  await dialog(page).getByLabel("Name", { exact: true }).focus();
  await page.keyboard.type("Ellie");
  await page.keyboard.press("Enter");
  await expect(notices(page)).toContainText("4 faces tagged as “Ellie”.");
  await expect(page.locator(".face-card[data-person-id]")).toHaveCount(2);
  const suggestion = page.locator(".face-card.is-suggestion").filter({ hasText: "Victoria?" });
  // A guess stays apart from the names, and every face of it can be taken out.
  await press(page, suggestion);
  await expect(dialog(page)).toContainText("This is only a guess from similar faces.");
  await press(page, dialog(page).getByRole("checkbox").first(), "Space");
  await expect(dialog(page)).toContainText("3 of 4 faces selected");
  await press(page, dialog(page).getByRole("button", { name: "Confirm" }));
  await expect(notices(page)).toContainText("3 faces tagged as “Victoria”.");
  await expect(page.locator('.face-card[data-person-id]').first()).toContainText("4 photos");


  // A rejected name is not suggested again. The next similar face in the same photo may be, but only once too.
  for (let round = 0; round < 3 && await suggestion.count(); round++) {
    await press(page, suggestion);
    await press(page, dialog(page).getByRole("button", { name: "Not Victoria" }));
    await expect(notices(page)).toContainText("will not be suggested as “Victoria” again.");
    await expect(page.locator("dialog[open]")).toHaveCount(0);
  }
  await expect(suggestion).toHaveCount(0);

  await press(page, tab(page, "Details"));
  await press(page, content(page).getByRole("button", { name: /Turn off face recognition/ }));
  await expect(dialog(page)).toContainText("Names that somebody gave or confirmed stay.");
  await press(page, dialog(page).getByRole("button", { name: "Turn off and delete" }));
  await press(page, tab(page, "Faces"));
  await expect(page.getByRole("button", { name: "Set up face recognition" })).toBeVisible();
  await expect(cards(page)).toHaveText(["Ellie", "Victoria"]);
});

test("on a phone, a scan can be paused, cancelled and finished later, and the viewer asks about its guesses", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 700 });
  await openDemo(page);
  await tab(page, "Details").click();
  await content(page).getByRole("button", { name: /Turn on face recognition/ }).click();
  await dialog(page).getByRole("button", { name: /turn on/i }).click();
  await tab(page, "Faces").click();
  await page.getByRole("button", { name: "Scan photos" }).click();
  await dialog(page).getByRole("button", { name: /and scan$/ }).click();
  await notices(page).getByRole("button", { name: "Pause" }).click({ timeout: 60_000 });
  await expect(notices(page)).toContainText("Face scan paused");
  await notices(page).getByRole("button", { name: "Continue" }).click();
  await expect(notices(page)).toContainText(/[1-7] of 8 photos/, { timeout: 60_000 });
  await notices(page).getByRole("button", { name: "Cancel" }).click();
  await expect(notices(page)).toContainText("Photos that were already scanned stay scanned.");
  await expect(content(page)).toContainText(/[1-7] photos? (is|are) not scanned for faces yet\./);
  // The files are on this device now, so there is nothing to ask.
  await page.getByRole("button", { name: "Scan photos" }).click();
  await complete(page);
  await expect(content(page)).toContainText("All photos are scanned for faces.");
  await notices(page).getByRole("button", { name: "Close" }).click();

  await tab(page, "Photos").click();
  // On a phone, the photo is too far down to be on the page before somebody scrolls.
  await content(page).locator(".photo-button").last().scrollIntoViewIfNeeded();
  await content(page).getByRole("button", { name: /All five\.webp/ }).click();
  const panel = page.locator(".viewer-faces");
  const guesses = panel.locator(".face-guesses > li");
  await page.locator("dialog.viewer").getByRole("button", { name: "Info", exact: true }).click();
  await expect(guesses).toHaveCount(1);
  await expect(guesses).toContainText("Victoria?");
  await panel.getByRole("button", { name: "Tag people" }).click();
  await expect(page.locator(".face-box.is-open")).toHaveCount(5);
  // The box of Jay, the leftmost face, is where the face is.
  await expect.poll(() => page.evaluate(() => {
    const image = document.querySelector(".viewer-stage img")!.getBoundingClientRect();
    const box = [...document.querySelectorAll(".face-box.is-open")].map((element) => element.getBoundingClientRect()).sort((a, b) => a.x - b.x)[0];
    const scale = Math.min(image.width / 1200, image.height / 503);
    const x = (box.x + box.width / 2 - image.x - (image.width - 1200 * scale) / 2) / scale / 1200;
    const y = (box.y + box.height / 2 - image.y - (image.height - 503 * scale) / 2) / scale / 503;
    return Math.abs(x - 0.14) < 0.02 && Math.abs(y - 0.72) < 0.02;
  })).toBe(true);
  await panel.getByRole("button", { name: "Done" }).click();
  await guesses.getByRole("button", { name: /^No/ }).click();
  await expect(guesses).toHaveCount(0);
  await page.keyboard.press("Escape");

  // An edited photo needs no new scan. Its guess moves with the face, and the name stays with it after a revert.
  await content(page).getByRole("button", { name: /Looking up/ }).click();
  await expect(guesses).toContainText("Victoria?");
  const middleOfBox = (selector: string) => page.evaluate((query) => {
    const image = document.querySelector<HTMLImageElement>(".viewer-stage .viewer-image")!;
    const [frame, box] = [image, document.querySelector(query)!].map((element) => element.getBoundingClientRect());
    const scale = Math.min(frame.width / image.naturalWidth, frame.height / image.naturalHeight);
    const at = (start: number, size: number, from: number, length: number, natural: number) =>
      Math.round(20 * (start + size / 2 - from - (length - natural * scale) / 2) / scale / natural) / 20;
    return [at(box.x, box.width, frame.x, frame.width, image.naturalWidth), at(box.y, box.height, frame.y, frame.height, image.naturalHeight)];
  }, selector);
  await panel.getByRole("button", { name: "Boxes" }).click();
  await expect.poll(() => middleOfBox(".face-box.is-open")).toEqual([0.4, 0.5]);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const editor = page.locator(".photo-editor");
  await editor.getByRole("button", { name: "Rotate right" }).click();
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await expect(editor).toHaveCount(0);
  await expect(guesses).toContainText("Victoria?");
  await expect.poll(() => middleOfBox(".face-box.is-open")).toEqual([0.5, 0.4]);
  await guesses.getByRole("button", { name: /^Yes/ }).click();
  await expect(panel.locator(".face-names:visible button")).toHaveText(["Victoria"]);
  await page.locator(".viewer-edit").getByRole("button", { name: "Revert to original" }).click();
  await page.getByRole("dialog", { name: "Revert to original?" }).getByRole("button", { name: "Revert to original" }).click();
  await expect.poll(() => middleOfBox(".face-box:not(.is-open)")).toEqual([0.4, 0.5]);
  await expect(guesses).toHaveCount(0);
  await page.keyboard.press("Escape");

  await content(page).getByRole("button", { name: /All five again/ }).click();
  await expect(guesses).toContainText("Victoria?");
  await guesses.getByRole("button", { name: /^Change/ }).click();
  await panel.getByLabel("Name", { exact: true }).fill("Vicky");
  await panel.getByRole("button", { name: "Add", exact: true }).click();
  await expect(panel.locator(".face-names:visible button")).toHaveText(["Vicky"]);
});

/** Opens a tab of an album of the demo, also from another album. */
async function openTab(page: Page, album: string, name: string) {
  const back = content(page).getByRole("button", { name: "All albums" });
  if (await back.count()) await back.click();
  await content(page).getByRole("button", { name: album }).first().click();
  await tab(page, name).click();
}

async function scan(page: Page, download = true) {
  await page.getByRole("button", { name: "Set up face recognition" }).click();
  await dialog(page).getByRole("button", { name: /turn on/i }).click();
  await page.getByRole("button", { name: "Scan photos" }).click();
  if (download) await dialog(page).getByRole("button", { name: /and scan$/ }).click();
  await complete(page);
  await notices(page).getByRole("button", { name: "Close" }).click();
}

test("on a phone, a name in two albums is asked about once, and every answer is kept", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 700 });
  const questions = page.locator(".same-people > li");
  const start = async () => {
    await page.goto(origin);
    await page.locator("#demo-login").click();
    await openTab(page, "Autumn in Šarac", "Faces");
    await expect(questions).toHaveCount(1);
  };
  await start();
  // The drawings have no face data, so only the names are the same.
  await expect(questions).toContainText("Is this the same Nora?");
  await expect(questions).toContainText("Only the names are the same.");
  await expect(questions.locator(".face-image img")).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await questions.getByRole("button", { name: /^Ask later/ }).click();
  await expect(questions).toHaveCount(0);
  await expect(content(page).getByRole("heading", { level: 1 })).toBeFocused();

  await start();
  await questions.getByRole("button", { name: /^No,/ }).click();
  await expect(notices(page)).toContainText("You will not be asked again.");
  await expect(questions).toHaveCount(0);

  await start();
  await questions.getByRole("button", { name: /^Yes,/ }).click();
  await expect(notices(page)).toContainText("“Nora” is now connected with “Nora”");
  await expect(questions).toHaveCount(0);
  await page.locator(".face-card").filter({ hasText: "Nora" }).click();
  await expect(content(page)).toContainText("4 photos · Autumn in Šarac, Sample weekend");
});

test("faces of one album are recognized in another one, and nobody is connected without a yes", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const calls = await openDemo(page);
  await tab(page, "Faces").click();
  await scan(page);
  await page.locator(".face-card.is-unnamed").first().click();
  await dialog(page).getByLabel("Name", { exact: true }).fill("Rex");
  await page.keyboard.press("Enter");
  await expect(notices(page)).toContainText("tagged as “Rex”.");

  await openTab(page, "Autumn in Šarac", "Photos");
  await page.locator('input[type="file"]').setInputFiles(["ellie", "looking-up", "victoria-and-rex"].map((name) =>
    fileURLToPath(new URL(`../public/demo/sprite-fright/${name}.webp`, import.meta.url))));
  await tab(page, "Faces").click();
  await scan(page, false);
  await expect(cards(page)).toHaveText(["Nora", "Rex?", "Victoria?"]);
  const guess = (name: string) => page.locator(".face-card.is-suggestion").filter({ hasText: name });
  await expect(guess("Rex?")).toContainText("from Sprite Fright");

  // Another name in this album: the person is only connected after the question.
  await guess("Victoria?").click();
  await expect(dialog(page)).toContainText("Sprite Fright");
  await dialog(page).getByLabel("Name", { exact: true }).fill("mum");
  await page.keyboard.press("Enter");
  const questions = page.locator(".same-people > li");
  await expect(questions.first()).toContainText("Are mum and Victoria the same person?");
  await expect(questions.first()).toContainText("Their faces look similar.");
  await expect(questions.first().locator(".face-image img")).toHaveCount(2);

  // The viewer makes the same suggestion, and saving it connects the person.
  await tab(page, "Photos").click();
  await content(page).getByRole("button", { name: /victoria-and-rex\.webp/ }).click();
  const guesses = page.locator(".viewer-faces .face-guesses > li");
  await expect(guesses).toContainText("Rex?");
  await expect(guesses).toContainText("from Sprite Fright");
  await guesses.getByRole("button", { name: /^Yes/ }).click();
  await expect(guesses).toHaveCount(0);
  await page.keyboard.press("Escape");
  await tab(page, "Faces").click();
  await page.locator(".face-card[data-person-id]").filter({ hasText: "Rex" }).click();
  await expect(content(page)).toContainText("Autumn in Šarac, Sprite Fright");
  await page.goBack();

  // Without recognition in the other album, nothing is left to compare. What was connected stays so.
  await openTab(page, "Sprite Fright", "Details");
  await content(page).getByRole("button", { name: /Turn off face recognition/ }).click();
  await dialog(page).getByRole("button", { name: "Turn off and delete" }).click();
  await openTab(page, "Autumn in Šarac", "Faces");
  await expect(cards(page).filter({ hasText: "mum" })).toHaveCount(1);
  await expect(questions.filter({ hasText: "mum" })).toHaveCount(0);
  await page.locator(".face-card[data-person-id]").filter({ hasText: "Rex" }).click();
  await expect(content(page)).toContainText("Autumn in Šarac, Sprite Fright");
  expect(calls.filter((url) => url.includes("/api/"))).toEqual([]);
});
