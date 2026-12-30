import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";

let server: ViteDevServer;
let origin: string;

test.beforeAll(async () => {
  server = await createServer({
    configFile: false,
    define: {
      "import.meta.env.VITE_CLERK_PUBLISHABLE_KEY": '""',
      __GALLEB_BUILD__: JSON.stringify({ version: "1.0.0", environment: "preview", builtAt: "2026-12-28T10:00:00.000Z",
        commit: "0123456789abcdef0123456789abcdef01234567", run: "42", pullRequest: "7",
        runUrl: "https://github.com/iricigor/MPGA2/actions/runs/123" }),
    },
    root: fileURLToPath(new URL("..", import.meta.url)),
    logLevel: "error",
    server: { host: "127.0.0.1", port: 0 },
  });
  await server.listen();
  origin = server.resolvedUrls!.local[0];
});
test.afterAll(() => server.close());

const nav = (page: Page, name: string) => page.getByRole("navigation", { name: "Gallery" }).getByRole("button", { name, exact: true });
const heading = (page: Page) => page.locator(".gallery-content h1");

/** A signed-in reader, unless the albums service answers otherwise. */
async function signIn(page: Page, albums: { status?: number; json: object }, profile: { firstName?: string; lastName?: string } = {}) {
  await page.route("**/api/albums", (route) => route.fulfill(albums));
  await page.goto(`${origin}privacy.html`);
  await page.evaluate(async (profile) => {
    document.body.innerHTML = '<div id="api-health-position"><span id="api-health"></span></div><div id="gallery"></div>';
    const load = (path: string) => import(path);
    const [{ startGallery }, { createApiStore }] = await Promise.all([load("/src/gallery.ts"), load("/src/gallery-api.ts")]);
    const user = { id: "user_bob", name: "Bob", email: "bob@example.com", role: "Reader", ...profile };
    startGallery(document.querySelector("#gallery"), user, () => {}, createApiStore(user, async () => "token"));
  }, profile);
}

async function demo(page: Page) {
  await page.route("**/api/health", (route) => route.fulfill({ json: { status: "ok" } }));
  await page.goto(origin);
  await page.locator("#demo-login").click();
}

const members = { items: [{ id: "one", title: "Trip", role: null }], cursor: null, canCreate: false };

