import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { inflateSync } from "node:zlib";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const homepage = read("../index.html");
const config = JSON.parse(read("../public/staticwebapp.config.json"));

function assertTransparentFavicon(png: Buffer, size: number) {
  assert.equal(png[24], 8, "Favicon must use 8-bit channels");
  assert.equal(png[25], 6, "Favicon must include an RGBA alpha channel");
  const chunks: Buffer[] = [];
  for (let offset = 8; offset < png.length;) {
    const length = png.readUInt32BE(offset);
    if (png.toString("ascii", offset + 4, offset + 8) === "IDAT") {
      chunks.push(png.subarray(offset + 8, offset + 8 + length));
    }
    offset += length + 12;
  }
  const rows = inflateSync(Buffer.concat(chunks));
  const stride = size * 4;
  assert.equal(rows.length, size * (stride + 1));
  const pixels = Buffer.alloc(size * stride);
  for (let y = 0; y < size; y++) {
    const filter = rows[y * (stride + 1)];
    assert.ok(filter <= 4, "Invalid PNG row filter");
    for (let x = 0; x < stride; x++) {
      const index = y * stride + x;
      const left = x >= 4 ? pixels[index - 4] : 0;
      const above = y > 0 ? pixels[index - stride] : 0;
      const upperLeft = x >= 4 && y > 0 ? pixels[index - stride - 4] : 0;
      const prediction = left + above - upperLeft;
      const distances = [left, above, upperLeft].map((value) => Math.abs(prediction - value));
      const paeth = distances[0] <= distances[1] && distances[0] <= distances[2]
        ? left : distances[1] <= distances[2] ? above : upperLeft;
      const predictor = [0, left, above, Math.floor((left + above) / 2), paeth][filter];
      pixels[index] = rows[y * (stride + 1) + x + 1] + predictor;
    }
  }
  const alpha = (x: number, y: number) => pixels[y * stride + x * 4 + 3];
  for (const [x, y] of [[0, 0], [size - 1, 0], [0, size - 1], [size - 1, size - 1]]) {
    assert.equal(alpha(x, y), 0, "Favicon background must be fully transparent");
  }
  assert.equal(alpha(size / 2, size / 2), 255, "Central lens must remain opaque");
  return pixels;
}

test("all public pages declare favicon assets with matching formats and dimensions", () => {
  for (const page of [homepage, read("../public/privacy.html"), read("../public/terms.html")]) {
    assert.match(page, /<link rel="icon" href="\/favicon\.ico" type="image\/x-icon" \/>/);
    for (const size of [16, 32, 128, 256]) {
      assert.ok(
        page.includes(`<link rel="icon" href="/favicon-${size}.png" type="image/png" sizes="${size}x${size}" />`),
        `Missing ${size}px favicon declaration`,
      );
    }
  }
  for (const size of [16, 32, 128, 256]) {
    const png = readFileSync(new URL(`../public/favicon-${size}.png`, import.meta.url));
    assert.deepEqual(png.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    assert.equal(png.toString("ascii", 12, 16), "IHDR");
    assert.equal(png.readUInt32BE(16), size);
    assert.equal(png.readUInt32BE(20), size);
    assertTransparentFavicon(png, size);
  }
  const ico = readFileSync(new URL("../public/favicon.ico", import.meta.url));
  assert.equal(ico.readUInt16LE(0), 0);
  assert.equal(ico.readUInt16LE(2), 1);
  assert.equal(ico.readUInt16LE(4), 4);
  const dimensions = [];
  for (let index = 0; index < 4; index++) {
    const offset = 6 + index * 16;
    const width = ico[offset] || 256;
    assert.equal(ico[offset + 1] || 256, width);
    assert.ok(ico.readUInt32LE(offset + 12) + ico.readUInt32LE(offset + 8) <= ico.length);
    dimensions.push(width);
    const imageOffset = ico.readUInt32LE(offset + 12);
    const imageLength = ico.readUInt32LE(offset + 8);
    const image = ico.subarray(imageOffset, imageOffset + imageLength);
    assertTransparentFavicon(image, width);
    if (width !== 48) {
      assert.deepEqual(image, readFileSync(new URL(`../public/favicon-${width}.png`, import.meta.url)));
    }
  }
  assert.deepEqual(dimensions, [16, 32, 48, 256]);
});

test("the 16px favicon uses the selected crop with no pale background fringe", () => {
  const png = readFileSync(new URL("../public/favicon-16.png", import.meta.url));
  const selected = readFileSync(new URL("../docs/icon-options/favicon-option-3-regenerated.png", import.meta.url));
  const pixels = assertTransparentFavicon(png, 16);
  assert.deepEqual(pixels, assertTransparentFavicon(selected, 16));
  for (const [x, y] of [[0, 7], [15, 7], [8, 0], [8, 15]]) {
    assert.equal(pixels[(y * 16 + x) * 4 + 3], 255, "Artwork should extend past the canvas edge");
  }
  for (const [x, y] of [[0, 3], [3, 0], [15, 3], [3, 15]]) {
    const pixel = pixels.subarray((y * 16 + x) * 4, (y * 16 + x + 1) * 4);
    assert.ok(pixel[3] > 0 && pixel[3] < 255, "Curved edges must have partial alpha coverage");
    assert.ok(Math.min(pixel[0], pixel[1], pixel[2]) < 180, "Edge RGB must retain artwork color, not white matte");
  }
});

test("public policy routes serve standalone documents without authentication", () => {
  for (const path of ["/privacy", "/terms"]) {
    const route = config.routes.find((candidate: { route: string }) => candidate.route === path);
    assert.ok(route, `Missing public route: ${path}`);
    assert.equal(route.rewrite, `${path}.html`);
    assert.equal(route.allowedRoles, undefined);
    const page = read(`../public${route.rewrite}`);
    assert.match(page, /<h1>(Privacy policy|Terms of service)<\/h1>/);
    assert.match(page, /Google/);
    assert.match(page, /Microsoft/);
    assert.match(page, /Clerk/);
    assert.match(page, /demo/);
    assert.match(page, /href="\/legal\.css"/);
    assert.match(page, /href="\/"/);
    assert.doesNotMatch(page.replace('<script src="/appearance.js"></script>', ""), /<script\b|<[^>]+\bhidden\b|data-login-provider/i);
  }
  assert.equal(
    config.routes.find((route: { route: string }) => route.route === "/sso-callback").rewrite,
    "/index.html",
  );
});

test("addresses inside the gallery open the app, and unknown addresses still do not", () => {
  for (const address of ["/a/*", "/albums/*", "/map", "/calendar"]) {
    const route = config.routes.find((candidate: { route: string }) => candidate.route === address);
    assert.deepEqual(route, { route: address, rewrite: "/index.html" });
  }
  assert.equal(config.navigationFallback, undefined);
  // The page is served from deeper addresses too.
  assert.doesNotMatch(homepage, /\b(?:src|href)="(?!\/|https:)/);
});

test("the published Android app may open links to this site", () => {
  const manifest = read("../android/app/src/main/AndroidManifest.xml");
  assert.match(manifest, /android:autoVerify="true"/);
  const [statement, ...others] = JSON.parse(read("../public/.well-known/assetlinks.json"));
  assert.deepEqual(others, []);
  assert.deepEqual(statement.relation, ["delegate_permission/common.handle_all_urls"]);
  assert.equal(statement.target.namespace, "android_app");
  const [, application] = /applicationId = "([^"]+)"/.exec(read("../android/app/build.gradle.kts")) ?? [];
  assert.equal(statement.target.package_name, application);
  assert.match(statement.target.sha256_cert_fingerprints.join(), /^(?:[\dA-F]{2}:){31}[\dA-F]{2}$/);
});

