import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { createDemoStore } from "../src/demo-store.ts";
import { roundArea } from "../src/face-areas.ts";
import type { FaceArea } from "../src/face-areas.ts";
import { createApiStore, GalleryApiError } from "../src/gallery-api.ts";
import { compareAlbums } from "../src/recognition/across.ts";
import { createAcrossState } from "../src/recognition/across-state.ts";
import { groupFaces, matchTags, suggestPeople } from "../src/recognition/match.ts";
import { checkAnswer, checkInput, recognitionVersion } from "../src/recognition/models.ts";
import { faceArea, faceSide, findFaces, readFace, toFaceData } from "../src/recognition/pipeline.ts";
import { decodeFaceData, encodeFaceData } from "../src/recognition/recognition-api.ts";
import { createRecognitionState } from "../src/recognition/recognition-state.ts";
import { PictureUnavailable, scanPhotos } from "../src/recognition/scan.ts";
import type { ScanSteps } from "../src/recognition/scan.ts";
import { createStore } from "../src/store.ts";
import type { Photo } from "../src/store.ts";
import { openModels, readPng } from "./recognition-runtime.ts";

const examples = new URL("../recognition/tests/", import.meta.url);
const read = (name: string) => JSON.parse(readFileSync(new URL(name, examples), "utf8"));
const expected = read("expected.json");
const ada = { name: "Ada", email: "ada@example.com", role: "Admin" } as const;

function similarity(a: Int8Array, b: Int8Array): number {
  const dot = (x: Int8Array, y: Int8Array) => x.reduce((sum, value, index) => sum + value * y[index], 0);
  return dot(a, b) / Math.sqrt(dot(a, a) * dot(b, b));
}

test("the website finds the same faces and gives nearly the same numbers as every other device", async () => {
  const { detector, recognizer } = await openModels();
  assert.ok(checkAnswer(toFaceData((await recognizer(checkInput(), faceSide, faceSide)).fc1)));
  for (const { file, faces } of expected.pictures) {
    const picture = readPng(new URL(file, examples));
    const found = await findFaces(picture, detector);
    assert.equal(found.length, faces.length, file);
    for (const [index, face] of found.entries()) {
      const area = roundArea(faceArea(picture, face));
      for (const side of ["x", "y", "width", "height"] as const) assert.ok(Math.abs(area[side] - faces[index].area[side]) < 0.001, `${file} ${index} ${side}`);
      const same = similarity(await readFace(picture, face, recognizer), decodeFaceData(faces[index].data));
      assert.ok(same > 0.999, `${file} ${index}: ${same}`);
    }
  }
});

test("one version covers the service, the website, the Android app and their common examples", () => {
  const { version } = createRequire(import.meta.url)("../api/recognition.js");
  const kotlin = readFileSync(new URL("../android/app/src/main/java/online/iric/galleb/recognition/FaceModels.kt", import.meta.url), "utf8");
  assert.deepEqual([version, expected.version], [recognitionVersion, recognitionVersion]);
  assert.ok(kotlin.includes(`"${recognitionVersion}"`));
});

test("faces are named, suggested and grouped as in the common example", async () => {
  const photos = read("matching.json").photos.map(({ photoId, faces, tags }: any) => {
    const owners = matchTags<any>(faces, tags);
    return { photoId, faces: faces.map((face: any) => ({ ...face, data: decodeFaceData(face.data), personId: owners.get(face.id)?.personId ?? null })) };
  });
  const everyFace = photos.flatMap(({ photoId, faces }: any) => faces.map((face: any) => ({ photoId, face })));
  const suggestions = suggestPeople(photos);
  assert.deepEqual(Object.fromEntries(everyFace.flatMap(({ face }: any) => face.personId ? [[face.id, face.personId]] : [])), expected.matching.names);
  assert.deepEqual(Object.fromEntries(suggestions), expected.matching.suggestions);
  const groups = await groupFaces(everyFace.filter(({ face }: any) => !face.personId && !suggestions.has(face.id)));
  assert.deepEqual(groups.map((group) => group.map(({ face }) => face.id)), expected.matching.groups);
});