for (const width of [320, 1600]) {
  test(`administrative pages share a width and Settings adapts at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const sizes = { original: 1, preview: 0, thumbnail: 0, total: 1 };
    await page.route("**/api/storage?*", (route) => route.fulfill({ json: {
      measuredAt: "2026-12-28T00:00:00Z", blobs: sizes, tableEstimate: 0,
      unassigned: { original: 0, preview: 0, thumbnail: 0, total: 0 },
      albums: [{ id: "one", title: "Trip", photoCount: 1, ...sizes }],
    } }));
    await page.route("**/api/albums/one/users*", (route) => route.fulfill({ json: { items: [], cursor: null } }));
    await signIn(page, { json: { ...members, canViewStorage: true, items: [{
      id: "one", title: "Trip", description: "", location: "", date: "",
      role: "Admin", photoCount: 1, coverPhotoId: null, etag: "v1",
    }] } });
    const open = async (name: string, title = name) => {
      if (width === 320) await page.getByRole("button", { name: "Menu", exact: true }).click();
      await nav(page, name).click();
      await expect(heading(page)).toHaveText(title);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    };
    const bounds = async (element: ReturnType<Page["locator"]>) => {
      const { x, width } = (await element.boundingBox())!;
      return { x, width };
    };

    await open("Settings");
    const appearance = page.locator(".settings-group", { has: page.getByRole("heading", { name: "Appearance", exact: true }) });
    const accent = appearance.getByRole("heading", { name: "Accent color" }).locator("..");
    const background = appearance.getByRole("heading", { name: "Background effects" }).locator("..");
    const accentBox = (await accent.boundingBox())!;
    const backgroundBox = (await background.boundingBox())!;
    if (width === 320) {
      expect(backgroundBox.x).toBe(accentBox.x);
      expect(backgroundBox.y).toBeGreaterThanOrEqual(accentBox.y + accentBox.height);
    } else {
      expect(backgroundBox.x).toBeGreaterThanOrEqual(accentBox.x + accentBox.width);
      expect(backgroundBox.y).toBe(accentBox.y);
    }
    const settingsBounds = await bounds(appearance);
    expect(await bounds(heading(page))).toEqual(settingsBounds);

    await page.getByRole("button", { name: "Open storage overview" }).click();
    await expect(heading(page)).toHaveText("Storage by album");
    expect(await bounds(heading(page))).toEqual(settingsBounds);
    const ledger = page.getByRole("region", { name: "Storage by album" });
    expect(await bounds(ledger)).toEqual(settingsBounds);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

    await open("Who has access");
    expect(await bounds(heading(page))).toEqual(settingsBounds);
  });
}

for (const width of [360, 1280]) {
  test(`choices apply at once and survive a reload at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ colorScheme: "dark" });
    await demo(page);
    const open = async (name: string) => {
      if (width === 360) await page.getByRole("button", { name: "Menu", exact: true }).click();
      await nav(page, name).click();
    };
    await open("Settings");
    await expect(heading(page)).toBeFocused();
    await expect(page.getByRole("radio", { name: "Blue" })).toBeChecked();
    await expect(page.getByRole("radio", { name: "OpenFreeMap Colourful" })).toBeChecked();
    await page.getByRole("radio", { name: "OpenFreeMap Minimal" }).check();
    await expect(page.getByRole("radio", { name: "dd.mm.yyyy" })).toBeChecked();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

    // The keyboard is enough.
    await page.getByRole("radio", { name: "Blue" }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("radio", { name: "Teal" })).toBeChecked();
    await expect(page.locator("html")).toHaveAttribute("data-accent", "teal");
    await page.getByRole("radio", { name: "yyyy-mm-dd" }).check({ force: true });
    await expect(page.getByText(/^Today is \d{4}-\d\d-\d\d\./)).toBeVisible();
    await page.getByRole("button", { name: "Return to gallery" }).click();
    await expect(heading(page)).toHaveText("All albums");
    await expect(page.getByRole("button", { name: "Create album" })).toHaveCSS("background-color", "rgb(111, 207, 200)");

    const background = await page.locator("body").evaluate((body) => getComputedStyle(body).backgroundColor);
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-accent", "teal");
    await page.locator("#demo-login").click();
    await expect(page.locator("body")).toHaveCSS("background-color", background);
    await open("Settings");
    await expect(page.getByRole("radio", { name: "Teal" })).toBeChecked();
    await expect(page.getByRole("radio", { name: "OpenFreeMap Minimal" })).toBeChecked();
    await expect(page.getByRole("radio", { name: "yyyy-mm-dd" })).toBeChecked();
    await page.goBack();
    await expect(heading(page)).toHaveText("All albums");
  });
}

test("the greeting is no setting, has the first name and stays during a visit", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("galleb.greeting", "off"));
  await signIn(page, { json: members }, { firstName: "Igor", lastName: "Iric" });
  const greeting = page.locator(".greeting");
  await expect(greeting).toHaveText(/^(Hello|Welcome back|Good morning) Igor!$/);
  const text = await greeting.textContent();
  // A new pick would now give another greeting.
  await page.evaluate((next) => { Math.random = () => next; }, text!.startsWith("Hello") ? 0.5 : 0);
  await nav(page, "Settings").click();
  await expect(page.getByRole("heading", { name: "Dates", exact: true })).toBeVisible();
  await expect(page.locator(".gallery-content").getByText(/greeting/i)).toHaveCount(0);
  await page.goBack();
  await expect(greeting).toHaveText(text!);
});

test("a greeting without a first name has no email, and a very long name fits a phone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await signIn(page, { json: members });
  const greeting = page.locator(".greeting");
  await expect(greeting).toHaveText(/^(Hello|Welcome back|Good morning)!$/);
  await signIn(page, { json: members }, { firstName: "Wolfeschlegelsteinhausen".repeat(5), lastName: "Iric" });
  await expect(greeting).toContainText("Wolfeschlegelsteinhausen");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  expect((await greeting.boundingBox())!.height).toBeLessThan(80);
});

