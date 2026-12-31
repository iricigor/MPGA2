import assert from "node:assert/strict";
import test from "node:test";
import type { KnownPhoto } from "../src/store.ts";
import { createUploadLimit } from "../src/upload-limit.ts";
import { countActive, createUploadQueue, noFiles, type UploadSelection } from "../src/upload-queue.ts";

/** Files with the same content are copies of each other, whatever they are called. */
const photo = (name: string, content = name) => new File([content], name);
const others = (total: number, prefix = "Other") => Array.from({ length: total }, (_, index) => photo(`${prefix} ${index}.jpg`));
const heics = (total: number, prefix = "HEIC") => Array.from({ length: total }, (_, index) =>
  photo(`${prefix} ${index}.jpg`, `\0\0\0\x18ftypmif1\0\0\0\0mif1heic${prefix} ${index}`));
const known = (name: string, inBin = false): KnownPhoto => ({ digest: name, id: `known ${name}`, name, inBin });
const turn = () => new Promise<void>((resolve) => { setImmediate(resolve); });

/** A queue in front of a server that adds a photo only once from the same place in a selection. */
function gallery(stored: readonly KnownPhoto[] = []) {
  const photos = new Map([["album", [...stored]], ["other", []]]);
  const state = {
    photos: photos.get("album")!,
    read: [] as string[], checks: [] as number[], sent: [] as string[], settled: [] as UploadSelection[],
    /** What goes wrong with a file; "lost" stores the photo, but its answer never arrives. */
    problems: new Map<string, "refused" | "lost">(),
    checksFail: false,
    queue: createUploadQueue({
      sizeLimit: 100,
      digest: (file) => {
        state.read.push(file.name);
        return file.text();
      },
      find: async (albumId, digests) => {
        state.checks.push(digests.length);
        await turn();
        if (state.checksFail) throw new TypeError("Failed to fetch");
        return digests.flatMap((digest) => photos.get(albumId)!.find((item) => item.digest === digest) ?? []);
      },
      upload: async ({ albumId, position: { batch, index } }, file, onSent) => {
        state.sent.push(file.name);
        const digest = await file.text();
        onSent(file.size);
        await turn();
        const problem = state.problems.get(file.name);
        if (problem === "refused") throw new Error("This photo is damaged.");
        const id = `${"1".padStart(12, "0")}${String(index).padStart(9, "0")}-${batch}`;
        const album = photos.get(albumId)!;
        if (!album.some((item) => item.id === id)) album.push({ digest, id, name: file.name, inBin: false });
        if (problem === "lost") throw new TypeError("Failed to fetch");
      },
      onChange() {},
      onSettled: (selection) => { state.settled.push(selection); },
    }),
    async finish(...selections: UploadSelection[]) {
      while (selections.some(({ counts }) => countActive(counts))) await turn();
      for (const selection of selections) {
        const counts = { ...noFiles };
        for (const stage of stages(selection)) counts[stage]++;
        assert.deepEqual(selection.counts, counts);
      }
    },
    count: (name: string) => state.photos.filter((item) => item.digest === name).length,
  };
  return state;
}

const stages = ({ items }: UploadSelection) => items.map(({ stage }) => stage);

test("a selection of 1,000 photos starts right away and is read only a little ahead of its uploads", async () => {
  const files = others(1000);
  let read = 0;
  let reading = 0;
  let checks = 0;
  let uploading = 0;
  const most = { reading: 0, uploading: 0, ahead: 0 };
  const sent: number[] = [];
  let settled = 0;
  const queue = createUploadQueue({
    // No time passes, so the number of simultaneous uploads stays as it is at first.
    limit: createUploadLimit({ now: () => 0 }),
    digest: async (file) => {
      most.reading = Math.max(most.reading, ++reading);
      await turn();
      reading--;
      most.ahead = Math.max(most.ahead, ++read - sent.length);
      return file.name;
    },
    find: async () => {
      checks++;
      await turn();
      return [];
    },
    upload: async ({ position }) => {
      if (!sent.length) assert.ok(read < 5, `${read} files were read before the first upload`);
      sent.push(position.index);
      most.uploading = Math.max(most.uploading, ++uploading);
      for (let i = 0; i < 20; i++) await turn();
      uploading--;
    },
    onChange() {},
    onSettled: () => { settled++; },
  });
  const selection = queue.add("album", files);
  while (!settled) await turn();

  assert.deepEqual(most, { reading: 1, uploading: 3, ahead: 12 });
  assert.deepEqual(sent, files.map((_, index) => index), "photos are uploaded in the order they were chosen");
  assert.ok(checks < 250, `${checks} duplicate checks`);
  assert.ok(selection.items.every(({ stage, file }) => stage === "uploaded" && !file), "uploaded files are let go");
  assert.equal(settled, 1);
});

