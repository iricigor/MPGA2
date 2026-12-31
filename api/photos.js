const { randomUUID, createHash } = require("node:crypto");
const { Worker } = require("node:worker_threads");
const sharp = require("sharp");
const ExifReader = require("exifreader");
const { ApiError, received, binDays, partitionKey, photoKey, photoPrefix, batchKey, reactionPrefix, commentPrefix, faceTagPrefix, overviewPrefix, orderedPhotoId } = require("./gallery");
const { derivatives, editedDerivatives } = require("./pictures");
const { uploaderFields } = require("./uploaders");

const maxBytes = 25_000_000;
const maxPixels = 50_000_000;
const allowed = ["Admin", "Contributor"];

const exifPrefix = Buffer.from("Exif\0\0", "latin1");

// JPEG APP1 data starts with "Exif\0\0"; WebP EXIF chunks may start directly with the TIFF header.
function readExif(exif) {
  const prefixed = exif.subarray(0, exifPrefix.length).equals(exifPrefix);
  try {
    return ExifReader.load(prefixed ? exif.subarray(exifPrefix.length) : exif, { expanded: true });
  } catch (error) {
    // Unreadable metadata must not reject a decodable photo.
    console.warn("Photo metadata could not be read:", error.message);
    return {};
  }
}

function validateHeic(data) {
  const unsupported = "Choose a single HEVC still photo, not a sequence, video or other HEIF variant.";
  const end = data.readUInt32BE();
  if (end < 16 || end > data.length || end % 4) {
    throw new ApiError(400, "Invalid HEIC file header.");
  }
  let still = false;
  for (let offset = 8; offset < end; offset += 4) {
    if (offset === 12) continue; // Minor version, not a brand.
    const brand = data.toString("latin1", offset, offset + 4);
    if (["heic", "heix"].includes(brand)) still = true;
    if (["msf1", "hevc", "hevx", "hevm", "hevs", "avis"].includes(brand)) throw new ApiError(415, unsupported);
  }
  if (!still) throw new ApiError(415, unsupported);
  for (let offset = end; offset < data.length;) {
    if (data.length - offset < 8) throw new ApiError(400, "Incomplete HEIC box.");
    let size = data.readUInt32BE(offset);
    if (data.toString("latin1", offset + 4, offset + 8) === "moov") throw new ApiError(415, unsupported);
    if (size === 0) break;
    const header = size === 1 ? 16 : 8;
    if (size === 1) size = Number(data.readBigUInt64BE(offset + 8));
    if (size < header || size > data.length - offset) throw new ApiError(400, "Invalid or incomplete HEIC photo.");
    offset += size;
  }
}

let heicQueue = Promise.resolve();

/** Decoding HEIC needs a lot of memory, so only one of these photos is open at a time. */
function oneHeic(action) {
  const job = heicQueue.then(action);
  // A rejected upload must not prevent the next one from starting.
  heicQueue = job.then(() => undefined, () => undefined);
  return job;
}

/** The preview and thumbnail of a HEIC photo. `orientation` is the one of its EXIF data. */
async function convertHeic(data, { width, height, orientation, edit }) {
  const worker = new Worker(require.resolve("./heic-worker"), { workerData: { data, width, height, maxPixels, orientation, edit } });
  let timeout;
  const result = await new Promise((resolve, reject) => {
    timeout = setTimeout(() => reject(new ApiError(503, "HEIC decoding timed out. Please retry.")), 60_000);
    worker.once("message", resolve);
    worker.once("error", (error) => {
      console.warn("HEIC decoder failed:", error.message);
      reject(error);
    });
    worker.once("exit", () => reject(new Error("HEIC decoder exited without a result")));
  }).finally(() => {
    clearTimeout(timeout);
    return worker.terminate();
  });
  if (result.overLimit) throw new ApiError(413, "Photos must be at most 50 megapixels.");
  // Buffers arrive from a worker as plain byte arrays.
  const asBuffer = ({ buffer, byteOffset, byteLength }) => Buffer.from(buffer, byteOffset, byteLength);
  return { ...result, preview: asBuffer(result.preview), thumbnail: asBuffer(result.thumbnail) };
}