test("homepage description and policy links are outside the hidden login section", () => {
  const loginStart = homepage.indexOf('<section id="login-section" hidden>');
  assert.ok(loginStart > 0);
  const loginEnd = homepage.indexOf("</section>", loginStart);
  assert.ok(loginEnd > loginStart);
  const publicContent = homepage.slice(0, loginStart) + homepage.slice(loginEnd + "</section>".length);
  assert.match(publicContent, /<h1>Galleb<\/h1>/);
  assert.match(publicContent, /<strong>Demo:/);
  assert.match(publicContent, /<strong>Signed in:/);
  assert.match(publicContent, /href="\/privacy"/);
  assert.match(publicContent, /href="\/terms"/);
});

test("public pages distinguish temporary demo content from cloud records and album access", () => {
  for (const page of [homepage, read("../public/privacy.html"), read("../public/terms.html")]) {
    const text = page.split("<body>")[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    assert.match(text, page === homepage
      ? /Demo.*browser tab.*Nothing is uploaded.*Refreshing or logging out clears the demo/
      : /Demo.*browser tab.*Android.*Nothing is uploaded.*Logging out, refreshing the page or closing the app clears the demo/);
    assert.match(text, /Signed in.*cloud.*after (logout|you refresh or log out)/);
    assert.match(text, /(opens only for album members|Only people who belong to at least one album can open)/);
    assert.match(text, /can see (all album IDs and titles|the IDs and titles of all albums)/);
    assert.match(text, /Only members of an album can see its other details, member list and photo metadata/);
    assert.match(text, /Album Admins manage sharing/);
    assert.match(text, /Members can see (and download )?originals and GPS details/);
    assert.doesNotMatch(text, /roles are currently recorded but not enforced|Gallery content is session-only/i);
  }
});

test("policies disclose local metadata, separate account retention and public support", () => {
  const privacy = read("../public/privacy.html");
  const terms = read("../public/terms.html");
  assert.match(privacy, /GPS coordinates/);
  assert.match(privacy, /logging out of Galleb does not itself delete your Clerk account/);
  assert.match(privacy, /does not currently provide an account-deletion button/);
  assert.match(privacy, /The support group is public/);
  assert.match(privacy, /Azure Table Storage/);
  assert.match(terms, /not a backup service/);
  assert.match(terms, /enforces permissions separately for each album/);
  assert.match(terms, /href="\/privacy"/);
  assert.match(privacy, /href="\/terms"/);
  for (const page of [privacy, terms]) {
    assert.match(page, /five minutes after issue, even after membership removal/);
    assert.match(page, /owner starts as Admin of the first album/);
    assert.match(page, /https:\/\/groups\.google\.com\/g\/iric-apps-support/);
    assert.match(page, /do not post|Do not post/);
  }
});
