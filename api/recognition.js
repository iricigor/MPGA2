const { randomUUID } = require("node:crypto");
const { ApiError, partitionKey, personPrefix, faceTagPrefix, photoKey, photoPrefix: photosPrefix } = require("./gallery");
const { allowed, listRows, withPrefix, retryConflict } = require("./photos");
const { editOf, faceAreas } = require("./edits");
const { areaInput, areaOf, collect, conflict, ignore, isUuid, maxTags, nameInput, readPeople, readTags, visibleTags } = require("./faces");
const { connections, joinInput, mayChange } = require("./connections");

/**
 * Face recognition, which an Admin can turn on for an album. The devices of its members find the
 * faces and calculate the face data; this service only stores the results and never sees a photo
 * being recognized. Face data stays in its album, is given only to Admins and Contributors, and
 * must never reach the log. Only the device of someone who may read several albums compares them.
 *
 * `d!!{albumId}` exists while recognition is on or its data is being removed. Every scan changes this
 * row, so that no face data can arrive once the removal has begun.
 * `d!{albumId}!{photoId}!scan` marks a scanned photo, and each of its faces has a row next to it.
 *
 * Confirmed tags alone decide who is on a photo; see faces.js. A face counts as named when such a tag
 * covers it, no matter whether somebody drew the area by hand or confirmed a suggestion. Suggestions
 * are not stored: every device calculates the same ones from the face data. A face only remembers
 * who it is not (`rejected`), so that a rejected suggestion does not come back. That can also be a
 * person of another album, as `{albumId}!{personId}`.
 *
 * Devices scan the unedited photo, and the rows keep areas of it, as those of tags do; see faces.js.
 * An edit therefore needs no new scan. Only the answers turn the areas into those of the photo that
 * members see, where an area of null stands for a face that was cropped out.
 */

/**
 * Stands for the two models and for every step that prepares a photo for them. Face data of different
 * versions cannot be compared. The website (src/recognition/models.ts) and the app name the same one;
 * recognition/tests/expected.json, which the tests of all three read, keeps them in step.
 */
const version = "yunet-2026may.sface-2021dec.1";

/** Together with the lock and the marker, one transaction of at most 100 changes stores a photo. */
const maxFaces = 90;
/** At most this many faces are named or rejected per request. */
const maxSelection = 50;
/** More rejections than people an album could reasonably have, and they fit in one table value. */
const maxRejected = 200;
/** A drawn area is usually larger than the found one, so a moderate overlap is enough. */
const minOverlap = 0.2;

const switchPrefix = "d!!";
const switchKey = (albumId) => switchPrefix + albumId;
const albumPrefix = (albumId) => `d!${albumId}!`;
const photoPrefix = (albumId, photoId) => `${albumPrefix(albumId)}${photoId}!`;
const isFace = ({ kind }) => kind === "face-data";
const isScan = ({ kind }) => kind === "face-scan";
const off = () => new ApiError(409, "Face recognition is turned off for this album.", undefined, "recognition_off");

const describeRecognition = (album) => ({ version, on: Boolean(album.recognition) });

function requireVersion(value) {
  if (value !== version) {
    throw new ApiError(409, "This version of face recognition is not supported. Reload the page or update the app.", "version", "recognition_version");
  }
}

function overlap(a, b) {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (width <= 0 || height <= 0) return 0;
  return width * height / (a.width * a.height + b.width * b.height - width * height);
}

/** Finds the tag that names each face of one photo: the best overlaps first, and every tag names one face. */
function matchTags(faces, tags) {
  const pairs = faces.flatMap((face) => tags.filter(areaOf).map((tag) => ({ face, tag, value: overlap(face, tag) })))
    .filter(({ value }) => value >= minOverlap)
    .sort((a, b) => b.value - a.value || (a.face.id + a.tag.id < b.face.id + b.tag.id ? -1 : 1));
  const matches = new Map();
  const used = new Set();
  for (const { face, tag } of pairs) {
    if (matches.has(face.id) || used.has(tag.id)) continue;
    matches.set(face.id, tag);
    used.add(tag.id);
  }
  return matches;
}

const readFaces = (table, albumId, photoId) => collect(listRows(table, withPrefix(photoPrefix(albumId, photoId))));
const rejectedBy = (face) => JSON.parse(face.rejected || "[]");
/** `personId`, or `albumId!personId` for somebody of another album. */
const reject = (face, personId) => JSON.stringify([...rejectedBy(face).filter((id) => id !== personId), personId].slice(-maxRejected));

