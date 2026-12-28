const { randomUUID } = require("node:crypto");
const { ApiError, partitionKey, personPrefix, faceTagPrefix, photoPrefix } = require("./gallery");
const { listRows, withPrefix, retryConflict } = require("./photos");
const { faceAreas } = require("./edits");

/**
 * People who are tagged in the photos of one album. They are only names: nothing links them to
 * members, accounts or people of other albums.
 *
 * A person has a row of its own, and so has every tag. A tag keeps the ID of its person, so that
 * renaming one row renames the person everywhere. Merging replaces a person with a reference to the
 * other one (`mergedInto`), which is one write no matter how many photos are affected.
 *
 * The stored area of a tag is relative to the unedited photo, after the rotation in its EXIF data:
 * x and y are the left and top edge, and all four values are fractions between 0 and 1 of the
 * upright width or height. Editing a photo never changes them, so they are right again after a
 * revert. Clients read and write areas relative to the picture that members see; `faceAreas` in
 * edits.js converts them. A tag whose face was cropped out has no area for clients and is `hidden`.
 *
 * `source` is "manual", or "recognition" if somebody confirmed a suggestion; see recognition.js. Every
 * tag here is "confirmed", and reads skip tags that are not confirmed or have no person.
 */

/** What the album announces to clients. */
const faceOptions = { nameLength: 80 };

/** Enough for a group photo, and it keeps the answer for one photo small. */
const maxTags = 100;
/** Smaller areas are accidents, and nobody could select them again. */
const minSide = 0.005;

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;
const isUuid = (value) => typeof value === "string" && uuid.test(value);
/** The same name in another case or with other spaces is the same person. */
const nameKey = (name) => name.normalize("NFC").toLowerCase();
/** Makes retryConflict start over with fresh data. */
const conflict = () => Object.assign(new Error("The person changed meanwhile."), { statusCode: 412 });
const ignore = (...statuses) => (error) => { if (!statuses.includes(error.statusCode)) throw error; };

function nameInput(input) {
  const name = typeof input === "string" ? input.normalize("NFC").replace(/\s+/g, " ").trim() : "";
  if (!name || name.length > faceOptions.nameLength || /[\p{Cc}\p{Cf}]/u.test(name.replace(/[\u200c\u200d]/g, ""))) {
    throw new ApiError(400, `Enter a name of up to ${faceOptions.nameLength} characters.`, "name");
  }
  return name;
}

function areaInput(input) {
  const sides = ["x", "y", "width", "height"];
  const valid = input && typeof input === "object" && !Array.isArray(input) && Object.keys(input).length === 4 &&
    sides.every((side) => Number.isFinite(input[side]) && input[side] >= 0 && input[side] <= 1) &&
    input.width >= minSide && input.height >= minSide &&
    // Clients calculate with rounded pixels, so allow a tiny excess and cut it off below.
    input.x + input.width <= 1.001 && input.y + input.height <= 1.001;
  if (!valid) throw new ApiError(400, "Supply an area inside the photo, as x, y, width and height between 0 and 1.", "area");
  const round = (value) => Math.round(value * 100_000) / 100_000;
  const x = round(input.x);
  const y = round(input.y);
  return { x, y, width: round(Math.min(input.width, 1 - x)), height: round(Math.min(input.height, 1 - y)) };
}

const areaOf = ({ x, y, width, height }) => width ? { x, y, width, height } : null;
const sameArea = (a, b) => a === b || Boolean(a && b) && ["x", "y", "width", "height"].every((side) => a[side] === b[side]);

async function collect(rows) {
  const items = [];
  for await (const row of rows) items.push(row);
  return items;
}

/** Everybody who was ever tagged in an album, including people who were merged or are being deleted. */
function peopleIndex(rows) {
  const people = new Map(rows.map((row) => [row.id, row]));
  /** Follows merges to the person's own row. */
  function resolve(id) {
    const visited = new Set();
    let person = people.get(id);
    while (person?.mergedInto && !visited.has(person.id)) {
      visited.add(person.id);
      person = people.get(person.mergedInto);
    }
    return person?.mergedInto ? undefined : person;
  }
  const isLive = (person) => Boolean(person?.name) && !person.state;
  return {
    all: people,
    resolve,
    live: (id) => { const person = resolve(id); return isLive(person) ? person : undefined; },
    named: (name) => rows.find((person) => isLive(person) && nameKey(person.name) === nameKey(name)),
    list: () => rows.filter(isLive),
    /** The rows of people who were merged into this one. */
    aliases: (id) => rows.filter((row) => row.mergedInto && resolve(row.id)?.id === id),
  };
}