test("duplicates of the album, its bin and the selection are set aside while the rest is uploaded", async () => {
  const { queue, sent, settled, finish, count } = gallery([known("Hill"), known("Lake", true)]);
  const selection = queue.add("album", [
    photo("Hill again.jpg", "Hill"), photo("A.jpg", "A"), photo("A next.jpg", "A"), ...others(60), photo("A far.jpg", "A"),
    photo("Lake.jpg", "Lake"), photo("Last.jpg", "Last"),
  ]);
  await finish(selection);

  const setAside = selection.items.filter(({ stage }) => stage === "duplicate");
  assert.deepEqual(setAside.map(({ name, match }) => [name, match]), [
    ["Hill again.jpg", { photo: known("Hill") }],
    ["A next.jpg", { file: "A.jpg" }],
    ["A far.jpg", { file: "A.jpg" }],
    ["Lake.jpg", { photo: known("Lake", true) }],
  ]);
  assert.deepEqual(sent, ["A.jpg", ...others(60).map(({ name }) => name), "Last.jpg"]);
  assert.equal(count("A"), 1);
  assert.deepEqual(settled, [selection], "the review is offered once, when the rest is done");
});

test("the next copy is uploaded when the first one fails", async () => {
  const { queue, problems, finish, count, sent } = gallery();
  problems.set("A.jpg", "refused");
  const selection = queue.add("album", [photo("A.jpg", "A"), photo("A next.jpg", "A"), photo("A third.jpg", "A"), ...others(40), photo("A far.jpg", "A")]);
  await finish(selection);
  const [first, next, third] = selection.items;
  const far = selection.items.at(-1)!;
  assert.deepEqual([first.stage, first.note, next.stage, third.match, far.match],
    ["failed", "This photo is damaged.", "uploaded", { file: "A next.jpg" }, { file: "A next.jpg" }]);

  problems.clear();
  queue.retry(first);
  await finish(selection);
  assert.deepEqual([first.stage, first.match, count("A")], ["duplicate", { file: "A next.jpg" }, 1], "it is a duplicate by now");

  // A copy that comes up only after the first one failed is new as well.
  problems.set("B.jpg", "refused");
  const later = queue.add("album", [photo("B.jpg", "B"), ...others(40, "More"), photo("B far.jpg", "B")]);
  await finish(later);
  assert.deepEqual([later.items[0].stage, later.items.at(-1)!.stage, count("B")], ["failed", "uploaded", 1]);
  assert.ok(sent.indexOf("B far.jpg") > sent.indexOf("More 39.jpg"));
});

test("a photo is added only once when the answer to its upload was lost", async () => {
  const state = gallery();
  const { queue, problems, finish, count, sent, photos } = state;
  problems.set("A.jpg", "lost");
  const selection = queue.add("album", [photo("A.jpg", "A"), photo("A next.jpg", "A")]);
  const [first, next] = selection.items;
  await finish(selection);
  assert.deepEqual([stages(selection), next.match], [["failed", "duplicate"], { photo: photos[0] }], "its copy is found in the album");

  problems.clear();
  queue.retry(first);
  await finish(selection);
  assert.deepEqual([first.stage, sent], ["uploaded", ["A.jpg"]], "the check already tells that it is there");

  problems.set("B.jpg", "lost");
  const second = queue.add("album", [photo("B.jpg", "B")]);
  await finish(second);
  problems.clear();
  state.checksFail = true;
  queue.retry(second.items[0]);
  await finish(second);
  assert.deepEqual([stages(second), count("B"), sent.slice(-2)], [["uploaded"], 1, ["B.jpg", "B.jpg"]]);
});

