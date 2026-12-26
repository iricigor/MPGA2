import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { signInProvider } from "../src/user-profile.ts";
import type { ProfileInformation } from "../src/user-profile.ts";

const homepage = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const source = stripTypeScriptTypes(
  readFileSync(new URL("../src/main.ts", import.meta.url), "utf8")
    .replace(/^import .+;\r?$/gm, "")
    .replaceAll("import.meta.env", "environment"),
);

async function signedInPage(path: string, provider = "google", returningUser = true, access = true, signOutFails = false) {
  type PageNode = {
    hidden: boolean;
    textContent: string;
    innerHTML: string;
    open: boolean;
    shown: number;
    focused: boolean;
    clicks: number;
    click(): void;
    onclick?: (event: { target: PageNode }) => void;
    classList: { toggle(): void };
    setAttribute(): void;
    addEventListener(): void;
    appendChild(child: { textContent: string }): void;
    focus(): void;
    showModal(): void;
    close(): void;
  };
  const nodes = new Map<string, PageNode>();
  const node = (selector: string): PageNode => {
    if (!nodes.has(selector)) {
      nodes.set(selector, {
        hidden: true,
        textContent: "",
        innerHTML: "",
        open: false,
        shown: 0,
        focused: false,
        clicks: 0,
        click() { this.clicks++; },
        classList: { toggle() {} },
        setAttribute() {},
        addEventListener() {},
        appendChild(child: { textContent: string }) {
          this.innerHTML = child.textContent;
        },
        focus() { this.focused = true; },
        showModal() {
          this.open = true;
          this.shown++;
          node("#welcome-greeting").focus();
        },
        close() {
          this.open = false;
        },
      });
    }
    return nodes.get(selector)!;
  };
  let signOuts = 0;
  let galleryStarts = 0;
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
  };
  type AccountListener = (resources: { user: { id: string } | null | undefined }) => void;
  const listeners = new Set<AccountListener>();
  const clerk = {
    user: returningUser ? user : null,
    addListener(listener: AccountListener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    async load() {},
    async handleRedirectCallback() { this.user = user; },
    async signOut() {
      signOuts++;
      if (signOutFails) throw new Error("Sign-out failed.");
    },
  };
  runInNewContext(source, {
    Clerk: class { constructor() { return clerk; } },
    validateClerkPublishableKey: () => "test-key",
    signInProvider,
    environment: {},
    document: {
      querySelector: node,
      querySelectorAll: () => [],
      createElement: () => node("temporary"),
      createTextNode: (textContent: string) => ({ textContent }),
      body: node("body"),
    },
    window: {
      location: { pathname: path },
      history: { replaceState() {} },
      addEventListener() {},
    },
    sessionStorage: { getItem: () => provider, removeItem() {} },
    createApiStore: () => ({ persistent: true }),
    startGallery: (_container: unknown, identity: ProfileInformation, logout: () => void, store: { persistent: boolean }, session: { onReady?: () => void; onDemo: () => void }) => {
      assert.equal(store.persistent, true);
      galleryStarts++;
      galleryIdentity = identity;
      galleryLogout = () => {
        galleryState.albums.length = 0;
        logout();
      };
      openDemo = session.onDemo;
      if (access) session.onReady?.();
      return galleryLogout;
    },
    showApiHealth: () => () => {},
    console: { ...console, error() {} },
  });
  await new Promise((resolve) => setImmediate(resolve));
  return {
    node, galleryState,
    galleryStarts: () => galleryStarts,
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

test("welcome has a focused heading, described message and only a dismissal action", () => {
  const popup = homepage.match(/<dialog\s+id="welcome-popup"[\s\S]*?<\/dialog>/)?.[0];
  assert.ok(popup);
  assert.match(popup, /aria-labelledby="welcome-greeting"/);
  assert.match(popup, /aria-describedby="welcome-message"/);
  assert.match(popup, /<h2[\s\S]*?tabindex="-1"\s+autofocus/);
  assert.match(popup, /Your gallery is ready/);
  assert.match(popup, /id="welcome-dismiss"[^>]*type="button"[^>]*>\s*Go to gallery/);
  assert.equal(popup.match(/<button\b/g)?.length, 1);
  assert.doesNotMatch(popup, /Log out|Log in|Sign in|data-login-provider/i);
});

for (const provider of ["google", "microsoft"]) {
  for (const returningUser of [false, true]) {
    test(`${provider} ${returningUser ? "returning" : "first-time"} sign-in welcomes without logging out`, async () => {
      const page = await signedInPage("/sso-callback", provider, returningUser);
      const popup = page.node("#welcome-popup");
      assert.equal(popup.open, true);
      assert.equal(page.node("#welcome-greeting").textContent, "Welcome, Alex Example!");
      assert.equal(page.node("#welcome-greeting").focused, true);
      assert.equal(page.node("#profile-email").textContent, "alex@example.com");
      assert.equal(page.node("#profile-provider").textContent, provider === "google" ? "Google" : "Microsoft");
      assert.equal(page.node("#profile-avatar-initials").textContent, "AE");
      assert.deepEqual({ ...page.galleryIdentity() }, {
        name: "Alex Example",
        email: "alex@example.com",
        role: "Reader",
        imageUrl: "",
        provider: provider === "google" ? "Google" : "Microsoft",
      });
      // Button, content and backdrop clicks bubble to this same dialog handler.
      for (const target of [page.node("#welcome-dismiss"), page.node("#welcome-message"), popup]) {
        popup.open = true;
        assert.ok(popup.onclick);
        popup.onclick({ target });
        assert.equal(popup.open, false);
        assert.equal(page.signOuts(), 0);
        assert.equal(page.galleryStarts(), 1);
        assert.deepEqual(page.galleryState.albums, ["Existing album"]);
        assert.equal(page.node("#gallery").hidden, false);
      }
      page.logout();
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(page.signOuts(), 1);
      assert.equal(page.node("#gallery").hidden, true);
    });
  }
}

test("sign-in without gallery access does not announce a ready gallery", async () => {
  const page = await signedInPage("/sso-callback", "google", true, false);
  assert.equal(page.galleryStarts(), 1);
  assert.equal(page.node("#welcome-popup").shown, 0);
});

test("the demo opens only after sign-out succeeds", async () => {
  for (const signOutFails of [false, true]) {
    const page = await signedInPage("/", "google", true, false, signOutFails);
    page.openDemo();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(page.signOuts(), 1);
    assert.equal(page.node("#demo-login").clicks, signOutFails ? 0 : 1);
    assert.equal(page.node("#login-section").hidden, false);
  }
});

test("restoring a session opens the gallery without another welcome", async () => {
  const page = await signedInPage("/");
  assert.equal(page.galleryStarts(), 1);
  assert.equal(page.node("#gallery").hidden, false);
  assert.equal(page.node("#welcome-popup").shown, 0);
});

test("a session changed in another tab closes the previous user's gallery without signing out the next", async () => {
  const page = await signedInPage("/");
  page.changeAccount(undefined);
  page.changeAccount("user_alex");
  assert.equal(page.galleryStarts(), 1);
  assert.deepEqual(page.galleryState.albums, ["Existing album"]);

  page.changeAccount("user_blair");
  assert.deepEqual(page.galleryState.albums, []);
  assert.equal(page.galleryStarts(), 2);
  assert.equal(page.node("#gallery").hidden, false);

  page.changeAccount(null);
  assert.equal(page.galleryStarts(), 2);
  assert.equal(page.node("#gallery").hidden, true);
  assert.equal(page.node("#login-section").hidden, false);
  assert.equal(page.signOuts(), 0);
});