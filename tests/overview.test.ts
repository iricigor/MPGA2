import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { createDemoStore } from "../src/demo-store.ts";
import { createApiStore } from "../src/gallery-api.ts";
import {
  calendarAddress, calendarMonth, calendarMonths, coordinatesFrom, groupPlaces, isSameDayBefore, mapAddress, monthFor,
  parseCalendar, parseMap, photosOfGroup, placeLabel, unplaced, weeksOf,
} from "../src/overview.ts";
import type { Coordinates, OverviewPhoto } from "../src/overview.ts";

const photo = (id: string, date: string, location?: Coordinates): OverviewPhoto =>
  ({ id, date, location, albumId: "one", albumTitle: "One", url: "" });
const ids = (photos: readonly { id: string }[]) => photos.map(({ id }) => id);

test("only a place on earth is a location", () => {
  assert.deepEqual(coordinatesFrom("50.08750, 14.42130"), [50.0875, 14.4213]);
  assert.deepEqual(coordinatesFrom("-90, -180"), [-90, -180]);
  for (const text of [undefined, "", "Prague", "91.00000, 1.00000", "1.00000, 181.00000", "1,2", "50.1, 14.2 km"]) {
    assert.equal(coordinatesFrom(text), undefined, String(text));
  }
});

test("addresses of the map and the calendar only keep what they can show", () => {
  const map = { albumId: "one", group: "10-000000001798411243029-a" };
  assert.deepEqual(parseMap(new URL(mapAddress(map), "https://test.example").search), map);
  assert.equal(mapAddress(parseMap("?photos=none&album=../one&next=https://evil.example")), "/map?photos=none");
  for (const group of ["15-a", "-1-a", "3-", "3-a b", "all"]) assert.equal(parseMap(`?photos=${encodeURIComponent(group)}`).group, "", group);
  const calendar = { albumId: "one", month: "2025-02", date: "2025-02-28" };
  assert.deepEqual(parseCalendar(new URL(calendarAddress(calendar), "https://test.example").search), calendar);
  assert.equal(calendarAddress(parseCalendar("?month=2025-13&date=2025-02-29")), "/calendar");
  assert.equal(calendarAddress(parseCalendar("?date=2004")), "/calendar?date=2004");
});

test("near photos are one group, which comes apart when the map gets closer", () => {
  const photos = [
    photo("bridge", "2025-06-01", [50.0865, 14.4114]), photo("river", "2025-06-02", [50.083, 14.413]),
    photo("harbor", "2024-01-01", [45.65, 13.766]), photo("box", "2004"),
  ];
  assert.deepEqual(groupPlaces(photos, 0).map(({ photos }) => ids(photos)), [["river", "bridge", "harbor"]]);
  const town = groupPlaces(photos, 10);
  assert.deepEqual(town.map(({ key, photos }) => [key, ids(photos)]), [["10-river", ["river", "bridge"]], ["10-harbor", ["harbor"]]]);
  assert.deepEqual(groupPlaces(photos, 14).map(({ photos }) => ids(photos)), [["river"], ["bridge"], ["harbor"]]);
  assert.equal(placeLabel(town[0].location), "50.08° N, 14.41° E");
  assert.equal(placeLabel([-10.004, -30]), "10.00° S, 30.00° W");

  assert.deepEqual(ids(photosOfGroup(photos, "10-bridge")), ["river", "bridge"], "an address from before the newer photo");
  assert.deepEqual(ids(photosOfGroup(photos, unplaced)), ["box"]);
  assert.deepEqual(photosOfGroup(photos, "10-gone"), []);
});

test("thousands of photos are grouped quickly", () => {
  const many = Array.from({ length: 10_000 }, (_, index) =>
    photo(`p${index}`, "2025-06-01", [(index * 7919) % 160 - 80, (index * 104_729) % 360 - 180]));
  const started = performance.now();
  for (const zoom of [2, 6, 10]) {
    assert.equal(groupPlaces(many, zoom).reduce((sum, { photos }) => sum + photos.length, 0), many.length);
  }
  assert.ok(performance.now() - started < 2_000);
});

