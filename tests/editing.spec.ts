import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";
import { applyColors, noEdit } from "../src/photo-edit.ts";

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

const editor = (page: Page) => page.locator(".photo-editor");
const button = (page: Page, name: string) => editor(page).getByRole("button", { name, exact: true });
const tool = (page: Page, name: string) => editor(page).getByRole("radio", { name, exact: true }).check();
const cropBox = (page: Page) => editor(page).getByRole("application", { name: "Crop" });
const edited = (page: Page) => page.locator(".viewer-edit");
const tile = (page: Page, name: string) => page.locator(".photo-button", { has: page.getByAltText(name) });

async function openDemo(page: Page) {
  const calls: string[] = [];
  page.on("request", (request) => { if (request.url().includes("/api/albums")) calls.push(request.url()); });
  await page.goto(origin);
  await page.locator("#demo-login").click();
  await page.locator(".gallery-content").getByRole("button", { name: "Sample weekend" }).click();
  return calls;
}

/** Opens a photo and its editor, which shows the photo once it is ready. */
async function openEditor(page: Page, name: string) {
  await page.getByRole("button", { name }).click();
  await reopenEditor(page);
}

async function reopenEditor(page: Page) {
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(button(page, "Rotate left")).toBeVisible();
}

async function save(page: Page) {
  await button(page, "Save").click();
  await expect(editor(page)).toHaveCount(0);
}

const boxOf = async (locator: Locator) => (await locator.boundingBox())!;
/** Where the crop is, as rounded percentages of the picture. */
async function cropOf(page: Page) {
  const [layer, crop] = [await boxOf(page.locator(".crop-layer")), await boxOf(cropBox(page))];
  return [(crop.x - layer.x) / layer.width, (crop.y - layer.y) / layer.height, crop.width / layer.width, crop.height / layer.height]
    .map((share) => Math.round(100 * share));
}

async function drag(page: Page, from: { x: number; y: number }, across: number, down: number) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + across / 2, from.y + down / 2, { steps: 3 });
  await page.mouse.move(from.x + across, from.y + down, { steps: 3 });
  await page.mouse.up();
}
const middle = ({ x, y, width, height }: { x: number; y: number; width: number; height: number }) => ({ x: x + width / 2, y: y + height / 2 });

/** The width of a picture for a height of 100. */
const shapeOf = (picture: Locator) => picture.evaluate(async (element) => {
  if (!(element instanceof HTMLImageElement)) return Math.round(100 * (element as HTMLCanvasElement).width / (element as HTMLCanvasElement).height);
  await element.decode();
  return Math.round(100 * element.naturalWidth / element.naturalHeight);
});

/** Colors of a picture at some places, given as shares of it. */
const colorsOf = (picture: Locator, places: readonly (readonly [number, number])[]) => picture.evaluate(async (element, at) => {
  const source = element as HTMLImageElement | HTMLCanvasElement;
  if (source instanceof HTMLImageElement) await source.decode();
  const [width, height] = source instanceof HTMLImageElement ? [source.naturalWidth, source.naturalHeight] : [source.width, source.height];
  const context = Object.assign(document.createElement("canvas"), { width, height }).getContext("2d")!;
  context.drawImage(source, 0, 0, width, height);
  return at.map(([x, y]) => [...context.getImageData(Math.floor(x * width), Math.floor(y * height), 1, 1).data].slice(0, 3));
}, places);

const stagePhoto = (page: Page) => page.locator("dialog.viewer .viewer-image");

