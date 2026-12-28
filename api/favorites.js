const { createHash } = require("node:crypto");
const { ApiError, partitionKey } = require("./gallery");
const { listRows, withPrefix, retryConflict } = require("./photos");

/** Favorites belong to an account, not to an album role or an email address. */
const ownerPrefix = ({ subject }) => `f!${createHash("sha256").update(`favorites!${subject}`).digest("hex")}!`;
const favoriteKey = (identity, albumId, photoId) => `${ownerPrefix(identity)}${albumId}!${photoId}`;

/** Which of the given photos this person marked. Nothing here can answer that for anybody else. */
async function favoritesAmong(albumId, photos, identity, table) {
  const marked = new Set();
  if (!photos.length) return marked;
  const ids = photos.map(({ id }) => id).sort();
  const key = (id) => favoriteKey(identity, albumId, id);
  for await (const row of listRows(table, `RowKey ge '${key(ids[0])}' and RowKey le '${key(ids.at(-1))}'`)) marked.add(row.photoId);
  return marked;
}

async function setFavorite(albumId, photoId, favorite, identity, { table, access, findPhoto }) {
  await access(albumId, identity);
  const rowKey = favoriteKey(identity, albumId, photoId);
  if (!favorite) {
    try { await table.deleteEntity(partitionKey, rowKey); }
    catch (error) { if (error.statusCode !== 404) throw error; }
    return { favorite: false };
  }
  await retryConflict(async () => {
    const photo = await findPhoto(albumId, photoId);
    if (photo?.state !== "ready") throw new ApiError(404, "Photo not found.");
    if ((await favoritesAmong(albumId, [photo], identity, table)).size) return;
    // Writing the photo row as well means that a photo being deleted cannot leave a favorite behind.
    // The album row stays as it is, so nobody can tell from it that a photo was marked.
    await table.submitTransaction([
      ["update", { ...photo, uploadedAt: photo.uploadedAt || photo.timestamp || "" }, "Replace", { etag: photo.etag }],
      ["create", { partitionKey, rowKey, kind: "favorite", albumId, photoId }],
    ]);
  });
  return { favorite: true };
}

/** One page of this person's favorites. Photos they cannot see, for now or for good, are left out. */
async function listFavorites(request, identity, { liveAlbum, memberFor, findPhoto, page, photoDtos }) {
  const { items, cursor } = await page(request, "favorites", withPrefix(ownerPrefix(identity)));
  const albums = new Map();
  for (const { albumId, photoId } of items) albums.set(albumId, [...(albums.get(albumId) ?? []), photoId]);
  const result = [];
  for (const [albumId, photoIds] of albums) {
    const album = await liveAlbum(albumId);
    const member = album && await memberFor(album, identity);
    if (!member) continue;
    const photos = (await Promise.all(photoIds.map((id) => findPhoto(albumId, id)))).filter((photo) => photo?.state === "ready");
    for (const photo of await photoDtos(albumId, photos, member, identity)) {
      if (photo.favorite) result.push({ ...photo, albumId, albumTitle: album.title });
    }
  }
  return { items: result, cursor };
}

module.exports = { favoritesAmong, ownerPrefix, setFavorite, listFavorites };
