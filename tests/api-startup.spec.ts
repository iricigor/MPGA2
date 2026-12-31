import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";

let server: ViteDevServer;
let origin: string;

test.beforeAll(async () => {
  server = await createServer({
    configFile: false,
    root: fileURLToPath(new URL("..", import.meta.url)),
    logLevel: "error",
    define: {
      "import.meta.env.VITE_CLERK_PUBLISHABLE_KEY": '"pk_test_ZXhhbXBsZS5jbGVyay5hY2NvdW50cy5kZXYk"',
      "import.meta.env.VITE_CLERK_ENVIRONMENT": '"development"',
    },
    plugins: [{
      name: "test-authentication",
      enforce: "pre",
      resolveId: (id) => id === "@clerk/clerk-js" ? "\0test-clerk" : undefined,
      load: (id) => id === "\0test-clerk" ? `
        export class Clerk {
          constructor() {
            this.user = window.testSignedIn ? {
              id: "user_one", firstName: "Ada", lastName: "Lovelace",
              primaryEmailAddress: { emailAddress: "ada@example.com" },
              externalAccounts: [], publicMetadata: {}
            } : null;
            this.listeners = new Set();
            this.session = { getToken: async () => "test-token" };
            this.client = { signIn: { authenticateWithRedirect: async ({strategy}) => {
              window.testStrategy = strategy;
            } } };
            window.testEndSession = () => {
              this.user = null;
              for (const listener of this.listeners) listener({user: null});
            };
            window.testSwitchAccount = () => {
              this.user = { ...this.user, id: "user_two", firstName: "Grace" };
              for (const listener of this.listeners) listener({user: this.user});
            };
          }
          async load() { await window.testClerkLoading; }
          addListener(listener) {
            this.listeners.add(listener);
            return () => this.listeners.delete(listener);
          }
          async signOut() { window.testEndSession(); }
        }
      ` : undefined,
    }],
    server: { host: "127.0.0.1", port: 0 },
  });
  await server.listen();
  origin = server.resolvedUrls!.local[0];
});
test.afterAll(() => server.close());

async function signIn(page: Page) {
  await page.addInitScript(() => { Object.assign(window, { testSignedIn: true }); });
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 1_000));
}

for (const viewport of [{ width: 360, height: 640 }, { width: 1041, height: 726 }]) {
  for (const colorScheme of ["light", "dark"] as const) {
    test(`startup actions stay readable at ${viewport.width}px in ${colorScheme} mode`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.emulateMedia({ colorScheme });
      await signIn(page);
      await page.route("**/api/health", (route) => route.fulfill({ status: 503 }));
      await page.goto(origin);
      await expect(page.locator("#service-status")).toHaveText("Starting the service...");
      await expect(page.locator("#service-retry")).toBeHidden();

      async function expectReadableAction(selector: string) {
        const button = page.locator(selector);
        await expect(button).toBeVisible();
        const layout = await button.evaluate((element) => {
          const bounds = element.getBoundingClientRect();
          const label = document.createRange();
          label.selectNodeContents(element);
          const lines = [...label.getClientRects()];
          return {
            height: bounds.height,
            left: bounds.left,
            right: bounds.right,
            lineCount: lines.length,
            labelFits: lines.every((line) => line.left >= bounds.left && line.right <= bounds.right),
          };
        });
        expect(layout.height).toBeGreaterThanOrEqual(48);
        expect(layout.height).toBeLessThanOrEqual(60);
        expect(layout.left).toBeGreaterThanOrEqual(0);
        expect(layout.right).toBeLessThanOrEqual(viewport.width);
        expect(layout.lineCount).toBe(1);
        expect(layout.labelFits).toBe(true);
      }

      await expectReadableAction("#service-signout");
      await page.clock.runFor(30_000);
      await expect(page.locator("#service-status")).toContainText("did not start within 30 seconds");
      await expectReadableAction("#service-retry");
      await expectReadableAction("#service-signout");
      await page.locator("#service-retry").click();
      await expect(page.locator("#service-status")).toHaveText("Starting the service...");
      await expect(page.locator("#service-retry")).toBeHidden();
      await page.locator("#service-signout").click();
      await expect(page.locator("#service-startup")).toBeHidden();
      await expect(page.locator("#login-section")).toBeVisible();
    });
  }
}