const readPeople = async (table, albumId) => peopleIndex(await collect(listRows(table, withPrefix(personPrefix(albumId)))));
const readTags = (table, albumId, photoId) =>
  collect(listRows(table, withPrefix(photoId ? faceTagPrefix(albumId, photoId) : `t!${albumId}!`)));

/** The confirmed tags with their person. A person marked with an area needs no second mention without one. */
function visibleTags(rows, people) {
  const tags = rows.filter((row) => row.personId && row.state === "confirmed")
    .map((row) => ({ row, person: people.live(row.personId), area: areaOf(row) }))
    .filter(({ person }) => person)
    .sort((a, b) => a.row.createdAt.localeCompare(b.row.createdAt) || a.row.id.localeCompare(b.row.id));
  const place = ({ row, person }) => `${row.photoId}!${person.id}`;
  const marked = new Set(tags.filter(({ area }) => area).map(place));
  return tags.filter((tag) => {
    if (tag.area) return true;
    if (marked.has(place(tag))) return false;
    marked.add(place(tag));
    return true;
  });
}

/**
 * The people of each photo in an album, for the search; only one of them when asked for.
 * This includes photos that are not on show. The caller checks the membership.
 */
async function peopleByPhoto(table, albumId, personId) {
  const people = await readPeople(table, albumId);
  const person = people.live(personId);
  const photos = new Map();
  if (personId ? !person : !people.list().length) return photos;
  for (const { row: { photoId }, person: { id, name } } of visibleTags(await readTags(table, albumId), people)) {
    if (person && person.id !== id) continue;
    if (!photos.has(photoId)) photos.set(photoId, []);
    photos.get(photoId).push({ id, name });
  }
  return photos;
}

const removeRow = (table, row) => table.deleteEntity(partitionKey, row.rowKey, { etag: row.etag });

/** People exist only through their tags. The ETag protects a person who is tagged at this moment. */
async function removeUnused(table, albumId, personIds) {
  if (!personIds.size) return;
  const people = await readPeople(table, albumId);
  // Read after the people: whoever adds a tag writes the tag first and the person's row after it.
  const used = new Set((await readTags(table, albumId)).map(({ personId }) => people.resolve(personId)?.id));
  for (const person of new Set([...personIds].map(people.resolve))) {
    if (!person || used.has(person.id)) continue;
    try {
      await removeRow(table, person);
      for (const alias of people.aliases(person.id)) await removeRow(table, alias).catch(ignore(404, 412));
    } catch (error) { ignore(404, 412)(error); }
  }
}

/** Removes the tags of a person who is marked as deleted, then the person. Returns false if time ran out. */
async function finishPerson(table, albumId, personId, deadline) {
  const people = await readPeople(table, albumId);
  const all = await readTags(table, albumId);
  const tags = all.filter((tag) => tag.personId && people.resolve(tag.personId)?.id === personId);
  let complete = true;
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (tags.length) {
      if (Date.now() > deadline) { complete = false; return; }
      const tag = tags.pop();
      await require("./recognition").forgetTagged(table, tag, all);
      await removeRow(table, tag).catch(ignore(404, 412));
    }
  }));
  if (!complete) return false;
  for (const row of [people.all.get(personId), ...people.aliases(personId)]) {
    if (row) await removeRow(table, row).catch(ignore(404, 412));
  }
  return true;
}