test("a calendar month has photos on known days only, and the others next to it", () => {
  const photos = [photo("a", "2025-02-28"), photo("b", "2025-02-28"), photo("c", "2025-02"), photo("d", "2025"),
    photo("e", "2024-12-31"), photo("f", "2004")];
  const { days, withoutDay, withoutMonth } = calendarMonth(photos, "2025-02");
  assert.deepEqual([...days].map(([day, photos]) => [day, ids(photos)]), [["2025-02-28", ["a", "b"]]]);
  assert.deepEqual([ids(withoutDay), ids(withoutMonth)], [["c"], ["d"]]);
  const months = calendarMonths(photos);
  assert.deepEqual(months, ["2004-01", "2024-12", "2025-02"], "a year without a known month is reachable too");
  assert.deepEqual(["2025-02-28", "2025", "1999"].map((date) => monthFor(date, months)), ["2025-02", "2025-02", "1999-01"]);
});

test("weeks begin on the day that is usual for the person", () => {
  const monday = weeksOf("2024-02", 1);
  assert.deepEqual(monday[0], ["", "", "", "2024-02-01", "2024-02-02", "2024-02-03", "2024-02-04"]);
  assert.deepEqual(monday.at(-1), ["2024-02-26", "2024-02-27", "2024-02-28", "2024-02-29", "", "", ""]);
  assert.deepEqual(weeksOf("2024-02", 7)[0], ["", "", "", "", "2024-02-01", "2024-02-02", "2024-02-03"]);
  assert.equal(weeksOf("2021-02", 1).length, 4);
});

test("photos of 29 February come back on the 28th only in years without that day", () => {
  assert.ok(isSameDayBefore("2020-02-29", "2024-02-29"));
  assert.ok(isSameDayBefore("2020-02-29", "2025-02-28"));
  assert.ok(!isSameDayBefore("2020-02-29", "2024-02-28"));
  assert.ok(!isSameDayBefore("2020-02-29", "2025-03-01"));
  assert.ok(isSameDayBefore("2023-02-28", "2025-02-28"));
  for (const date of ["2025-02-28", "2026-02-28", "2024-02", "2024", ""]) assert.ok(!isSameDayBefore(date, "2025-02-28"), date);
});

for (const now of ["2026-12-28T12:00:00Z", "2032-02-29T12:00:00Z", "2041-02-28T12:00:00Z"]) {
  test(`the demo has places and photos of the same day when it is opened on ${now.slice(0, 10)}`, async () => {
    mock.timers.enable({ apis: ["Date"], now: new Date(now) });
    try {
      const store = createDemoStore({ name: "Demo Admin", email: "demo@example.com", role: "Admin" });
      const [photos] = [...store.overview() as Iterable<readonly OverviewPhoto[]>];
      assert.equal(photos.length, 26);
      assert.ok(groupPlaces(photos, 10).length >= 5);
      assert.ok(photosOfGroup(photos, unplaced).length > 0);
      const today = now.slice(0, 10);
      const found = await store.onThisDay(today);
      assert.ok(found.length >= 4, `${found.length} photos`);
      assert.ok(found.every(({ date }) => isSameDayBefore(date, today)));
      assert.deepEqual(await store.onThisDay(`${today.slice(0, 5)}07-19`), []);
      const opened = await store.openPhotos([...found, { albumId: found[0].albumId, photoId: "gone" }]
        .map((place) => "photoId" in place ? place : { albumId: place.albumId, photoId: place.id }));
      assert.deepEqual(ids(opened), ids(found));
      assert.equal(opened[0].albumTitle, "Trips over the years");
    } finally {
      mock.timers.reset();
    }
  });
}