test("a photo is rotated, straightened and cropped with a mouse, saved, continued and reverted", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const calls = await openDemo(page);
  await openEditor(page, "Evening walk.svg");
  const canvas = page.locator(".editor-picture");
  expect(await shapeOf(canvas)).toBe(150);
  await button(page, "Rotate right").click();
  await expect.poll(() => shapeOf(canvas)).toBe(67);
  await button(page, "Rotate left").click();
  await button(page, "Rotate left").click();
  await expect.poll(() => shapeOf(canvas)).toBe(67);
  await button(page, "Straighten 1 degree to the right").click();
  await expect(editor(page).getByRole("slider", { name: "Straighten" })).toHaveValue("1");

  // One drag is one step to undo.
  await tool(page, "Free");
  const layer = await boxOf(page.locator(".crop-layer"));
  const corner = middle(await boxOf(cropBox(page).locator('[data-corner="1,1"]')));
  await drag(page, corner, -0.5 * layer.width, -0.5 * layer.height);
  await expect.poll(() => cropOf(page)).toEqual([0, 0, 50, 50]);
  await drag(page, middle(await boxOf(cropBox(page))), 0.2 * layer.width, 0.9 * layer.height);
  await expect.poll(() => cropOf(page)).toEqual([20, 50, 50, 50]);
  await button(page, "Undo").click();
  await expect.poll(() => cropOf(page)).toEqual([0, 0, 50, 50]);
  await button(page, "Redo").click();
  await expect.poll(() => cropOf(page)).toEqual([20, 50, 50, 50]);
  await tool(page, "Square");
  await tool(page, "Light and color");
  await expect.poll(() => shapeOf(canvas)).toBe(100);

  await expect(editor(page)).toContainText("Everyone in this album sees the saved change.");
  await page.keyboard.press("Escape");
  await expect(editor(page)).toContainText("Save or cancel the changes first.");
  await save(page);
  await expect(page.getByRole("button", { name: "Edit", exact: true })).toBeFocused();
  expect(await shapeOf(stagePhoto(page))).toBe(100);
  await expect(edited(page)).toContainText("Edited");

  // The steps are still there, so that nothing is lost by editing again.
  await reopenEditor(page);
  await expect(editor(page).getByRole("slider", { name: "Straighten" })).toHaveValue("1");
  await expect(button(page, "Undo")).toHaveAttribute("aria-disabled", "true");
  await button(page, "Reset all changes").click();
  await expect.poll(() => shapeOf(canvas)).toBe(150);
  await button(page, "Undo").click();
  await button(page, "Cancel").click();
  expect(await shapeOf(stagePhoto(page))).toBe(100);

  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect.poll(() => shapeOf(tile(page, "Evening walk.svg").locator("img"))).toBe(100);
  await page.getByRole("button", { name: "Evening walk.svg" }).click();
  await edited(page).getByRole("button", { name: "Revert to original" }).click();
  await page.getByRole("dialog", { name: "Revert to original?" }).getByRole("button", { name: "Revert to original" }).click();
  await expect(edited(page)).toBeHidden();
  expect(await shapeOf(stagePhoto(page))).toBe(150);
  expect(calls).toEqual([]);
});

test("the keyboard reaches every tool, and light and color are what the service would make", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openDemo(page);
  await page.getByRole("button", { name: "Way home.svg" }).focus();
  await page.keyboard.press("Enter");
  const places = [[0.1, 0.1], [0.5, 0.3], [0.8, 0.9], [0.3, 0.75]] as const;
  const before = await colorsOf(stagePhoto(page), places);
  await page.getByRole("button", { name: "Edit", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(button(page, "Rotate left")).toBeVisible();

  await cropBox(page).focus();
  for (let press = 0; press < 10; press++) await page.keyboard.press("Shift+ArrowLeft");
  for (let press = 0; press < 4; press++) await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Control+ArrowUp");
  await expect.poll(() => cropOf(page)).toEqual([4, 0, 90, 100]);
  await expect(editor(page).locator('[role="status"]').filter({ hasText: "4% from the left" })).toHaveCount(1);
  await page.keyboard.press("Control+z");
  for (let press = 0; press < 13; press++) await page.keyboard.press("Control+z");
  await expect.poll(() => cropOf(page)).toEqual([0, 0, 100, 100]);

  await editor(page).getByRole("radio", { name: "Crop and rotate" }).focus();
  await page.keyboard.press("ArrowRight");
  for (const [label, key, presses] of [["Brightness", "ArrowRight", 12], ["Contrast", "ArrowRight", 20], ["Color strength", "ArrowLeft", 35]] as const) {
    await editor(page).getByLabel(label).focus();
    for (let press = 0; press < presses; press++) await page.keyboard.press(key);
  }
  const canvas = page.locator(".editor-picture");
  const wanted = before.map((color) => [...applyColors(Uint8ClampedArray.of(...color, 255),
    { ...noEdit, brightness: 12, contrast: 20, saturation: -35 })].slice(0, 3));
  /** Pictures are scaled and compressed, which changes colors a little. */
  const largestDifference = async (picture: Locator, colors: number[][]) =>
    Math.max(...(await colorsOf(picture, places)).flatMap((color, at) => color.map((value, channel) => Math.abs(value - colors[at][channel]))));
  await expect.poll(() => largestDifference(canvas, wanted)).toBeLessThan(6);
  await button(page, "Hold to compare with the original").focus();
  await page.keyboard.down("Space");
  await expect.poll(() => largestDifference(canvas, before)).toBeLessThan(6);
  await page.keyboard.up("Space");
  await expect.poll(() => largestDifference(canvas, wanted)).toBeLessThan(6);
  await button(page, "Save").focus();
  await page.keyboard.press("Enter");
  await expect(editor(page)).toHaveCount(0);
  await expect.poll(() => largestDifference(stagePhoto(page), wanted)).toBeLessThan(6);

  await page.getByRole("button", { name: "View original" }).focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => largestDifference(stagePhoto(page), before)).toBeLessThan(6);
  await page.getByRole("button", { name: "View edited version" }).focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => largestDifference(stagePhoto(page), wanted)).toBeLessThan(6);
});

