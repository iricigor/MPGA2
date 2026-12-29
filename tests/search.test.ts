import assert from "node:assert/strict";
import { test } from "node:test";
import { createDemoStore } from "../src/demo-store.ts";
import { createApiStore } from "../src/gallery-api.ts";
import {
  activeFilters, fold, joinChoices, matchingAlbums, parseSearch, searchAddress, searchQuery, withoutFilters,
} from "../src/search.ts";
import type { SearchChoices, SearchQuery } from "../src/search.ts";

const query = (values: Partial<SearchQuery>) => searchQuery(values);

test("letter case and accents make no difference, also for letters without a separate accent", () => {
  assert.equal(fold("Šarac ČĆŽĐ"), "sarac cczd");
  assert.equal(fold("Łódź, Straße, Ærø, İstanbul"), "lodz, strasse, aero, istanbul");
});

test("a search survives as an address, which only keeps what can be searched for", () => {
  const all = query({
    q: "Šarac & co", album: "one", from: "2025-01-01", to: "2025-12-31", uploader: "u1", tag: "Old town", camera: "Cam 1",
    person: "p1", location: "1", favorite: "1",
  });
  assert.deepEqual(parseSearch(new URL(searchAddress(all), "https://test.example").search), all);
  assert.equal(searchAddress(query({})), "/search");
  assert.equal(searchAddress(parseSearch("?q=%20%20&from=2025-02-30&album=../one&favorite=yes&other=1&tag=Lake")), "/search?tag=Lake");
  assert.deepEqual([query({ from: "2025-05-02", to: "2025-05-01" })].map(({ from, to }) => [from, to]), [["2025-05-01", "2025-05-02"]]);
});

test("labels name the filters, and removing one keeps the rest of the search", () => {
  const used = query({ q: "lake", album: "gone", from: "2025-10-01", tag: "Fog", uploader: "u1", person: "p1", favorite: "1" });
  const labels = activeFilters(used, { album: () => undefined, uploader: () => "Nora Sample", person: () => "Ida" });
  assert.deepEqual(labels.map(({ label }) => label),
    ["Album: not found", "From 01.10.2025", "Added by Nora Sample", "Person: Ida", "Tag: Fog", "My favorites"]);
  assert.deepEqual(labels[4].rest, { ...used, tag: "" });
  assert.deepEqual(withoutFilters(used), query({ q: "lake" }));
});

test("choice pages join connected aliases and keep unrelated namesakes separate", () => {
  const first: SearchChoices = {
    tags: [], cameras: [], uploaders: [],
    people: [{
      id: "shared", name: "Nora", albumId: "one",
      people: [
        { id: "n1", name: "Nora", albumId: "one", photoCount: 2 },
        { id: "n2", name: "Mum", albumId: "two", photoCount: 0 },
      ],
    }],
  };
  const second: SearchChoices = {
    tags: [], cameras: [], uploaders: [],
    people: [
      {
        id: "shared", name: "Mum", albumId: "two",
        people: [
          { id: "n1", name: "Nora", albumId: "one", photoCount: 0 },
          { id: "n2", name: "Mum", albumId: "two", photoCount: 1 },
        ],
      },
      { id: "other", name: "Nora", albumId: "three" },
    ],
  };
  assert.deepEqual(joinChoices(first, second).people, [
    {
      id: "shared", name: "Nora", albumId: "one",
      people: [
        { id: "n1", name: "Nora", albumId: "one", photoCount: 2 },
        { id: "n2", name: "Mum", albumId: "two", photoCount: 1 },
      ],
    },
    { id: "other", name: "Nora", albumId: "three" },
  ]);
});