const openPhoto = (data) => sharp(data, { limitInputPixels: maxPixels, failOn: "warning" });

/** Creates the preview and thumbnail of an edited photo from the original file, which is only read. */
async function renderEdit(data, edit) {
  const { format, width, height, orientation = 1, exif } = await openPhoto(data).metadata();
  if (format !== "heif") return editedDerivatives(() => openPhoto(data), { width, height, orientation }, edit);
  const tags = exif ? readExif(exif) : {};
  return oneHeic(() => convertHeic(data, { width, height, orientation: tags.exif?.Orientation?.value, edit }));
}

async function processPhoto(data) {
  if (data.length > maxBytes) throw new ApiError(413, "Photos must be at most 25 MB.");
  const { describeMetadata } = await import("./metadata.mjs");
  try {
    const container = data.toString("latin1", 4, 8) === "ftyp";
    if (container) validateHeic(data);
    const { format, compression, width, height, pages, exif } = await openPhoto(data).metadata();
    const heic = container && format === "heif" && compression === "hevc";
    if ((!heic && !["jpeg", "png", "webp"].includes(format)) || pages > 1) {
      throw new ApiError(415, "Choose a single still JPEG, PNG, WebP or HEIC photo.");
    }
    const tags = exif ? readExif(exif) : {};
    const properties = describeMetadata(tags);
    if (properties.some(([, value]) => value.length > 1024)) throw new ApiError(400, "Photo metadata is too long.");
    let variants;
    if (heic) variants = await oneHeic(() => convertHeic(data, { width, height, orientation: tags.exif?.Orientation?.value }));
    else variants = await derivatives(() => openPhoto(data).autoOrient());
    return {
      metadata: { width, height, contentType: heic ? "image/heic" : `image/${format}`, size: data.length, properties: JSON.stringify(properties) },
      ...variants,
    };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error.message.includes("pixel limit")) throw new ApiError(413, "Photos must be at most 50 megapixels.");
    throw new ApiError(400, "Cannot decode this photo. Choose a valid still JPEG, PNG, WebP or HEIC image.");
  }
}

/** Removes the files of a photo, including the pictures made for its edit. */
async function removeFiles(media, { blobPrefix, editPrefix }) {
  if (blobPrefix) await media.remove(blobPrefix);
  if (editPrefix) await media.remove(editPrefix);
}

// Claim cleanup with the same ETag used by publication. If the commit succeeded
// but its response was lost, this transition fails before any blob is deleted.
async function discard(table, media, row) {
  const { etag } = await table.updateEntity({ ...row, state: "cleaning" }, "Replace", { etag: row.etag });
  await removeFiles(media, row);
  await table.deleteEntity(partitionKey, row.rowKey, { etag });
}

const isStatus = (error, ...statuses) => statuses.includes(error.statusCode);

/** `select` limits the reply to the columns that are needed. */
function listRows(table, filter, select) {
  return table.listEntities({ queryOptions: { filter: `PartitionKey eq '${partitionKey}' and ${filter}`, select } });
}
const withPrefix = (prefix) => `RowKey ge '${prefix}' and RowKey lt '${prefix}~'`;

/** Everybody's favorites have keys of this form; see favorites.js. */
const favorites = withPrefix("f!");
/** The album each person chose for the top; see featured.js. */
const featuredAlbums = withPrefix("h!");

async function removeRows(table, filter, onRemoved = () => {}) {
  const rows = listRows(table, filter);
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (;;) {
      const { done, value } = await rows.next();
      if (done) return;
      await table.deleteEntity(partitionKey, value.rowKey).catch((error) => { if (!isStatus(error, 404)) throw error; });
      onRemoved(value);
    }
  }));
}