test("reviewed duplicates are skipped, or uploaded in their own place", async () => {
  const { queue, checks, problems, finish, sent, settled, photos } = gallery([known("A"), known("B"), known("C", true)]);
  const selection = queue.add("album", [photo("New.jpg"), photo("A.jpg", "A"), photo("A too.jpg", "A"), photo("B.jpg", "B"), photo("C.jpg", "C")]);
  await finish(selection);
  assert.deepEqual(stages(selection), ["uploaded", "duplicate", "duplicate", "duplicate", "duplicate"]);
  const [, a, aToo, b, c] = selection.items;
  queue.skip([b]);
  queue.skip([c], "Restored from the recycle bin");
  assert.deepEqual([b, c].map(({ stage, note, file }) => [stage, note, file]),
    [["skipped", "", undefined], ["skipped", "Restored from the recycle bin", undefined]]);

  const checked = checks.length;
  problems.set("A too.jpg", "refused");
  queue.uploadAnyway(selection.items);
  await finish(selection);
  problems.clear();
  queue.retry(aToo);
  await finish(selection);
  assert.deepEqual(stages(selection), ["uploaded", "uploaded", "uploaded", "skipped", "skipped"]);
  assert.deepEqual(sent, ["New.jpg", "A.jpg", "A too.jpg", "A too.jpg"]);
  assert.equal(checks.length, checked, "the user already decided");
  assert.deepEqual(photos.slice(-2).map(({ id }) => id.slice(12)),
    [a, aToo].map(({ position: { batch, index } }) => `00000000${index}-${batch}`));
  assert.equal(settled.length, 3);
});

test("a photo tells how much of it was sent, and each attempt starts from zero", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const busy = new Error("Busy");
  const uploads: { send: (bytes: number) => void; finish: (problem?: Error) => void }[] = [];
  const changes: string[] = [];
  const queue = createUploadQueue({
    digest: (file) => file.text(),
    find: async () => [],
    upload: (_item, _file, send) => new Promise<void>((resolve, reject) => {
      uploads.push({ send, finish: (problem) => problem ? reject(problem) : resolve() });
    }),
    isTransient: (reason) => reason === busy,
    onChange({ name, stage, sent, note }, previous) {
      if (name === "A.jpg") changes.push(`${previous} > ${stage} ${sent}${note && ` ${note}`}`);
    },
    onSettled() {},
  });
  const [first, copy] = queue.add("album", [photo("A.jpg", "1234"), photo("A copy.jpg", "1234")]).items;
  while (copy.stage !== "waiting") await turn();
  assert.deepEqual([first.size, first.sent, first.stage], [4, 0, "uploading"]);

  changes.length = 0;
  uploads[0].send(3);
  uploads[0].finish(busy);
  await turn();
  t.mock.timers.tick(500);
  await turn();
  uploads[1].send(1);
  uploads[1].send(4);
  await turn();
  assert.deepEqual([copy.stage, uploads.length], ["waiting", 2], "its copy waits until the server has stored it");
  // The same attempt sends the file once more.
  uploads[1].send(2);
  uploads[1].send(4);
  uploads[1].finish(new Error("Full"));
  while (uploads.length < 3) await turn();
  uploads[1].send(2);
  assert.deepEqual(changes, [
    "uploading > uploading 3", "uploading > ready 0 Retrying (1/2)", "ready > uploading 0 Retrying (1/2)",
    "uploading > uploading 1 Retrying (1/2)", "uploading > processing 4",
    "processing > uploading 0", "uploading > uploading 2", "uploading > processing 4", "processing > failed 0 Full",
  ]);

  uploads[2].send(3);
  queue.drop(() => true);
  uploads[2].send(4);
  uploads[2].finish();
  await turn();
  assert.deepEqual([copy.stage, copy.sent], ["uploading", 3], "nothing is told about a photo whose album is gone");
});