test("every filter finds photos of the demo alone and together with others", () => {
  const store = createDemoStore({ name: "Demo Admin", email: "demo@example.com", role: "Admin" });
  const [weekend, autumn] = store.albums();
  const find = (values: Partial<SearchQuery>) => {
    store.search(query(values));
    return store.found().photos.map(({ name }) => name.replace(".svg", "")).sort();
  };
  assert.equal(find({ q: "SARAC" }).length, 4, "the album title counts");
  assert.deepEqual(find({ q: "pockets woods" }), ["Chestnut woods"], "words can be in different texts");
  assert.deepEqual(find({ q: "pocket fog" }), ["Lake in the fog"], "the camera counts");
  assert.deepEqual(find({ tag: "lake" }), ["Lake in the fog", "Lakeside"]);
  assert.deepEqual(find({ tag: "lake", album: autumn.id }), ["Lake in the fog"]);
  assert.deepEqual(find({ camera: "samplecam one" }), ["Chestnut woods", "Road to Šarac"]);
  assert.deepEqual(find({ location: "1", tag: "Road" }), ["Road to Šarac"]);
  assert.deepEqual(find({ favorite: "1" }), ["Lakeside"]);
  assert.deepEqual(find({ from: "1998-07-15", to: "1998-07-20" }), ["Old postcard"], "only its month is known");
  assert.deepEqual(find({ from: "2025-10-12", to: "2025-10-12" }), ["Lake in the fog", "Vineyards"]);
  const luka = store.album(weekend.id)!.photos.find(({ name }) => name === "Lakeside.svg")!.uploader!.id;
  assert.deepEqual(find({ uploader: luka }), ["Evening walk", "Lake in the fog", "Lakeside"]);
  assert.deepEqual(find({ uploader: luka, q: "water", from: "2026-01-01", tag: "Swimming", favorite: "1" }), ["Lakeside"]);
  assert.deepEqual(find({ q: "nothing like this" }), []);

  const [choices] = [...store.searchChoices("") as Iterable<SearchChoices>];
  assert.deepEqual(choices.cameras, ["Samplecam One", "Samplecam Pocket"]);
  assert.equal(choices.tags.filter((tag) => tag === "Hills").length, 1);
  assert.equal(choices.uploaders.length, 3);
  assert.deepEqual(matchingAlbums(store.albums(), query({ q: "sarac" }), () => "").map(({ id }) => id), [autumn.id]);
  assert.deepEqual(matchingAlbums(store.albums(), query({ q: "sarac", tag: "Hills" }), () => ""), []);
});

test("a person is searched for in one album, and connected people are searched across albums", async () => {
  const store = createDemoStore({ name: "Demo Admin", email: "demo@example.com", role: "Admin" });
  const [weekend, autumn] = store.albums();
  const find = (values: Partial<SearchQuery>) => {
    store.search(query(values));
    return store.found().photos.map(({ name }) => name.replace(".svg", "")).sort();
  };
  const people = (albumId = "") => [...store.searchChoices(albumId) as Iterable<SearchChoices>][0].people;
  assert.deepEqual(people().map(({ name }) => name), ["Grandma Ida", "Luka", "Nora", "Nora", "Victoria"]);
  assert.deepEqual(people(autumn.id).map(({ name, albumId }) => [name, albumId]), [["Nora", autumn.id]]);
  const [nora] = people(weekend.id).filter(({ name }) => name === "Nora");
  assert.deepEqual(find({ person: nora.id }), ["Evening walk", "Morning hills", "Pine ridge"]);
  assert.deepEqual(find({ person: nora.id, tag: "Lake" }), []);
  assert.deepEqual(find({ person: nora.id, uploader: weekend.photos.find(({ name }) => name === "Evening walk.svg")!.uploader!.id }), ["Evening walk"]);
  assert.deepEqual(find({ person: nora.id, album: autumn.id }), []);
  assert.deepEqual(find({ person: people(autumn.id)[0].id }), ["Chestnut woods"]);
  assert.deepEqual(find({ q: "Ida" }), [], "names are only found with the filter");

  const [ida] = people();
  assert.deepEqual(find({ person: ida.id }), ["Evening walk"]);
  store.deletePhoto(weekend.id, store.found().photos[0].id);
  assert.deepEqual(find({ person: ida.id }), []);
  assert.deepEqual(people().map(({ name }) => name), ["Luka", "Nora", "Nora", "Victoria"], "nobody is offered who is only in the bin");

  const weekendNora = people(weekend.id).find(({ name }) => name === "Nora")!;
  const autumnNora = people(autumn.id)[0];
  await store.faces.join(weekend.id, weekendNora.id, { albumId: autumn.id, personId: autumnNora.id });
  await store.faces.rename(autumn.id, autumnNora.id, "Mum");
  const connected = people().find(({ name }) => name === "Nora")!;
  assert.equal(people().filter(({ name }) => name === "Nora").length, 1);
  assert.deepEqual(new Set(connected.people?.map(({ albumId }) => albumId)), new Set([weekend.id, autumn.id]));
  assert.deepEqual(find({ person: connected.id }).sort(),
    ["Chestnut woods", "Morning hills", "Pine ridge"]);
  assert.deepEqual(find({ person: weekendNora.id, album: autumn.id }), ["Chestnut woods"],
    "old addresses with an album-local ID keep working");
  const [inAutumn] = people(autumn.id);
  assert.equal(inAutumn.name, "Mum");
  assert.deepEqual(find({ person: inAutumn.id, album: autumn.id }), ["Chestnut woods"]);

  const weekendPart = connected.people!.find(({ albumId }) => albumId === weekend.id)!;
  await store.faces.separate(weekend.id, weekendPart.id);
  assert.deepEqual(people().filter(({ id }) => [weekendPart.id, autumnNora.id].includes(id)).map(({ name }) => name).sort(),
    ["Mum", "Nora"]);
  assert.deepEqual(find({ person: weekendPart.id }), ["Morning hills", "Pine ridge"]);
  assert.deepEqual(find({ person: autumnNora.id }), ["Chestnut woods"]);
});