for (const provider of ["microsoft", "google"]) {
  test(`${provider} starts authentication even when its warm-up fails`, async ({ page }) => {
    let healthChecks = 0;
    await page.route("**/api/health", (route) => {
      healthChecks++;
      return route.fulfill({ status: 503 });
    });
    await page.goto(origin);
    await expect(page.locator("#login-section")).toBeVisible();
    await expect.poll(() => healthChecks).toBe(1);
    await page.locator(`[data-login-provider="${provider}"]`).click();
    await expect.poll(() => page.evaluate(() => Reflect.get(window, "testStrategy"))).toBe(`oauth_${provider}`);
    await expect.poll(() => healthChecks).toBe(2);
    await expect(page.locator("#login-error")).toBeHidden();
  });
}

test("restored sign-in shows orange startup and gates gallery requests until health recovers", async ({ page }) => {
  await signIn(page);
  let ready = false;
  let galleryRequests = 0;
  let healthChecks = 0;
  await page.route("**/api/**", (route) => {
    if (new URL(route.request().url()).pathname.endsWith(".mjs")) return route.continue();
    if (new URL(route.request().url()).pathname === "/api/health") {
      healthChecks++;
      return route.fulfill({ status: ready ? 200 : 503, json: { status: ready ? "ok" : "down" } });
    }
    galleryRequests++;
    return route.fulfill({ json: { items: [], cursor: null, canCreate: false } });
  });
  await page.goto(origin);
  await expect(page.locator("#service-status")).toHaveText("Starting the service...");
  await expect(page.locator("#service-status")).toHaveCSS("color", "rgb(154, 72, 0)");
  await expect(page.locator("#gallery")).toBeHidden();
  expect(galleryRequests).toBe(0);
  ready = true;
  await page.clock.runFor(1_000);
  await expect(page.locator("#gallery")).toBeVisible();
  await expect(page.locator("#service-startup")).toBeHidden();
  await expect(page.locator("#api-health")).toHaveAttribute("data-state", "alive");
  await expect.poll(() => galleryRequests).toBeGreaterThan(0);
  const beforePolling = healthChecks;
  await page.clock.runFor(15_000);
  await expect.poll(() => healthChecks).toBeGreaterThan(beforePolling);
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const beforeHiding = healthChecks;
  await page.clock.runFor(60_000);
  expect(healthChecks).toBe(beforeHiding);
  await page.evaluate(() => {
    Reflect.deleteProperty(document, "hidden");
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect.poll(() => healthChecks).toBe(beforeHiding + 1);
});

test("the gallery opens after the first check, and checks again only if that was long ago", async ({ page }) => {
  await signIn(page);
  // On the live site, the first check has its answer before Clerk is loaded.
  await page.addInitScript(() => {
    Object.assign(window, { testClerkLoading: new Promise((resolve) => { Object.assign(window, { testClerkLoaded: resolve }); }) });
  });
  let healthChecks = 0;
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith(".mjs")) return route.continue();
    if (path === "/api/health") {
      healthChecks++;
      return route.fulfill({ json: { status: "ok" } });
    }
    return route.fulfill({ json: { items: [], cursor: null, canCreate: false } });
  });
  await page.goto(origin);
  await expect(page.locator("#api-health")).toHaveAttribute("data-state", "alive");
  await page.evaluate(() => Reflect.get(window, "testClerkLoaded")());
  await expect(page.locator("#gallery")).toBeVisible();
  expect(healthChecks).toBe(1);
  await page.clock.runFor(12_000);
  expect(healthChecks).toBe(1);
  await page.evaluate(() => Reflect.get(window, "testSwitchAccount")());
  await expect(page.getByRole("button", { name: /Open your profile/ })).toHaveAccessibleName(/Grace/);
  expect(healthChecks).toBe(2);
});