test("faces stay on the right people, and those outside the crop return after a revert", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openDemo(page);
  const faces = page.locator(".viewer-faces");
  const rectangles = () => page.locator(".face-box").evaluateAll((boxes) => boxes.map((box) =>
    ["left", "top", "width", "height"].map((side) => Math.round(parseFloat((box as HTMLElement).style.getPropertyValue(side))))));
  await page.getByRole("button", { name: "Evening walk.svg" }).click();
  await faces.getByRole("button", { name: "Show boxes" }).click();
  await expect(page.locator(".face-box-name")).toHaveText(["Nora", "Luka", "Grandma Ida"]);
  const before = await rectangles();

  await reopenEditor(page);
  await button(page, "Rotate right").click();
  await save(page);
  // The left side is the upper one now, and the top lies on the right.
  await expect.poll(rectangles).toEqual(before.map(([x, y, width, height]) => [100 - y - height, x, height, width].map((side) => expect.closeTo(side, -0.4))));

  await reopenEditor(page);
  await button(page, "Rotate left").click();
  await cropBox(page).focus();
  for (let press = 0; press < 85; press++) await page.keyboard.press("Shift+ArrowLeft");
  await save(page);
  await expect.poll(async () => (await rectangles()).length).toBeLessThan(3);
  await expect(faces.locator(".face-names:visible")).toHaveText("NoraLukaGrandma Ida");
  await faces.getByRole("button", { name: "Tag people" }).click();
  await expect(faces.locator(".face-names:visible")).toContainText("(outside the picture)");
  await faces.getByRole("button", { name: "Done" }).click();

  await edited(page).getByRole("button", { name: "Revert to original" }).click();
  await page.getByRole("dialog", { name: "Revert to original?" }).getByRole("button", { name: "Revert to original" }).click();
  await expect.poll(rectangles).toEqual(before);
});

test("going back in the browser while saving still shows the result, or why there is none", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  // Saving ends when the test says so.
  await page.addInitScript(() => {
    const { toBlob } = HTMLCanvasElement.prototype;
    HTMLCanvasElement.prototype.toBlob = function (callback, ...rest) {
      Object.assign(window, { endSaving: (fails: boolean) => fails ? callback(null) : toBlob.call(this, callback, ...rest) });
    };
  });
  const endSaving = async (fails: boolean) => {
    await page.waitForFunction(() => "endSaving" in window);
    await page.evaluate((failing) => {
      const { endSaving: end } = window as unknown as { endSaving: (fails: boolean) => void };
      delete (window as { endSaving?: unknown }).endSaving;
      end(failing);
    }, fails);
  };
  /** The first photo is the cover of the album too. */
  const name = "Morning hills.svg";
  const leaveWhileSaving = async () => {
    await openEditor(page, name);
    await button(page, "Rotate right").click();
    await button(page, "Save").click();
    await expect(button(page, "Saving…")).toBeVisible();
    await page.goBack();
    await expect(page.locator("dialog")).toHaveCount(0);
    await expect(tile(page, name)).toBeFocused();
  };
  await openDemo(page);
  const picture = tile(page, name).locator("img");
  await leaveWhileSaving();
  await endSaving(true);
  await expect(page.locator(".gallery-notices")).toContainText('The change to "Morning hills.svg" was not saved.');
  expect(await shapeOf(picture)).toBe(150);

  await leaveWhileSaving();
  await endSaving(false);
  await expect.poll(() => shapeOf(picture)).toBe(67);
  await expect(tile(page, name)).toBeFocused();

  // Further back, the list of albums shows the new cover.
  await leaveWhileSaving();
  await page.goBack();
  const cover = page.locator(".gallery-content").getByRole("button", { name: "Sample weekend" }).locator("img");
  expect(await shapeOf(cover)).toBe(67);
  await endSaving(false);
  await expect.poll(() => shapeOf(cover)).toBe(150);
});

