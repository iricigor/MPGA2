import assert from "node:assert/strict";
import { test } from "node:test";
import { createApiStore, GalleryApiError, isTransient } from "../src/gallery-api.ts";
import { noEdit } from "../src/photo-edit.ts";
import { DescriptionConflict, EditConflict, ValidationError } from "../src/store.ts";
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

test("choosing a cover updates the album but keeps its photos, and a failure keeps the previous cover", async (t) => {
  const covered = { ...album, photoCount: 2, coverPhotoId: "first" };
  let status = 503;
  const puts: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const path = String(url);
    if (options?.method === "PUT") {
      puts.push([path, JSON.parse(String(options.body))]);
      return status === 200 ? Response.json({ ...covered, coverPhotoId: "second", etag: "v2" })
        : Response.json({ error: "Please retry." }, { status });
    }
    if (path.endsWith("/albums")) return Response.json({ items: [covered], cursor: null, canCreate: true });
    if (path.endsWith("/photos")) return Response.json({ items: [{ id: "first", name: "a.jpg" }, { id: "second", name: "b.jpg" }], cursor: null });
    if (path.endsWith("/users")) return Response.json({ items: [], cursor: null });
    return Response.json(covered);
  });
  const store = createApiStore(currentUser, async () => "token");
  await store.load!();
  await store.loadAlbum!("one");
  await assert.rejects(async () => store.setCover("one", "second"), /Please retry/);
  assert.equal(store.album("one")?.coverPhotoId, "first");
  status = 200;
  await store.setCover("one", "second");
  assert.equal(store.album("one")?.coverPhotoId, "second");
  assert.deepEqual(store.album("one")?.photos.map(({ id }) => id), ["first", "second"]);
  assert.deepEqual(puts[1], ["/api/albums/one/cover", { photoId: "second" }]);
});

test("photos keep a complete uploader, and only pictures from HTTPS addresses", async (t) => {
  const uploader = { id: "u1", name: "Ana", isSelf: false };
  const items = [
    { ...uploader, imageUrl: "https://img.example.com/ana" }, { ...uploader, imageUrl: "javascript:alert(1)" },
    { ...uploader, name: "" }, null, undefined,
  ].map((value, index) => ({ id: `photo-${index}`, name: "a.jpg", uploader: value }));
  t.mock.method(globalThis, "fetch", async (url) => {
    const path = String(url);
    if (path.endsWith("/albums")) return Response.json({ items: [album], cursor: null, canCreate: true });
    if (path.endsWith("/photos")) return Response.json({ items, cursor: null });
    if (path.endsWith("/users")) return Response.json({ items: [], cursor: null });
    return Response.json(album);
  });
  const store = createApiStore(currentUser, async () => "token");
  await store.load!();
  await store.loadAlbum!("one");
  assert.deepEqual(store.album("one")!.photos.map((photo) => photo.uploader), [
    { ...uploader, imageUrl: "https://img.example.com/ana" }, { ...uploader, imageUrl: undefined },
    undefined, undefined, undefined,
  ]);
});

test("cover framing sends the preview token, preserves cached photos, and rejects stale writes without changing the cover", async (t) => {
  const framing = { x: 0.5, y: 0.5, mode: "automatic" };
  const covered = { ...album, photoCount: 1, coverPhotoId: "photo", coverFraming: framing };
  let conflict = false;
  const snapshot = { photoId: "photo", editVersion: 3, etag: "preview-etag", framing, automatic: framing };
  const calls: { url: string; options?: RequestInit }[] = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push({ url: String(url), options });
    if (options?.method === "PUT") return conflict
      ? Response.json({ error: "This record changed." }, { status: 412 })
      : Response.json({ ...covered, coverFraming: { x: -0.1, y: 1.2, zoom: 0.5, mode: "manual" }, etag: "saved" });
    if (String(url).endsWith("/cover-framing")) return Response.json(snapshot);
    if (String(url).endsWith("/albums")) return Response.json({ items: [covered], cursor: null, canCreate: false });
    if (String(url).endsWith("/photos")) return Response.json({ items: [{ id: "photo", name: "a.jpg" }], cursor: null });
    if (String(url).endsWith("/users")) return Response.json({ items: [], cursor: null });
    return Response.json(covered);
  });
  const store = createApiStore(currentUser, async () => "token");
  await store.load!();
  await store.loadAlbum!("one");
  const photos = store.album("one")!.photos;
  const basedOn = await store.loadCoverFraming!("one");
  await store.saveCoverFraming!("one", basedOn, { x: -0.1, y: 1.2, zoom: 0.5 });
  assert.equal(store.album("one")!.photos, photos);
  assert.deepEqual(store.album("one")!.coverFraming, { x: -0.1, y: 1.2, zoom: 0.5, mode: "manual" });
  const put = calls.at(-1)!;
  assert.equal(new Headers(put.options?.headers).get("If-Match"), "preview-etag");
  assert.deepEqual(JSON.parse(String(put.options?.body)), { photoId: "photo", editVersion: 3, focus: { x: -0.1, y: 1.2, zoom: 0.5 } });
  conflict = true;
  await assert.rejects(store.saveCoverFraming!("one", basedOn, null), /This record changed/);
  assert.equal(store.album("one")!.coverFraming!.mode, "manual");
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
  assert.equal(store.addPhotos, undefined);
});

