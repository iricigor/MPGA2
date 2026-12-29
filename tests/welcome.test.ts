import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { signInProvider } from "../src/user-profile.ts";
import type { ProfileInformation } from "../src/user-profile.ts";
import * as addresses from "../src/addresses.ts";

const homepage = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const source = stripTypeScriptTypes(
  readFileSync(new URL("../src/main.ts", import.meta.url), "utf8")
    .replace(/^import .+;\r?$/gm, "")
    .replaceAll("import.meta.env", "environment"),
);

async function signedInPage(path: string, provider = "google", returningUser = true, signOutFails = false,
  publicMetadata: Record<string, unknown> = {}, destination = "") {
  type PageNode = {
    hidden: boolean;
    textContent: string;
    clicks: number;
    dataset: Record<string, string>;
    click(): void;
    classList: { toggle(): void };
    setAttribute(): void;
    addEventListener(): void;
    focus(): void;
  };
  const nodes = new Map<string, PageNode>();
  const node = (selector: string): PageNode => {
    if (!nodes.has(selector)) {
      nodes.set(selector, {
        hidden: true,
        textContent: "",
        clicks: 0,
        dataset: {},
        click() { this.clicks++; },
        classList: { toggle() {} },
        setAttribute() {},
        addEventListener() {},
        focus() {},
      });
    }
    return nodes.get(selector)!;
  };
  let signOuts = 0;
  let galleryStarts = 0;
  let openedAt = "";
  let galleryIdentity: ProfileInformation | undefined;
  let galleryLogout: () => void = () => {};
  let openDemo: () => void = () => {};
  const galleryState = { albums: ["Existing album"] };
  const user = {
    id: "user_alex",
    firstName: "Alex",
    lastName: "Example",
    primaryEmailAddress: { emailAddress: "alex@example.com" },
    externalAccounts: [{ verification: { strategy: `oauth_${provider}` } }],
    imageUrl: "",
    publicMetadata,
  };
  type AccountListener = (resources: { user: { id: string } | null | undefined }) => void;
  const listeners = new Set<AccountListener>();
  const location = { pathname: path, search: "" };
  const saved = new Map([["clerk_selected_provider", provider]]);
  const sessionStorage = {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => { saved.set(key, value); },
    removeItem: (key: string) => { saved.delete(key); },
  };
  Object.defineProperty(globalThis, "sessionStorage", { value: sessionStorage, configurable: true });
  addresses.keepDestination(destination);
  const clerk = {
    user: returningUser ? user : null,
    addListener(listener: AccountListener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    async load() {},
    async handleRedirectCallback() { if (provider !== "none") this.user = user; },
    async signOut() {
      signOuts++;
      if (signOutFails) throw new Error("Sign-out failed.");
    },
  };
  runInNewContext(source, {
    Clerk: class { constructor() { return clerk; } },
    validateClerkPublishableKey: () => "test-key",
    signInProvider,
    ...addresses,
    environment: {},
    document: {
      querySelector: node,
      querySelectorAll: () => [],
      body: node("body"),
    },
    window: {
      location,
      history: { replaceState(_state: unknown, _title: string, address: string) { location.pathname = address; } },
      addEventListener() {},
    },
    sessionStorage,
    createApiStore: () => ({ persistent: true }),
    startGallery: (_container: unknown, identity: ProfileInformation, logout: () => void, store: { persistent: boolean }, session: { onDemo: () => void }) => {
      assert.equal(store.persistent, true);
      galleryStarts++;
      openedAt = location.pathname;
      galleryIdentity = identity;
      galleryLogout = () => {
        galleryState.albums.length = 0;
        logout();
      };
      openDemo = session.onDemo;
      return galleryLogout;
    },
    showApiHealth: () => () => {},
    checkApiHealth: async () => ({ alive: true, message: "API is alive" }),
    waitForApi: async () => ({ alive: true, message: "API is alive" }),
    renderApiHealth: () => {},
    AbortController,
    console: { ...console, error() {} },
  });
  await new Promise((resolve) => setImmediate(resolve));
  return {
    node, galleryState,
    galleryStarts: () => galleryStarts,
    openedAt: () => openedAt,
    address: () => location.pathname,
    galleryIdentity: () => galleryIdentity,
    signOuts: () => signOuts,
    changeAccount(id: string | null | undefined) {
      const next = id ? { ...user, id } : id;
      clerk.user = next ?? null;
      for (const listener of [...listeners]) listener({ user: next });
    },
    logout: () => galleryLogout(),
    openDemo: () => openDemo(),
  };
}

test("the page has no message to show over the gallery", () => {
  assert.doesNotMatch(homepage, /<dialog\b/);
});

for (const provider of ["google", "microsoft"]) {
  for (const returningUser of [false, true]) {
    test(`${provider} ${returningUser ? "returning" : "first-time"} sign-in opens the gallery directly`, async () => {
      const page = await signedInPage("/sso-callback", provider, returningUser);
      assert.equal(page.galleryStarts(), 1);
      assert.equal(page.node("#gallery").hidden, false);
      assert.equal(page.node("#login-section").hidden, true);
      assert.equal(page.signOuts(), 0);
      assert.deepEqual({ ...page.galleryIdentity() }, {
        name: "Alex Example",
        firstName: "Alex",
        lastName: "Example",
        email: "alex@example.com",
        role: "Reader",
        imageUrl: "",
        provider: provider === "google" ? "Google" : "Microsoft",
        providerBadgeNeeded: false,
      });
      page.logout();
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(page.signOuts(), 1);
      assert.equal(page.node("#gallery").hidden, true);
    });
  }
}

test("a link opens after sign-in, and logging out leaves it", async () => {
  const link = "/albums/album-1/photos/photo-1";
  for (const returningUser of [false, true]) {
    const page = await signedInPage("/sso-callback", "google", returningUser, false, {}, link);
    assert.equal(page.openedAt(), link);
    page.logout();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(page.address(), "/");
  }
  assert.equal((await signedInPage(link)).openedAt(), link);
  assert.equal((await signedInPage("/sso-callback", "google", true, false, {}, "https://evil.example/")).openedAt(), "/");
});

test("a sign-in that fails keeps the link for the next attempt", async () => {
  const page = await signedInPage("/sso-callback", "none", false, false, {}, "/albums/album-1");
  assert.equal(page.galleryStarts(), 0);
  assert.equal(page.address(), "/albums/album-1");
  assert.match(page.node("#link-note").textContent, /^Sign in to open the linked album\./);
  assert.match(page.node("#login-error").textContent, /could not be completed/);
});

test("the gallery shows provider badges only for a boolean true account flag", async () => {
  for (const value of [true, false, "true", undefined]) {
    const page = await signedInPage("/", "google", true, false, { providerBadgeNeeded: value });
    assert.equal(page.galleryStarts(), 1);
    assert.equal(page.galleryIdentity()?.providerBadgeNeeded, value === true);
  }
});

test("the demo opens only after sign-out succeeds", async () => {
  for (const signOutFails of [false, true]) {
    const page = await signedInPage("/", "google", true, signOutFails);
    page.openDemo();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(page.signOuts(), 1);
    assert.equal(page.node("#demo-login").clicks, signOutFails ? 0 : 1);
    assert.equal(page.node("#login-section").hidden, false);
  }
});

test("restoring a session opens the gallery", async () => {
  const page = await signedInPage("/");
  assert.equal(page.galleryStarts(), 1);
  assert.equal(page.node("#gallery").hidden, false);
});

test("a session changed in another tab closes the previous user's gallery without signing out the next", async () => {
  const page = await signedInPage("/");
  page.changeAccount(undefined);
  page.changeAccount("user_alex");
  assert.equal(page.galleryStarts(), 1);
  assert.deepEqual(page.galleryState.albums, ["Existing album"]);

  page.changeAccount("user_blair");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(page.galleryState.albums, []);
  assert.equal(page.galleryStarts(), 2);
  assert.equal(page.node("#gallery").hidden, false);

  page.changeAccount(null);
  assert.equal(page.galleryStarts(), 2);
  assert.equal(page.node("#gallery").hidden, true);
  assert.equal(page.node("#login-section").hidden, false);
  assert.equal(page.signOuts(), 0);
});