for (const width of [320, 360]) {
  for (const textSize of [100, 200]) {
    test(`the compact header wraps long names and actions at ${width}px with ${textSize}% text`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: 800 });
      await signIn(page, { json: { items: [{
        id: "one", title: "Trip", description: "", location: "", date: "", createdAt: "2024-05-01T10:00:00.000Z",
        role: "Reader", photoCount: 0, coverPhotoId: null, etag: "v1",
      }], cursor: null, search: true, canCreate: width === 360 } },
        { firstName: "Wolfeschlegelsteinhausen".repeat(5) });
      await page.evaluate((size) => { document.documentElement.style.fontSize = `${size}%`; }, textSize);
      const header = page.locator(".albums-header");
      const heading = page.getByRole("heading", { level: 1 });
      await expect(heading).toHaveAccessibleName("All albums");
      expect((await heading.boundingBox())!.width).toBeGreaterThan(1);
      expect(await heading.evaluate((element) => getComputedStyle(element).clipPath)).toBe("none");
      await expect(header.locator(".albums-summary")).toHaveText("1 album · 0 photos");
      const parts = [heading, header.locator(".greeting"), header.locator(".albums-summary"),
        header.getByRole("button", { name: "Search", exact: true }), header.getByRole("button", { name: "Create album" })];
      const boxes = await Promise.all(parts.map(async (part) => {
        await expect(part).toBeVisible();
        return (await part.boundingBox())!;
      }));
      for (const [index, box] of boxes.entries()) {
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(width);
        for (const other of boxes.slice(index + 1)) {
          expect(box.x + box.width <= other.x + 1 || other.x + other.width <= box.x + 1
            || box.y + box.height <= other.y + 1 || other.y + other.height <= box.y + 1).toBe(true);
        }
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({ path: testInfo.outputPath("compact-header.png") });
      await header.getByRole("button", { name: "Search", exact: true }).click();
      await expect(heading).toHaveText("Search");
      await page.goBack();
      const create = header.getByRole("button", { name: "Create album" });
      if (width === 360) {
        await create.click();
        await expect(page.getByRole("dialog").getByRole("heading", { name: "Create album" })).toBeVisible();
      } else {
        await expect(create).toBeDisabled();
      }
    });
  }
}

for (const width of [360, 1280]) {
  test(`background effects turn off at once and stay off after a reload at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await demo(page);
    const lights = () => page.evaluate(() => ({
      page: getComputedStyle(document.body, "::before").display !== "none",
      sidebar: getComputedStyle(document.querySelector(".gallery-sidebar")!).backgroundImage !== "none",
    }));
    const colors = () => page.evaluate(() => [document.body, document.querySelector(".gallery-sidebar")!]
      .map((element) => getComputedStyle(element).backgroundColor));
    const openSettings = async () => {
      if (width === 360) await page.getByRole("button", { name: "Menu", exact: true }).click();
      await nav(page, "Settings").click();
    };
    const all = { page: true, sidebar: width === 1280 };
    const none = { page: false, sidebar: false };
    const effects = page.getByLabel("Show soft lights behind the gallery");

    await openSettings();
    await expect(effects).toBeChecked();
    expect(await lights()).toEqual(all);
    await page.emulateMedia({ contrast: "more" });
    expect(await lights()).toEqual(none);
    await page.emulateMedia({ contrast: null });
    const before = await colors();
    await effects.focus();
    await page.keyboard.press("Space");
    expect(await lights()).toEqual(none);
    expect(await colors()).toEqual(before);

    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-background-effects", "off");
    await page.locator("#demo-login").click();
    await openSettings();
    await expect(effects).not.toBeChecked();
    expect(await lights()).toEqual(none);
    await page.getByRole("button", { name: "Return to gallery" }).click();
    await page.locator(".gallery-content").getByRole("button", { name: "Sample weekend" }).click();
    await expect(page.locator(".album-imprint")).toHaveCount(1);
    await expect(page.locator(".album-imprint")).toBeHidden();

    await openSettings();
    await effects.check();
    expect(await lights()).toEqual(all);
    await page.getByRole("button", { name: "Return to gallery" }).click();
    await expect(heading(page)).toHaveText("Sample weekend");
    await expect(page.locator(".album-imprint")).toBeVisible();
  });
}

for (const width of [360, 1280]) {
  test(`stronger album shadows are an immediate browser preference across themes and reloads at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme: "light" });
    await demo(page);
    await page.getByRole("button", { name: "Feature album", exact: true }).first().click();
    await page.getByRole("radio", { name: "Grid", exact: true }).check();
    // The featured album and the demo's four albums. The browser draws them a moment after the click that shows them.
    const surfaces = page.locator(".featured-album, .album-tile");
    const shadows = async () => {
      await expect(surfaces).toHaveCount(5);
      return surfaces.evaluateAll((elements) => elements.map((element) => getComputedStyle(element).boxShadow));
    };
    const standard = await shadows();
    for (const shadow of standard) expect(shadow).not.toBe("none");
    const openSettings = async () => {
      if (width === 360) await page.getByRole("button", { name: "Menu", exact: true }).click();
      await nav(page, "Settings").click();
    };
    const back = () => page.getByRole("button", { name: "Return to gallery" }).click();
    const stronger = page.getByRole("switch", { name: "Stronger album shadows", exact: true });

    await openSettings();
    await expect(stronger).not.toBeChecked();
    await expect(stronger).toHaveAccessibleDescription(/Off keeps the standard shadows; List rows stay flat/);
    await expect(page.locator(".settings-group").filter({ has: stronger }).getByRole("heading", { name: "Appearance", exact: true })).toBeVisible();
    await stronger.focus();
    await page.keyboard.press("Space");
    await expect(stronger).toBeChecked();
    await expect(page.locator("html")).toHaveAttribute("data-album-shadows", "stronger");
    expect(await page.evaluate(() => localStorage.getItem("galleb.album-shadows"))).toBe("stronger");
    await page.screenshot({ path: testInfo.outputPath("stronger-shadow-setting.png"), fullPage: true });
    await back();
    const strong = await shadows();
    for (const [index, shadow] of strong.entries()) expect(shadow).not.toBe(standard[index]);

    await openSettings();
    await page.locator("#appearance").click();
    await expect(page.locator("html")).toHaveAttribute("data-appearance", "dark");
    await expect(stronger).toBeChecked();
    await back();
    const darkStrong = await shadows();
    for (const [index, shadow] of darkStrong.entries()) expect(shadow).not.toBe(strong[index]);
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-album-shadows", "stronger");
    await expect(page.locator("html")).toHaveAttribute("data-appearance", "dark");
    await page.locator("#demo-login").click();
    // The demo's albums reset on reload; browser Appearance preferences do not.
    await page.getByRole("button", { name: "Feature album", exact: true }).first().click();
    expect(await shadows()).toEqual(darkStrong);

    await openSettings();
    await expect(stronger).toBeChecked();
    await stronger.uncheck();
    await back();
    for (const [index, shadow] of (await shadows()).entries()) {
      expect(shadow).not.toBe("none");
      expect(shadow).not.toBe(darkStrong[index]);
    }
    await openSettings();
    await page.locator("#appearance").click();
    await back();
    expect(await shadows()).toEqual(standard);
    await page.reload();
    await page.locator("#demo-login").click();
    await page.getByRole("button", { name: "Feature album", exact: true }).first().click();
    expect(await shadows()).toEqual(standard);
    await openSettings();
    await expect(stronger).not.toBeChecked();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

