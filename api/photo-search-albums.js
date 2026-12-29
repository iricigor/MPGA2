const { ApiError, orderedPhotoId, partitionKey, photoKey, photoPrefix } = require("./gallery");
const { listRows, withPrefix, retryConflict } = require("./photos");
const { collect, ignore } = require("./faces");
const { albumSwitch } = require("./album-switch");
const { fingerprintKey, fingerprintPrefix, fingerprintVersion, saveFingerprint } = require("./photo-search");
const { describePhoto } = require("./photo-search-model");

/**
 * Which albums can be searched by what their photos show, and processing those photos. Fingerprints never leave
 * the server and must never reach the log.
 *
 * `g!!{albumId}` is the switch of the album; see album-switch.js. Every new fingerprint changes this row.
 * `g!{albumId}!{photoId}` is the fingerprint of a photo, or says that it could not be processed (`failedKind`).
 * A photo with neither, or only of another version, is still to be processed. So nothing has to be remembered
 * about photos that wait, and the hourly cleanup finds those whose message got lost.
 *
 * Fingerprints are made from the unedited photo, so an edit changes nothing. Photos in the recycle bin keep theirs.
 */
const failedKind = "fingerprint-failed";
/** The queue gives up on a message after this many attempts; `maxDequeueCount` in host.photo-search.json. */
const attempts = 5;
/** Failed photos are tried again a day later, but not forever. */
const maxFailures = 3;
const retryAfter = 86_400_000;

const searchSwitch = albumSwitch({
  field: "photoSearch", kind: "photo-search", prefix: "g!!", dataPrefix: fingerprintPrefix,
  removing: { message: "The earlier search data is still being deleted. Please try again in a few minutes.", code: "photo_search_removing" },
});
const codeOf = (error) => error.code || error.statusCode || error.name;

/** The processed and failed photos of an album, without the fingerprints themselves. */
async function readProcessed(table, albumId) {
  const prefix = fingerprintPrefix(albumId);
  const rows = await collect(listRows(table, withPrefix(prefix), ["rowKey", "kind", "version", "failures", "failedAt"]));
  return new Map(rows.map((row) => [row.rowKey.slice(prefix.length), row]));
}

async function photoIds(table, albumId, ...states) {
  const filter = `${withPrefix(photoPrefix(albumId))} and (${states.map((state) => `state eq '${state}'`).join(" or ")})`;
  return (await collect(listRows(table, filter, ["id"]))).map(({ id }) => id);
}

/** Counts the photos that members see. What is neither done nor failed is still to be processed. */
async function photoSearchProgress(table, albumId) {
  const [ids, processed] = await Promise.all([photoIds(table, albumId, "ready"), readProcessed(table, albumId)]);
  const current = ids.map((id) => processed.get(id)).filter((row) => row?.version === fingerprintVersion);
  const failed = current.filter(({ kind }) => kind === failedKind).length;
  return { total: ids.length, done: current.length - failed, failed };
}

/** Asks for every photo of an album that is not processed yet, and for failed ones after a while. */
async function queueMissing(table, queue, albumId, now = Date.now()) {
  const [ids, processed] = await Promise.all([photoIds(table, albumId, "ready"), readProcessed(table, albumId)]);
  const missing = ids.filter((id) => {
    const row = processed.get(id);
    if (row?.version !== fingerprintVersion) return true;
    return row.kind === failedKind && row.failures < maxFailures && row.failedAt < new Date(now - retryAfter).toISOString();
  });
  for (let start = 0; start < missing.length; start += 10) {
    await Promise.all(missing.slice(start, start + 10).map((id) => queue.queuePhoto(albumId, id)));
  }
}

/** A failure here must not fail what the person did. The hourly cleanup asks again. */
async function quietly(action) {
  try { await action(); }
  catch (error) { console.warn("Photos could not be queued for search:", codeOf(error)); }
}

/** For photos that were added to an album, moved into it or restored. */
async function photosAdded(queue, album, ids) {
  if (!queue || !album.photoSearch) return;
  await quietly(() => Promise.all(ids.map((id) => queue.queuePhoto(album.id, id))));
}

async function findPhoto(table, albumId, id) {
  const filter = orderedPhotoId.test(id) ? `RowKey eq '${photoKey(albumId, id)}'` : `${withPrefix(photoPrefix(albumId))} and id eq '${id}'`;
  for await (const photo of listRows(table, filter)) return photo;
  return undefined;
}

/** Stores the result for a photo, unless the album was turned off or deleted meanwhile. */
async function store(table, albumId, photoId, save) {
  await retryConflict(async () => {
    const row = await searchSwitch.read(table, albumId);
    if (row?.state === "on") await save([searchSwitch.unchanged(row)]).catch(ignore(404));
  });
  // A permanent deletion that began meanwhile may already have looked for this row.
  const photo = await findPhoto(table, albumId, photoId);
  if (!["ready", "binned"].includes(photo?.state)) await forgetPhoto(table, albumId, photoId);
}