test("a temporary failure is tried twice more, in the same place and within the same limit", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const busy = new Error("Busy");
  const results: string[] = [];
  let allowed = 2;
  const uploads: { name: string; finish: (problem?: Error) => void }[] = [];
  const queue = createUploadQueue({
    limit: {
      get allowed() { return allowed; },
      start: () => (result) => { results.push(result); },
    },
    digest: (file) => file.text(),
    find: async () => [],
    upload: ({ name }) => new Promise<void>((resolve, reject) => {
      uploads.push({ name, finish: (problem) => problem ? reject(problem) : resolve() });
    }),
    isTransient: (reason) => reason === busy,
    onChange() {},
    onSettled() {},
  });
  const { items } = queue.add("album", ["A", "B", "C", "D"].map((name) => photo(name)));
  const [a, b, c, d] = items;
  const sent = () => uploads.map(({ name }) => name).join("");
  const wait = async (milliseconds: number) => {
    t.mock.timers.tick(milliseconds);
    await turn();
  };
  while (uploads.length < 2 || d.stage !== "ready") await turn();

  uploads[0].finish(busy);
  await turn();
  assert.deepEqual([a.stage, a.note, sent()], ["ready", "Retrying (1/2)", "AB"], "no other photo takes its place meanwhile");
  await wait(499);
  assert.equal(sent(), "AB");
  await wait(1);
  assert.deepEqual([a.stage, sent()], ["uploading", "ABA"]);

  // Its next attempt has to wait when fewer uploads are allowed by then, but no longer than the others.
  allowed = 1;
  uploads[2].finish(busy);
  await turn();
  await wait(1000);
  assert.deepEqual([a.stage, a.note, sent()], ["ready", "Retrying (2/2)", "ABA"]);
  uploads[1].finish(new Error("Damaged"));
  await turn();
  assert.deepEqual([b.stage, sent()], ["failed", "ABAA"], "a lasting failure is final");
  uploads[3].finish(busy);
  await turn();
  assert.deepEqual([a.stage, a.note, sent()], ["failed", "Busy", "ABAAC"]);

  // Whoever tries again gets all attempts again. A photo whose album is gone gets none.
  queue.retry(a);
  uploads[4].finish(busy);
  await turn();
  await wait(500);
  assert.equal(sent(), "ABAACA");
  queue.drop((item) => item === a);
  uploads[5].finish(busy);
  await turn();
  assert.deepEqual([c.stage, sent()], ["uploading", "ABAACAC"]);
  assert.deepEqual(results, ["unavailable", "rejected", "rejected", "rejected", "unavailable", "unavailable"],
    "only the first temporary failure of a photo says something about the others");
});

/** A queue with room for five uploads, where a HEIC takes four times as long as another photo. */
function busyGallery() {
  const isHeic = (name: string) => name.startsWith("HEIC");
  const uploading = new Set<string>();
  const state = {
    read: [] as string[], sent: [] as string[], checks: 0, most: { heics: 0, uploads: 0 }, settled: 0,
    queue: createUploadQueue({
      limit: { allowed: 5, start: () => () => {} },
      digest: async (file) => {
        state.read.push(file.name);
        await turn();
        return file.text();
      },
      find: async () => {
        state.checks++;
        await turn();
        return [];
      },
      upload: async ({ name }) => {
        state.sent.push(name);
        uploading.add(name);
        state.most.heics = Math.max(state.most.heics, [...uploading].filter(isHeic).length);
        state.most.uploads = Math.max(state.most.uploads, uploading.size);
        for (let i = 0; i < (isHeic(name) ? 80 : 20); i++) await turn();
        uploading.delete(name);
      },
      onChange() {},
      onSettled: () => { state.settled++; },
    }),
  };
  return state;
}

test("HEIC photos upload one at a time, and the others go past those that wait", async () => {
  const site = busyGallery();
  const names = (files: readonly File[]) => files.map(({ name }) => name);
  const first = heics(30);
  const mixed = [...others(20), ...heics(5, "HEIC again"), ...others(20, "Another")];
  site.queue.add("album", first);
  site.queue.add("other", mixed);
  while (site.settled < 2) await turn();
  assert.deepEqual(site.most, { heics: 1, uploads: 5 });

  const isHeic = (name: string) => name.startsWith("HEIC");
  assert.deepEqual(site.sent.filter(isHeic), names([...first, ...mixed]).filter(isHeic), "in the order they were chosen");
  assert.deepEqual(site.sent.filter((name) => !isHeic(name)), names(mixed).filter((name) => !isHeic(name)));
  // Four at a time, the 40 others take as long as two or three HEIC photos.
  assert.ok(site.sent.indexOf("Another 19.jpg") < site.sent.indexOf("HEIC 4.jpg"), site.sent.join());
});

