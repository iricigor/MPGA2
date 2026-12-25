import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const homepage = read("../index.html");
const config = JSON.parse(read("../public/staticwebapp.config.json"));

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
  assert.match(publicContent, /browser-local photo gallery/);
  assert.match(publicContent, /not uploaded or saved/);
  assert.match(publicContent, /href="\/privacy"/);
  assert.match(publicContent, /href="\/terms"/);
});

test("policies disclose local metadata, separate account retention and public support", () => {
  const privacy = read("../public/privacy.html");
  const terms = read("../public/terms.html");
  assert.match(privacy, /GPS coordinates/);
  assert.match(privacy, /logging out of Galleb does not itself delete your Clerk account/);
  assert.match(privacy, /does not currently provide an account-deletion button/);
  assert.match(privacy, /The support group is public/);
  assert.match(terms, /not currently a backup, durable storage or shared-gallery service/);
  assert.match(terms, /href="\/privacy"/);
  assert.match(privacy, /href="\/terms"/);
  for (const page of [privacy, terms]) {
    assert.match(page, /https:\/\/groups\.google\.com\/g\/iric-apps-support/);
    assert.match(page, /do not post|Do not post/);
  }
});
