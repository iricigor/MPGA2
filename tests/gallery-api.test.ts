import assert from "node:assert/strict";
import { test } from "node:test";
import { createApiStore, GalleryApiError } from "../src/gallery-api.ts";
import { ValidationError } from "../src/store.ts";
import { apiOrigin } from "../src/api-origin.ts";

test("only standalone HTTPS Function App origins or the local proxy are accepted", () => {
  assert.equal(apiOrigin(), "");
  assert.equal(apiOrigin("https://gallery-dev.azurewebsites.net"), "https://gallery-dev.azurewebsites.net");
  for (const origin of ["http://gallery.azurewebsites.net", "https://other.example.com", "https://gallery.azurewebsites.net/api"]) {
    assert.throws(() => apiOrigin(origin));
  }
});

const currentUser = { id: "user_ada", name: "Ada", email: "ada@example.com", role: "Reader" } as const;
const album = { id: "one", title: "Album", description: "", location: "", date: "", role: "Admin", photoCount: 0, coverPhotoId: null, etag: "v1" };

test("loads paginated server data with fresh Bearer tokens and no demo fallback", async (t) => {
  const calls: { path: string; options?: RequestInit }[] = [];
  const mock = t.mock.method(globalThis, "fetch", async (path, options) => {
    calls.push({ path: String(path), options });
    return calls.length === 1
      ? Response.json({ items: [album], cursor: "next", canCreate: true })
      : Response.json({ items: [{ id: "two", title: "Public title", role: null }], cursor: null, canCreate: true });
  });
  let tokens = 0;
  const store = createApiStore(currentUser, async () => `token-${++tokens}`);
  await store.load!();
  assert.equal(store.canCreateAlbum!(), true);
  assert.equal(store.albums().length, 2);
  assert.equal(store.album("two")?.role, null);
  assert.equal(calls[1].path, "/api/albums?cursor=next");
  assert.deepEqual(calls.map(({ options }) => options?.headers), [
    { Authorization: "Bearer token-1" }, { Authorization: "Bearer token-2" },
  ]);
  assert.equal(calls[0].options?.credentials, "omit");
  assert.equal(calls[0].options?.cache, "no-store");
  mock.mock.mockImplementation(async () => new Response("<html>fallback</html>"));
  await assert.rejects(store.load!(), /invalid response/);
  assert.equal(store.albums().length, 2, "invalid reload must not replace confirmed data");
});

test("mutation errors preserve cache, and album writes send ETags", async (t) => {
  const mock = t.mock.method(globalThis, "fetch", async () => Response.json({ items: [album], cursor: null, canCreate: true }));
  const store = createApiStore(currentUser, async () => "token");
  await store.load!();
  mock.mock.mockImplementation(async () => Response.json({ error: "Changed by another user." }, { status: 412 }));
  await assert.rejects(store.updateAlbum("one", { title: "Changed", description: "", location: "", date: "" }),
    (error: unknown) => error instanceof GalleryApiError && error.status === 412);
  assert.equal(store.album("one")?.title, "Album");
  assert.equal(mock.mock.calls[1].arguments[1]?.headers?.["If-Match"], "v1");
  mock.mock.mockImplementation(async () => Response.json({ error: "Enter a title.", field: "title" }, { status: 400 }));
  await assert.rejects(store.createAlbum({ title: "", description: "", location: "", date: "" }), ValidationError);
  assert.equal(store.albums().length, 1);
});

test("loads only Table metadata and membership properties, never fake Files or Blob reads", async (t) => {
  const paths: string[] = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const path = String(url);
    paths.push(path);
    if (path.endsWith("/albums")) return Response.json({ items: [album], cursor: null, canCreate: true });
    if (path.endsWith("/photos/photo")) return Response.json({
      id: "photo", name: "a.jpg", contentType: "image/jpeg", size: 100, width: 10, height: 20, properties: [["Camera", "Camera model"]],
    });
    if (path.endsWith("/photos")) return Response.json({ items: [{ id: "photo", name: "a.jpg" }], cursor: null });
    if (path.endsWith("/users")) return Response.json({
      items: [{ id: "member", name: "Ada", email: currentUser.email, role: "Admin", isSelf: true, etag: "m1" }], cursor: null,
    });
    return Response.json(album);
  });
  const store = createApiStore(currentUser, async () => "token");
  await store.load!();
  await store.loadAlbum!("one");
  const photo = store.album("one")!.photos[0];
  assert.equal(photo.file, undefined);
  assert.equal(photo.url, "");
  assert.ok((await photo.loadProperties!()).some(([key, value]) => key === "Camera" && value === "Camera model"));
  assert.ok(paths.every((path) => path.startsWith("/api/albums")));
  assert.throws(() => store.addPhotos("one", []), /not implemented/);
});

test("missing sessions and denied access never become an empty successful gallery", async (t) => {
  const mock = t.mock.method(globalThis, "fetch", async () => Response.json({ error: "Denied." }, { status: 403 }));
  const missing = createApiStore(currentUser, async () => null);
  await assert.rejects(missing.load!(), (error: unknown) => error instanceof GalleryApiError && error.status === 401);
  assert.equal(mock.mock.callCount(), 0);
  const denied = createApiStore(currentUser, async () => "token");
  await assert.rejects(denied.load!(), (error: unknown) => error instanceof GalleryApiError && error.status === 403);
  await assert.rejects(denied.load!(), (error: unknown) => error instanceof GalleryApiError && !error.noAccess);
  assert.deepEqual(denied.albums(), []);
  assert.equal(denied.canCreateAlbum!(), false);
});
