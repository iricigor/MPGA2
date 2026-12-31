// The website for the load test, and a browser that shows it.
import { createReadStream, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { chromium } from "@playwright/test";
import basicSsl from "@vitejs/plugin-basic-ssl";
import { build, preview } from "vite";
import { checkout, folder, setup, site, token } from "./common.mjs";

/** Builds the real website with page.js instead of the sign-in, and serves it on this computer. `most` changes the limit of uploads. */
export async function serve({ most } = {}) {
  const plugin = {
    name: "load-test",
    transformIndexHtml: { order: "pre", handler: (html) => html.replace("/src/main.ts", "/scripts/load-test/page.js") },
    transform: (code, id) => most && id.endsWith("/src/upload-limit.ts") ? code.replace(/mostUploads = \d+/, `mostUploads = ${most}`) : undefined,
    configurePreviewServer({ middlewares }) {
      // Clerk needs about this long too.
      middlewares.use("/load-test/token", ({ url }, response) =>
        setTimeout(() => response.end(token(new URL(url, site).searchParams.get("person"))), 150));
      middlewares.use("/load-test/photos", ({ url }, response) =>
        createReadStream(join(folder, "photos", basename(url))).pipe(response));
    },
  };
  const options = { root: checkout, configFile: false, logLevel: "warn", plugins: [plugin, basicSsl()] };
  const outDir = join(folder, "site");
  await build({
    ...options,
    define: {
      __GALLEB_BUILD__: JSON.stringify({ version: "load-test", environment: "development", builtAt: new Date().toISOString() }),
      "import.meta.env.VITE_GALLERY_API_ORIGIN": JSON.stringify(setup().origin),
    },
    build: { outDir, emptyOutDir: true, cssTarget: ["chrome123", "edge123", "firefox120", "safari17.5"] },
  });
  return preview({ ...options, build: { outDir }, preview: { port: Number(new URL(site).port), strictPort: true } });
}

const script = readFileSync(join(checkout, "scripts", "load-test", "browser.js"), "utf8");
/**
 * Opens a browser for one of the made-up people. Routes of Playwright would turn off its cache, so there must be none.
 * The gallery opens after `signIn` milliseconds: with an empty cache, the live site needed 740 until Clerk had loaded.
 */
export async function visit(browser, person, { signIn = 740, ...options } = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ignoreHTTPSErrors: true, ...options });
  await context.addInitScript({ content: `window.loadTestStart = ${JSON.stringify({ person, signIn })};\n${script}` });
  return context.newPage();
}

/** With `http1`, the browser behaves like on a network that passes only HTTP/1.1. */
export const launch = ({ http1 } = {}) =>
  chromium.launch({ headless: !process.env.LOAD_TEST_WINDOW, args: http1 ? ["--disable-http2"] : [] });

/** Counts the answers of the API by their protocol, such as h2, from now on. */
export async function protocolsOf(page) {
  const session = await page.context().newCDPSession(page);
  const { origin } = setup();
  const counts = {};
  session.on("Network.responseReceived", ({ response: { url, protocol } }) => {
    if (url.startsWith(origin)) counts[protocol] = (counts[protocol] ?? 0) + 1;
  });
  await session.send("Network.enable");
  return counts;
}

/** A slower line for one page. Speeds are in Mbit/s, the delay in milliseconds. */
export async function slowDown(page, { up = 0, down = 0, delay = 0 }) {
  const session = await page.context().newCDPSession(page);
  const bytes = (speed) => speed ? speed * 1_000_000 / 8 : -1;
  await session.send("Network.enable");
  await session.send("Network.emulateNetworkConditions",
    { offline: false, latency: delay, downloadThroughput: bytes(down), uploadThroughput: bytes(up) });
  return session;
}