/** Runs the action for all items, a few at a time, and keeps the order of the results. */
async function mapSome(items, action, workers = 10) {
  const results = [];
  let next = 0;
  await Promise.all(Array.from({ length: workers }, async () => {
    while (next < items.length) { const index = next++; results[index] = await action(items[index]); }
  }));
  return results;
}

/** Deletes rows in transactions, because an album can have thousands of faces. Returns false if time ran out. */
async function removeFaces(table, filter, deadline = Infinity) {
  const pages = listRows(table, filter).byPage({ maxPageSize: 100 });
  async function worker() {
    for (;;) {
      if (Date.now() > deadline) return false;
      const { done, value } = await pages.next();
      if (done) return true;
      if (!value.length) continue;
      await table.submitTransaction(value.map(({ rowKey }) => ["delete", { partitionKey, rowKey }])).catch(async (error) => {
        // Another removal was faster with one of the rows.
        ignore(404)(error);
        for (const { rowKey } of value) await table.deleteEntity(partitionKey, rowKey).catch(ignore(404));
      });
    }
  }
  return (await Promise.all(Array.from({ length: 4 }, worker))).every(Boolean);
}

const readSwitch = (table, albumId) => table.getEntity(partitionKey, switchKey(albumId))
  .catch((error) => { ignore(404)(error); return undefined; });

/**
 * Deletes the face data of an album whose recognition was turned off. Returns false if time ran out.
 * Another request can finish the same removal first and turn recognition on again. Its data must stay,
 * so every step also requires that the switch is unchanged, as a scan does.
 */
async function finishRemoval(table, albumId, deadline = Infinity) {
  while (Date.now() <= deadline) {
    const row = await readSwitch(table, albumId);
    if (row?.state !== "removing") return true;
    let faces = [];
    for await (const page of listRows(table, withPrefix(albumPrefix(albumId))).byPage({ maxPageSize: 99 })) {
      faces = page;
      if (faces.length) break;
    }
    const step = faces.length
      ? table.submitTransaction([["update", { partitionKey, rowKey: row.rowKey }, "Merge", { etag: row.etag }],
        ...faces.map(({ rowKey }) => ["delete", { partitionKey, rowKey }])])
      : table.deleteEntity(partitionKey, row.rowKey, { etag: row.etag });
    await step.catch(ignore(404, 409, 412));
  }
  return false;
}

/** For photos that are deleted for good or moved to another album. */
const forgetPhoto = (table, albumId, photoId) => removeFaces(table, withPrefix(photoPrefix(albumId, photoId)));

/** For an album that is being deleted. Without the first row, no scan can add another. Returns false if time ran out. */
async function forgetAlbum(table, albumId, deadline) {
  await table.deleteEntity(partitionKey, switchKey(albumId)).catch(ignore(404));
  return removeFaces(table, withPrefix(albumPrefix(albumId)), deadline);
}

/** The face that is named by this tag, among all tags of its photo. */
async function taggedFace(table, tag, tags) {
  if (!areaOf(tag)) return undefined;
  const faces = (await readFaces(table, tag.albumId, tag.photoId)).filter(isFace);
  if (!faces.length) return undefined;
  const matches = matchTags(faces, tags.filter(({ albumId, photoId, personId, state }) =>
    albumId === tag.albumId && photoId === tag.photoId && personId && state === "confirmed"));
  return faces.find(({ id }) => matches.get(id)?.id === tag.id);
}

/** Deletes the data of the face that this tag names, because its person is deleted. */
async function forgetTagged(table, tag, tags) {
  const face = await taggedFace(table, tag, tags);
  if (face) await table.deleteEntity(partitionKey, face.rowKey).catch(ignore(404));
}

/** Remembers that the face is not this person, when somebody removes or corrects a name. */
async function rejectTagged(table, tag, tags, personId) {
  const face = await taggedFace(table, tag, tags);
  if (!face) return;
  await table.updateEntity({ partitionKey, rowKey: face.rowKey, rejected: reject(face, personId) }, "Merge", { etag: face.etag })
    // A lost rejection only means that the suggestion appears once more.
    .catch(ignore(404, 412));
}