test("a photo names its place in the upload each time, and tells whether another attempt may help", async () => {
  const calls: string[] = [];
  let status = 201;
  const store = createApiStore(currentUser, async () => "token", async (url, options, onSent) => {
    calls.push(String(url));
    onSent!(3);
    assert.equal(options?.method, "POST");
    const headers = new Headers(options?.headers);
    assert.equal(headers.get("Authorization"), "Bearer token");
    assert.ok(options?.body instanceof File);
    assert.equal(headers.get("X-Photo-Name"), encodeURIComponent(options.body.name));
    return Response.json(status === 201 ? { id: "stored" } : { error: `Failed with ${status}` }, { status });
  });
  const file = new File(["bytes"], "café.jpg", { lastModified: Date.UTC(2024, 0, 2) });
  const sent: number[] = [];
  const upload = () => store.uploadPhoto!("one", file, { batch: "batch", index: 7 }, (bytes) => sent.push(bytes));
  await upload();
  for (const [failure, isTemporary] of [[400, false], [429, true], [500, true], [503, true]] as const) {
    status = failure;
    await assert.rejects(upload(), (error: Error) =>
      error.message === `Failed with ${failure}` && isTransient(error) === isTemporary);
  }
  assert.deepEqual(sent, [3, 3, 3, 3, 3]);
  assert.deepEqual(calls, Array(5).fill("/api/albums/one/photos?batch=batch&modified=2024-01-02T00%3A00%3A00.000Z&index=7"));
});

test("a photo whose token expired on the way is sent once more with a fresh one, but no other request is", async () => {
  const sent: { token: string | null; body: unknown }[] = [];
  let answers: number[] = [];
  const store = createApiStore(currentUser, async (options) => options?.skipCache ? "fresh" : "remembered", async (_url, options) => {
    sent.push({ token: new Headers(options?.headers).get("Authorization"), body: options?.body });
    const status = answers.shift()!;
    return Response.json(status === 201 ? { id: "stored" } : { error: "Expired." }, { status });
  });
  const isExpired = (error: unknown) => error instanceof GalleryApiError && error.status === 401;
  const body = new File(["bytes"], "a.jpg");
  const upload = () => store.uploadPhoto!("one", body, { batch: "batch", index: 0 }, () => {});
  const both = [{ token: "Bearer remembered", body }, { token: "Bearer fresh", body }];

  answers = [401, 201];
  await upload();
  assert.deepEqual(sent.splice(0), both);
  answers = [401, 401];
  await assert.rejects(upload(), isExpired);
  assert.deepEqual(sent.splice(0), both);
  answers = [401];
  await assert.rejects(store.findPhotos("one", ["digest"]), isExpired);
  assert.equal(sent.length, 1);
});