/** Processes one photo. Messages can arrive twice and late, so everything is checked again. */
async function processPhoto({ table, media, describe = describePhoto }, albumId, photoId, attempt) {
  const rowKey = fingerprintKey(albumId, photoId);
  const [row, photo, stored] = await Promise.all([
    searchSwitch.read(table, albumId), findPhoto(table, albumId, photoId),
    table.getEntity(partitionKey, rowKey, { queryOptions: { select: ["kind", "version", "failures"] } })
      .catch((error) => { ignore(404)(error); return undefined; }),
  ]);
  if (row?.state !== "on" || photo?.state !== "ready") return;
  if (stored?.version === fingerprintVersion && stored.kind !== failedKind) return;
  const isLast = attempt >= attempts;
  // Written before the last attempt, because that could end the whole process.
  if (isLast) {
    await store(table, albumId, photoId, (together) => table.submitTransaction([...together, ["upsert", {
      partitionKey, rowKey, kind: failedKind, version: fingerprintVersion,
      failures: (stored?.failures || 0) + 1, failedAt: new Date().toISOString(),
    }, "Replace"]]));
  }
  try {
    const fingerprint = await describe(await media.read(photo.blobPrefix, "preview"));
    await store(table, albumId, photoId, (together) => saveFingerprint(table, albumId, photoId, fingerprint, together));
  } catch (error) {
    if (!isLast) throw error;
    console.warn("A photo could not be processed for search:", codeOf(error));
  }
}

/** Handles a message of the queue: one photo, or an album that was turned on. */
async function processMessage({ albumId, photoId }, attempt, tools) {
  try {
    if (photoId) await processPhoto(tools, albumId, photoId, attempt);
    else if ((await searchSwitch.read(tools.table, albumId))?.state === "on") await queueMissing(tools.table, tools.queue, albumId);
  } catch (error) {
    // The host logs this error, and messages of other packages could tell too much.
    throw new Error(`Processing for search failed and will be tried again: ${codeOf(error)}`);
  }
}

/** Only an Admin decides whether an album can be searched. Every member may see how far it is. */
async function photoSearchRoute(request, identity, { table, access, guard, body, albumDto, photoSearch }) {
  const { albumId } = request.params;
  if (request.method === "PUT") {
    const admin = () => access(albumId, identity, ["Admin"]);
    await admin();
    const { enabled, ...rest } = await body(request);
    if (typeof enabled !== "boolean" || Object.keys(rest).length) throw new ApiError(400, "Supply only whether photo search is enabled.", "enabled");
    const { cleanupPending } = await searchSwitch.turn(table, albumId, enabled, { admin, guard });
    if (enabled) await quietly(() => photoSearch.queueAlbum(albumId));
    const { album, member } = await access(albumId, identity);
    return { cleanupPending, album: albumDto(album, member) };
  }
  if (request.method === "GET") {
    const { album } = await access(albumId, identity);
    if (!album.photoSearch) throw new ApiError(409, "Photo search is turned off for this album.", undefined, "photo_search_off");
    return photoSearchProgress(table, albumId);
  }
  throw new ApiError(405, "This method or route is not supported.");
}

/** For photos that are deleted for good or moved to another album. */
const forgetPhoto = (table, albumId, photoId) => table.deleteEntity(partitionKey, fingerprintKey(albumId, photoId)).catch(ignore(404));

/**
 * Finishes interrupted removals, deletes the fingerprints of photos that no longer exist and asks for photos that
 * were missed. Without a `queue`, which is so while the feature is off, it only deletes.
 */
async function sweepPhotoSearch(table, queue, now, attempt) {
  const rows = await collect(searchSwitch.all(table));
  let mayQueue = false;
  // While photos are waiting, asking again would only add them twice.
  if (queue && rows.some(({ state }) => state === "on")) await attempt(async () => { mayQueue = await queue.isEmpty(); });
  for (const { albumId, state } of rows) {
    if (state !== "on") { await attempt(() => searchSwitch.finishRemoval(table, albumId)); continue; }
    await attempt(async () => {
      // The fingerprints first: a photo always exists before its fingerprint.
      const processed = await readProcessed(table, albumId);
      const photos = new Set(await photoIds(table, albumId, "ready", "binned"));
      for (const id of processed.keys()) if (!photos.has(id)) await attempt(() => forgetPhoto(table, albumId, id));
      if (mayQueue) await queueMissing(table, queue, albumId, now);
    });
  }
}

module.exports = {
  failedKind, forgetPhoto, forgetSwitch: searchSwitch.forget, photoSearchProgress, photoSearchRoute, photosAdded, processMessage, sweepPhotoSearch,
};
