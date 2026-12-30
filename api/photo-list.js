const { ApiError, orderedPhotoId } = require("./gallery");
const { mediaLink } = require("./edits");
const { isIdentifier, photoFacts, remembered, stepMs, stepRows } = require("./overview");
const { inGroups, pace, positionFrom, readPhotos, rowIn, tokenFor } = require("./search");

/** For how many photos one request gets the details. */
const maxPhotos = 50;

/**
 * What arranging the photos of an album needs to know about every one of them, in the order of their upload. It is the same
 * for every member, so it says nothing about favorites or rights. Clients get those with the details of the photos they show.
 */
async function photoList(request, albumId, identity, { table, access, liveAlbum }) {
  const { album } = await access(albumId, identity);
  const scope = JSON.stringify(["photo-list", albumId]);
  const position = positionFrom(new URL(request.url).searchParams.get("cursor"), scope);
  const { facts, last } = await photoFacts(album, rowIn(albumId, position), await remembered(table, album),
    { table, liveAlbum, step: pace(stepRows, stepMs) });
  return { items: facts, cursor: tokenFor(scope, last && { place: ["", ""], row: last }) };
}

/** Clients can load a thumbnail on its own as well, so the details are complete without its address. */
async function thumbnailOf(media, photo) {
  try { return photo.blobPrefix ? await mediaLink(media, photo, "thumbnail") : undefined; }
  catch { return undefined; }
}

/** The key of the oldest photos does not follow from their ID, so the photos of the album are read once to find them all. */
async function photosById(albumId, ids, { table, findPhoto }) {
  if (ids.every((id) => orderedPhotoId.test(id))) return inGroups(ids, 25, (id) => findPhoto(albumId, id));
  const found = new Map();
  await readPhotos(albumId, "", { table, step: pace(Infinity, Infinity), visit(photo) {
    if (ids.includes(photo.id)) found.set(photo.id, photo);
    return found.size < ids.length;
  } });
  return ids.map((id) => found.get(id));
}

/** The given photos of an album with everything that clients show of them. Photos that are not in the album any more are left out. */
async function photoDetails(albumId, { photoIds, ...rest }, identity, { table, media, access, findPhoto, photoDtos }) {
  if (Object.keys(rest).length || !Array.isArray(photoIds) || !photoIds.length || photoIds.length > maxPhotos ||
      new Set(photoIds).size !== photoIds.length || !photoIds.every(isIdentifier)) {
    throw new ApiError(400, `Supply between 1 and ${maxPhotos} different photoIds.`, "photoIds");
  }
  const { member } = await access(albumId, identity);
  const photos = (await photosById(albumId, photoIds, { table, findPhoto })).filter((photo) => photo?.state === "ready");
  const [items, thumbnails] = await Promise.all([
    photoDtos(albumId, photos, member, identity), Promise.all(photos.map((photo) => thumbnailOf(media, photo))),
  ]);
  return { items: items.map((item, index) => ({ ...item, thumbnail: thumbnails[index] })) };
}

module.exports = { maxPhotos, photoDetails, photoList };