test("media links are reused until near expiry, then reauthorized without stale fallback", async (t) => {
  const now = Date.now();
  let requests = 0;
  const store = createApiStore(currentUser, async () => "token", async (url) => {
    if (String(url).endsWith("/albums")) return Response.json({
      items: [{ ...album, coverPhotoId: "first", photoCount: 1 }], cursor: null, canCreate: true,
    });
    assert.equal(url, "/api/albums/one/photos/first/thumbnail");
    if (++requests > 1) return Response.json({ error: "Membership removed" }, { status: 403 });
    return Response.json({ url: "https://test.blob.core.windows.net/photos/thumbnail", expiresOn: new Date(now + 300_000) });
  });
  await store.load!();
  const cover = store.album("one")!.cover!;
  assert.equal(await cover("thumbnail"), await cover("thumbnail"));
  assert.equal(requests, 1);
  t.mock.method(Date, "now", () => now + 280_000);
  await assert.rejects(cover("thumbnail"), /Membership removed/);
  assert.equal(requests, 2);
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

test("deletions update the cached album, survive a racing load and treat a missing album as deleted", async () => {
  const photos = [{ id: "first", name: "a.jpg", canDelete: true }, { id: "second", name: "b.jpg" }];
  let hold: Promise<void> | undefined;
  let deletion = Response.json({ cleanupPending: true, album: { ...album, photoCount: 1, coverPhotoId: "second", etag: "v2" } });
  const deletes: { path: string; match: string | null }[] = [];
  const store = createApiStore(currentUser, async () => "token", async (url, options) => {
    const path = String(url);
    if (options?.method === "DELETE") {
      deletes.push({ path, match: new Headers(options.headers).get("If-Match") });
      return deletion;
    }
    if (path.endsWith("/albums")) return Response.json({ items: [album], cursor: null, canCreate: true });
    if (path.endsWith("/users")) return Response.json({ items: [], cursor: null });
    if (path.endsWith("/photos")) {
      await hold;
      return Response.json({ items: photos, cursor: null });
    }
    return Response.json({ ...album, photoCount: 2, coverPhotoId: "first" });
  });
  await store.load!();
  await store.loadAlbum!("one");
  assert.deepEqual(store.album("one")!.photos.map(({ canDelete }) => canDelete), [true, false]);

  let release!: () => void;
  hold = new Promise((resolve) => { release = resolve; });
  const racing = store.loadAlbum!("one");
  assert.deepEqual(await store.deletePhoto("one", "first"), { cleanupPending: true });
  assert.deepEqual(store.album("one")!.photos.map(({ id }) => id), ["second"]);
  assert.equal(store.album("one")!.photoCount, 1);
  assert.equal(store.album("one")!.etag, "v2");
  release();
  await racing;
  assert.deepEqual(store.album("one")!.photos.map(({ id }) => id), ["second"]);

  deletion = Response.json({ error: "Changed" }, { status: 412 });
  await assert.rejects(async () => store.deleteAlbum("one"), GalleryApiError);
  assert.ok(store.album("one"));
  deletion = Response.json({ error: "Album not found." }, { status: 404 });
  assert.deepEqual(await store.deleteAlbum("one"), { cleanupPending: false });
  assert.equal(store.album("one"), undefined);
  assert.equal(deletes[0].path, "/api/albums/one/photos/first");
  assert.ok(deletes[1].match);
});

test("the recycle bin lists the latest deletion first and keeps the album in step", async () => {
  const binned = (id: string, deletedAt: string) =>
    ({ id, name: `${id}.jpg`, canDelete: true, digest: id, deletedAt, deletedBy: "Ada", expiresAt: "2026-02-20T00:00:00.000Z" });
  const [early, late, latest] = ["2026-01-01", "2026-01-02", "2026-01-03"].map((day) => `${day}T00:00:00.000Z`);
  const calls: string[] = [];
  let version = 1;
  let empties = 0;
  const store = createApiStore(currentUser, async () => "token", async (url, options) => {
    const path = String(url).replace("/api/albums", "");
    const method = options?.method ?? "GET";
    if (path.endsWith("/thumbnail")) return Response.json({ url: `https://test.blob.core.windows.net/${path}`, expiresOn: new Date(Date.now() + 300_000) });
    if (method === "GET" && path === "/one/bin") {
      return Response.json({ items: [binned("a", early), binned("b", latest), binned("c", late)], cursor: null });
    }
    if (method === "GET") {
      if (path === "") return Response.json({ items: [album], cursor: null, canCreate: true });
      return Response.json(path === "/one" ? { ...album, binDays: 30 } : { items: [], cursor: null });
    }
    calls.push(`${method} ${path}`);
    return Response.json({ cleanupPending: false, remaining: path.includes("until") && ++empties < 2, album: { ...album, photoCount: 1, etag: `v${++version}`, binDays: 30 } });
  });
  await store.load!();
  assert.equal(store.album("one")!.binDays, undefined, "an older API deletes at once");
  await store.loadAlbum!("one");
  assert.equal(store.album("one")!.binDays, 30);
  await store.loadBin!("one");
  assert.deepEqual(store.bin("one").map(({ id }) => id), ["b", "c", "a"]);
  assert.match(await store.bin("one")[0].media!("thumbnail"), /\/one\/bin\/b\/thumbnail$/, "a binned photo is not read as an album photo");

  await store.restorePhoto("one", "c");
  assert.deepEqual([store.album("one")!.etag, store.album("one")!.photoCount], ["v2", 1]);
  await store.deletePermanently("one", "b");
  assert.deepEqual(store.bin("one").map(({ id }) => id), ["a"]);
  await store.loadBin!("one");
  await store.emptyBin("one");
  assert.deepEqual(store.bin("one"), []);
  const until = `DELETE /one/bin?until=${encodeURIComponent(latest)}`;
  assert.deepEqual(calls, ["POST /one/bin/c/restore", "DELETE /one/bin/b", until, until], "emptying repeats until nothing remains");
});

test("a restored photo is shown again by the next load, and digests are looked up in batches", async () => {
  const batches: number[] = [];
  const store = createApiStore(currentUser, async () => "token", async (url, options) => {
    const path = String(url);
    if (path.endsWith("/duplicates")) {
      const { digests } = JSON.parse(String(options!.body)) as { digests: string[] };
      batches.push(digests.length);
      return Response.json({ items: [{ digest: digests[0], id: "first", name: "a.jpg", inBin: false }] });
    }
    if (options?.method && options.method !== "GET") return Response.json({ cleanupPending: false, album });
    if (path.endsWith("/albums")) return Response.json({ items: [album], cursor: null, canCreate: true });
    if (path.endsWith("/photos")) return Response.json({ items: [{ id: "first", name: "a.jpg", digest: "d" }], cursor: null });
    return Response.json(path.endsWith("/users") ? { items: [], cursor: null } : album);
  });
  await store.load!();
  await store.loadAlbum!("one");
  assert.equal(store.album("one")!.photos[0].digest, "d");
  await store.deletePhoto("one", "first");
  await store.loadAlbum!("one");
  assert.equal(store.album("one")!.photos.length, 0);
  await store.restorePhoto("one", "first");
  await store.loadAlbum!("one");
  assert.equal(store.album("one")!.photos.length, 1);

  const digests = Array.from({ length: 250 }, (_, index) => String(index));
  const found = await store.findPhotos("one", [...digests, ...digests]);
  assert.deepEqual([batches, found.map(({ digest }) => digest)], [[200, 50], ["0", "200"]]);
});

test("storage usage is offered only when the server says so, and malformed sizes are never shown as zero", async (t) => {
  const sizes = { original: 5, preview: 3, thumbnail: 1, total: 9 };
  const usage = { measuredAt: "2026-01-02T03:04:05.000Z", albums: [{ id: "one", title: "Album", photoCount: 17, ...sizes }],
    unassigned: { original: 0, preview: 0, thumbnail: 0, total: 0 }, blobs: sizes, tableEstimate: 100 };
  let list: object = { items: [album], cursor: null, canCreate: true };
  let body: object = usage;
  t.mock.method(globalThis, "fetch", async (url) => Response.json(String(url).includes("/api/storage?") ? body : list));
  const store = createApiStore(currentUser, async () => "token");
  await store.load!();
  assert.equal(store.canViewStorage!(), false, "an older API does not send the permission");
  list = { ...list, canViewStorage: true };
  await store.load!();
  assert.equal(store.canViewStorage!(), true);
  assert.deepEqual(await store.storageUsage!(), { ...usage, measuredAt: new Date(usage.measuredAt) });
  for (const photoCount of [0, undefined]) {
    body = { ...usage, albums: [{ id: "one", title: "Album", ...sizes, ...(photoCount !== undefined && { photoCount }) }] };
    assert.equal((await store.storageUsage!()).albums[0].photoCount, photoCount);
  }
  for (const photoCount of [-1, 0.5, "17", null, Number.MAX_SAFE_INTEGER + 1]) {
    body = { ...usage, albums: [{ ...usage.albums[0], photoCount }] };
    await assert.rejects(store.storageUsage!(), /invalid response/, JSON.stringify(photoCount));
  }
  for (const change of [{ blobs: undefined }, { tableEstimate: -1 }, { tableEstimate: null }, { measuredAt: "soon" },
    { albums: [{ id: "one", title: "Album", ...sizes, preview: "3" }] }]) {
    body = { ...usage, ...change };
    await assert.rejects(store.storageUsage!(), /invalid response/, JSON.stringify(change));
  }
});

test("storage pricing preserves live or saved rates and rejects malformed prices", async (t) => {
  const sizes = { original: 0, preview: 0, thumbnail: 0, total: 0 };
  const pricing = { currency: "USD", region: "westeurope", source: "live", checkedAt: "2026-12-28T00:00:00Z",
    blobTiers: [{ fromGiB: 0, perGiBMonth: 0.0196 }], tablePerGiBMonth: 0.045 };
  const usage = { measuredAt: "2026-12-28T00:00:00Z", albums: [], unassigned: sizes,
    blobs: sizes, tableEstimate: 100 };
  let body: object = { ...usage, pricing };
  let path = "";
  t.mock.method(globalThis, "fetch", async (url) => { path = String(url); return Response.json(body); });
  const store = createApiStore(currentUser, async () => "token");
  assert.equal((await store.storageUsage!()).pricing, undefined);
  assert.equal(path, "/api/storage?currency=none");
  assert.deepEqual((await store.storageUsage!("USD")).pricing, pricing);
  assert.equal(path, "/api/storage?currency=USD");
  for (const currency of ["EUR", "CZK"] as const) {
    body = { ...usage, pricing: { ...pricing, currency } };
    assert.equal((await store.storageUsage!(currency)).pricing?.currency, currency);
    assert.equal(path, `/api/storage?currency=${currency}`);
  }
  const saved = { ...pricing, source: "estimate", warning: "Using saved rates." };
  body = { ...usage, pricing: saved };
  assert.deepEqual((await store.storageUsage!("USD")).pricing, saved);
  for (const change of [
    { source: "unknown" }, { currency: "GBP" }, { currency: "EUR" }, { region: null }, { checkedAt: "soon" }, { warning: 42 },
    { tablePerGiBMonth: -1 }, { tablePerGiBMonth: "0.045" },
    { blobTiers: [] }, { blobTiers: [{ fromGiB: 1, perGiBMonth: 0.02 }] },
    { blobTiers: [{ fromGiB: 0, perGiBMonth: null }] },
    { blobTiers: [pricing.blobTiers[0], pricing.blobTiers[0]] },
  ]) {
    body = { ...usage, pricing: { ...pricing, ...change } };
    await assert.rejects(store.storageUsage!("USD"), /invalid response/, JSON.stringify(change));
  }
});

test("photo dates are saved in groups of 50, and an older service explains why it cannot save them", async (t) => {
  const items = Array.from({ length: 51 }, (_, index) => ({ id: `p${index}`, name: `${index}.jpg`, properties: [["Date taken", "2020-01-02 03:04"]] }));
  const sizes: number[] = [];
  let supported = true;
  t.mock.method(globalThis, "fetch", async (path, options) => {
    const url = String(path);
    if (options?.method === "PATCH") {
      if (!supported) return new Response("", { status: 404 });
      const { photoIds, date } = JSON.parse(String(options.body)) as { photoIds: string[]; date: string };
      sizes.push(photoIds.length);
      return Response.json({
        items: items.filter(({ id }) => photoIds.includes(id)).map((item) => ({ ...item, date })),
        album: { ...album, photoCount: 51, coverPhotoId: "p0", etag: `v${sizes.length + 1}` },
      });
    }
    if (url.endsWith("/photos/p0")) return Response.json(items[0]);
    if (url.endsWith("/photos")) return Response.json({ items, cursor: null });
    if (url.endsWith("/users")) return Response.json({ items: [], cursor: null });
    const current = { ...album, photoCount: 51, coverPhotoId: "p0" };
    return Response.json(url.endsWith("/one") ? current : { items: [current], cursor: null, canCreate: true });
  });
  const store = createApiStore(currentUser, async () => "token");
  await store.load!();
  await store.loadCoverDates!(["one"]);
  assert.equal(store.album("one")?.coverDates?.captured, "2020-01-02 03:04");
  await store.loadAlbum!("one");
  await store.setPhotoDate("one", items.map(({ id }) => id), "1999-07");
  assert.deepEqual(sizes, [50, 1]);
  assert.ok(store.album("one")!.photos.every(({ date, captured }) => date === "1999-07" && captured === "2020-01-02 03:04"));
  assert.equal(store.album("one")?.etag, "v3");
  assert.equal(store.album("one")?.coverDates?.date, "1999-07");
  supported = false;
  await assert.rejects(async () => store.setPhotoDate("one", ["p0"], ""), /cannot save photo dates yet/);
  assert.equal(store.album("one")?.photos[0].date, "1999-07");
});

const described = { id: "p1", name: "a.jpg", caption: "Hills", tags: ["Alps", 7], descriptionVersion: 3, canDescribe: true, favorite: false };

/** A service that keeps captions, tags and favorites, or an older one that has never heard of them. */
function describingService(t: import("node:test").TestContext, modern = true) {
  const calls: string[] = [];
  const service = { photo: modern ? described : { id: "p1", name: "a.jpg" }, calls, status: 200, code: "" };
  t.mock.method(globalThis, "fetch", async (url: unknown, options?: RequestInit) => {
    const path = String(url).slice("/api".length);
    if (options?.method !== "GET" && options?.method) {
      calls.push([options.method, path, options.body].filter(Boolean).join(" "));
      if (service.status !== 200) return Response.json({ error: "Refused.", code: service.code }, { status: service.status });
      return Response.json(path.endsWith("/favorite") ? { favorite: options.method === "PUT" } : { photo: service.photo, album: { ...album, etag: "v2" } });
    }
    if (path === "/albums") return Response.json({ items: [album], cursor: null, canCreate: true, ...(modern && { favorites: true }) });
    if (path === "/albums/one") return Response.json(album);
    if (path.endsWith("/users")) return Response.json({ items: [], cursor: null });
    if (path.endsWith("/photos")) return Response.json({ items: [service.photo], cursor: null });
    if (path === "/favorites") return Response.json({ items: [], cursor: "more" });
    if (path === "/favorites?cursor=more") {
      return Response.json({ items: [{ ...service.photo, favorite: true, albumId: "one", albumTitle: "Album" }], cursor: null });
    }
    return Response.json({ ...service.photo, properties: [] });
  });
  return service;
}

test("a caption is saved over the version that was shown, and a newer one is reported instead of replaced", async (t) => {
  const service = describingService(t);
  const store = createApiStore(currentUser, async () => "token");
  await store.load!();
  await store.loadAlbum!("one");
  assert.deepEqual(store.album("one")?.photos[0].tags, ["Alps"]);
  assert.equal(store.album("one")?.editPhotos, false, "an older service cannot edit photos");

  service.photo = { ...described, caption: "Theirs", descriptionVersion: 4 };
  Object.assign(service, { status: 412, code: "description_changed" });
  await assert.rejects(async () => store.describePhoto("one", "p1", { caption: "Mine", tags: [] }, 3),
    (error: unknown) => error instanceof DescriptionConflict && error.latest.caption === "Theirs" && error.latest.descriptionVersion === 4);
  assert.equal(store.album("one")?.photos[0].caption, "Theirs");

  Object.assign(service, { status: 503, code: "" });
  await assert.rejects(async () => store.describePhoto("one", "p1", { caption: "Mine", tags: [] }, 4), /Refused/);
  service.photo = { ...described, caption: "Mine", descriptionVersion: 5 };
  service.status = 200;
  await store.describePhoto("one", "p1", { caption: "Mine", tags: ["Sea"] }, 4);
  assert.equal(store.album("one")?.photos[0].caption, "Mine");
  assert.equal(store.album("one")?.etag, "v2");
  assert.equal(service.calls.at(-1), 'PUT /albums/one/photos/p1/description {"caption":"Mine","tags":["Sea"],"version":4}');
});

test("an edit is saved over the version that was shown, and every picture of the photo is loaded again", async (t) => {
  const original = { id: "p1", name: "a.jpg", width: 1200, height: 800, favorite: true, canDescribe: true, edit: null, editVersion: 0 };
  const edit = { ...noEdit, turns: 1 };
  const edited = { ...original, edit, editVersion: 1, shownWidth: 800, shownHeight: 1200 };
  const service = { photo: original as typeof original | typeof edited, coverVersion: 0, status: 200, code: "", saved: "", links: [] as string[] };
  const info = () => ({ ...album, photoCount: 1, coverPhotoId: "p1", editPhotos: true, coverVersion: service.coverVersion });
  t.mock.method(globalThis, "fetch", async (url: unknown, options?: RequestInit) => {
    const path = String(url).slice("/api".length);
    if (options?.method === "PUT") {
      service.saved = `${path} ${options.body}`;
      return service.status === 200 ? Response.json({ photo: service.photo, album: info() })
        : Response.json({ error: "Refused.", code: service.code }, { status: service.status });
    }
    if (path === "/albums") return Response.json({ items: [info()], cursor: null, canCreate: true, favorites: true });
    if (path === "/albums/one") return Response.json(info());
    if (path.endsWith("/users")) return Response.json({ items: [], cursor: null });
    if (path.endsWith("/photos")) return Response.json({ items: [service.photo], cursor: null });
    if (path === "/favorites") return Response.json({ items: [{ ...service.photo, albumId: "one", albumTitle: "Album" }], cursor: null });
    if (/\/(thumbnail|preview|unedited)$/.test(path)) {
      service.links.push(path);
      return Response.json({ url: `https://test.blob.core.windows.net/photos/${service.links.length}`, expiresOn: new Date(Date.now() + 300_000) });
    }
    return Response.json({ ...service.photo, properties: [] });
  });
  const store = createApiStore(currentUser, async () => "token");
  await store.load!();
  await store.loadAlbum!("one");
  await store.loadFavorites!();
  const photo = () => store.album("one")!.photos[0];
  const [before, cover] = [await photo().media!("thumbnail"), await store.album("one")!.cover!("thumbnail")];
  assert.equal(await photo().media!("thumbnail"), before);

  service.status = 503;
  await assert.rejects(async () => store.editPhoto("one", "p1", edit, 0), /Refused/);
  assert.deepEqual([photo().edit, await photo().media!("thumbnail")], [null, before]);

  Object.assign(service, { status: 200, photo: edited, coverVersion: 1 });
  await store.editPhoto("one", "p1", edit, 0);
  assert.equal(service.saved, `/albums/one/photos/p1/edit ${JSON.stringify({ version: 0, edit })}`);
  assert.deepEqual([photo().edit, photo().editVersion, photo().shownWidth, photo().shownHeight, photo().width], [edit, 1, 800, 1200, 1200]);
  assert.equal(store.favorites()[0].editVersion, 1);
  assert.notEqual(await photo().media!("thumbnail"), before);
  assert.equal(await store.favorites()[0].media!("thumbnail"), await photo().media!("thumbnail"));
  assert.notEqual(await store.album("one")!.cover!("thumbnail"), cover);

  Object.assign(service, { status: 412, code: "photo_edited", photo: { ...original, editVersion: 2 } });
  await assert.rejects(async () => store.editPhoto("one", "p1", { ...noEdit, angle: 3 }, 1),
    (error: unknown) => error instanceof EditConflict && error.latest.editVersion === 2 && error.latest.edit === null);
  assert.deepEqual([photo().edit, photo().editVersion, photo().shownWidth], [null, 2, undefined]);
});

test("favorites are read page by page and change together with the photo in its album", async (t) => {
  const service = describingService(t);
  const store = createApiStore(currentUser, async () => "token");
  await store.load!();
  await store.loadAlbum!("one");
  assert.equal(store.hasFavorites!(), true);
  await store.setFavorite("one", "p1", true);
  assert.equal(store.album("one")?.photos[0].favorite, true);
  await store.loadFavorites!();
  assert.deepEqual(store.favorites().map(({ id, albumId, albumTitle }) => [id, albumId, albumTitle]), [["p1", "one", "Album"]]);

  service.status = 503;
  await assert.rejects(async () => store.setFavorite("one", "p1", false), /Refused/);
  assert.equal(store.favorites().length, 1);
  service.status = 200;
  await store.setFavorite("one", "p1", false);
  assert.deepEqual(store.favorites(), []);
  assert.equal(store.album("one")?.photos[0].favorite, false);
  assert.deepEqual(service.calls, ["PUT", "DELETE", "DELETE"].map((method) => `${method} /albums/one/photos/p1/favorite`));
  store.dispose?.();
});

test("an older service without captions, tags and favorites leaves them out", async (t) => {
  describingService(t, false);
  const store = createApiStore(currentUser, async () => "token");
  await store.load!();
  await store.loadAlbum!("one");
  const { caption, tags, canDescribe, favorite } = store.album("one")!.photos[0];
  assert.deepEqual({ caption, tags, canDescribe, favorite }, { caption: undefined, tags: undefined, canDescribe: undefined, favorite: undefined });
  assert.equal(store.hasFavorites!(), false);
});

/** A service with two pages of albums, where only the first page has the featured album. */
function featuringService(t: import("node:test").TestContext, featured: unknown) {
  const service = { featured, calls: [] as string[], status: 200, hold: undefined as Promise<void> | undefined };
  t.mock.method(globalThis, "fetch", async (url: unknown, options?: RequestInit) => {
    const path = String(url).slice("/api".length);
    const method = options?.method ?? "GET";
    if (path === "/albums") {
      const answer = { items: [album], cursor: "more", canCreate: true, featured: service.featured };
      await service.hold;
      return Response.json(answer);
    }
    if (path === "/albums?cursor=more") return Response.json({ items: [{ ...album, id: "two" }], cursor: null, canCreate: true });
    service.calls.push([method, path, options?.body].filter(Boolean).join(" "));
    if (service.status !== 200) return Response.json({ error: "Refused." }, { status: service.status });
    if (path === "/featured" && method === "PUT") service.featured = JSON.parse(String(options!.body));
    if (path === "/featured" && method === "DELETE") service.featured = { albumId: null };
    return method === "DELETE" ? new Response(null, { status: 204 }) : Response.json(service.featured);
  });
  return service;
}

test("the featured album comes with the albums and is saved with the account, or stays as it was", async (t) => {
  const service = featuringService(t, { albumId: "two" });
  const store = createApiStore(currentUser, async () => "token");
  await store.load!();
  assert.deepEqual([store.hasFeatured!(), store.featuredAlbumId()], [true, "two"]);

  await store.featureAlbum("one");
  assert.equal(store.featuredAlbumId(), "one");
  service.status = 503;
  await assert.rejects(async () => store.featureAlbum("two"), /Refused/);
  await assert.rejects(async () => store.featureAlbum(null), /Refused/);
  assert.equal(store.featuredAlbumId(), "one");
  service.status = 200;
  await store.featureAlbum(null);
  assert.equal(store.featuredAlbumId(), null);
  assert.deepEqual(service.calls, ['PUT /featured {"albumId":"one"}', 'PUT /featured {"albumId":"two"}', "DELETE /featured", "DELETE /featured"]);

  service.featured = { albumId: "two" };
  await store.load!();
  assert.equal(store.featuredAlbumId(), "two", "another browser's choice arrives with the albums");
  await store.deleteAlbum("two", "v1");
  assert.equal(store.featuredAlbumId(), null);
});

test("albums that were already on their way do not undo a newer featured album", async (t) => {
  const service = featuringService(t, { albumId: "two" });
  const store = createApiStore(currentUser, async () => "token");
  let release = () => {};
  service.hold = new Promise<void>((resolve) => { release = resolve; });
  const loading = store.load!();
  await store.featureAlbum("one");
  release();
  await loading;
  assert.equal(store.featuredAlbumId(), "one");
});

test("a featured album that could not be read is not taken for none, and is read again on request", async (t) => {
  const service = featuringService(t, {});
  const store = createApiStore(currentUser, async () => "token");
  await store.load!();
  assert.equal(store.albums().length, 2);
  assert.deepEqual([store.hasFeatured!(), store.featuredAlbumId()], [true, undefined]);
  service.status = 503;
  await assert.rejects(async () => store.loadFeatured!(), /Refused/);
  assert.equal(store.featuredAlbumId(), undefined);
  Object.assign(service, { status: 200, featured: { albumId: "one" } });
  await store.loadFeatured!();
  assert.equal(store.featuredAlbumId(), "one");
});

test("an older service without featured albums leaves them out", async (t) => {
  featuringService(t, undefined);
  const store = createApiStore(currentUser, async () => "token");
  await store.load!();
  assert.deepEqual([store.hasFeatured!(), store.featuredAlbumId()], [false, null]);
});
