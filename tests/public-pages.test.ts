import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const homepage = read("../index.html");
const config = JSON.parse(read("../public/staticwebapp.config.json"));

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
  }
  assert.deepEqual(dimensions, [16, 32, 48, 256]);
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
    assert.doesNotMatch(page, /<script\b|<[^>]+\bhidden\b|data-login-provider/i);
  }
  assert.equal(
    config.routes.find((route: { route: string }) => route.route === "/sso-callback").rewrite,
    "/index.html",
  );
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

test("public pages distinguish current local use from planned cloud sharing", () => {
  assert.match(homepage, /Cloud albums and sharing are planned, not yet available/);
  assert.match(homepage, /In both modes.*Nothing is uploaded\.\s+Refreshing or logging out clears the gallery/);
  for (const page of [read("../public/privacy.html"), read("../public/terms.html")]) {
    const [today, planned] = page.split("<h2>Planned cloud albums</h2>");
    assert.match(today, /Demo[\s\S]*Nothing is uploaded/);
    assert.match(today, /Signed in[\s\S]*browser-only[\s\S]*Refreshing or logging out clears the gallery/);
    assert.match(planned, /Cloud storage and sharing are not yet available/);
    assert.match(planned, /verified email will be able to see album IDs and titles/);
    assert.match(planned, /Only members will see other album details, member lists and photo metadata/);
    assert.match(planned, /Album Admins will manage sharing/);
    assert.match(planned, /Photo file uploads are a separate future feature/);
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
  assert.match(terms, /Permissions will apply separately to each album/);
  assert.match(terms, /href="\/privacy"/);
  assert.match(privacy, /href="\/terms"/);
  for (const page of [privacy, terms]) {
    assert.match(page, /owner to start as Admin of the first album/);
    assert.match(page, /https:\/\/groups\.google\.com\/g\/iric-apps-support/);
    assert.match(page, /do not post|Do not post/);
  }
});
