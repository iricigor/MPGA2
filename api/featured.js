const { createHash } = require("node:crypto");
const { ApiError, partitionKey } = require("./gallery");

/** One row for each account, so choosing another album replaces the previous choice. Like favorites, it belongs to no role or email address. */
const featuredKey = ({ subject }) => `h!${createHash("sha256").update(`featured!${subject}`).digest("hex")}`;

const ignore = (...statuses) => (error) => { if (!statuses.includes(error.statusCode)) throw error; };

/**
 * The album this person chose. An album they cannot see, for now or for good, reads like no choice,
 * so the answer never tells them anything about it. The choice stays and returns with their access.
 */
async function featuredAlbum(identity, { table, liveAlbum, memberFor }) {
  const row = await table.getEntity(partitionKey, featuredKey(identity)).catch(ignore(404));
  const album = row && await liveAlbum(row.albumId);
  return { albumId: album && await memberFor(album, identity) ? album.id : null };
}

/** For the list of albums, which must stay usable without the choice. No `albumId` means that it could not be read. */
const featuredForList = (identity, storage) => featuredAlbum(identity, storage).catch(() => ({}));

async function featureAlbum(input, identity, { table, access, liveAlbum }) {
  const { albumId } = input;
  if (Object.keys(input).length !== 1 || typeof albumId !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(albumId)) {
    throw new ApiError(400, "Supply only the ID of an album.");
  }
  await access(albumId, identity);
  // The album row stays as it is, so nobody can tell from it that somebody featured the album.
  const rowKey = featuredKey(identity);
  const { etag } = await table.upsertEntity({ partitionKey, rowKey, kind: "featured", albumId }, "Replace");
  if (!await liveAlbum(albumId)) {
    // The deletion of the album may have looked for choices before this one was stored.
    await table.deleteEntity(partitionKey, rowKey, { etag }).catch(ignore(404, 412));
    throw new ApiError(404, "Album not found.");
  }
  return { albumId };
}

async function featuredRoute(request, identity, { body, ...storage }) {
  if (request.method === "GET") return featuredAlbum(identity, storage);
  if (request.method === "PUT") return featureAlbum(await body(request), identity, storage);
  if (request.method === "DELETE") {
    await storage.table.deleteEntity(partitionKey, featuredKey(identity)).catch(ignore(404));
    return null;
  }
  throw new ApiError(405, "This method or route is not supported.");
}

module.exports = { featuredForList, featuredRoute };