function scanInput({ version: value, faces, ...rest }) {
  requireVersion(value);
  if (!Array.isArray(faces) || faces.length > maxFaces || Object.keys(rest).length) {
    throw new ApiError(400, `Supply only a version and up to ${maxFaces} faces.`, "faces");
  }
  return faces.map((face) => {
    const { data, area, ...rest } = face && typeof face === "object" ? face : {};
    const numbers = typeof data === "string" && /^[A-Za-z0-9+/]{171}=$/.test(data) ? new Int8Array(Buffer.from(data, "base64")) : [];
    // The largest of the 128 numbers is always scaled to 127, so that every device stores the same.
    if (numbers.length !== 128 || Math.max(...numbers.map(Math.abs)) !== 127 || Object.keys(rest).length) {
      throw new ApiError(400, "Supply each face with its area and face data.", "faces");
    }
    return { ...areaInput(area), data };
  });
}

function selectionInput(faces) {
  const valid = Array.isArray(faces) && faces.length && faces.length <= maxSelection &&
    faces.every((face) => face && isUuid(face.id) && typeof face.photoId === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(face.photoId) &&
      Object.keys(face).length === 2) && new Set(faces.map(({ id }) => id)).size === faces.length;
  if (!valid) throw new ApiError(400, `Supply between 1 and ${maxSelection} different faces, each with its id and photoId.`, "faces");
  return faces;
}

/**
 * Finds who a face was said not to be. People of other albums count only for callers who may change that album,
 * since only they get these suggestions.
 */
async function rejectedPeople(table, faces, people, identity, { liveAlbum, memberFor }) {
  const others = new Set(faces.flatMap((face) => rejectedBy(face).filter((id) => id.includes("!")).map((id) => id.split("!")[0])));
  const known = new Map(await mapSome([...others], async (albumId) => {
    const album = await liveAlbum(albumId);
    const member = album && await memberFor(album, identity);
    return [albumId, mayChange({ member }) ? await readPeople(table, albumId) : undefined];
  }));
  return (id) => {
    const [albumId, personId] = id.split("!");
    return (personId ? known.get(albumId)?.live(personId) : people.live(id))?.id;
  };
}

async function describePhoto(photo, faces, tags, rejected) {
  const { shown } = await faceAreas(photo);
  const matches = matchTags(faces, tags.map(({ row }) => row));
  const owner = new Map(tags.map(({ row, person }) => [row.id, person.id]));
  return { photoId: photo.id, editVersion: editOf(photo).editVersion, faces: faces.map((face) => ({
    id: face.id, area: shown(areaOf(face)), data: face.data, personId: owner.get(matches.get(face.id)?.id) ?? null,
    rejected: [...new Set(rejectedBy(face).map(rejected).filter(Boolean))],
  })) };
}

/** The scanned photos in the order of their IDs, as many as fit in one answer. */
async function readPage(table, albumId, after, identity, services) {
  const start = after ? `${photoPrefix(albumId, after)}~` : albumPrefix(albumId);
  const pages = listRows(table, `RowKey ge '${start}' and RowKey lt '${albumPrefix(albumId)}~'`).byPage({ maxPageSize: 1000 });
  const rows = [];
  let more = false;
  for await (const page of pages) {
    rows.push(...page);
    more = Boolean(page.continuationToken);
    // Enough for several complete photos.
    if (rows.length >= maxFaces * 5) break;
  }
  if (more) {
    const cut = rows.at(-1).photoId;
    while (rows.at(-1).photoId === cut) rows.pop();
  }
  const people = await readPeople(table, albumId);
  const list = people.list().map(({ id, name }) => ({ id, name }));
  if (!rows.length) return { items: [], people: list, next: null };
  const [first, last] = [rows[0].photoId, rows.at(-1).photoId];
  const [photos, tags] = await Promise.all([
    collect(listRows(table, `RowKey ge '${photoKey(albumId, first)}' and RowKey le '${photoKey(albumId, last)}' and state eq 'ready'`)),
    collect(listRows(table, `RowKey ge '${faceTagPrefix(albumId, first)}' and RowKey lt '${faceTagPrefix(albumId, last)}~'`)),
  ]);
  const current = Map.groupBy(rows.filter((row) => row.version === version), ({ photoId }) => photoId);
  const named = Map.groupBy(visibleTags(tags, people), ({ row }) => row.photoId);
  const rejected = await rejectedPeople(table, rows.filter(isFace), people, identity, services);
  const items = await Promise.all(photos.filter(({ id }) => current.get(id)?.some(isScan))
    .map((photo) => describePhoto(photo, current.get(photo.id).filter(isFace), named.get(photo.id) ?? [], rejected)));
  return { items, people: list, next: more ? last : null };
}