test("the calendar shows the edited version, and the original after a revert", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openDemo(page);
  const close = () => page.getByRole("button", { name: "Close", exact: true }).click();
  const showsInCalendar = async (shape: number) => {
    await page.getByRole("main").getByRole("button", { name: "Calendar", exact: true }).click();
    await expect.poll(() => shapeOf(page.getByRole("button", { name: "August 16, 2026, 1 photo" }).locator("img"))).toBe(shape);
    await page.goBack();
    await expect(tile(page, "Way home.svg")).toBeVisible();
  };
  await showsInCalendar(171);
  await openEditor(page, "Way home.svg");
  await button(page, "Rotate right").click();
  await save(page);
  await close();
  await showsInCalendar(58);
  await page.getByRole("button", { name: "Way home.svg" }).click();
  await edited(page).getByRole("button", { name: "Revert to original" }).click();
  await page.getByRole("dialog", { name: "Revert to original?" }).getByRole("button", { name: "Revert to original" }).click();
  await expect(edited(page)).toBeHidden();
  await close();
  await showsInCalendar(171);
});

test("the edited version and the untouched original can both be downloaded", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openDemo(page);
  await openEditor(page, "Pine ridge.svg");
  await button(page, "Rotate right").click();
  await save(page);
  const download = async (name: string) => {
    const [file] = await Promise.all([page.waitForEvent("download"), edited(page).getByText(name, { exact: true }).click()]);
    return { name: file.suggestedFilename(), content: await readFile((await file.path())!) };
  };
  const result = await download("Download edited version");
  expect(result.name).toBe("Pine ridge (edited).webp");
  expect(result.content.subarray(8, 12).toString()).toBe("WEBP");
  const original = await download("Download original");
  expect(original.name).toBe("Pine ridge.svg");
  expect(original.content.toString()).toContain("<svg");
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true, colorScheme: "dark" });

  test("every tool is within reach of a finger", async ({ page }) => {
    await openDemo(page);
    await page.getByRole("button", { name: "Lakeside.svg" }).tap();
    await page.getByRole("button", { name: "Edit", exact: true }).tap();
    await button(page, "Rotate right").tap();
    const client = await page.context().newCDPSession(page);
    const touch = (type: string, points: readonly { x: number; y: number }[]) =>
      client.send("Input.dispatchTouchEvent", { type: type as "touchStart", touchPoints: [...points] });
    // The photo turns with the next frame.
    await expect.poll(async () => { const { width, height } = await boxOf(page.locator(".crop-layer")); return height > width; }).toBe(true);
    const layer = await boxOf(page.locator(".crop-layer"));
    const corner = middle(await boxOf(cropBox(page).locator('[data-corner="-1,-1"]')));
    const inner = { x: corner.x + 0.4 * layer.width, y: corner.y + 0.3 * layer.height };
    await touch("touchStart", [corner]);
    await touch("touchMove", [{ x: corner.x + 20, y: corner.y + 20 }]);
    await touch("touchMove", [inner]);
    await expect.poll(() => cropOf(page)).toEqual([40, 30, 60, 70]);
    // A second finger takes the movement back.
    await touch("touchStart", [inner, { x: inner.x + 40, y: inner.y + 40 }]);
    await expect.poll(() => cropOf(page)).toEqual([0, 0, 100, 100]);
    await touch("touchEnd", []);
    await touch("touchStart", [corner]);
    await touch("touchMove", [inner]);
    await touch("touchEnd", []);
    await expect.poll(() => cropOf(page)).toEqual([40, 30, 60, 70]);

    await tool(page, "Light and color");
    await button(page, "Auto enhance").tap();
    const compare = await boxOf(button(page, "Hold to compare with the original"));
    await touch("touchStart", [middle(compare)]);
    await expect(button(page, "Hold to compare with the original")).toHaveAttribute("aria-pressed", "true");
    await touch("touchEnd", []);
    await expect(button(page, "Hold to compare with the original")).toHaveAttribute("aria-pressed", "false");
    const targets = await editor(page).locator("button:visible").evaluateAll((buttons) => buttons.map((item) => {
      const { width, height, left, right } = item.getBoundingClientRect();
      return { name: item.getAttribute("aria-label") ?? item.textContent, fits: Math.min(width, height) >= 40 && left >= 0 && right <= innerWidth };
    }));
    expect(targets.filter(({ fits }) => !fits)).toEqual([]);
    await button(page, "Save").tap();
    await expect(editor(page)).toHaveCount(0);
    await expect(page.locator("dialog.viewer")).toBeVisible();
  });
});