/** Any member can read the names. Tagging needs the right to describe the photo, changing people an Admin. */
async function faceRoute(request, identity, { table, get, access, guard, readyPhoto, findPhoto, deletionRule, body, albumDto }) {
  const { albumId, resource, recordId, variant } = request.params;
  const { method } = request;
  const { member } = await access(albumId, identity);
  const currentAlbum = async () => {
    const { album, member } = await access(albumId, identity);
    return albumDto(album, member);
  };

  async function describePeople(only) {
    const ready = listRows(table, `${withPrefix(photoPrefix(albumId))} and state eq 'ready'`);
    const [people, rows, photos] = await Promise.all([readPeople(table, albumId), readTags(table, albumId), collect(ready)]);
    const shown = new Map(photos.map((photo) => [photo.id, photo]));
    const converted = new Map();
    for (const photo of photos) if (photo.edit) converted.set(photo.id, await faceAreas(photo));
    const items = new Map(people.list().filter(({ id }) => !only || id === only)
      .map(({ id, name }) => [id, { id, name, photoIds: new Set(), face: null, size: -1 }]));
    for (const { row, person, area: stored } of visibleTags(rows, people)) {
      const item = items.get(person.id);
      if (!item || !shown.has(row.photoId)) continue;
      item.photoIds.add(row.photoId);
      const { editVersion } = shown.get(row.photoId);
      const area = converted.has(row.photoId) ? converted.get(row.photoId).shown(stored) : stored;
      const size = area ? area.width * area.height : 0;
      if (size > item.size) Object.assign(item, { size, face: { photoId: row.photoId, area, ...(editVersion && { editVersion }) } });
    }
    return [...items.values()]
      // Someone whose photos are all in the recycle bin is of interest only to those who can remove the name.
      .filter(({ photoIds }) => photoIds.size || member.role === "Admin")
      .map(({ id, name, photoIds, face }) => ({ id, name, photoCount: photoIds.size, face, photoIds: [...photoIds] }))
      .sort((a, b) => b.photoCount - a.photoCount || a.name.localeCompare(b.name));
  }

  async function describePerson(id) {
    const [person] = await describePeople(id);
    if (!person) throw new ApiError(404, "This person is no longer in the album.");
    return person;
  }

  if (resource === "faces" && !recordId && method === "GET") {
    return { items: (await describePeople()).map(({ photoIds, ...person }) => person) };
  }

  if (resource === "faces" && recordId) {
    if (!isUuid(recordId) || (variant && variant !== "merge")) throw new ApiError(400, "Invalid record ID.");
    if (method === "GET" && !variant) return describePerson(recordId);
    const missing = () => new ApiError(404, "This person is no longer in the album.");
    /** The list of people changes only together with the album's revision, which keeps names unique. */
    const changePeople = (change) => retryConflict(async () => {
      const { album } = await access(albumId, identity, ["Admin"]);
      const people = await readPeople(table, albumId);
      const changes = await change(people, people.live(recordId));
      if (changes) await table.submitTransaction([guard(album), ...changes]);
    });
    const update = (person, changes) => ["update", { ...person, ...changes }, "Replace", { etag: person.etag }];

    if (method === "PATCH" && !variant) {
      await access(albumId, identity, ["Admin"]);
      const { name: input, ...rest } = await body(request);
      const name = nameInput(input);
      if (Object.keys(rest).length) throw new ApiError(400, "Supply only a name.");
      await changePeople((people, person) => {
        if (!person || person.id !== recordId) throw missing();
        const other = people.named(name);
        if (other && other.id !== person.id) {
          throw new ApiError(409, `“${other.name}” is already a person in this album. Merge the two people instead.`, "name", "name_taken");
        }
        return name === person.name ? undefined : [update(person, { name })];
      });
      return { person: await describePerson(recordId), album: await currentAlbum() };
    }

    if (method === "POST" && variant === "merge") {
      await access(albumId, identity, ["Admin"]);
      const { into, ...rest } = await body(request);
      if (!isUuid(into) || into === recordId || Object.keys(rest).length) {
        throw new ApiError(400, "Supply only the ID of another person of this album.", "into");
      }
      await changePeople((people, person) => {
        const target = people.live(into);
        if (!person || target?.id !== into) throw missing();
        // Repeated after a lost response.
        if (person.id === into) return undefined;
        if (person.id !== recordId) throw missing();
        return [
          ["update", { partitionKey, rowKey: person.rowKey, kind: "person", albumId, id: person.id, mergedInto: into }, "Replace", { etag: person.etag }],
          // Fails if the other person disappears at this moment.
          update(target, {}),
        ];
      });
      return { person: await describePerson(into), album: await currentAlbum() };
    }

    if (method === "DELETE" && !variant) {
      await changePeople((people, person) => {
        if (people.all.get(recordId)?.state === "deleting") return undefined;
        if (person?.id !== recordId) throw missing();
        // Nobody can read the name from here on, however long it takes to remove the tags.
        return [["update", { partitionKey, rowKey: person.rowKey, kind: "person", albumId, id: person.id, state: "deleting" }, "Replace", { etag: person.etag }]];
      });
      let complete = false;
      // Stay within the request limit; the hourly sweep removes the rest.
      try { complete = await finishPerson(table, albumId, recordId, Date.now() + 6000); } catch { /* The sweep repeats it. */ }
      return { cleanupPending: !complete, album: await currentAlbum() };
    }
  }

  if (resource === "face-tags" && recordId) {
    const photoId = recordId;
    const tagKey = (id) => faceTagPrefix(albumId, photoId) + id;
    if (variant && !isUuid(variant)) throw new ApiError(400, "Invalid record ID.");

    async function tagList() {
      const [people, rows, photo] = await Promise.all([
        readPeople(table, albumId), readTags(table, albumId, photoId), readyPhoto(albumId, photoId),
      ]);
      if (!photo) throw new ApiError(404, "Photo not found.");
      const { shown } = await faceAreas(photo);
      const tags = visibleTags(rows, people).map((tag) => ({ ...tag, stored: tag.area, area: shown(tag.area) }));
      const listed = new Set(tags.filter(({ area }) => area).map(({ person }) => person.id));
      return { items: tags.filter(({ person, area }) => {
        if (area) return true;
        // One mention is enough for somebody whose face is not in the picture.
        if (listed.has(person.id)) return false;
        listed.add(person.id);
        return true;
      }).map(({ row, person, area, stored }) => ({
        id: row.id, person: { id: person.id, name: person.name }, area, ...(stored && !area ? { hidden: true } : {}),
      })) };
    }

    if (method === "GET" && !variant) return tagList();

    async function authorize() {
      const { album, member } = await access(albumId, identity, ["Admin", "Contributor"]);
      const photo = await readyPhoto(albumId, photoId);
      if (!photo) throw new ApiError(404, "Photo not found.");
      if (!await deletionRule(albumId, member, identity)(photo)) {
        throw new ApiError(403, "Contributors can tag people only in photos they uploaded.");
      }
      return { album, ...await faceAreas(photo), editVersion: photo.editVersion || 0 };
    }

    /** An area means nothing on another version of the picture. Older clients do not say which one they show. */
    function requireVersion(expected, { editVersion }) {
      if (expected !== undefined && expected !== editVersion) {
        throw new ApiError(412, "Someone else edited this photo. Load it again to mark faces.", undefined, "photo_edited");
      }
    }

    /** A permanent deletion that began after the check above may already have looked for this row. */
    async function confirmPhoto(id) {
      if (["ready", "binned"].includes((await findPhoto(albumId, photoId))?.state)) return;
      await table.deleteEntity(partitionKey, tagKey(id)).catch(ignore(404));
      throw new ApiError(404, "Photo not found.");
    }

    /**
     * Stores a tag for the person with this name, whom it adds to the album if necessary.
     * `write` turns the ID of the person into the change of the tag's row.
     */
    async function assign(album, people, name, write) {
      const person = people.named(name);
      if (!person) {
        const id = randomUUID();
        await table.submitTransaction([guard(album), ["create", {
          partitionKey, rowKey: personPrefix(albumId) + id, kind: "person", albumId, id, name, createdAt: new Date().toISOString(),
        }], write(id)]);
        return;
      }
      await table.submitTransaction([write(person.id)]);
      // Tells a removal of unused people about the tag, and notices if the person was removed before.
      await table.updateEntity({ partitionKey, rowKey: person.rowKey }, "Merge")
        .catch((error) => { throw error.statusCode === 404 ? conflict() : error; });
      if (!(await readPeople(table, albumId)).live(person.id)) throw conflict();
    }

    if (method === "POST" && !variant) {
      await authorize();
      const { name: nameValue, area: areaValue, requestId, editVersion, ...rest } = await body(request);
      if (!isUuid(requestId) || Object.keys(rest).length) {
        throw new ApiError(400, "Supply only a name, an optional area and a request UUID.");
      }
      const name = nameInput(nameValue);
      const area = areaValue === undefined || areaValue === null ? null : areaInput(areaValue);
      await retryConflict(async () => {
        const current = await authorize();
        const { album, shown } = current;
        const [people, rows] = await Promise.all([readPeople(table, albumId), readTags(table, albumId, photoId)]);
        const person = people.named(name);
        const own = rows.find((row) => row.id === requestId);
        // Clients repeat a request after a lost response, which must not add the tag twice.
        if (own && people.live(own.personId)) return;
        if (area) requireVersion(editVersion, current);
        const stored = current.source(area);
        const tags = visibleTags(rows, people).filter((tag) => tag.person.id === person?.id);
        if (tags.some((tag) => !area || sameArea(shown(tag.area), area))) return;
        const unmarked = tags.find((tag) => !tag.area);
        if (unmarked) {
          await table.updateEntity({ partitionKey, rowKey: unmarked.row.rowKey, ...stored }, "Merge", { etag: unmarked.row.etag })
            .catch((error) => { throw error.statusCode === 404 ? conflict() : error; });
          return;
        }
        if (!own && rows.length >= maxTags) throw new ApiError(400, `A photo can have up to ${maxTags} tagged people.`);
        await assign(album, people, name, (personId) => [own ? "upsert" : "create", {
          partitionKey, rowKey: tagKey(requestId), kind: "face", albumId, photoId, id: requestId, personId, ...stored,
          source: "manual", state: "confirmed", createdAt: new Date().toISOString(),
        }, ...(own ? ["Replace"] : [])]);
        await confirmPhoto(requestId);
      });
      return { ...await tagList(), album: await currentAlbum() };
    }

    if (method === "PATCH" && variant) {
      await authorize();
      const { name: nameValue, area: areaValue, editVersion, ...rest } = await body(request);
      if ((nameValue === undefined && areaValue === undefined) || Object.keys(rest).length) {
        throw new ApiError(400, "Supply a name, an area or both.");
      }
      const name = nameValue === undefined ? undefined : nameInput(nameValue);
      const area = areaValue === undefined ? undefined : areaInput(areaValue);
      const previous = new Set();
      await retryConflict(async () => {
        const current = await authorize();
        const { album } = current;
        const [people, row] = await Promise.all([readPeople(table, albumId), get(tagKey(variant))]);
        const person = people.live(row?.personId);
        // The row can be left without a person by an earlier attempt of this same request.
        if (!row || (!person && !previous.size)) throw new ApiError(404, "This tag was removed.");
        // An area that was sent back as it was shown keeps its exact place in the unedited photo.
        const isMoved = area && !sameArea(current.shown(areaOf(row)), area);
        if (isMoved) requireVersion(editVersion, current);
        const stored = isMoved ? current.source(area) : null;
        const change = (fields) => ["update", { partitionKey, rowKey: row.rowKey, ...fields, ...stored }, "Merge", { etag: row.etag }];
        if (name === undefined || people.named(name)?.id === person?.id && person) {
          if (isMoved) await table.submitTransaction([change({})]);
          return;
        }
        previous.add(row.personId);
        const tags = album.recognition && person ? await readTags(table, albumId, photoId) : [];
        await assign(album, people, name, (personId) => change({ personId }));
        if (tags.length) await require("./recognition").rejectTagged(table, row, tags, person.id);
      });
      await removeUnused(table, albumId, previous);
      return { ...await tagList(), album: await currentAlbum() };
    }

    if (method === "DELETE" && variant) {
      const { album } = await authorize();
      const [people, rows] = await Promise.all([readPeople(table, albumId), readTags(table, albumId, photoId)]);
      const row = rows.find(({ id }) => id === variant);
      if (row) {
        const person = people.resolve(row.personId);
        // Mentions without an area are hidden behind this tag and would appear once it is gone.
        const hidden = rows.filter((other) => person && !areaOf(other) && people.resolve(other.personId)?.id === person.id);
        if (album.recognition && person) await require("./recognition").rejectTagged(table, row, rows, person.id);
        for (const { rowKey } of new Set([...hidden, row])) await table.deleteEntity(partitionKey, rowKey).catch(ignore(404));
        await removeUnused(table, albumId, new Set([row.personId]));
      }
      return { ...await tagList(), album: await currentAlbum() };
    }
  }
  throw new ApiError(405, "This method or route is not supported.");
}