const luminance = (color: number[]) => color.map((value) => value / 255)
  .map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
  .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);

// Any text can scroll over any light, so its color has to be readable on the brightest and the darkest spot.
test("text stays readable over the background effects in every palette", async ({ page }) => {
  test.slow();
  await demo(page);
  await page.addStyleTag({ content: `body *, body *::before { visibility: hidden !important; transition: none !important; }
    :is(.gallery-sidebar, .album-imprint, .album-imprint *) { visibility: visible !important; }` });
  const fronts = ["text", "heading", "muted", "accent", "error", "control-border"];
  const measure = async () => page.evaluate(async ([shot, fronts]) => {
    const image = new Image();
    image.src = `data:image/png;base64,${shot}`;
    await image.decode();
    const canvas = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height });
    const context = canvas.getContext("2d", { willReadFrequently: true })!;
    const probe = document.querySelector("#gallery-nav")!.appendChild(document.createElement("i"));
    const colors = (fronts as string[]).map((name) => {
      probe.style.color = `var(--${name})`;
      context.fillStyle = getComputedStyle(probe).color;
      context.fillRect(0, 0, 1, 1);
      return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)];
    });
    probe.remove();
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, image.width, image.height);
    const backs = new Set<number>();
    // The line beside or below the menu is no background.
    const menu = document.querySelector(".gallery-sidebar")!.getBoundingClientRect();
    for (let i = 0; i < data.length; i += 4) {
      const x = i / 4 % image.width;
      const y = Math.floor(i / 4 / image.width);
      const isLine = innerWidth > 720 ? Math.abs(x - menu.right) < 2 : Math.abs(y - menu.bottom) < 2;
      if (!isLine) backs.add(data[i] << 16 | data[i + 1] << 8 | data[i + 2]);
    }
    return { colors, backs: [...backs].map((back) => [back >> 16, back >> 8 & 255, back & 255]) };
  }, [(await page.screenshot()).toString("base64"), fronts] as const);

  const check = async (where: string) => {
    for (const theme of ["light", "dark"]) {
      for (const accent of ["blue", "teal", "green", "amber", "rose", "violet"]) {
        await page.evaluate((look) => Object.assign(document.documentElement.dataset, look), { appearance: theme, accent });
        const { colors, backs } = await measure();
        const levels = backs.map(luminance);
        const range = [Math.min(...levels), Math.max(...levels)];
        fronts.forEach((front, index) => {
          const level = luminance(colors[index]);
          const least = Math.min(...range.map((back) => (Math.max(level, back) + 0.05) / (Math.min(level, back) + 0.05)));
          expect.soft(least, `${front}, ${accent} ${theme}, ${where}`).toBeGreaterThanOrEqual(front === "control-border" ? 3 : 4.5);
        });
      }
    }
  };
  for (const [width, height] of [[1440, 900], [900, 420], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await check(`${width} x ${height}`);
  }
  await page.locator(".gallery-content .album-row, .gallery-content .album-tile").first().evaluate((album: HTMLElement) => album.click());
  for (const cover of ["black", "white"]) {
    await page.locator(".album-imprint img").evaluate(async (image: HTMLImageElement, cover) => {
      image.src = `data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30" fill="${cover}"/></svg>`;
      await image.decode();
      image.classList.add("is-loaded");
    }, cover);
    await check(`${cover} cover`);
  }
});