/**
 * Removes a deleted photo's blobs, replaced edits, reactions, comments, face tags, face data and favorites, then keeps an ID-only
 * tombstone so that a replayed upload cannot restore it. Safe to repeat after a partial failure.
 * `people` receives who was tagged in the photo, for removeUnused in faces.js; the hourly cleanup does without.
 */
async function finishPhoto(table, media, { rowKey, albumId, id, blobPrefix, editPrefix, movedTo, movedId, etag }, people = new Set()) {
  await removeFiles(media, { blobPrefix, editPrefix });
  const { finishEdit, replacedEdits } = require("./edits");
  for await (const row of listRows(table, replacedEdits(albumId, id))) await finishEdit(table, media, row);
  await removeRows(table, withPrefix(reactionPrefix(albumId, id)));
  await removeRows(table, withPrefix(commentPrefix(albumId, id)));
  await removeRows(table, withPrefix(faceTagPrefix(albumId, id)), ({ personId }) => people.add(personId));
  await require("./recognition").forgetPhoto(table, albumId, id);
  await require("./photo-search-albums").forgetPhoto(table, albumId, id);
  await removeRows(table, `${favorites} and albumId eq '${albumId}' and photoId eq '${id}'`);
  await removeRows(table, withPrefix(overviewPrefix(albumId)));
  await require("./activity").forgetPhoto(table, albumId, id);
  try {
    await table.updateEntity({
      partitionKey, rowKey, albumId, id, kind: "photo", state: "deleted", ...(movedTo ? { movedTo, movedId } : {}),
    }, "Replace", { etag });
  } catch (error) {
    // Another attempt finished first, or the whole album was cleaned up.
    if (!isStatus(error, 404, 412)) throw error;
  }
}

/** Starts permanent deletion: from here on the photo cannot be restored and keeps no details. */
const deletingRow = ({ rowKey, albumId, id, blobPrefix, editPrefix, etag }) => ["update", {
  partitionKey, rowKey, albumId, id, kind: "photo", state: "deleting",
  ...(blobPrefix ? { blobPrefix } : {}), ...(editPrefix ? { editPrefix } : {}),
}, "Replace", { etag }];

/** Counts a photo that becomes visible in the album, and lets the first photo be the automatic cover. */
function addToAlbum(album, id) {
  const position = orderedPhotoId.test(id) ? id.slice(0, 21) : "";
  if (!album.coverPhotoId || (position && album.coverPosition && position < album.coverPosition)) {
    album.coverPhotoId = id;
    album.coverPosition = position;
    album.coverFraming = "";
  }
  album.photoCount++;
}

/** Counts photos that leave the album. If the cover is among them, the first remaining photo becomes the automatic cover. */
async function removeFromAlbum(table, album, ids) {
  album.photoCount = Math.max(0, album.photoCount - ids.length);
  if (!ids.includes(album.coverPhotoId)) return;
  let cover = "";
  for await (const candidate of listRows(table, `${withPrefix(photoPrefix(album.id))} and state eq 'ready'`)) {
    if (ids.includes(candidate.id)) continue;
    cover = candidate.id;
    break;
  }
  album.coverPhotoId = cover;
  album.coverPosition = orderedPhotoId.test(cover) ? cover.slice(0, 21) : "";
  album.coverFraming = "";
}

/**
 * Removes everything left behind a deleted-album marker, then the marker.
 * Returns false if time ran out; throws the first failure after trying every row.
 */