/**
 * Finishes interrupted removals: tags of people who no longer exist, people nobody is tagged as
 * (also because their last photo was deleted permanently), and references to them.
 */
async function sweepFaces(table, now, attempt) {
  // Tags first: a person is always written before or together with the tag that names them.
  const tags = (await collect(listRows(table, withPrefix("t!")))).filter(({ personId }) => personId);
  const people = peopleIndex(await collect(listRows(table, withPrefix("n!"))));
  const used = new Set();
  let failed = false;
  for (const tag of tags) {
    if (people.live(tag.personId)) {
      for (let id = tag.personId; id && !used.has(id); id = people.all.get(id)?.mergedInto) used.add(id);
    } else {
      await attempt(() => require("./recognition").forgetTagged(table, tag, tags).then(() => removeRow(table, tag))
        .catch((error) => { failed ||= error.statusCode !== 404; throw error; }));
    }
  }
  for (const person of people.all.values()) {
    const gone = !people.live(person.id);
    if (used.has(person.id) || (failed && gone)) continue;
    // Someone may be adding the first tag at this moment.
    if (gone || Date.parse(person.timestamp) < now - 3600_000) await attempt(() => removeRow(table, person));
  }
}

module.exports = {
  areaInput, areaOf, collect, conflict, faceOptions, faceRoute, ignore, isUuid, maxTags, nameInput, peopleByPhoto, readPeople, readTags,
  removeUnused, sweepFaces, visibleTags,
};