test("startup times out after 30 seconds and can retry without authenticating again", async ({ page }) => {
  await signIn(page);
  let ready = false;
  await page.route("**/api/**", (route) => {
    if (new URL(route.request().url()).pathname.endsWith(".mjs")) return route.continue();
    if (new URL(route.request().url()).pathname === "/api/health") {
      return route.fulfill({ status: ready ? 200 : 503, json: { status: ready ? "ok" : "down" } });
    }
    return route.fulfill({ json: { items: [], cursor: null, canCreate: false } });
  });
  await page.goto(origin);
  await expect(page.locator("#service-status")).toHaveText("Starting the service...");
  await page.clock.runFor(29_999);
  await expect(page.locator("#service-status")).toHaveText("Starting the service...");
  await page.clock.runFor(1);
  await expect(page.locator("#service-status")).toContainText("did not start within 30 seconds");
  await expect(page.locator("#service-retry")).toBeFocused();
  await expect(page.locator("#gallery")).toBeHidden();
  ready = true;
  await page.locator("#service-retry").click();
  await expect(page.locator("#gallery")).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(window, "testStrategy"))).toBeUndefined();
});

test("ending the session while starting never opens a stale gallery", async ({ page }) => {
  await signIn(page);
  await page.route("**/api/health", (route) => route.fulfill({ status: 503 }));
  await page.goto(origin);
  await expect(page.locator("#service-status")).toHaveText("Starting the service...");
  await page.evaluate(() => Reflect.get(window, "testEndSession")());
  await page.clock.runFor(30_000);
  await expect(page.locator("#service-startup")).toBeHidden();
  await expect(page.locator("#gallery")).toBeHidden();
  await expect(page.locator("#login-section")).toBeVisible();
  await expect(page.locator("#login-error")).toContainText("Your session ended");
});

test("logout remains available during startup and cancels the startup gate", async ({ page }) => {
  await signIn(page);
  await page.route("**/api/health", (route) => route.fulfill({ status: 503 }));
  await page.goto(origin);
  await expect(page.locator("#service-status")).toHaveText("Starting the service...");
  await page.locator("#service-signout").click();
  await page.clock.runFor(30_000);
  await expect(page.locator("#service-startup")).toBeHidden();
  await expect(page.locator("#gallery")).toBeHidden();
  await expect(page.locator("#login-section")).toBeVisible();
});

test("switching accounts during startup opens only the new account's gallery", async ({ page }) => {
  await signIn(page);
  let ready = false;
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith(".mjs")) return route.continue();
    if (path === "/api/health") {
      return route.fulfill({ status: ready ? 200 : 503, json: { status: ready ? "ok" : "down" } });
    }
    return route.fulfill({ json: { items: [], cursor: null, canCreate: false } });
  });
  await page.goto(origin);
  await expect(page.locator("#service-status")).toHaveText("Starting the service...");
  await page.evaluate(() => Reflect.get(window, "testSwitchAccount")());
  ready = true;
  await page.clock.runFor(1_000);
  await expect(page.locator("#gallery")).toBeVisible();
  await expect(page.getByRole("button", { name: /Open your profile/ })).toHaveAccessibleName(/Grace/);
});

test("a cached-page restoration restarts cancelled startup without opening the gallery early", async ({ page }) => {
  await signIn(page);
  let ready = false;
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith(".mjs")) return route.continue();
    if (path === "/api/health") {
      return route.fulfill({ status: ready ? 200 : 503, json: { status: ready ? "ok" : "down" } });
    }
    return route.fulfill({ json: { items: [], cursor: null, canCreate: false } });
  });
  await page.goto(origin);
  await expect(page.locator("#service-status")).toHaveText("Starting the service...");
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
  ready = true;
  await page.clock.runFor(30_000);
  await expect(page.locator("#gallery")).toBeHidden();
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
  await expect(page.locator("#gallery")).toBeVisible();
});

test("the anonymous and browser-local demo views do not keep polling", async ({ page }) => {
  await page.clock.install();
  let healthChecks = 0;
  await page.route("**/api/health", (route) => {
    healthChecks++;
    return route.fulfill({ json: { status: "ok" } });
  });
  await page.goto(origin);
  await expect.poll(() => healthChecks).toBe(1);
  await page.clock.runFor(60_000);
  expect(healthChecks).toBe(1);
  await page.locator("#demo-login").click();
  await expect(page.locator("#gallery")).toBeVisible();
  await page.clock.runFor(60_000);
  expect(healthChecks).toBe(1);
});
