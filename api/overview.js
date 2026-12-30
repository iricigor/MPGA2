const { deflateRawSync, inflateRawSync } = require("node:zlib");
const { ApiError, albumKey, overviewPrefix, partitionKey } = require("./gallery");
const { listRows, withPrefix } = require("./photos");
const {
  candidates, day, dayIn, factsOf, inGroups, isBefore, pace, photoDate, positionFrom, readPhotos, rowIn, short, tokenFor,
} = require("./search");

/** What one request may read or return. An album that was started is finished if the time allows it, so it can be remembered. */
const stepRows = 20_000;
const stepMs = 6000;
const stepPhotos = 3000;

const columns = [
  "RowKey", "Timestamp", "id", "state", "date", "fileDate", "uploadedAt", "properties", "tags",
  "width", "height", "shownWidth", "shownHeight", "editVersion",
];

/** A row holds at most 1 MB, and each of its properties 64 KB. */
const maxBytes = 900_000;
const partBytes = 65_536;

const isMissing = (error) => error.statusCode === 404;

function coordinates(text) {
  const match = /^(-?\d{1,2}(?:\.\d+)?), (-?\d{1,3}(?:\.\d+)?)$/.exec(text);
  const [latitude, longitude] = match ? [Number(match[1]), Number(match[2])] : [];
  return match && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180 ? [latitude, longitude] : undefined;
}

/**
 * The facts of one photo that hold for everybody: everything its date can come from, its size, the version of its edit,
 * which tells its pictures apart in the caches of the clients, where it was taken, and its tags. What is empty is left out.
 * The date itself is not among them, because it also depends on the album and the time zone.
 */
function shortEntry(photo) {
  const { captured, location, tags } = factsOf(photo);
  const { id, date, fileDate, width, height, shownWidth, shownHeight, editVersion } = photo;
  const entry = {
    id, date, captured, fileDate, uploadedAt: photo.uploadedAt || photo.timestamp, width, height, shownWidth, shownHeight,
    editVersion, location: coordinates(location), tags: tags.length && tags,
  };
  return Object.fromEntries(Object.entries(entry).filter(([, value]) => value));
}

/** A new format of the facts needs another key, because rows of the old one stay valid until their album changes. */
const factsKey = (albumId) => `${overviewPrefix(albumId)}list`;

/**
 * Remembers the facts of a whole album, so that nobody reads all its photos again until the album changes.
 * Every change of a photo also changes the ETag of the album.
 */
async function remember(table, liveAlbum, album, facts) {
  const data = deflateRawSync(JSON.stringify(facts));
  if (data.length > maxBytes) return;
  const row = { partitionKey, rowKey: factsKey(album.id), kind: "overview", albumId: album.id, version: album.etag };
  for (let part = 0; part * partBytes < data.length; part++) {
    row[`part${part}`] = data.subarray(part * partBytes, (part + 1) * partBytes);
  }
  try {
    await table.upsertEntity(row, "Replace");
    // A photo deleted meanwhile must leave nothing behind. The hourly cleanup looks for such rows too.
    if ((await liveAlbum(album.id))?.etag !== album.etag) await table.deleteEntity(partitionKey, row.rowKey);
  } catch { /* The next request reads the photos again. */ }
}

async function remembered(table, album) {
  let row;
  try { row = await table.getEntity(partitionKey, factsKey(album.id)); }
  catch (error) { if (isMissing(error)) return undefined; throw error; }
  if (row.version !== album.etag) return undefined;
  const parts = [];
  while (row[`part${parts.length}`]) parts.push(row[`part${parts.length}`]);
  try { return JSON.parse(inflateRawSync(Buffer.concat(parts), { maxOutputLength: 100_000_000 })); }
  catch { return undefined; }
}

/**
 * The facts of an album's photos after the row with the given key, in the order of their upload: from what is remembered
 * of the album, or read in bounded steps. `last` is the row to continue after when the step was used up.
 */
async function photoFacts(album, row, known, { table, liveAlbum, step }) {
  // The keys of the oldest photos do not follow from their IDs, so only the rows themselves tell what comes after a given one.
  if (known && !row) return { facts: known };
  const facts = [];
  const last = await readPhotos(album.id, row, { table, step, columns, visit(photo) { facts.push(shortEntry(photo)); } });
  if (!row && !last) await remember(table, liveAlbum, album, facts);
  return { facts, last };
}