test("people of several albums are compared as in the common example", () => {
  const { photos, across } = read("matching.json");
  const known = new Map(photos.flatMap(({ faces }: any) => faces.map((face: any) => [face.id, { ...face, data: decodeFaceData(face.data) }])));
  const { questions, suggestions } = compareAlbums({
    albumId: across.albumId, names: across.names, everybody: across,
    photos: new Map(Object.entries(across.photos).map(([albumId, list]: any) =>
      [albumId, list.map((photo: any) => ({ ...photo, faces: photo.faces.map((face: any) => ({ ...known.get(face.id)!, ...face })) }))])),
    suggested: new Set(across.suggested),
    later: new Set(across.later.map((pair: string[]) => pair.toSorted().join(" "))),
  });
  const position = (human: any) => across.humans.indexOf(human);
  assert.deepEqual(questions.map(({ own, other, byName }) => ({ own: position(own), other: position(other), byName })), expected.across.questions);
  assert.deepEqual(Object.fromEntries([...suggestions].map(([face, human]) => [face, position(human)])), expected.across.suggestions);
});

/** Face data that is only similar to other data with the same seed. */
function data(seed: number): Int8Array {
  const numbers = new Int8Array(128);
  numbers[seed] = 127;
  numbers[127] = 20;
  return numbers;
}
const left: FaceArea = { x: 0.1, y: 0.2, width: 0.2, height: 0.3 };
const right: FaceArea = { x: 0.6, y: 0.2, width: 0.2, height: 0.3 };

function album(...names: string[]) {
  const store = createStore(ada, async (photo) =>
    ({ url: `${photo.url}#edited`, shown: { width: 600, height: 800 }, unedited: { width: 1600, height: 1200 } }));
  const create = (title: string) => store.createAlbum({ title, description: "", location: "", date: "" }).id;
  const id = create("First");
  store.addPhotos(id, names.map((name) => ({ name, url: `blob:${name}`, file: new File([], name) })));
  const { recognition } = store;
  /** The faces of the album as `name or - (rejected names)`. */
  const faces = async () => {
    const { photos, people } = await recognition.read(id);
    const name = (person: string | null) => people.find((candidate) => candidate.id === person)?.name ?? "-";
    return photos.map((photo) => photo.faces.map(({ personId, rejected }) => name(personId) + (rejected.length ? ` (${rejected.map(name)})` : "")));
  };
  const face = async (photoId: string, index = 0) =>
    ({ photoId, id: (await recognition.read(id)).photos.find((photo) => photo.photoId === photoId)!.faces[index].id });
  return { store, id, create, recognition, faces, face, photos: store.album(id)!.photos.map((photo) => photo.id) };
}

/** The first album, of whose two faces one is Anna, and albums with one other person each, who all look like her. */
async function manyAlbums(...others: string[]) {
  const data = new Int8Array(128).fill(50);
  const face = (id: string, personId: string | null, rejected: string[] = []) =>
    ({ id, area: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 }, score: 1, data, personId, rejected });
  const photosOf = (albumId: string) => [{ photoId: `photo ${albumId}`, version: recognitionVersion, editVersion: 0,
    faces: [face(`face ${albumId}`, `person ${albumId}`)] }];
  const reads: string[] = [];
  const service = { asked: 0, failing: "", wait: undefined as Promise<void> | undefined };
  const recognition: any = {
    async read(albumId: string) {
      reads.push(albumId);
      await service.wait;
      if (albumId === service.failing) throw new Error("Offline");
      return { photos: photosOf(albumId), people: [{ id: `person ${albumId}`, name: albumId }] };
    },
  };
  const faces: any = {
    async everybody() {
      service.asked++;
      if (service.failing === "everybody") throw new Error("Offline");
      return { different: [], humans: ["Anna", ...others].map((albumId) => ({
        albumIds: [albumId], people: [{ albumId, albumTitle: albumId, id: `person ${albumId}`, name: albumId, photoCount: 1, face: null }],
      })) };
    },
  };
  const usable = new Set(["Anna", ...others]);
  const state = createRecognitionState(recognition);
  await state.load("Anna");
  const across = createAcrossState({ faces, recognition, state, usable: () => [...usable] });
  const asked = () => across.compare("Anna").questions.map(({ other }) => other.people[0].name).sort();
  return { across, asked, reads, service, state, usable };
}