test("every accent gives its own readable palette in both themes", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await demo(page);
  await nav(page, "Settings").click();
  // What the browser paints, so that mixed and OKLCH colors count as people see them.
  const paint = () => page.evaluate(() => {
    const context = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true })!;
    const probe = document.querySelector("#gallery-nav")!.appendChild(document.createElement("i"));
    const names = ["page", "sidebar", "surface", "subtle", "hover", "active", "selected", "nav-bar", "text", "heading", "muted", "error",
      "accent", "accent-hover", "on-accent", "control-border"];
    const colors = names.map((name) => {
      probe.style.color = `var(--${name})`;
      context.fillStyle = getComputedStyle(probe).color;
      context.fillRect(0, 0, 1, 1);
      return [name, [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)]] as const;
    });
    probe.remove();
    return Object.fromEntries(colors);
  });
  const contrast = (a: number[], b: number[]) => {
    const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (high + 0.05) / (low + 0.05);
  };
  const plain = ["page", "sidebar", "surface", "subtle"];
  const surfaces = [...plain, "hover", "active", "selected", "nav-bar"];
  const pairs: [string, string[], number][] = [
    ["text", surfaces, 4.5], ["muted", surfaces, 4.5], ["accent", surfaces, 4.5], ["accent-hover", plain, 4.5],
    ["heading", plain, 4.5], ["error", plain, 4.5], ["on-accent", ["accent", "accent-hover"], 4.5], ["control-border", plain, 3],
  ];
  for (const theme of ["light", "dark"]) {
    if (theme === "dark") await page.locator("#appearance").click();
    await expect(page.locator("html")).toHaveAttribute("data-appearance", theme);
    const backgrounds = new Set<string>();
    for (const accent of ["Blue", "Teal", "Green", "Amber", "Rose", "Violet"]) {
      await page.getByRole("radio", { name: accent }).check({ force: true });
      const colors = await paint();
      for (const [front, backs, minimum] of pairs) {
        for (const back of backs) {
          expect(contrast(colors[front], colors[back]), `${front} on ${back}, ${accent} ${theme}`).toBeGreaterThanOrEqual(minimum);
        }
      }
      for (const name of ["page", "sidebar"]) backgrounds.add(`${name} ${colors[name]}`);
    }
    expect(backgrounds.size, `different backgrounds in ${theme}`).toBe(12);
  }
});

test("settings and profile both lead back to the album they were opened from", async ({ page }) => {
  await demo(page);
  await page.locator(".gallery-content").getByRole("button", { name: "Sample weekend" }).click();
  await expect(heading(page)).toHaveText("Sample weekend");
  await expect(page.locator(".album-imprint")).toHaveCount(1);
  await page.getByRole("button", { name: /Open your profile/ }).click();
  await page.getByRole("button", { name: "Open settings" }).click();
  await expect(nav(page, "Settings")).toHaveAttribute("aria-current", "page");
  await expect(page.locator(".album-imprint")).toHaveCount(0);
  await page.getByRole("button", { name: "Return to gallery" }).click();
  await expect(heading(page)).toHaveText("Sample weekend");
});