/** Removes what is remembered of albums that were changed or deleted since, or in a format of an earlier version. */
async function sweepOverviews(table, attempt) {
  for await (const { rowKey, albumId, version, etag } of listRows(table, withPrefix("l!"), ["RowKey", "albumId", "version"])) {
    await attempt(async () => {
      const album = await table.getEntity(partitionKey, albumKey(albumId)).catch((error) => { if (!isMissing(error)) throw error; });
      if (album?.etag !== version || rowKey !== factsKey(albumId)) await table.deleteEntity(partitionKey, rowKey, { etag });
    });
  }
}

const isLeapYear = (year) => new Date(Date.UTC(year, 1, 29)).getUTCMonth() === 1;

/** The same day in earlier years. Without a 29 February of its own, a year shows those photos a day earlier. */
function sameDayBefore(today) {
  const days = [today.slice(5)];
  if (days[0] === "02-28" && !isLeapYear(Number(today.slice(0, 4)))) days.push("02-29");
  return (date) => date.length === 10 && date.slice(0, 4) < today.slice(0, 4) && days.includes(date.slice(5));
}

/**
 * The date and place of every photo in the albums this person is a member of, in bounded steps.
 * With `onThisDay` only those that were certainly taken on this day in an earlier year.
 */
async function overview(request, identity, { table, liveAlbum, memberFor }) {
  const params = new URL(request.url).searchParams;
  const zone = short(params, "zone", 100);
  const today = day(params, "onThisDay");
  const scope = JSON.stringify(["overview", zone, today]);
  const position = positionFrom(params.get("cursor"), scope);
  const isWanted = today ? sameDayBefore(today) : Boolean;
  // Upload and file dates only suggest when a photo was taken.
  const localDay = today ? () => "" : dayIn(zone);

  const albums = (await candidates(identity, undefined, { table, liveAlbum })).filter(({ place }) => !isBefore(place, position.place));
  const step = pace(stepRows, stepMs);
  const found = [];
  let count = 0;
  const reply = (next) => ({ albums: found, cursor: tokenFor(scope, next) });
  for (let start = 0; start < albums.length; start += 10) {
    const group = await Promise.all(albums.slice(start, start + 10).map(async ({ album, place }) => {
      const member = await memberFor(album, identity);
      return { album, place, member, known: member && await remembered(table, album) };
    }));
    for (const { album, place, member, known } of group) {
      if (!member) continue;
      if (step.spent() || count >= stepPhotos) return reply({ place, row: "" });
      const { facts, last } = await photoFacts(album, rowIn(album.id, position), known, { table, liveAlbum, step });
      const photos = facts.map(({ id, captured, location, editVersion, ...photo }) => ({
        id, date: photoDate({ photo, captured }, album, localDay).slice(0, 10),
        ...(location && { location }), ...(editVersion && { editVersion }),
      })).filter(({ date }) => isWanted(date));
      if (photos.length) found.push({ id: album.id, title: album.title, photos });
      count += photos.length;
      if (last) return reply({ place, row: last });
    }
  }
  return reply();
}

const isIdentifier = (value) => typeof value === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(value);

/** The listed photos with all that a grid and the viewer show. What the person cannot see is left out, like what does not exist. */
async function listedPhotos({ photos, ...rest }, identity, { liveAlbum, memberFor, findPhoto, photoDtos }) {
  if (Object.keys(rest).length || !Array.isArray(photos) || !photos.length || photos.length > 50 ||
      !photos.every((photo) => isIdentifier(photo?.albumId) && isIdentifier(photo?.photoId))) {
    throw new ApiError(400, "Supply between 1 and 50 photos as { albumId, photoId }.", "photos");
  }
  const wanted = Map.groupBy(photos, ({ albumId }) => albumId);
  const items = await inGroups([...wanted], 8, async ([albumId, entries]) => {
    const album = await liveAlbum(albumId);
    const member = album && await memberFor(album, identity);
    if (!member) return [];
    const rows = await inGroups([...new Set(entries.map(({ photoId }) => photoId))], 10, (id) => findPhoto(albumId, id));
    const ready = rows.filter((photo) => photo?.state === "ready");
    return (await photoDtos(albumId, ready, member, identity)).map((photo) => ({ ...photo, albumId, albumTitle: album.title }));
  });
  return { items: items.flat() };
}

module.exports = { overview, listedPhotos, sweepOverviews, isIdentifier, photoFacts, remembered, stepMs, stepRows };