test("faces of other albums are read once, and only where recognition is on and the person may tag", async () => {
  const { across, asked, reads, service, usable } = await manyAlbums("mum", "Ann", "secret");
  usable.delete("secret");
  await Promise.all([across.load("Anna"), across.load("Anna")]);
  assert.deepEqual(asked(), ["mum"], "one question at a time about the same person");
  await across.load("Anna");
  assert.deepEqual([[...reads].sort(), service.asked], [["Ann", "Anna", "mum"], 1]);
  await across.load("Anna", true);
  assert.deepEqual([reads.length, service.asked], [3, 2], "a new question about people does not read all faces again");

  usable.delete("mum");
  assert.deepEqual(asked(), ["Ann"], "an album that turned recognition off is left out at once");
  usable.delete("Anna");
  assert.deepEqual(asked(), [], "and so is everything when it is this one");
});

test("a question for later does not come back until the page is left for good", async () => {
  const { across, asked } = await manyAlbums("mum");
  await across.load("Anna");
  across.postpone(across.compare("Anna").questions[0]);
  assert.deepEqual(asked(), []);
  across.forget();
  await across.load("Anna");
  assert.deepEqual(asked(), []);
  across.clear();
  await across.load("Anna");
  assert.deepEqual(asked(), ["mum"]);
});

test("without an answer about other albums there are fewer questions, and answers that are too old do not count", async () => {
  const { across, asked, service } = await manyAlbums("mum", "Ann");
  service.failing = "Ann";
  await across.load("Anna");
  assert.deepEqual(asked(), ["mum"]);
  service.failing = "everybody";
  await across.load("Anna", true);
  assert.deepEqual(asked(), []);

  service.failing = "";
  let answer = () => {};
  service.wait = new Promise((resolve) => { answer = resolve; });
  across.forget();
  const late = across.load("Anna");
  await new Promise((resolve) => setTimeout(resolve));
  across.forget();
  answer();
  await late;
  assert.deepEqual(asked(), []);
});

test("the demo keeps the rules of the service: off by default, one scan per photo, and nothing left after turning it off", async () => {
  const { store, id, create, recognition, faces, face, photos: [a, b] } = album("a.png", "b.png");
  assert.deepEqual(store.album(id)!.recognition, { version: recognitionVersion, on: false });
  await assert.rejects(recognition.read(id), /turned off/);
  await assert.rejects(recognition.save(id, a, []), /turned off/);
  await recognition.switch(id, true);
  assert.deepEqual(await recognition.pending(id), { photoIds: [a, b], canScan: true });
  await recognition.save(id, a, [{ area: left, data: data(1) }, { area: right, data: data(2) }]);
  assert.equal((await recognition.save(id, a, [])).faces.length, 2, "the first scan stays");
  await recognition.save(id, b, [{ area: left, data: data(1) }]);
  assert.deepEqual(await recognition.pending(id), { photoIds: [], canScan: true });

  await store.faces.addTag(id, a, "Nora", { x: 0.08, y: 0.18, width: 0.24, height: 0.34 }, "r1");
  assert.deepEqual(await faces(), [["Nora", "-"], ["-"]]);
  const named = await recognition.name(id, "Luka", [await face(a, 0), await face(a, 1), await face(b)]);
  assert.deepEqual([named.done.length, named.skipped.map(({ reason }) => reason), named.person?.name], [2, ["taken"], "Luka"]);
  assert.deepEqual(await faces(), [["Nora", "Luka"], ["Luka"]]);

  const other = create("Second");
  assert.equal(store.album(other)!.recognition!.on, false);
  await recognition.switch(other, true);
  assert.deepEqual(await recognition.pending(other), { photoIds: [], canScan: false });
  assert.deepEqual(await recognition.read(other), { photos: [], people: [] });
  assert.deepEqual((await recognition.reject(other, "x", [await face(b)])).skipped.map(({ reason }) => reason), ["gone"]);

  await recognition.switch(id, false);
  assert.deepEqual((await store.faces.people(id)).map(({ name, photoCount }) => [name, photoCount]), [["Luka", 2], ["Nora", 1]]);
  await recognition.switch(id, true);
  assert.deepEqual([await faces(), (await recognition.pending(id)).photoIds], [[], [a, b]]);
});

