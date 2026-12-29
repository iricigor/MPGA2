const variants = ["original", "preview", "thumbnail"];
const emptyUsage = () => ({ original: 0, preview: 0, thumbnail: 0, total: 0 });

function add(usage, variant, size) {
  if (variant) usage[variant] += size;
  usage.total += size;
}

function valueBytes(value) {
  if (typeof value === "string") return value.length * 2 + 4;
  if (typeof value === "boolean") return 1;
  if (Number.isInteger(value) && Math.abs(value) < 2 ** 31) return 4;
  if (value instanceof Uint8Array) return value.length + 4;
  return 8;
}

/** Azure's published approximation of a record's size; service overhead is not visible to the application. */
function entityBytes({ partitionKey, rowKey, etag, timestamp, ...properties }) {
  let bytes = 4 + (partitionKey.length + rowKey.length) * 2;
  for (const [name, value] of Object.entries(properties)) {
    if (value === null || value === undefined || name.startsWith("odata.")) continue;
    bytes += 8 + name.length * 2 + valueBytes(value);
  }
  return bytes;
}

/** Measures all stored files, including those left by deleted albums and unfinished uploads. */
async function measureStorage({ table, media }) {
  const blobs = emptyUsage();
  const byAlbum = new Map();
  for await (const { name, size } of media.files()) {
    const [albumId, , , ...rest] = name.split("/");
    const variant = rest.length === 1 && variants.includes(rest[0]) ? rest[0] : undefined;
    if (!byAlbum.has(albumId)) byAlbum.set(albumId, emptyUsage());
    add(byAlbum.get(albumId), variant, size);
    add(blobs, variant, size);
  }
  // Albums are read after files, so an album created meanwhile still gets its name.
  const albums = [];
  let tableBytes = 0;
  for await (const entity of table.listEntities()) {
    tableBytes += entityBytes(entity);
    if (entity.kind !== "album") continue;
    albums.push({ id: entity.id, title: entity.title, photoCount: entity.photoCount,
      ...(byAlbum.get(entity.id) ?? emptyUsage()) });
    byAlbum.delete(entity.id);
  }
  const unassigned = emptyUsage();
  for (const usage of byAlbum.values()) {
    for (const key of Object.keys(unassigned)) unassigned[key] += usage[key];
  }
  return { measuredAt: new Date().toISOString(), albums, unassigned, blobs, tableEstimate: tableBytes };
}

module.exports = { measureStorage };