/** Only an Admin decides whether an album uses recognition. Its data is for Admins and Contributors. */
async function recognitionRoute(request, identity, { table, access, guard, readyPhoto, findPhoto, deletionRule, liveAlbum, memberFor, body, albumDto }) {
  const { albumId, recordId, variant } = request.params;
  const { method } = request;
  await access(albumId, identity, allowed);
  const currentAlbum = async () => {
    const { album, member } = await access(albumId, identity);
    return albumDto(album, member);
  };
  /** One of the rows was deleted since it was read. Reading everything again tells what happened. */
  const startOver = (error) => { throw error.statusCode === 404 ? conflict() : error; };
  async function authorize() {
    const { album, member } = await access(albumId, identity, allowed);
    if (!album.recognition) throw off();
    return { album, member };
  }

  if (!recordId && !variant && method === "PUT") {
    await access(albumId, identity, ["Admin"]);
    const { enabled, version: value, ...rest } = await body(request);
    if (typeof enabled !== "boolean" || Object.keys(rest).length) throw new ApiError(400, "Supply whether recognition is enabled, and its version.", "enabled");
    if (enabled) requireVersion(value);
    let cleanupPending = false;
    await retryConflict(async () => {
      const { album } = await access(albumId, identity, ["Admin"]);
      const row = await readSwitch(table, albumId);
      if (enabled) {
        if (row?.state === "on") return;
        if (row && !await finishRemoval(table, albumId, Date.now() + 6000)) {
          throw new ApiError(409, "The earlier face data is still being deleted. Please try again in a few minutes.", undefined, "recognition_removing");
        }
        await table.submitTransaction([guard({ ...album, recognition: true }),
          ["create", { partitionKey, rowKey: switchKey(albumId), kind: "recognition", albumId, state: "on" }]]);
      } else if (row?.state === "on") {
        await table.submitTransaction([guard({ ...album, recognition: false }),
          ["update", { partitionKey, rowKey: switchKey(albumId), kind: "recognition", albumId, state: "removing" }, "Replace", { etag: row.etag }]]);
      }
    });
    if (!enabled) {
      // Stay within the request limit; the hourly sweep removes the rest.
      cleanupPending = !await finishRemoval(table, albumId, Date.now() + 6000).catch(() => false);
    }
    return { cleanupPending, album: await currentAlbum() };
  }

  if (!recordId && !variant && method === "GET") {
    await authorize();
    const after = new URL(request.url).searchParams.get("after");
    if (after && !/^[a-zA-Z0-9_-]{1,100}$/.test(after)) throw new ApiError(400, "Invalid record ID.");
    return readPage(table, albumId, after, identity, { liveAlbum, memberFor });
  }

  if (variant === "pending" && method === "GET") {
    const { member } = await authorize();
    const [photos, scans] = await Promise.all([
      collect(listRows(table, `${withPrefix(photosPrefix(albumId))} and state eq 'ready'`)),
      collect(listRows(table, `${withPrefix(albumPrefix(albumId))} and kind eq 'face-scan' and version eq '${version}'`)),
    ]);
    const scanned = new Set(scans.map(({ photoId }) => photoId));
    const mayScan = deletionRule(albumId, member, identity);
    const items = [];
    for (const photo of photos) if (!scanned.has(photo.id) && await mayScan(photo)) items.push(photo.id);
    return { items };
  }

  if (recordId && !variant && method === "PUT") {
    const photoId = recordId;
    async function authorizePhoto() {
      const { member } = await authorize();
      const photo = await readyPhoto(albumId, photoId);
      if (!photo) throw new ApiError(404, "Photo not found.");
      if (!await deletionRule(albumId, member, identity)(photo)) throw new ApiError(403, "Contributors can scan only photos they uploaded.");
    }
    await authorizePhoto();
    const faces = scanInput(await body(request, 65_536));
    await retryConflict(async () => {
      await authorizePhoto();
      const [lock, stored] = await Promise.all([readSwitch(table, albumId), readFaces(table, albumId, photoId)]);
      if (lock?.state !== "on") throw off();
      // Another device was faster, or the request is repeated after a lost response.
      if (stored.some((row) => isScan(row) && row.version === version)) return;
      const place = { partitionKey, albumId, photoId, version };
      // Rejections survive a scan with a newer version.
      const previous = matchTags(faces.map((face, index) => ({ ...face, id: index })), stored.filter(isFace));
      const created = faces.map((face, index) => {
        const id = randomUUID();
        const { rejected } = previous.get(index) ?? {};
        return ["create", { ...place, rowKey: photoPrefix(albumId, photoId) + id, kind: "face-data", id, ...face, ...(rejected ? { rejected } : {}) }];
      });
      const old = stored.filter(isFace).map(({ rowKey }) => ["delete", { partitionKey, rowKey }]);
      if (old.length + created.length > 98) await table.submitTransaction(old.splice(0));
      await table.submitTransaction([
        ["update", { partitionKey, rowKey: lock.rowKey }, "Merge", { etag: lock.etag }],
        ["upsert", { ...place, rowKey: `${photoPrefix(albumId, photoId)}scan`, kind: "face-scan" }, "Replace"],
        ...old, ...created,
      ]).catch(startOver);
    });
    // A permanent deletion that began after the check above may already have looked for these rows.
    const photo = await findPhoto(albumId, photoId);
    if (!["ready", "binned"].includes(photo?.state)) {
      await forgetPhoto(table, albumId, photoId);
      throw new ApiError(404, "Photo not found.");
    }
    const [people, tags, rows] = await Promise.all([readPeople(table, albumId), readTags(table, albumId, photoId), readFaces(table, albumId, photoId)]);
    return describePhoto(photo, rows.filter(isFace), visibleTags(tags, people),
      await rejectedPeople(table, rows, people, identity, { liveAlbum, memberFor }));
  }

  /** Reads the chosen faces with their photos. The result of each face says why it was skipped. */
  async function readSelection(selection, results) {
    const photos = new Map(await mapSome([...new Set(selection.map(({ photoId }) => photoId))], async (photoId) => {
      const photo = await readyPhoto(albumId, photoId);
      if (!photo) return [photoId, { reason: "gone" }];
      const [faces, tags] = await Promise.all([readFaces(table, albumId, photoId), readTags(table, albumId, photoId)]);
      return [photoId, { faces: faces.filter((row) => isFace(row) && row.version === version), tags }];
    }));
    results.clear();
    const found = [];
    for (const { photoId, id } of selection) {
      const { reason, faces, tags } = photos.get(photoId);
      const face = faces?.find((row) => row.id === id);
      if (face) found.push({ face, faces, tags });
      else results.set(id, { status: "skipped", reason: reason ?? "gone" });
    }
    return found;
  }
  const answer = async (selection, results, rest = {}) => ({
    items: selection.map(({ photoId, id }) => ({ photoId, id, ...results.get(id) })), ...rest, album: await currentAlbum(),
  });

  if (variant === "names" && method === "POST") {
    await authorize();
    const { name: nameValue, faces, ...rest } = await body(request);
    if (Object.keys(rest).length) throw new ApiError(400, "Supply only a name and faces.");
    const name = nameInput(nameValue);
    const selection = selectionInput(faces);
    const results = new Map();
    const created = new Map();
    let personId;
    await retryConflict(async () => {
      const { album } = await authorize();
      const people = await readPeople(table, albumId);
      const found = await readSelection(selection, results);
      created.clear();
      const person = people.named(name);
      personId = person?.id ?? randomUUID();
      const now = new Date().toISOString();
      const changes = [];
      const used = new Set();
      for (const { face, faces, tags } of found) {
        const visible = visibleTags(tags, people);
        const owner = visible.find(({ row }) => row.id === matchTags(faces, visible.map(({ row }) => row)).get(face.id)?.id)?.person;
        const added = created.get(face.photoId)?.length ?? 0;
        // Never replace a name that somebody gave this face.
        if (owner) results.set(face.id, owner.id === personId ? { status: "named" } : { status: "skipped", reason: "taken" });
        else if (tags.length + added >= maxTags) results.set(face.id, { status: "skipped", reason: "full" });
        else {
          // Someone who was only mentioned gets the area, like in faces.js.
          const mention = visible.find(({ row, person, area }) => person.id === personId && !area && !used.has(row.id))?.row;
          if (mention) {
            used.add(mention.id);
            changes.push(["update", { partitionKey, rowKey: mention.rowKey, ...areaOf(face) }, "Merge", { etag: mention.etag }]);
          } else {
            const id = randomUUID();
            const rowKey = faceTagPrefix(albumId, face.photoId) + id;
            created.set(face.photoId, [...created.get(face.photoId) ?? [], rowKey]);
            changes.push(["create", { partitionKey, rowKey, kind: "face", albumId, photoId: face.photoId, id, personId, ...areaOf(face),
              source: "recognition", state: "confirmed", createdAt: now }]);
          }
          results.set(face.id, { status: "named" });
        }
      }
      if (!changes.length) return;
      // The first change protects a person who is removed or merged at this moment, or keeps a new name unique.
      await table.submitTransaction([...(person
        ? [["update", { partitionKey, rowKey: person.rowKey }, "Merge", { etag: person.etag }]]
        : [guard(album), ["create", { partitionKey, rowKey: personPrefix(albumId) + personId, kind: "person", albumId, id: personId, name, createdAt: now }]]),
      ...changes]).catch(startOver);
    });
    // A permanent deletion that began meanwhile may already have looked for the new tags.
    await mapSome([...created], async ([photoId, keys]) => {
      if (["ready", "binned"].includes((await findPhoto(albumId, photoId))?.state)) return;
      for (const key of keys) await table.deleteEntity(partitionKey, key).catch(ignore(404));
      for (const face of selection) if (face.photoId === photoId) results.set(face.id, { status: "skipped", reason: "gone" });
    });
    const person = (await readPeople(table, albumId)).live(personId);
    return answer(selection, results, { person: person ? { id: person.id, name: person.name } : null });
  }

  if (variant === "rejections" && method === "POST") {
    await authorize();
    const { personId, albumId: otherId = albumId, faces, ...rest } = await body(request);
    if (!isUuid(personId) || Object.keys(rest).length) throw new ApiError(400, "Supply only a personId and faces, and the albumId of a person in another album.", "personId");
    const other = otherId === albumId ? undefined : joinInput({ albumId: otherId, personId }, albumId);
    const selection = selectionInput(faces);
    const results = new Map();
    await retryConflict(async () => {
      await authorize();
      const person = other ? await connections(identity, { table, liveAlbum, memberFor, guard }).chosen(other)
        : (await readPeople(table, albumId)).live(personId);
      if (!person) throw new ApiError(404, "This person is no longer in the album.");
      const rejectedId = other ? `${other.albumId}!${person.id}` : person.id;
      const found = await readSelection(selection, results);
      for (const { face } of found) results.set(face.id, { status: "rejected" });
      if (found.length) {
        await table.submitTransaction(found.map(({ face }) =>
          ["update", { partitionKey, rowKey: face.rowKey, rejected: reject(face, rejectedId) }, "Merge", { etag: face.etag }])).catch(startOver);
      }
    });
    return answer(selection, results);
  }
  throw new ApiError(405, "This method or route is not supported.");
}

/** Finishes interrupted removals, and deletes the face data of photos that no longer exist. */
async function sweepRecognition(table, attempt) {
  const rows = await collect(listRows(table, withPrefix(switchPrefix)));
  for (const { albumId, state } of rows) {
    if (state !== "on") { await attempt(() => finishRemoval(table, albumId)); continue; }
    await attempt(async () => {
      // The scans first: a photo always exists before its scan.
      const scans = await collect(listRows(table, `${withPrefix(albumPrefix(albumId))} and kind eq 'face-scan'`));
      const photos = new Set();
      const kept = `(state eq 'ready' or state eq 'binned')`;
      for await (const { id } of listRows(table, `${withPrefix(photosPrefix(albumId))} and ${kept}`)) photos.add(id);
      for (const { photoId } of scans) if (!photos.has(photoId)) await attempt(() => forgetPhoto(table, albumId, photoId));
    });
  }
}

module.exports = {
  describeRecognition, forgetAlbum, forgetPhoto, forgetTagged, recognitionRoute, rejectTagged, sweepRecognition, version,
};