test("in the demo, a rejected name does not come back, and deleting removes the face data", async () => {
  const { store, id, create, recognition, faces, face, photos: [a, b, c] } = album("a.png", "b.png", "c.png");
  await recognition.switch(id, true);
  for (const photo of [a, b, c]) await recognition.save(id, photo, [{ area: left, data: data(1) }]);
  const { person: nora } = await recognition.name(id, "Nora", [await face(a)]);
  const { person: ida } = await recognition.name(id, "Ida", [await face(c)]);
  await recognition.reject(id, nora!.id, [await face(b)]);
  assert.deepEqual(await faces(), [["Nora"], ["- (Nora)"], ["Ida"]]);
  assert.deepEqual([...suggestPeople((await recognition.read(id)).photos).values()], [ida!.id]);

  const [tag] = await store.faces.tags(id, c);
  await store.faces.changeTag(id, c, tag.id, { name: "Luka" });
  assert.deepEqual((await faces())[2], ["Luka (-)"], "the corrected name is rejected, and that person is gone");
  const luka = (await store.faces.people(id)).find(({ name }) => name === "Luka")!;
  await store.faces.merge(id, nora!.id, luka.id);
  assert.match((await faces())[1][0], /^- \(.*Luka/, "a rejected person stays rejected after a merge");
  await store.faces.remove(id, luka.id);
  assert.deepEqual((await faces()).map(({ length }) => length), [0, 1, 0], "the faces of a deleted person go too");

  const other = create("Second");
  await recognition.switch(other, true);
  await store.movePhotos(id, [b], other);
  assert.deepEqual((await recognition.read(other)).photos, []);
  assert.equal((await recognition.pending(other)).photoIds.length, 1);
  store.deletePhoto(id, a);
  assert.deepEqual((await recognition.read(id)).photos.map(({ photoId }) => photoId), [c]);
  store.restorePhoto(id, a);
  assert.deepEqual((await recognition.read(id)).photos.map(({ photoId }) => photoId), [a, c]);
});

test("the demo has an album to try recognition in, with nothing scanned yet", () => {
  const demo = createDemoStore(ada).albums().find(({ title }) => title === "Sprite Fright")!;
  assert.deepEqual([demo.recognition?.on, demo.photos.length], [false, 8]);
  assert.match(demo.description, /Blender Studio.*CC BY 4\.0/);
  for (const { url } of demo.photos) assert.ok(readFileSync(new URL(`../public${url}`, import.meta.url)).length, url);
});

test("changes made while the faces are read again are not lost", async () => {
  const { id, recognition, face, photos: [a, b] } = album("a.png", "b.png");
  await recognition.switch(id, true);
  for (const photo of [a, b]) await recognition.save(id, photo, [{ area: left, data: data(1) }]);
  let answer: (() => void) | undefined;
  const state = createRecognitionState({ ...recognition, async read(albumId) {
    const value = await recognition.read(albumId);
    if (answer === undefined) await new Promise<void>((resolve) => { answer = resolve; });
    return value;
  } });
  const loading = state.load(id);
  while (!answer) await new Promise((resolve) => setImmediate(resolve));
  const { person, done } = await recognition.name(id, "Nora", [await face(a)]);
  state.named(done, person!);
  answer();
  await loading;
  assert.equal(state.facesIn(id, a)[0].personId, person!.id);
  const [open] = state.facesIn(id, b);
  assert.deepEqual([...state.suggestions()], [[open.id, person!.id]]);
  state.rejected([{ photoId: b, id: open.id }], person!.id);
  assert.equal(state.suggestions().size, 0);
  state.tagged({ id: a }, []);
  assert.deepEqual(state.facesIn(id, a).map(({ personId, rejected }) => [personId, rejected]), [[null, [person!.id]]]);
  assert.deepEqual(state.facesIn("other", a), []);
});

test("faces follow an edited photo without a new scan, and return to their places after a revert", async () => {
  const { store, id, recognition, faces, face, photos: [a, b] } = album("a.png", "b.png");
  await recognition.switch(id, true);
  await recognition.save(id, a, [{ area: left, data: data(1) }, { area: right, data: data(2) }]);
  await recognition.save(id, b, [{ area: left, data: data(1) }, { area: right, data: data(2) }]);
  const state = createRecognitionState(recognition);
  await state.load(id);
  await recognition.name(id, "Nora", [await face(a)]);
  await recognition.name(id, "Ida", [await face(a, 1)]);

  // Turned to the right, the top right quarter shows only the first face.
  const edited = await store.editPhoto(id, b, { turns: 1, angle: 0, brightness: 0, contrast: 0, saturation: 0, crop: { x: 0.5, y: 0, width: 0.5, height: 0.5 } }, 0);
  assert.ok(state.isOutdated(edited));
  await state.load(id, true);
  assert.ok(!state.isOutdated(edited));
  const shown = { x: 0, y: 0.2, width: 0.6, height: 0.4 };
  const areas = () => state.facesIn(id, b).map(({ area }) => area && roundArea(area));
  assert.deepEqual(areas(), [shown, null]);
  assert.deepEqual((await recognition.pending(id)).photoIds, []);
  assert.deepEqual([...state.suggestions()].map(([key, person]) => [key, state.person(person)?.name]), [[(await face(b)).id, "Nora"]],
    "nobody is asked about a face outside of the picture");

  await recognition.name(id, "Nora", [await face(b)]);
  await recognition.name(id, "Ida", [await face(b, 1)]);
  const tags = await store.faces.tags(id, b);
  assert.deepEqual(tags.map(({ person, area }) => [person.name, area && roundArea(area)]), [["Nora", shown], ["Ida", null]]);
  await state.load(id, true);
  state.tagged(edited, tags);
  assert.ok(state.facesIn(id, b).every(({ personId, rejected }) => personId && !rejected.length));

  const reverted = await store.editPhoto(id, b, null, 1);
  state.tagged(reverted, await store.faces.tags(id, b));
  await state.load(id, true);
  assert.deepEqual(areas(), [left, right]);
  assert.deepEqual(await faces(), [["Nora", "Ida"], ["Nora", "Ida"]]);
  assert.deepEqual((await store.faces.tags(id, b)).map(({ area }) => area), [left, right]);
});

/** Runs a scan over photos named after what happens to them. */
async function scan(names: readonly string[], changes: Partial<ScanSteps> = {}, signal = new AbortController().signal) {
  const log: string[] = [];
  const attempts = new Map<string, number>();
  const attempt = (step: string) => { attempts.set(step, (attempts.get(step) ?? 0) + 1); return attempts.get(step)!; };
  const photos = names.map((id) => ({ id }) as Photo);
  const result = scanPhotos({ photos, signal, retryAfter: 1, steps: {
    async picture({ id }, refresh) {
      log.push(`load ${id}${refresh ? " again" : ""}`);
      const count = attempt(id);
      if (id === "flaky" && count === 1) throw new TypeError("Failed to fetch");
      if (id === "offline" && count < 4) throw new TypeError("Failed to fetch");
      if (id === "lost") throw new PictureUnavailable();
      return new Blob([id]);
    },
    async read(picture) {
      const id = await picture.text();
      return id === "damaged" ? undefined : [{ area: left, data: data(1) }];
    },
    async save(id) {
      if (id === "deleted") throw new GalleryApiError(404, "Photo not found.");
      if (id === "off") throw new GalleryApiError(409, "Face recognition is turned off for this album.", "recognition_off");
      log.push(`save ${id}`);
    },
    turn: async () => {},
    interrupted: async (message) => { log.push(`ask: ${message}`); },
    onProgress: () => {},
    ...changes,
  } });
  return { result, log };
}

test("a scan survives short interruptions and photos without a result, and asks when the connection is gone", async () => {
  const { result, log } = await scan(["a", "flaky", "damaged", "deleted", "lost", "b"]);
  assert.deepEqual(await result, { photos: 6, faces: 3, unreadable: 1, failed: 1, gone: 1 });
  assert.deepEqual(log.filter((line) => line.startsWith("save")), ["save a", "save flaky", "save b"]);
  assert.ok(log.includes("load flaky again") && !log.some((line) => line.startsWith("ask")));

  const offline = await scan(["offline", "b"]);
  assert.deepEqual(await offline.result, { photos: 2, faces: 1, unreadable: 0, failed: 1, gone: 0 });
  assert.deepEqual(offline.log.slice(0, 4), ["load offline", "load offline again", "ask: Failed to fetch", "load offline again"]);

  await assert.rejects((await scan(["a", "off", "b"])).result, /turned off/);
});

test("a scan waits while it is paused and stops at once when it is cancelled", async () => {
  let go = () => {};
  const session = new AbortController();
  const turns: string[] = [];
  const { result, log } = await scan(["a", "b", "c"], {
    turn: () => new Promise((resolve) => { turns.push("turn"); go = resolve; }),
  }, session.signal);
  go();
  while (turns.length < 2) await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(log.filter((line) => line.startsWith("save")), ["save a"]);
  session.abort(new Error("cancelled"));
  await assert.rejects(result, /cancelled/);
  assert.deepEqual(log.filter((line) => line.startsWith("save")), ["save a"]);
});

test("face data is exchanged with the service in pages and small requests, and hidden when it does not know recognition", async (t) => {
  const reader = { id: "user_ada", ...ada };
  const row = { id: "one", title: "Album", description: "", location: "", date: "", role: "Admin", photoCount: 1, coverPhotoId: null, etag: "v1" };
  const calls: string[] = [];
  let known = false;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const path = String(input).split("/api")[1];
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const { faces, ...rest } = body ?? {};
    calls.push([init?.method ?? "GET", path, ...(body ? [JSON.stringify(rest)] : []), ...(faces ? [faces.length] : [])].join(" "));
    const current = { ...row, ...(known && { recognition: { version: recognitionVersion, on: true } }) };
    const photo = (photoId: string) => ({ photoId, editVersion: 0, faces: [{ id: "f", area: left, data: encodeFaceData(data(1)), personId: null, rejected: ["p"] }] });
    if (path === "/albums" || path.startsWith("/albums?")) return Response.json({ items: [current], cursor: null, canCreate: false });
    if (path.endsWith("/pending")) return Response.json({ items: ["b"], canScan: true });
    if (path.includes("/photos/")) return Response.json(photo("b"));
    if (path.endsWith("/names")) return Response.json({ items: faces.map((face: object, index: number) => index ? { ...face, status: "named" } : { ...face, status: "skipped", reason: "taken" }), person: { id: "p", name: "Nora" }, album: current }, { status: 201 });
    if (init?.method === "PUT") return Response.json({ cleanupPending: true, album: current });
    return Response.json(path.includes("after=") ? { items: [photo("b")], people: [{ id: "p", name: "Nora" }], next: null } : { items: [photo("a")], people: [], next: "a" });
  });
  const store = createApiStore(reader, async () => "token");
  await store.load?.();
  assert.equal(store.album("one")!.recognition, undefined);
  known = true;
  calls.length = 0;
  assert.deepEqual(await store.recognition.switch("one", true), { cleanupPending: true });
  assert.deepEqual(store.album("one")!.recognition, { version: recognitionVersion, on: true });
  await store.recognition.switch("one", false);
  const { photos, people } = await store.recognition.read("one");
  assert.deepEqual([photos.map(({ photoId }) => photoId), people], [["a", "b"], [{ id: "p", name: "Nora" }]]);
  assert.deepEqual(photos[0].faces[0].data, data(1));
  assert.deepEqual(await store.recognition.pending("one"), { photoIds: ["b"], canScan: true });
  await store.recognition.save("one", "b", [{ area: left, data: data(1) }]);
  const result = await store.recognition.name("one", "Nora", Array.from({ length: 60 }, (_, index) => ({ photoId: "a", id: `f${index}` })));
  assert.deepEqual([result.done.length, result.skipped.length, result.person?.name], [58, 2, "Nora"]);
  const version = JSON.stringify({ version: recognitionVersion });
  assert.deepEqual(calls, [
    `PUT /albums/one/recognition ${JSON.stringify({ enabled: true, version: recognitionVersion })}`,
    'PUT /albums/one/recognition {"enabled":false}',
    "GET /albums/one/recognition",
    "GET /albums/one/recognition?after=a",
    "GET /albums/one/recognition/pending",
    `PUT /albums/one/recognition/photos/b ${version} 1`,
    'POST /albums/one/recognition/names {"name":"Nora"} 50',
    'POST /albums/one/recognition/names {"name":"Nora"} 10',
  ]);
});