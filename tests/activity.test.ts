import assert from "node:assert/strict";
import { test } from "node:test";
import { describeActivity } from "../src/activity.ts";
import type { ActivityEntry } from "../src/activity.ts";
import { createApiStore } from "../src/gallery-api.ts";
import { createStore } from "../src/store.ts";

const ada = { id: "ada", name: "Ada", isSelf: true };
const bob = { id: "bob", name: "Bob", isSelf: false };
const entry = (type: string, fields: Partial<ActivityEntry> = {}): ActivityEntry =>
  ({ id: "1", at: "2026-08-14T10:00:00.000Z", actor: bob, type, ...fields });

test("activity reads as sentences about you, others and people without a name", () => {
  const nameless = { id: "", name: "", isSelf: false };
  for (const [expected, item] of [
    ["Bob added 24 photos", entry("photos-added", { count: 24 })],
    ["You moved 1 photo to the recycle bin", entry("photos-binned", { actor: ada, count: 1 })],
    ["Someone restored 2 photos from the recycle bin", entry("photos-restored", { actor: nameless, count: 2 })],
    ["You added Bob as Reader", entry("member-added", { actor: ada, person: bob, role: "Reader" })],
    ["Bob joined the album", entry("member-joined")],
    ["Bob removed someone", entry("member-removed", { person: nameless, invited: false })],
    ["You cancelled the invitation for Bob", entry("member-removed", { actor: ada, person: bob, invited: true })],
    ["Bob changed your role from Reader to Contributor", entry("member-role", { person: ada, role: "Contributor", previousRole: "Reader" })],
    ["Bob renamed the album from “Trip” to “Summer”", entry("album-renamed", { title: "Summer", previousTitle: "Trip" })],
    ["Bob removed the album date", entry("album-date", { date: "" })],
    ["", entry("a-later-kind")],
  ] as const) assert.equal(describeActivity(item), expected);
  assert.match(describeActivity(entry("album-date", { date: "2024" })), /^Bob changed the album date to 2024$/);
});

test("the demo records each action once and leaves out photos that are gone", () => {
  const store = createStore({ name: "Ada", email: "ada@example.com", role: "Admin" });
  const details = { title: "Trip", description: "", location: "", date: "" };
  const { id } = store.createAlbum(details);
  const kinds = () => store.activity(id).entries.map(({ type, count, photoIds, invited }) => [type, count, photoIds, invited]);
  for (const name of ["a", "b"]) store.addPhotos(id, [{ name, url: `blob:${name}`, file: new File([], name) }], "one upload");
  const [first, second] = store.album(id)!.photos.map((photo) => photo.id);
  store.updateAlbum(id, details);
  const user = store.addUser(id, { name: "Bob", email: "bob@example.com", role: "Reader" });
  assert.equal(user.pending, true);
  store.setRole(id, user.id, "Reader");
  store.removeUser(id, user.id);
  store.deletePhoto(id, first);
  store.deletePhoto(id, second);
  store.restorePhoto(id, second);
  assert.deepEqual(kinds(), [
    ["photos-restored", 1, [second], undefined],
    ["photos-binned", 2, [second], undefined],
    ["member-removed", undefined, undefined, true],
    ["member-added", undefined, undefined, undefined],
    ["photos-added", 2, [second], undefined],
  ]);
  store.deletePermanently(id, first);
  assert.deepEqual(kinds().at(-1), ["photos-added", 1, [second], undefined]);
  assert.equal(store.album(id)?.newActivity, false, "own actions are not news");
});

test("the website pages through activity, reports only what it showed, and hides it from older services", async (t) => {
  const album = { id: "one", title: "Album", description: "", location: "", date: "", role: "Admin", photoCount: 0, coverPhotoId: null, etag: "v1", activityDays: 90 };
  const person = { id: "bob", name: "", imageUrl: "javascript:alert(1)", isSelf: false };
  const item = (id: string) => ({ id, type: "member-joined", at: "2026-08-14T10:00:00.000Z", actor: person, person });
  const requests: string[] = [];
  let listed: object = { ...album, newActivity: true };
  t.mock.method(globalThis, "fetch", async (url: unknown, options?: RequestInit) => {
    const path = String(url);
    requests.push(`${options?.method ?? "GET"} ${path} ${options?.body ?? ""}`.trim());
    if (path.endsWith("/albums")) return Response.json({ items: [listed], cursor: null, canCreate: true });
    if (path.endsWith("/users")) {
      return Response.json({ items: [{ id: "u", name: "Bob", email: "bob@example.com", role: "Reader", isSelf: false, etag: "u1",
        pending: true, addedAt: "2026-08-13T10:00:00.000Z" }], cursor: null });
    }
    if (path.endsWith("/photos")) return Response.json({ items: [], cursor: null });
    if (options?.method === "PATCH") return Response.json({ ...album, title: "New", etag: "v2" });
    if (options?.method === "PUT") return Response.json({ ...album, title: "New", etag: "v2", newActivity: false });
    if (path.endsWith("/activity")) return Response.json({ items: [item("3"), item("2")], cursor: "more", latest: "2026-08-14T10:00:00.000Z" });
    if (path.includes("/activity?")) return Response.json({ items: [item("1")], cursor: null, latest: "2026-08-15T10:00:00.000Z" });
    return Response.json(listed);
  });
  const store = createApiStore({ id: "ada", name: "Ada", email: "ada@example.com", role: "Reader" }, async () => "token");
  await store.load!();
  await store.loadAlbum!("one");
  assert.deepEqual(store.album("one")!.users.map(({ pending, addedAt }) => [pending, addedAt]), [[true, "2026-08-13T10:00:00.000Z"]]);
  await store.updateAlbum("one", { title: "New", description: "", location: "", date: "" });
  assert.equal(store.album("one")?.newActivity, true, "a change says nothing about new activity");

  await store.loadActivity!("one");
  await store.loadActivity!("one", true);
  const { entries, hasOlder } = store.activity("one");
  assert.deepEqual([entries.map(({ id }) => id), hasOlder], [["3", "2", "1"], false]);
  assert.deepEqual([entries[0].actor.name, entries[0].actor.imageUrl], ["", undefined]);
  await store.markActivitySeen("one");
  await store.markActivitySeen("one");
  assert.deepEqual(requests.filter((request) => request.startsWith("PUT")),
    ['PUT /api/albums/one/activity {"seen":"2026-08-14T10:00:00.000Z"}']);
  assert.deepEqual([store.album("one")?.newActivity, store.album("one")?.users.length], [false, 1]);

  const { activityDays: _, ...older } = album;
  listed = older;
  await store.load!();
  assert.deepEqual([store.album("one")?.activityDays, store.album("one")?.newActivity], [undefined, undefined]);
});
