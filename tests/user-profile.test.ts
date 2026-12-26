import assert from "node:assert/strict";
import { test } from "node:test";
import { profileInformation, signInProvider } from "../src/user-profile.ts";

test("profile uses current identity and supplies missing-value fallbacks", () => {
  assert.deepEqual(profileInformation({
    name: " Ada Lovelace ", email: " ada@example.com ",
    imageUrl: "https://example.com/avatar.png", provider: "Google",
  }), {
    name: "Ada Lovelace", email: "ada@example.com",
    imageUrl: "https://example.com/avatar.png", provider: "Google", initials: "AL",
  });
  assert.equal(profileInformation({ name: "", email: "ada@example.com" }).name, "ada@example.com");
  const missing = profileInformation({ name: " ", email: "" });
  assert.equal(missing.name, "Current user");
  assert.equal(missing.email, "No email available");
  assert.equal(missing.provider, "Sign-in provider unavailable");
  assert.equal(missing.initials, "CU");
});

test("provider detection supports both providers and distinguishes linked accounts", () => {
  const accounts = [{ provider: "oauth_google" }, { provider: "oauth_microsoft" }];
  assert.equal(signInProvider(accounts, "microsoft"), "Microsoft");
  assert.equal(signInProvider(accounts, "google"), "Google");
  assert.equal(signInProvider(accounts, null), "Google / Microsoft (linked accounts)");
  assert.equal(signInProvider([{ verification: { strategy: "oauth_microsoft" } }], null), "Microsoft");
  assert.equal(signInProvider([{ provider: "oauth_google" }], null), "Google");
  assert.equal(signInProvider([{ provider: "oauth_microsoft" }], "google"), "Microsoft");
  assert.equal(signInProvider([], "invalid"), "Sign-in provider unavailable");
  assert.equal(signInProvider([], "google"), "Sign-in provider unavailable");
});

test("demo profile needs no authenticated account", () => {
  const demo = profileInformation({
    name: "Demo Admin", email: "demo.admin@example.com", provider: "Browser-local demo (no account)",
  });
  assert.equal(demo.provider, "Browser-local demo (no account)");
  assert.equal(demo.initials, "DA");
  assert.equal(demo.imageUrl, "");
});