test("choices saved before settings moved here are kept, and the profile has no second copy", async ({ page }) => {
  await page.addInitScript(() => {
    for (const [name, value] of [["uploader", "always"], ["uploader-others-only", "off"], ["storage-currency", "EUR"], ["on-this-day", "hidden"]]) {
      localStorage.setItem(`galleb.${name}`, value);
    }
  });
  await signIn(page, { json: { ...members, canViewStorage: true } });
  await nav(page, "Settings").click();
  await expect(page.getByRole("radio", { name: "Always" })).toBeChecked();
  await expect(page.getByLabel("Only for other people's photos")).not.toBeChecked();
  await expect(page.getByLabel("Currency", { exact: true })).toHaveValue("EUR");
  await page.getByRole("button", { name: /Open your profile/ }).click();
  await expect(heading(page)).toHaveText("Your profile");
  await expect(page.locator(".gallery-content").getByRole("radio")).toHaveCount(0);
});

test("the version names this build, and storage stays with people who may see it", async ({ page }) => {
  await signIn(page, { json: members });
  await nav(page, "Settings").click();
  const about = page.locator(".account-version");
  await expect(about).toContainText("Preview of pull request #7");
  await expect(about.getByRole("link", { name: "0123456" }))
    .toHaveAttribute("href", "https://github.com/iricigor/MPGA2/commit/0123456789abcdef0123456789abcdef01234567");
  await expect(about.locator("dt", { hasText: /^Commit$/ }).locator("+ dd")).toHaveText("0123456 (#7)");
  await expect(about.getByRole("link", { name: "#7", exact: true })).toHaveAttribute("href", "https://github.com/iricigor/MPGA2/pull/7");
  await expect(about.getByRole("link", { name: "#42" })).toHaveAttribute("href", "https://github.com/iricigor/MPGA2/actions/runs/123");
  await expect(about).toContainText("28.12.2026");
  await expect(page.getByRole("button", { name: "Open storage overview" })).toHaveCount(0);
  await expect(page.getByLabel("Currency", { exact: true })).toHaveCount(0);
});

for (const pullRequest of ["7", undefined]) {
  test(`production version shows the commit ${pullRequest ? "with its PR" : "without a PR when none is known"}`, async ({ page }) => {
    await page.goto(`${origin}privacy.html`);
    await page.evaluate(async (pullRequest) => {
      const load = (path: string) => import(path);
      const { versionDetails } = await load("/src/settings-view.ts");
      document.body.replaceChildren(versionDetails({
        version: "1.0.0", environment: "production", builtAt: "2026-12-28T10:00:00.000Z",
        commit: "0123456789abcdef0123456789abcdef01234567", run: "42", pullRequest,
        runUrl: "https://github.com/iricigor/MPGA2/actions/runs/123",
      }));
    }, pullRequest);
    const about = page.locator(".account-version");
    await expect(about.locator("dt", { hasText: /^Build$/ }).locator("+ dd")).toHaveText("Production");
    const commit = about.locator("dt", { hasText: /^Commit$/ }).locator("+ dd");
    await expect(commit).toHaveText(pullRequest ? "0123456 (#7)" : "0123456");
    await expect(commit.getByRole("link", { name: "0123456" }))
      .toHaveAttribute("href", "https://github.com/iricigor/MPGA2/commit/0123456789abcdef0123456789abcdef01234567");
    await expect(commit.getByRole("link")).toHaveCount(pullRequest ? 2 : 1);
    if (pullRequest) {
      await expect(commit.getByRole("link", { name: "#7", exact: true }))
        .toHaveAttribute("href", "https://github.com/iricigor/MPGA2/pull/7");
    }
  });
}

test("settings and the version stay readable when the service is unreachable", async ({ page }) => {
  await signIn(page, { status: 503, json: { error: "Down.", code: "unavailable" } });
  await nav(page, "Settings").click();
  await expect(heading(page)).toHaveText("Settings");
  await expect(page.locator(".account-version")).toContainText("1.0.0");
});

test("an album cover offers its link to the keyboard", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("galleb.albums-view", "grid"));
  await demo(page);
  const copy = page.locator(".album-action").first();
  await expect(copy).toHaveCSS("opacity", "0");
  await page.locator(".album-tile").first().focus();
  await page.keyboard.press("Tab");
  await expect(copy).toBeFocused();
  await expect(copy).toHaveCSS("opacity", "1");
});