test("results follow a removed star and a deleted photo", () => {
  const store = createDemoStore({ name: "Demo Admin", email: "demo@example.com", role: "Admin" });
  store.search(query({ favorite: "1" }));
  const [{ id, albumId }] = store.found().photos;
  store.setFavorite(albumId, id, false);
  assert.deepEqual(store.found().photos, []);
  store.search(query({ tag: "Lake" }));
  store.deletePhoto(albumId, id);
  assert.deepEqual(store.found().photos.map(({ name }) => name), ["Lake in the fog.svg"]);
});

test("a search of the gallery service goes on where it stopped, and an older one cannot disturb a newer one", async (t) => {
  const ada = { id: "user_ada", name: "Ada", email: "ada@example.com", role: "Reader" } as const;
  const found = (id: string) => ({ id, name: `${id}.jpg`, albumId: "one", albumTitle: "Album", caption: "", tags: [], favorite: false });
  const asked: URLSearchParams[] = [];
  let answer: (params: URLSearchParams) => Promise<Response> | Response = () => Response.json({ items: [], checked: 0, cursor: null });
  t.mock.method(globalThis, "fetch", async (path: string) => {
    const { searchParams } = new URL(path, "https://test.example");
    asked.push(searchParams);
    return answer(searchParams);
  });
  const store = createApiStore(ada, async () => "token");

  answer = () => Response.json({ items: [found("a"), found("b")], checked: 400, cursor: "next" });
  await store.search(query({ q: "sea", tag: "Lake" }));
  assert.deepEqual([store.found().photos.length, store.found().checked, store.found().isComplete], [2, 400, false]);
  answer = () => Response.json({ error: "Try again." }, { status: 503 });
  await assert.rejects(async () => store.search());
  assert.equal(store.found().photos.length, 2);
  answer = () => Response.json({ items: [found("b"), found("c")], checked: 5, cursor: null });
  await store.search();
  assert.deepEqual(store.found().photos.map(({ id }) => id), ["a", "b", "c"]);
  assert.deepEqual([store.found().checked, store.found().isComplete], [405, true]);
  assert.deepEqual(asked.map((params) => params.get("cursor")), [null, "next", "next"]);
  assert.equal(new Set(asked.map((params) => `${params.get("q")} ${params.get("tag")} ${params.get("zone")}`)).size, 1);

  let finish = (_: Response) => {};
  answer = (params) => params.get("q") === "old" ? new Promise((resolve) => { finish = resolve; })
    : Response.json({ items: [found("new")], checked: 1, cursor: null });
  const old = store.search(query({ q: "old" }));
  await store.search(query({ q: "new" }));
  finish(Response.json({ items: [found("old")], checked: 1, cursor: null }));
  await old;
  assert.deepEqual(store.found().photos.map(({ id }) => id), ["new"]);

  const parts = [
    { tags: ["Sea"], cameras: [], uploaders: [{ id: "u1", name: "Bob", imageUrl: "", isSelf: false }], checked: 1, cursor: "more" },
    {
      tags: ["sea", "Boat"], cameras: ["Cam"], uploaders: [],
      people: [
        {
          id: "shared", name: "Ida", albumId: "one",
          people: [{ id: "p1", name: "Ida", albumId: "one", photoCount: 2 }, { id: "p2", name: "Mum", albumId: "two", photoCount: 1 }],
        },
        { id: "p3" },
      ],
      checked: 1, cursor: null,
    },
  ];
  answer = () => Response.json(parts.shift());
  const choices: SearchChoices[] = [];
  for await (const known of store.searchChoices("one")) choices.push(known);
  assert.deepEqual(choices.map(({ tags }) => tags), [["Sea"], ["Boat", "Sea"]]);
  assert.deepEqual(choices[1].uploaders.map(({ name }) => name), ["Bob"]);
  assert.deepEqual(choices.map(({ people }) => people), [[], [{
    id: "shared", name: "Ida", albumId: "one",
    people: [{ id: "p1", name: "Ida", albumId: "one", photoCount: 2 }, { id: "p2", name: "Mum", albumId: "two", photoCount: 1 }],
  }]], "an older service has no people");
});
