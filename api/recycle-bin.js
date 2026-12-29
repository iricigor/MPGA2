const { ApiError, binDays, photoPrefix } = require("./gallery");
const { allowed, deletingRow, finishPhoto, listRows, withPrefix, retryConflict, addToAlbum, removeFromAlbum } = require("./photos");
const { publicName } = require("./uploaders");
const { record } = require("./activity");
const { removeUnused } = require("./faces");
const { linkVariants, mediaLink } = require("./edits");
const { photosAdded } = require("./photo-search-albums");

/** Everybody who sees a photo in the bin may restore it or delete it permanently. */
function binDto(photo, photoDto) {
  return {
    ...photoDto(photo, true), deletedAt: photo.deletedAt, deletedBy: photo.deletedBy || "",
    expiresAt: new Date(Date.parse(photo.deletedAt) + binDays * 86_400_000).toISOString(),
  };
}

/** Moves a photo out of the album. Its row and files stay, so it can be restored with every detail. */
async function moveToBin(request, identity, { table, access, guard, findPhoto, deletionRule }) {
  const { albumId, recordId } = request.params;
  return retryConflict(async () => {
    const { album, member } = await access(albumId, identity, allowed);
    const photo = await findPhoto(albumId, recordId);
    if (!["ready", "binned", "deleting", "deleted"].includes(photo?.state)) throw new ApiError(404, "Photo not found.");
    if (!await deletionRule(albumId, member, identity)(photo)) {
      throw new ApiError(403, "Contributors can delete only photos they uploaded.");
    }
    // Clients repeat this request after a lost response, which must never delete a binned photo for good.
    if (photo.state !== "ready") return { cleanupPending: photo.state === "deleting" };
    // The count changes only together with leaving "ready", so a retry cannot decrement twice.
    await removeFromAlbum(table, album, [photo.id]);
    await record({ table, guard }, album, [["update", {
      ...photo, state: "binned", deletedAt: new Date().toISOString(),
      deletedBy: publicName(member.name) || publicName(identity.name),
      // This write replaces the row timestamp, so keep the upload date it stood for.
      uploadedAt: photo.uploadedAt || photo.timestamp || "",
    }, "Replace", { etag: photo.etag }]], { member, identity }, [{ type: "photos-binned", photoId: photo.id }]);
    return { cleanupPending: false };
  });
}

async function restore(albumId, photoId, identity, { table, access, guard, findPhoto, deletionRule }) {
  await retryConflict(async () => {
    const { album, member } = await access(albumId, identity, allowed);
    const row = await findPhoto(albumId, photoId);
    if (!["ready", "binned"].includes(row?.state)) throw new ApiError(404, "This photo is no longer in the recycle bin.");
    if (!await deletionRule(albumId, member, identity)(row)) throw new ApiError(403, "Contributors can restore only photos they uploaded.");
    // A repeated request finds the photo restored and must not count it twice.
    if (row.state === "ready") return;
    const { deletedAt, deletedBy, ...photo } = row;
    addToAlbum(album, photo.id);
    await record({ table, guard }, album, [["update", { ...photo, state: "ready" }, "Replace", { etag: row.etag }]],
      { member, identity }, [{ type: "photos-restored", photoId: photo.id }]);
  });
  return findPhoto(albumId, photoId);
}

/** Returns whether something is left, which the hourly cleanup tries again. */
const isPending = (cleanup) => cleanup.then(() => false, () => true);

async function deletePermanently(albumId, photoId, identity, { table, media, access, guard, findPhoto, deletionRule }) {
  const row = await retryConflict(async () => {
    const { album, member } = await access(albumId, identity, allowed);
    const photo = await findPhoto(albumId, photoId);
    if (!["binned", "deleting", "deleted"].includes(photo?.state)) throw new ApiError(404, "This photo is no longer in the recycle bin.");
    if (!await deletionRule(albumId, member, identity)(photo)) {
      throw new ApiError(403, "Contributors can delete only photos they uploaded.");
    }
    if (photo.state !== "binned") return photo;
    await table.submitTransaction([guard(album), deletingRow(photo)]);
    return findPhoto(albumId, photoId);
  });
  if (row?.state !== "deleting") return { cleanupPending: false };
  const people = new Set();
  const cleanupPending = await isPending(finishPhoto(table, media, row, people));
  return { cleanupPending: await isPending(removeUnused(table, albumId, people)) || cleanupPending };
}

/**
 * Permanently deletes what was in the bin when the person confirmed. Photos leave
 * the bin in batches; `remaining` asks the client to repeat an interrupted request.
 */
