const { randomUUID, createHash } = require("node:crypto");
const { Worker } = require("node:worker_threads");
const sharp = require("sharp");
const ExifReader = require("exifreader");
const { ApiError, partitionKey, photoKey, photoPrefix, batchKey, orderedPhotoId } = require("./gallery");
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

async function processHeic(data, width, height, orientation) {
  const worker = new Worker(require.resolve("./heic-worker"), { workerData: { data, width, height, maxPixels } });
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
  const image = sharp(result.pixels, { raw: { width, height, channels: 4 } });
  // libheif applies container transforms. Use EXIF only when these are absent.
  if (!result.transformed) {
    if ([2, 5, 7].includes(orientation)) image.flop();
    if (orientation === 4) image.flip();
    if (orientation === 3) image.rotate(180);
    if ([6, 7].includes(orientation)) image.rotate(90);
    if ([5, 8].includes(orientation)) image.rotate(270);
  }
  return derivatives(image);
}

async function derivatives(image) {
  const resize = (size, quality) => image.clone()
    .resize(size, size, { fit: "inside", withoutEnlargement: true }).webp({ quality }).toBuffer();
  return { preview: await resize(2048, 85), thumbnail: await resize(512, 80) };
}

async function processPhoto(data) {
  if (data.length > maxBytes) throw new ApiError(413, "Photos must be at most 25 MB.");
  const { describeMetadata } = await import("./metadata.mjs");
  try {
    const container = data.toString("latin1", 4, 8) === "ftyp";
    if (container) validateHeic(data);
    const image = sharp(data, { limitInputPixels: maxPixels, failOn: "warning" });
    const { format, compression, width, height, pages, exif } = await image.metadata();
    const heic = container && format === "heif" && compression === "hevc";
    if ((!heic && !["jpeg", "png", "webp"].includes(format)) || pages > 1) {
      throw new ApiError(415, "Choose a single still JPEG, PNG, WebP or HEIC photo.");
    }
    const tags = exif ? readExif(exif) : {};
    const properties = describeMetadata(tags);
    if (properties.some(([, value]) => value.length > 1024)) throw new ApiError(400, "Photo metadata is too long.");
    let variants;
    if (heic) {
      const job = heicQueue.then(() => processHeic(data, width, height, tags.exif?.Orientation?.value));
      // A rejected upload must not prevent the next one from starting.
      heicQueue = job.then(() => undefined, () => undefined);
      variants = await job;
    } else variants = await derivatives(image.autoOrient());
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

// Claim cleanup with the same ETag used by publication. If the commit succeeded
// but its response was lost, this transition fails before any blob is deleted.
async function discard(table, media, row) {
  const { etag } = await table.updateEntity({ ...row, state: "cleaning" }, "Replace", { etag: row.etag });
  await media.remove(row.blobPrefix);
  await table.deleteEntity(partitionKey, row.rowKey, { etag });
}

const isStatus = (error, ...statuses) => statuses.includes(error.statusCode);

function listRows(table, filter) {
  return table.listEntities({ queryOptions: { filter: `PartitionKey eq '${partitionKey}' and ${filter}` } });
}
const withPrefix = (prefix) => `RowKey ge '${prefix}' and RowKey lt '${prefix}~'`;

/**
 * Removes a deleted photo's blobs, then keeps an ID-only tombstone so that a
 * replayed upload cannot restore it. Safe to repeat after a partial failure.
 */
async function finishPhoto(table, media, { rowKey, albumId, id, blobPrefix, etag }) {
  if (blobPrefix) await media.remove(blobPrefix);
  try {
    await table.updateEntity({ partitionKey, rowKey, albumId, id, kind: "photo", state: "deleted" }, "Replace", { etag });
  } catch (error) {
    // Another attempt finished first, or the whole album was cleaned up.
    if (!isStatus(error, 404, 412)) throw error;
  }
}

async function deletePhoto(request, identity, { table, media, get, access, guard, findPhoto, deletionRule }) {
  const { albumId, recordId } = request.params;
  const row = await retryConflict(async () => {
    const { album, member } = await access(albumId, identity, allowed);
    const photo = await findPhoto(albumId, recordId);
    if (!["ready", "deleting", "deleted"].includes(photo?.state)) throw new ApiError(404, "Photo not found.");
    if (!await deletionRule(albumId, member, identity)(photo)) {
      throw new ApiError(403, "Contributors can delete only photos they uploaded.");
    }
    if (photo.state !== "ready") return photo;
    const changes = { photoCount: Math.max(0, album.photoCount - 1) };
    if (album.coverPhotoId === photo.id) {
      let cover = "";
      for await (const candidate of listRows(table, `${withPrefix(photoPrefix(albumId))} and state eq 'ready'`)) {
        if (candidate.id === photo.id) continue;
        cover = candidate.id;
        break;
      }
      changes.coverPhotoId = cover;
      changes.coverPosition = orderedPhotoId.test(cover) ? cover.slice(0, 21) : "";
    }
    // The count changes only together with leaving "ready", so a retry cannot decrement twice.
    await table.submitTransaction([guard({ ...album, ...changes }), ["update", {
      partitionKey, rowKey: photo.rowKey, albumId, id: photo.id, kind: "photo", state: "deleting",
      ...(photo.blobPrefix ? { blobPrefix: photo.blobPrefix } : {}),
    }, "Replace", { etag: photo.etag }]]);
    return get(photo.rowKey);
  });
  if (row?.state !== "deleting") return { cleanupPending: false };
  try {
    await finishPhoto(table, media, row);
    return { cleanupPending: false };
  } catch {
    return { cleanupPending: true };
  }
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
    if (row.blobPrefix) await media.remove(row.blobPrefix);
    await remove(row);
  });
  await each(withPrefix(batchKey(marker.id, "")), remove);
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

async function sweep(table, media, now = Date.now()) {
  const cutoff = new Date(now - 3600_000).toISOString();
  let failure;
  // One failing record must not keep the others from being cleaned up.
  async function attempt(action) {
    try { await action(); }
    catch (error) { if (!isStatus(error, 404, 412)) failure ??= error; }
  }
  const states = "(state eq 'pending' or state eq 'cleaning' or state eq 'deleting')";
  for await (const row of listRows(table, `kind eq 'photo' and ${states} and Timestamp lt datetime'${cutoff}'`)) {
    if (row.state === "deleting") await attempt(() => finishPhoto(table, media, row));
    else if (row.blobPrefix) await attempt(() => discard(table, media, row));
  }
  for await (const marker of listRows(table, `${withPrefix("a!")} and kind eq 'deleted-album'`)) {
    await attempt(() => cleanAlbum(table, media, marker));
  }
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

async function upload(request, identity, { table, media, get, access, guard }) {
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
  const data = Buffer.from(await request.arrayBuffer());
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
    await retryConflict(async () => {
      const { album } = await authorize();
      if (!album.coverPhotoId || (album.coverPosition && position < album.coverPosition)) {
        album.coverPhotoId = id;
        album.coverPosition = position;
      }
      album.photoCount++;
      await table.submitTransaction([guard(album), ["update", { ...photo, state: "ready" }, "Replace", { etag }]]);
    });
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
    if (!await readyPhoto(albumId, photoId, true)) throw new ApiError(404, "Photo not found in this album, or its upload is incomplete.");
    if (album.coverPhotoId === photoId && !album.coverPosition) return { album, member };
    // Only automatic covers have a position, so uploads never replace a chosen one.
    await table.submitTransaction([guard({ ...album, coverPhotoId: photoId, coverPosition: "" })]);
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

module.exports = { processPhoto, upload, setCover, setDate, deletePhoto, deleteAlbum, sweep };