async function cleanAlbum(table, media, marker, deadline = Infinity) {
  let complete = true;
  let failure;
  async function each(filter, action) {
    const rows = listRows(table, filter);
    async function worker() {
      for (;;) {
        if (Date.now() > deadline) { complete = false; return; }
        const { done, value } = await rows.next();
        if (done) return;
        try { await action(value); }
        catch (error) { if (!isStatus(error, 404)) failure ??= error; }
      }
    }
    await Promise.all(Array.from({ length: 8 }, worker));
  }
  const remove = (row) => table.deleteEntity(partitionKey, row.rowKey, { etag: row.etag });
  // A pending row's uploader may still be writing blobs. It cannot publish without
  // the album and discards its own row; the hourly sweep covers interrupted ones.
  await each(`${withPrefix(photoPrefix(marker.id))} and state ne 'pending'`, async (row) => {
    await removeFiles(media, row);
    await remove(row);
  });
  const { finishEdit, replacedEdits } = require("./edits");
  await each(replacedEdits(marker.id), (row) => finishEdit(table, media, row));
  await each(withPrefix(batchKey(marker.id, "")), remove);
  // After the photos, because marking one needs its row.
  await each(`${favorites} and albumId eq '${marker.id}'`, remove);
  // Whoever chooses another album meanwhile keeps that choice.
  await each(`${featuredAlbums} and albumId eq '${marker.id}'`, (row) =>
    remove(row).catch((error) => { if (!isStatus(error, 412)) throw error; }));
  // After the photos: whoever responds to one or tags someone meanwhile checks it again and removes their own row.
  // Without the switch of photo search, no fingerprint can be added after them.
  await require("./photo-search-albums").forgetSwitch(table, marker.id);
  for (const prefix of ["r", "c", "t", "n", "l", "g"]) await each(withPrefix(`${prefix}!${marker.id}!`), remove);
  if (!await require("./recognition").forgetAlbum(table, marker.id, deadline)) complete = false;
  await each(require("./connections").differentFilter("album", marker.id), remove);
  for (const filter of require("./activity").albumFilters(marker.id)) await each(filter, remove);
  await each(`kind eq 'membership' and albumId eq '${marker.id}'`, remove);
  if (failure) throw failure;
  if (complete) await remove(marker).catch((error) => { if (!isStatus(error, 404)) throw error; });
  return complete;
}

async function deleteAlbum(request, identity, { table, media, access, guard, requireMatch }) {
  const { albumId } = request.params;
  const marker = await retryConflict(async () => {
    const { album } = await access(albumId, identity, ["Admin"]);
    requireMatch(request, album);
    let other;
    for await (const candidate of listRows(table, `${withPrefix("a!")} and kind eq 'album'`)) {
      if (candidate.id === albumId) continue;
      other = candidate;
      break;
    }
    if (!other) {
      throw new ApiError(409, "This is the only album in the gallery. Create another album before deleting it.", undefined, "last_album");
    }
    const marker = { partitionKey, rowKey: album.rowKey, id: albumId, kind: "deleted-album" };
    // Guarding the surviving album stops two concurrent requests deleting the last two.
    await table.submitTransaction([guard(other), ["update", marker, "Replace", { etag: album.etag }]]);
    return marker;
  });
  try {
    // Stay within the browser's 15-second request limit; the hourly sweep resumes the rest.
    return { cleanupPending: !await cleanAlbum(table, media, { ...marker, etag: "*" }, Date.now() + 8000) };
  } catch {
    return { cleanupPending: true };
  }
}

async function sweep(table, media, now = Date.now(), photoSearch) {
  const cutoff = new Date(now - 3600_000).toISOString();
  let failure;
  // One failing record must not keep the others from being cleaned up.
  async function attempt(action) {
    try { await action(); }
    catch (error) { if (!isStatus(error, 404, 412)) failure ??= error; }
  }
  const states = "(state eq 'pending' or state eq 'cleaning' or state eq 'deleting')";
  const expired = new Date(now - binDays * 86_400_000).toISOString();
  for await (const row of listRows(table, `kind eq 'photo' and ((${states} and Timestamp lt datetime'${cutoff}')` +
    ` or (state eq 'binned' and deletedAt lt '${expired}'))`)) {
    if (row.state === "binned") {
      await attempt(async () => {
        // The ETag lets only one of a restore and this expiry succeed.
        const [, deleting, mode, options] = deletingRow(row);
        const { etag } = await table.updateEntity(deleting, mode, options);
        await finishPhoto(table, media, { ...deleting, etag });
      });
    } else if (row.state === "deleting") await attempt(() => finishPhoto(table, media, row));
    else if (row.blobPrefix) await attempt(() => discard(table, media, row));
  }
  for await (const marker of listRows(table, `${withPrefix("a!")} and kind eq 'deleted-album'`)) {
    await attempt(() => cleanAlbum(table, media, marker));
  }
  await attempt(() => require("./edits").sweepEdits(table, media, cutoff, attempt));
  await attempt(() => require("./activity").sweepActivity(table, now, attempt));
  await attempt(() => require("./faces").sweepFaces(table, now, attempt));
  await attempt(() => require("./recognition").sweepRecognition(table, attempt));
  await attempt(() => require("./photo-search-albums").sweepPhotoSearch(table, photoSearch, now, attempt));
  await attempt(() => require("./overview").sweepOverviews(table, attempt));
  if (failure) throw failure;
}