async function emptyBin(request, albumId, identity, { table, media, access, guard }) {
  const until = new URL(request.url).searchParams.get("until");
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(until)) {
    throw new ApiError(400, "Supply until, the latest deletedAt of the photos to delete.");
  }
  // Stay within the browser's 15-second request limit.
  const deadline = Date.now() + 8000;
  const photos = withPrefix(photoPrefix(albumId));
  for (let remaining = true; remaining;) {
    if (Date.now() > deadline) return { cleanupPending: true, remaining };
    remaining = await retryConflict(async () => {
      const { album } = await access(albumId, identity, ["Admin"]);
      const batch = [];
      for await (const row of listRows(table, `${photos} and state eq 'binned' and deletedAt le '${until}'`)) {
        batch.push(deletingRow(row));
        if (batch.length === 99) break; // A transaction takes 100 changes, including the album.
      }
      if (batch.length) await table.submitTransaction([guard(album), ...batch]);
      return batch.length > 0;
    });
  }
  let cleanupPending = false;
  const people = new Set();
  const rows = listRows(table, `${photos} and state eq 'deleting'`);
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (;;) {
      const { done, value } = await rows.next();
      if (done) return;
      if (Date.now() > deadline) { cleanupPending = true; return; }
      if (await isPending(finishPhoto(table, media, value, people))) cleanupPending = true;
    }
  }));
  if (await isPending(removeUnused(table, albumId, people))) cleanupPending = true;
  return { cleanupPending, remaining: false };
}

/** Finds photos of this album only, and binned ones only for people who may restore them. */
async function findDuplicates(albumId, input, identity, { table, access, deletionRule }) {
  const { member } = await access(albumId, identity, allowed);
  const { digests, ...rest } = input;
  if (Object.keys(rest).length || !Array.isArray(digests) || !digests.length || digests.length > 200 ||
      digests.some((digest) => typeof digest !== "string" || !/^[\da-f]{64}$/.test(digest))) {
    throw new ApiError(400, "Supply between 1 and 200 SHA-256 digests.");
  }
  const wanted = new Set(digests);
  const mayRestore = deletionRule(albumId, member, identity);
  const found = new Map();
  for await (const row of listRows(table, `${withPrefix(photoPrefix(albumId))} and (state eq 'ready' or state eq 'binned')`)) {
    if (!wanted.has(row.digest)) continue;
    const known = found.get(row.digest);
    const inBin = row.state === "binned";
    // A photo in the album is a better answer than one in the bin.
    if (known && (inBin || !known.inBin)) continue;
    if (inBin && !await mayRestore(row)) continue;
    found.set(row.digest, { digest: row.digest, id: row.id, name: row.name, inBin });
  }
  return { items: [...found.values()] };
}

async function binRoute(request, identity, tools) {
  const { table, media, access, findPhoto, deletionRule, page, photoDto, photoDtos, albumDto, photoSearch } = tools;
  const { albumId, recordId, variant } = request.params;
  const { method } = request;
  const withAlbum = async (result) => {
    const { album, member } = await access(albumId, identity);
    return { ...result, album: albumDto(album, member) };
  };
  if (method === "GET" && !recordId) {
    const { member } = await access(albumId, identity, allowed);
    const visible = deletionRule(albumId, member, identity);
    const { items, cursor } = await page(request, `bin:${albumId}`, `${withPrefix(photoPrefix(albumId))} and state eq 'binned'`);
    const result = [];
    for (const photo of items) if (await visible(photo)) result.push(binDto(photo, photoDto));
    return { items: result, cursor };
  }
  if (method === "GET" && linkVariants.includes(variant)) {
    const { member } = await access(albumId, identity, allowed);
    const photo = await findPhoto(albumId, recordId);
    if (photo?.state !== "binned" || !photo.blobPrefix || !await deletionRule(albumId, member, identity)(photo)) {
      throw new ApiError(404, "Photo not found.");
    }
    return mediaLink(media, photo, variant);
  }
  if (method === "POST" && recordId && variant === "restore") {
    const photo = await restore(albumId, recordId, identity, tools);
    const { album, member } = await access(albumId, identity);
    // The album may have been turned on for search while the photo was in the bin.
    await photosAdded(photoSearch, album, [recordId]);
    return withAlbum({ photo: (await photoDtos(albumId, [photo], member, identity))[0] });
  }
  if (method === "DELETE" && recordId && !variant) return withAlbum(await deletePermanently(albumId, recordId, identity, tools));
  if (method === "DELETE" && !recordId) return withAlbum(await emptyBin(request, albumId, identity, tools));
  throw new ApiError(405, "This method or route is not supported.");
}

module.exports = { moveToBin, binRoute, findDuplicates };
