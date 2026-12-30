const { ApiError, binDays, photoPrefix } = require("./gallery");
const { allowed, listRows, withPrefix } = require("./photos");

const columns = ["RowKey", "id", "name", "digest", "state", "deletedAt"];

/** How long the fingerprints of an album stay in memory, and of how many albums at once. */
const keptMs = 10 * 60_000;
const maxAlbums = 10;

/** The storage service sets the times of changes. This allows for its servers' clocks not agreeing exactly. */
const clockMarginMs = 2000;

/** The albums whose fingerprints are in memory, for each table. */
const tables = new WeakMap();

/** Reads the photos that changed since the last time, or all of them the first time. */
async function refresh(photos, table, album) {
  // Every change of a photo also changes the ETag of its album.
  if (photos.version === album.etag) return;
  const changed = photos.version
    ? `Timestamp ge datetime'${new Date(Date.parse(photos.changedAt) - clockMarginMs).toISOString()}'`
    : "(state eq 'ready' or state eq 'binned')";
  const rows = [];
  for await (const row of listRows(table, `${withPrefix(photoPrefix(album.id))} and ${changed}`, columns)) rows.push(row);
  for (const row of rows) {
    const known = photos.rows.get(row.rowKey);
    if (known) photos.copies.get(known.digest).delete(row.rowKey);
    photos.rows.delete(row.rowKey);
    if (!row.digest || !["ready", "binned"].includes(row.state)) continue;
    photos.rows.set(row.rowKey, row);
    if (!photos.copies.has(row.digest)) photos.copies.set(row.digest, new Set());
    photos.copies.get(row.digest).add(row.rowKey);
  }
  Object.assign(photos, { version: album.etag, changedAt: album.timestamp });
}

/**
 * Gives the copies of a photo in an album, in album order. An import asks about a few photos at a time and changes the
 * album in between, so all photos are read once, and after that only those that changed.
 */
async function photosByDigest(table, album) {
  if (!tables.has(table)) tables.set(table, new Map());
  const albums = tables.get(table);
  for (const [id, { since }] of albums) if (Date.now() - since > keptMs) albums.delete(id);
  let photos = albums.get(album.id);
  if (!photos) {
    if (albums.size === maxAlbums) albums.delete(albums.keys().next().value);
    photos = { since: Date.now(), rows: new Map(), copies: new Map(), ready: Promise.resolve() };
    albums.set(album.id, photos);
  }
  // Requests at the same time share one reading.
  const reading = photos.ready.then(() => refresh(photos, table, album));
  photos.ready = reading.catch(() => {});
  await reading;
  return (digest) => [...photos.copies.get(digest) ?? []].sort().map((rowKey) => photos.rows.get(rowKey));
}

/** Finds photos of this album only, and binned ones only for people who may restore them. */
async function findDuplicates(albumId, input, identity, { table, access, deletionRule }) {
  const { album, member } = await access(albumId, identity, allowed);
  const { digests, ...rest } = input;
  if (Object.keys(rest).length || !Array.isArray(digests) || !digests.length || digests.length > 200 ||
      digests.some((digest) => typeof digest !== "string" || !/^[\da-f]{64}$/.test(digest))) {
    throw new ApiError(400, "Supply between 1 and 200 SHA-256 digests.");
  }
  const copiesOf = await photosByDigest(table, album);
  const mayRestore = deletionRule(albumId, member, identity);
  // The hourly cleanup removes what was in the bin for too long without changing the album.
  const expired = new Date(Date.now() - binDays * 86_400_000).toISOString();
  const items = [];
  for (const digest of new Set(digests)) {
    const copies = copiesOf(digest);
    // A photo in the album is a better answer than one in the bin.
    let found = copies.find(({ state }) => state === "ready");
    for (const copy of found ? [] : copies) {
      if (copy.deletedAt < expired || !await mayRestore(copy)) continue;
      found = copy;
      break;
    }
    if (found) items.push({ digest, id: found.id, name: found.name, inBin: found.state === "binned" });
  }
  return { items };
}

module.exports = { findDuplicates };