async function retryConflict(action) {
  for (let attempt = 0; ; attempt++) {
    try { return await action(); }
    catch (error) {
      if (![409, 412].includes(error.statusCode)) throw error;
      if (attempt === 5) throw new ApiError(503, "The album is being changed by someone else. Please retry.");
    }
  }
}

/** A file date is only a hint, so an unusable one is dropped instead of rejecting the photo. */
function fileDate(value) {
  const time = Date.parse(value || "");
  return time > 0 && time < Date.now() + 86_400_000 ? new Date(time).toISOString() : "";
}

async function upload(request, identity, { table, media, get, access, guard, photoSearch }) {
  const { albumId } = request.params;
  const authorize = () => access(albumId, identity, allowed);
  const { member } = await authorize();
  const query = new URL(request.url).searchParams;
  const batch = query.get("batch");
  const index = query.get("index");
  const name = request.headers.get("x-photo-name");
  if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(batch) || !/^(0|[1-9]\d{0,8})$/.test(index)) {
    throw new ApiError(400, "Supply a batch UUID and file index.");
  }
  let filename;
  try { filename = decodeURIComponent(name || ""); }
  catch { throw new ApiError(400, "Invalid filename encoding."); }
  if (!filename.trim() || filename.length > 255 || /[\\/\x00-\x1f]/.test(filename)) throw new ApiError(400, "Invalid filename.");
  if (Number(request.headers.get("content-length")) > maxBytes) throw new ApiError(413, "Photos must be at most 25 MB.");
  const data = Buffer.from(await received(request.arrayBuffer()));
  if (data.length > maxBytes) throw new ApiError(413, "Photos must be at most 25 MB.");
  const digest = createHash("sha256").update(data).digest("hex");
  const batchRow = batchKey(albumId, batch);
  // Allocate a server-ordered batch once, independent of which file arrives first.
  const sequence = await retryConflict(async () => {
    const existing = await get(batchRow);
    if (existing) {
      if (existing.subject !== identity.subject) throw new ApiError(409, "This batch belongs to another uploader.");
      return existing.sequence;
    }
    const { album } = await authorize();
    const sequence = (album.lastBatch || 0) + 1;
    await table.submitTransaction([guard({ ...album, lastBatch: sequence }),
      ["create", { partitionKey, rowKey: batchRow, kind: "batch", sequence, subject: identity.subject }]]);
    return sequence;
  });
  const position = String(sequence).padStart(12, "0") + index.padStart(9, "0");
  const id = `${position}-${batch}`;
  const rowKey = photoKey(albumId, id);
  const existing = await get(rowKey);
  if (existing) {
    if (existing.state === "binned") throw new ApiError(410, "This photo is in the recycle bin. Restore it there, or add the file again.");
    if (existing.movedTo) throw new ApiError(410, "This photo was moved to another album. Add the file again to have it here as well.");
    if (["deleting", "deleted"].includes(existing.state)) throw new ApiError(410, "This photo was deleted. Add the file again to restore it.");
    if (existing.digest !== digest || existing.name !== filename) throw new ApiError(409, "File changed for this upload ID.");
    if (existing.state === "ready") return { id };
    if (existing.state !== "cleaning") throw new ApiError(503, "This upload is still processing. Please retry.");
    await discard(table, media, existing);
  }
  const { metadata, preview, thumbnail } = await processPhoto(data);
  const blobPrefix = `${albumId}/${id}/${randomUUID()}`;
  const photo = { partitionKey, rowKey, albumId, id, kind: "photo", name: filename, digest, blobPrefix,
    uploadedAt: new Date().toISOString(), fileDate: fileDate(query.get("modified")),
    ...uploaderFields(member, identity), ...metadata };
  try {
    const { etag } = await table.createEntity({ ...photo, state: "pending" });
    await media.write(blobPrefix, "original", data, metadata.contentType);
    await media.write(blobPrefix, "preview", preview, "image/webp");
    await media.write(blobPrefix, "thumbnail", thumbnail, "image/webp");
    const album = await retryConflict(async () => {
      const { album, member } = await authorize();
      addToAlbum(album, id);
      // Read after the album: its guard then lets only one photo of the upload add the entry.
      await require("./activity").recordPhoto({ table, guard }, album, [["update", { ...photo, state: "ready" }, "Replace", { etag }]],
        { member, identity }, id, await get(batchRow));
      return album;
    });
    await require("./photo-search-albums").photosAdded(photoSearch, album, [id]);
    return { id };
  } catch (error) {
    const current = await get(rowKey);
    if (current?.state === "ready" && current.digest === digest && current.name === filename) return { id };
    if (current?.state === "pending" && current.blobPrefix === blobPrefix) await discard(table, media, current);
    if (error instanceof ApiError) throw error;
    throw new ApiError(503, "Photo storage failed. Please retry.");
  }
}