test("the service is asked in steps, for the photos of the day only once, and again after a change", async (context) => {
  const requests: string[] = [];
  let failing = false;
  context.mock.method(globalThis, "fetch", async (input: string, init: RequestInit = {}) => {
    const { pathname, searchParams } = new URL(input, "https://test.example");
    requests.push(`${init.method ?? "GET"} ${pathname}${["cursor", "onThisDay"].map((name) => searchParams.get(name) ?? "").join(" ").trimEnd()}`);
    if (failing) return Response.json({ error: "The gallery is busy." }, { status: 503 });
    if (pathname === "/api/albums" && !init.method?.startsWith("P")) return Response.json({ items: [], cursor: null, canCreate: true, overview: true });
    if (pathname === "/api/albums") return Response.json({ id: "new", title: "New", description: "", location: "", date: "", role: "Admin", photoCount: 0, coverPhotoId: null, etag: "v1" }, { status: 201 });
    if (init.method === "POST") return Response.json({ items: [{ id: "p1", name: "Lake.jpg", albumId: "one", albumTitle: "One", dates: {} }] }, { status: 201 });
    const second = searchParams.get("cursor");
    return Response.json({
      albums: [{ id: "one", title: "One", photos: [{ id: "p1", date: "2020-06-15", location: [50.0875, 14.4213] }, ...(second ? [{ id: "p2", date: "2019" }] : [])] }],
      cursor: second ? null : "next",
    });
  });
  const store = createApiStore({ id: "user_bob", name: "Bob", email: "bob@example.com", role: "Reader" }, async () => "token");
  assert.equal(store.hasOverview!(), false, "nothing is announced yet");
  await store.load();
  assert.equal(store.hasOverview!(), true);

  const steps: (readonly OverviewPhoto[])[] = [];
  for await (const photos of store.overview()) steps.push(photos);
  assert.deepEqual(steps.map(ids), [["p1"], ["p1", "p2"]]);
  assert.deepEqual([steps[1][0].location, steps[1][1].location, steps[1][0].albumTitle], [[50.0875, 14.4213], undefined, "One"]);
  assert.equal((await store.openPhotos([{ albumId: "one", photoId: "p1" }]))[0].name, "Lake.jpg");

  requests.length = 0;
  failing = true;
  await assert.rejects(store.onThisDay("2026-06-15"), /busy/);
  failing = false;
  assert.deepEqual(ids(await store.onThisDay("2026-06-15")), ["p1", "p2"]);
  await store.onThisDay("2026-06-15");
  assert.deepEqual(requests, ["GET /api/overview 2026-06-15", "GET /api/overview 2026-06-15", "GET /api/overviewnext 2026-06-15"]);
  await store.createAlbum({ title: "New", description: "", location: "", date: "" });
  requests.length = 0;
  await store.onThisDay("2026-06-15");
  assert.equal(requests.length, 2);
});

test("the picture of a photo is asked for again once it was edited or reverted", async (context) => {
  let editVersion: number | undefined;
  let links = 0;
  context.mock.method(globalThis, "fetch", async (input: string) => {
    const { pathname } = new URL(input, "https://test.example");
    if (pathname === "/api/albums") return Response.json({ items: [], cursor: null, canCreate: true, overview: true });
    if (pathname === "/api/overview") {
      return Response.json({ albums: [{ id: "one", title: "One", photos: [{ id: "p1", date: "2020-06-15", ...(editVersion && { editVersion }) }] }], cursor: null });
    }
    assert.equal(pathname, "/api/albums/one/photos/p1/thumbnail");
    return Response.json({ url: `https://gallery.blob.core.windows.net/photos/${++links}`, expiresOn: new Date(Date.now() + 300_000).toISOString() });
  });
  const store = createApiStore({ id: "user_bob", name: "Bob", email: "bob@example.com", role: "Reader" }, async () => "token");
  await store.load();
  const picture = async () => {
    for await (const [photo] of store.overview()) return (await photo.media!("thumbnail")).slice(-1);
  };
  assert.equal(await picture(), "1");
  assert.equal(await picture(), "1");
  editVersion = 1;
  assert.equal(await picture(), "2");
  editVersion = 2;
  assert.equal(await picture(), "3");
});
