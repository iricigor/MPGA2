const { ApiError, partitionKey } = require("./gallery");
const { allowed, retryConflict } = require("./photos");
const { conflict, ignore, isUuid, missingPerson, nameInput, readPeople, readTags, removeUnused } = require("./faces");
const { joinInput } = require("./connections");
const { inGroups } = require("./search");

const maxPhotos = 50;
/** The limit of one transaction. */
const maxChanges = 100;

function correctionInput({ photoIds, to, ...rest }, albumId) {
  if (Object.keys(rest).length || !Array.isArray(photoIds) || !photoIds.length || photoIds.length > maxPhotos ||
      new Set(photoIds).size !== photoIds.length ||
      photoIds.some((id) => typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(id))) {
    throw new ApiError(400, `Supply between 1 and ${maxPhotos} different photoIds, and whom they show instead.`, "photoIds");
  }
  if (to === undefined) return { photoIds };
  const { name, join, ...others } = to && typeof to === "object" ? to : {};
  if (Object.keys(others).length) throw new ApiError(400, "Supply only the name of the other person.", "name");
  return { photoIds, name: nameInput(name), join: joinInput(join, albumId) };
}

/**
 * Corrects several photos in which somebody is wrongly tagged: gives the tags to someone else, who keeps
 * the marked faces, or removes them. The answer says for every photo whether it changed, and why not.
 */
async function correctPhotos(albumId, personId, input, identity, { table, get, access, readyPhoto, links }) {
  const { photoIds, name, join } = correctionInput(input, albumId);
  const recognition = require("./recognition");
  const changed = new Set();
  let results = new Map();
  if (!isUuid(personId)) throw missingPerson();

  await retryConflict(async () => {
    const { album, member } = await access(albumId, identity, allowed);
    const people = await readPeople(table, albumId);
    const person = people.live(personId);
    // An earlier attempt of this request may have changed the last photo.
    if (person?.id !== personId && !changed.size) throw missingPerson();
    results = new Map();
    const tags = (await inGroups(photoIds, 10, async (photoId) => {
      const [photo, rows] = await Promise.all([readyPhoto(albumId, photoId), readTags(table, albumId, photoId)]);
      const own = photo ? rows.filter((row) => row.personId && row.state === "confirmed" && people.resolve(row.personId)?.id === personId) : [];
      if (!own.length) results.set(photoId, changed.has(photoId) ? { status: "changed" } : { status: "skipped", reason: photo ? "untagged" : "gone" });
      return own.map((row) => ({ row, rows }));
    })).flat();
    if (!tags.length) return;
    const reject = async ({ row, rows }) => {
      if (album.recognition) await recognition.rejectTagged(table, row, rows, personId);
    };
    const done = ({ row }) => { changed.add(row.photoId); results.set(row.photoId, { status: "changed" }); };

    if (!name) {
      await inGroups(tags, 10, async (tag) => {
        await reject(tag);
        await table.deleteEntity(partitionKey, tag.row.rowKey, { etag: tag.row.etag }).catch(ignore(404));
        done(tag);
      });
      return;
    }
    const target = await links.resolve(album, member, people, name, join);
    if (target.id === personId) throw new ApiError(400, "Choose somebody else. This is already the person in these photos.", "name");
    let { person: other, changes } = target;
    while (tags.length) {
      // Fails if the other person is removed or merged at this moment.
      if (!changes.length) changes = [["update", { partitionKey, rowKey: other.rowKey }, "Merge", { etag: other.etag }]];
      const part = tags.splice(0, maxChanges - changes.length);
      await links.submit([...changes, ...part.map(({ row }) =>
        ["update", { partitionKey, rowKey: row.rowKey, personId: target.id }, "Merge", { etag: row.etag }])]);
      part.forEach(done);
      await inGroups(part, 10, reject);
      if (!tags.length) break;
      other = await get(`n!${albumId}!${target.id}`);
      if (!other?.name || other.state) throw conflict();
      changes = [];
    }
  });
  await removeUnused(table, albumId, new Set([personId]));
  return photoIds.map((photoId) => ({ photoId, ...results.get(photoId) }));
}

module.exports = { correctPhotos };
