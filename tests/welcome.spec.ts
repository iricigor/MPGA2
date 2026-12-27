import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { createServer } from "vite";

test.describe("Vite development startup", () => {
  test.use({ ignoreHTTPSErrors: true });

  for (const mode of ["development", "local-api"]) {
    test(`${mode} loads the app without a running local API`, async ({ page }) => {
      const server = await createServer({ mode, server: { open: false, port: 0 } });
      try {
        await server.listen();
        const url = server.resolvedUrls!.local[0];
        const local = mode === "local-api";
        expect(new URL(url).protocol).toBe(local ? "http:" : "https:");
        const health = local ? `${url}api/health` : "https://func-galleb-dev.azurewebsites.net/api/health";
        await page.route("**/*", (route) => {
          const request = route.request().url();
          if (request === health) return route.fulfill({ json: { status: "ok" } });
          return request.startsWith(url) ? route.continue() : route.abort();
        });
        await page.goto(url);
        // Only the entry module starts health polling, after all its imports load.
        await expect(page.locator("#api-health")).toHaveAttribute("data-state", "alive");
      } finally {
        await server.close();
      }
    });
  }
});

const homepage = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const illustration = readFileSync(
  new URL("../assets/gallery-window.svg", import.meta.url),
  "utf8",
);
const controls = [
  "#demo-login",
  '[data-login-provider="microsoft"]',
  '[data-login-provider="google"]',
  '.policy-links a[href="/privacy"]',
  '.policy-links a[href="/terms"]',
  '.policy-links a[href="https://groups.google.com/g/iric-apps-support"]',
  "#appearance",
];

async function openWelcome(page: Page) {
  // Exercise the real document without depending on a live authentication service.
  await page.route("http://welcome.test/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/") {
      await route.fulfill({ contentType: "text/html", body: homepage });
    } else if (path === "/assets/gallery-window.svg") {
      await route.fulfill({ contentType: "image/svg+xml", body: illustration });
    } else if (["/appearance.js", "/appearance.css", "/legal.css", "/privacy.html", "/terms.html", "/favicon-128.png"].includes(path)) {
      await route.fulfill({ path: fileURLToPath(new URL(`../public${path}`, import.meta.url)) });
    } else {
      await route.abort();
    }
  });
  await page.goto("http://welcome.test/");
  await page.locator("#login-section").evaluate((element: HTMLElement) => {
    element.hidden = false;
  });
}

test("appearance uses the system only initially and toggles saved light and dark themes", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await openWelcome(page);
  const appearance = page.locator("#appearance");
  const body = page.locator("body");
  const dark = "rgb(243, 246, 250)";
  const light = "rgb(36, 36, 36)";
  await expect(appearance).toHaveAccessibleName("Switch to light theme");
  await expect(appearance.locator(".appearance-moon")).toBeVisible();
  await expect(appearance.locator(".appearance-sun")).toBeHidden();
  await expect(page.getByRole("combobox")).toHaveCount(0);
  await expect(body).toHaveCSS("color", dark);
  await page.emulateMedia({ colorScheme: "light" });
  await expect(body).toHaveCSS("color", dark);
  await page.reload();
  await expect(appearance).toHaveAccessibleName("Switch to light theme");
  await expect(body).toHaveCSS("color", dark);
  for (const path of ["privacy", "terms"]) {
    await page.goto(`http://welcome.test/${path}.html`);
    await expect(body).toHaveCSS("color", dark);
  }
  await page.goto("http://welcome.test/");
  await appearance.focus();
  await page.keyboard.press("Enter");
  await expect(appearance).toHaveAccessibleName("Switch to dark theme");
  await expect(appearance.locator(".appearance-sun")).toBeVisible();
  await expect(appearance.locator(".appearance-moon")).toBeHidden();
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(body).toHaveCSS("color", light);
  await page.reload();
  await expect(body).toHaveCSS("color", light);
  await expect(appearance).toHaveAccessibleName("Switch to dark theme");
  await appearance.click();
  await expect(body).toHaveCSS("color", dark);
});

