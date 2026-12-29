import assert from "node:assert/strict";
import { test } from "node:test";
import { addressOf, albumAliasAt, createDemoId, isDemoPlace, keepDestination, placeAt, takeDestination } from "../src/addresses.ts";

const album = "6f1f3b0a-7a55-4b0c-9d0e-0d6f3f1b2a11";
const photo = `000000001798411243029-${album}`;

test("albums and photos have addresses that lead back to them", () => {
  for (const place of [
    { albumId: album, photoId: undefined },
    { albumId: album, photoId: photo },
    { albumId: album, photoId: "Older_photo-7" },
  ]) {
    assert.deepEqual(placeAt(addressOf(place)), place);
    assert.deepEqual(placeAt(`${addressOf(place)}/`), place);
  }
});

test("nothing else is an address inside the gallery", () => {
  for (const path of [
    "", "/", "/albums", "/albums/", "/privacy", `/albums/${album}/photos`, `/albums/${album}/people`,
    `/albums/${album}/photos/${photo}/original`, `//evil.example/albums/${album}`, `https://evil.example/albums/${album}`,
    `/albums/${album}?next=https://evil.example`, `/albums/${album}\n`, "/albums/..", "/albums/%2e%2e", "/albums/a b",
    `/albums/${"a".repeat(101)}`, "javascript:alert(1)",
  ]) assert.equal(placeAt(path), undefined, path);
});

test("album aliases are recognized without mistaking them for internal IDs", () => {
  assert.equal(addressOf({ albumId: album }, "k7m4"), "/a/k7m4");
  assert.equal(addressOf({ albumId: album, photoId: photo }, "k7m4"), `/albums/${album}/photos/${photo}`);
  assert.equal(albumAliasAt("/a/z8x7w/"), "z8x7w");
  for (const path of ["/a/z8x", "/a/z0x7", "/a/Z8X7", "/a/z8x7/extra", "/a/%7a8x7", "//evil/a/z8x7"]) {
    assert.equal(albumAliasAt(path), undefined);
  }
});

test("sign-in returns once to a page inside the gallery, and only to those", () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
  Object.defineProperty(globalThis, "sessionStorage", { value: storage, configurable: true });

  keepDestination(`/albums/${album}/photos/${photo}`);
  assert.equal(takeDestination(), `/albums/${album}/photos/${photo}`);
  assert.equal(takeDestination(), "/");

  keepDestination("/a/k7m4/?next=https://evil.example/");
  assert.equal(takeDestination(), "/a/k7m4");
  keepDestination("/favorites");
  assert.equal(takeDestination(), "/favorites");
  keepDestination("/search?q=%C5%A0arac&tag=Lake&next=https://evil.example/");
  assert.equal(takeDestination(), "/search?q=%C5%A0arac&tag=Lake");
  keepDestination("/map?photos=10-a&next=https://evil.example/");
  assert.equal(takeDestination(), "/map?photos=10-a");
  keepDestination("/calendar?month=2025-06&date=2025-06-31");
  assert.equal(takeDestination(), "/calendar?month=2025-06");

  keepDestination(`/albums/${album}`);
  keepDestination("/");
  assert.equal(takeDestination(), "/", "signing in from the start page forgets an earlier link");

  keepDestination(`/albums/${album}`);
  for (const key of values.keys()) values.set(key, "https://evil.example/");
  assert.equal(takeDestination(), "/");
  assert.equal(values.size, 0);

  Object.defineProperty(globalThis, "sessionStorage", { get() { throw new Error("Blocked."); }, configurable: true });
  keepDestination(`/albums/${album}`);
  assert.equal(takeDestination(), "/");
});

test("demo addresses are recognised and never used twice", () => {
  const id = createDemoId();
  assert.ok(isDemoPlace(placeAt(`/albums/${id}`)!));
  assert.ok(!isDemoPlace({ albumId: album }));
  assert.notEqual(createDemoId(), id);
});
