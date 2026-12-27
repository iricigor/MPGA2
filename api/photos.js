const { randomUUID, createHash } = require("node:crypto");
const sharp = require("sharp");
const ExifReader = require("exifreader");
const { ApiError, partitionKey, photoKey } = require("./gallery");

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
    // The pixels already decoded, so unreadable metadata must not reject the photo.
    console.warn("Photo metadata could not be read:", error.message);
    return {};
  }
}

async function processPhoto(data) {
  if (data.length > maxBytes) throw new ApiError(413, "Photos must be at most 25 MB.");
  const { describeMetadata } = await import("./metadata.mjs");
  try {
    const image = sharp(data, { limitInputPixels: maxPixels, failOn: "warning" });
    const { format, width, height, pages, exif } = await image.metadata();
    if (!["jpeg", "png", "webp"].includes(format) || pages > 1) {
      throw new ApiError(415, "Choose a still JPEG, PNG or WebP photo.");
    }
    const resize = (size, quality) => image.clone().autoOrient()
      .resize(size, size, { fit: "inside", withoutEnlargement: true }).webp({ quality }).toBuffer();
    const preview = await resize(2048, 85);
    const thumbnail = await resize(512, 80);
    const properties = exif ? describeMetadata(readExif(exif)) : [];
    if (properties.some(([, value]) => value.length > 1024)) throw new ApiError(400, "Photo metadata is too long.");
    return {
      metadata: { width, height, contentType: `image/${format}`, size: data.length, properties: JSON.stringify(properties) },
      preview, thumbnail,
    };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error.message.includes("pixel limit")) throw new ApiError(413, "Photos must be at most 50 megapixels.");
    throw new ApiError(400, "Cannot decode this photo. Choose a valid JPEG, PNG or WebP image.");
  }
}

// Claim cleanup with the same ETag used by publication. If the commit succeeded
// but its response was lost, this transition fails before any blob is deleted.
async function discard(table, media, row) {
  const { etag } = await table.updateEntity({ ...row, state: "cleaning" }, "Replace", { etag: row.etag });
  await media.remove(row.blobPrefix);
  await table.deleteEntity(partitionKey, row.rowKey, { etag });
}

async function sweep(table, media, now = Date.now()) {
  const cutoff = new Date(now - 3600_000).toISOString();
  const filter = `PartitionKey eq '${partitionKey}' and kind eq 'photo' and (state eq 'pending' or state eq 'cleaning') and Timestamp lt datetime'${cutoff}'`;
  for await (const row of table.listEntities({ queryOptions: { filter } })) {
    if (!row.blobPrefix) continue;
    try { await discard(table, media, row); }
    catch (error) { if (![404, 412].includes(error.statusCode)) throw error; }
  }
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

async function upload(request, identity, { table, media, get, access, guard }) {
  const { albumId } = request.params;
  const authorize = () => access(albumId, identity, allowed);
  await authorize();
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
  const batchKey = `b!${albumId}!${batch}`;
  // Allocate a server-ordered batch once, independent of which file arrives first.
  const sequence = await retryConflict(async () => {
    const existing = await get(batchKey);
    if (existing) {
      if (existing.subject !== identity.subject) throw new ApiError(409, "This batch belongs to another uploader.");
      return existing.sequence;
    }
    const { album } = await authorize();
    const sequence = (album.lastBatch || 0) + 1;
    await table.submitTransaction([guard({ ...album, lastBatch: sequence }),
      ["create", { partitionKey, rowKey: batchKey, kind: "batch", sequence, subject: identity.subject }]]);
    return sequence;
  });
  const position = String(sequence).padStart(12, "0") + index.padStart(9, "0");
  const id = `${position}-${batch}`;
  const rowKey = photoKey(albumId, id);
  const existing = await get(rowKey);
  if (existing) {
    if (existing.digest !== digest || existing.name !== filename) throw new ApiError(409, "File changed for this upload ID.");
    if (existing.state === "ready") return { id };
    if (existing.state !== "cleaning") throw new ApiError(503, "This upload is still processing. Please retry.");
    await discard(table, media, existing);
  }
  const { metadata, preview, thumbnail } = await processPhoto(data);
  const blobPrefix = `${albumId}/${id}/${randomUUID()}`;
  const photo = { partitionKey, rowKey, albumId, id, kind: "photo", name: filename, digest, blobPrefix, ...metadata };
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

module.exports = { processPhoto, upload, setCover, sweep };