test("a selection of only HEIC photos is not read long before its turn", async () => {
  const site = busyGallery();
  site.queue.add("album", heics(40));
  let ahead = 0;
  while (!site.settled) {
    await turn();
    ahead = Math.max(ahead, site.read.length - site.sent.length);
  }
  assert.equal(site.sent.length, 40);
  assert.deepEqual(site.most, { heics: 1, uploads: 1 });
  assert.ok(ahead <= 12, `${ahead} files were read ahead`);
  assert.ok(site.checks < 20, `${site.checks} duplicate checks`);
});

test("a HEIC that will be tried again still counts as the one that uploads", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const sent: string[] = [];
  let busy = true;
  const queue = createUploadQueue({
    digest: (file) => file.text(),
    find: async () => [],
    upload: async ({ name }) => {
      sent.push(name);
      if (busy) throw new Error("Busy");
    },
    isTransient: () => true,
    onChange() {},
    onSettled() {},
  });
  const carryOn = async () => {
    for (let i = 0; i < 50; i++) await turn();
  };
  queue.add("album", [...heics(2), photo("Other.jpg")]);
  await carryOn();
  assert.deepEqual(sent, ["HEIC 0.jpg", "Other.jpg"]);
  busy = false;
  t.mock.timers.tick(500);
  await carryOn();
  assert.deepEqual(sent, ["HEIC 0.jpg", "Other.jpg", "HEIC 0.jpg", "Other.jpg", "HEIC 1.jpg"]);
});

test("a failed duplicate check does not stop uploads", async () => {
  const state = gallery([known("A")]);
  state.checksFail = true;
  const selection = state.queue.add("album", [photo("A.jpg", "A"), photo("B.jpg", "B"), photo("B too.jpg", "B")]);
  await state.finish(selection);
  assert.deepEqual(stages(selection), ["uploaded", "uploaded", "duplicate"], "copies within the selection are still known");
});

test("files over the size limit fail unread", async () => {
  const { queue, read, sent, settled, finish } = gallery();
  const large = photo("Large.jpg", "x".repeat(101));
  const selection = queue.add("album", [large, photo("Small.jpg")]);
  assert.deepEqual([selection.items[0].stage, selection.items[0].note], ["failed", "Photos must be at most 0.0001 MB."]);
  await finish(selection);
  queue.retry(selection.items[0]);
  const alone = queue.add("album", [large]);
  await turn();
  assert.deepEqual([stages(selection), stages(alone)], [["failed", "uploaded"], ["failed"]]);
  assert.deepEqual([read, sent, settled], [["Small.jpg"], ["Small.jpg"], [selection, alone]]);
});

test("photos added during an import join the queue, with a review of their own", async () => {
  const { queue, problems, sent, settled, finish, count } = gallery([known("Old")]);
  problems.set("Broken.jpg", "refused");
  const first = queue.add("album", [photo("Broken.jpg"), ...others(30), photo("Old.jpg", "Old"), photo("Shared.jpg", "Shared")]);
  while (sent.length < 5) await turn();
  const second = queue.add("album", [photo("Shared too.jpg", "Shared"), photo("Old too.jpg", "Old"), photo("New.jpg")]);
  const elsewhere = queue.add("other", [photo("Shared.jpg", "Shared"), photo("Old.jpg", "Old")]);
  problems.clear();
  queue.retry(first.items[0]);
  await finish(first, second, elsewhere);

  assert.ok(sent.lastIndexOf("Broken.jpg") < 20, "a retry does not wait for everything that is queued");
  assert.deepEqual(sent.slice(-4), ["Shared.jpg", "New.jpg", "Shared.jpg", "Old.jpg"], "albums are compared separately");
  assert.deepEqual(second.items.map(({ stage, match }) => [stage, match]),
    [["duplicate", { file: "Shared.jpg" }], ["duplicate", { photo: known("Old") }], ["uploaded", undefined]]);
  assert.equal(count("Shared"), 1);
  assert.deepEqual(settled, [first, second, elsewhere]);
});

test("nothing more happens to files whose album is gone", async () => {
  const { queue, read, sent, settled, finish } = gallery();
  const gone = queue.add("other", others(50));
  const kept = queue.add("album", [photo("Kept.jpg")]);
  while (!sent.length) await turn();
  queue.drop(({ albumId }) => albumId === "other");
  const before = read.length;
  await finish(kept);
  assert.deepEqual([read.length - before, sent.at(-1), settled], [1, "Kept.jpg", [kept]]);
  assert.ok(gone.items.every(({ stage }) => stage !== "failed"));
});