for (const saved of ["system", "invalid"]) {
  test(`appearance replaces a legacy ${saved} preference with a fixed theme`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await openWelcome(page);
    await page.evaluate((value) => localStorage.setItem("galleb.appearance", value), saved);
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-appearance", "light");
    expect(await page.evaluate(() => localStorage.getItem("galleb.appearance"))).toBe("light");
    await page.emulateMedia({ colorScheme: "dark" });
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-appearance", "light");
  });
}

for (const [width, height] of [
  [360, 640],
  [375, 667],
  [390, 844],
  [414, 896],
  [768, 1024],
  [1024, 768],
  [1280, 720],
  [1366, 768],
]) {
  test(`normal welcome fits ${width}x${height} with accessible controls`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await openWelcome(page);
    const icon = page.locator(".start-brand .app-icon");
    await expect(icon).toBeInViewport({ ratio: 1 });
    expect(await icon.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true);
    const iconBox = (await icon.boundingBox())!;
    const titleBox = (await page.getByRole("heading", { name: "Galleb", exact: true }).boundingBox())!;
    expect(iconBox.x + iconBox.width).toBeLessThan(titleBox.x);
    const dimensions = await page.evaluate(() => ({
      width: document.documentElement.scrollWidth,
      height: document.documentElement.scrollHeight,
    }));
    expect(dimensions.width).toBeLessThanOrEqual(width);
    expect(dimensions.height).toBeLessThanOrEqual(height);
    await expect(page.locator("#api-health")).toBeHidden();
    for (const selector of controls) {
      const control = page.locator(selector);
      await expect(control).toBeInViewport({ ratio: 1 });
      const box = await control.boundingBox();
      const isButton = await control.evaluate((element) => element.tagName === "BUTTON");
      expect(box!.height).toBeGreaterThanOrEqual(isButton ? 48 : 44);
      await page.keyboard.press("Tab");
      await expect(control).toBeFocused();
    }
    await expect(page.locator("#demo-login")).toHaveAttribute("aria-describedby", "demo-note");
    await expect(page.locator("#demo-note")).toBeInViewport({ ratio: 1 });
  });
}

for (const width of [759, 760]) {
  test(`welcome leaves the layout when hidden and returns at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await openWelcome(page);
    const welcome = page.locator("#welcome");
    await welcome.evaluate((element: HTMLElement) => { element.hidden = true; });
    expect(await welcome.boundingBox()).toBeNull();

    await welcome.evaluate((element: HTMLElement) => { element.hidden = false; });
    await expect(welcome).toHaveCSS("display", width < 760 ? "block" : "grid");
    await expect(page.locator("#demo-login")).toBeVisible();
  });
}

test("loading and error states retain public content and allow natural scrolling", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await openWelcome(page);
  await page.evaluate(() => {
    document.querySelector<HTMLElement>("#login-section")!.hidden = true;
    document.querySelector<HTMLElement>("#auth-loading")!.hidden = false;
  });
  await expect(page.locator("#auth-loading")).toContainText("Loading authentication");
  await expect(page.locator(".policy-links")).toBeInViewport({ ratio: 1 });
  await page.evaluate(() => {
    document.querySelector<HTMLElement>("#auth-loading")!.hidden = true;
    document.querySelector<HTMLElement>("#login-section")!.hidden = false;
    const error = document.querySelector<HTMLElement>("#login-error")!;
    error.hidden = false;
    error.setAttribute("role", "alert");
    error.textContent = "Sign-in failed. Please try again. ".repeat(30) + "x".repeat(200);
  });
  await expect(page.getByRole("alert")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeGreaterThan(640);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
  for (const selector of controls) {
    await page.locator(selector).focus();
    await expect(page.locator(selector)).toBeFocused();
    await expect(page.locator(selector)).toBeInViewport();
  }
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
});

for (const enlargedText of [false, true]) {
  test(`small viewport${enlargedText ? " with 200% text" : ""} scrolls without clipping`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 480 });
    await openWelcome(page);
    if (enlargedText) {
      await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    }
    expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeGreaterThan(480);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    for (const selector of controls) {
      await page.locator(selector).focus();
      await expect(page.locator(selector)).toBeFocused();
      await expect(page.locator(selector)).toBeInViewport();
    }
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  });
}