async function setCover(albumId, photoId, identity, { table, access, readyPhoto, guard }) {
  return retryConflict(async () => {
    const { album, member } = await access(albumId, identity, allowed);
    // Read after the album: its guard then rejects a photo removed in the meantime.
    const photo = await readyPhoto(albumId, photoId, true);
    if (!photo) throw new ApiError(404, "Photo not found in this album, or its upload is incomplete.");
    if (album.coverPhotoId === photoId && !album.coverPosition) return { album, member };
    const framing = album.coverPhotoId === photoId ? album.coverFraming || ""
      : JSON.stringify(await require("./cover-framing").automaticFraming(table, albumId, photo));
    // Only automatic covers have a position, so uploads never replace a chosen one.
    await table.submitTransaction([guard({ ...album, coverPhotoId: photoId, coverPosition: "", coverFraming: framing })]);
    return access(albumId, identity);
  });
}

/** Corrects when photos were taken. The original files and their embedded metadata stay unchanged. */
async function setDate(albumId, photoIds, date, identity, { table, access, guard, findPhoto }) {
  await retryConflict(async () => {
    const { album } = await access(albumId, identity, allowed);
    // Read after the album: its guard then rejects a photo removed in the meantime.
    const photos = await Promise.all(photoIds.map((id) => findPhoto(albumId, id)));
    if (photos.some((photo) => photo?.state !== "ready")) throw new ApiError(404, "Some photos were not found in this album. Reload it before trying again.");
    await table.submitTransaction([guard(album), ...photos.map((photo) => ["update",
      // This write replaces the row timestamp, so keep the upload date it stood for.
      { ...photo, date, uploadedAt: photo.uploadedAt || photo.timestamp || "" }, "Replace", { etag: photo.etag }])]);
  });
  const { album, member } = await access(albumId, identity);
  const photos = await Promise.all(photoIds.map((id) => findPhoto(albumId, id)));
  return { album, member, photos: photos.filter((photo) => photo?.state === "ready") };
}

module.exports = {
  processPhoto, renderEdit, upload, setCover, setDate, deleteAlbum, sweep,
  allowed, deletingRow, discard, finishPhoto, listRows, withPrefix, retryConflict, addToAlbum, removeFromAlbum,
};
