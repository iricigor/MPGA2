const { ApiError, photoPrefix } = require("./gallery");
const { fingerprintKey, fingerprintPrefix, fingerprintVersion, scoreAt } = require("./photo-search");
const { fingerprintsOf, rankPhotos, rate, readSearch, weakLast } = require("./photo-search-query");
const { listRows, withPrefix } = require("./photos");
const { candidates, identifier, inGroups, short } = require("./search");

const pageItems = 12;
/** The most that Table Storage returns at once. */
const pageRows = 1000;
/** Pages of fingerprints in memory at the same time, at 2 MB each. */
const pagesAtOnce = 8;

/** Runs at most `size` actions at the same time. The others wait for their turn. */
function limiter(size) {
  let free = size;
  const waiting = [];
  return async (action) => {
    if (free) free -= 1;
    else await new Promise((resolve) => { waiting.push(resolve); });
    try { return await action(); }
    finally {
      const next = waiting.shift();
      if (next) next();
      else free += 1;
    }
  };
}

/** Compares photo rows of one album with each side of the search. Photos without a fingerprint row are still being processed. */
async function comparePhotos(table, albumId, photos, wanted) {
  const missing = new Map(photos.map(({ id, rowKey }) => [id, rowKey]));
  const ids = [...missing.keys()];
  const [first, last] = [ids.reduce((a, b) => a < b ? a : b), ids.reduce((a, b) => a > b ? a : b)];
  const filter = `RowKey ge '${fingerprintKey(albumId, first)}' and RowKey le '${fingerprintKey(albumId, last)}' and version eq ${fingerprintVersion}`;
  const prints = [];
  for await (const page of listRows(table, filter, ["rowKey", "kind", "data"]).byPage({ maxPageSize: pageRows })) {
    for (const { rowKey, kind, data } of page) {
      const photoId = rowKey.slice(fingerprintPrefix(albumId).length);
      const photoRow = missing.get(photoId);
      // Photos in the recycle bin have fingerprints too.
      if (photoRow && kind === "fingerprint") prints.push([photoRow, Buffer.from(data)]);
      missing.delete(photoId);
    }
  }
  const { fingerprints, sides } = await wanted;
  return {
    waiting: missing.size,
    found: prints.map(([rowKey, data]) => ({
      albumId, rowKey, ...rate(fingerprints.map((fingerprint) => scoreAt(data, 0, fingerprint)), sides),
    })),
  };
}

/** Compares every photo on show in an album. The fingerprints of a page are read while the next photos are listed. */
async function compareAlbum(table, albumId, wanted, inTurn) {
  const pages = [];
  const photos = listRows(table, `${withPrefix(photoPrefix(albumId))} and state eq 'ready'`, ["rowKey", "id"]);
  try {
    for await (const page of photos.byPage({ maxPageSize: pageRows })) {
      if (!page.length) continue;
      const compared = inTurn(() => comparePhotos(table, albumId, page, wanted));
      // A failure is reported below, also when listing the photos fails first.
      compared.catch(() => {});
      pages.push(compared);
    }
  } finally { await Promise.allSettled(pages); }
  const results = await Promise.all(pages);
  return {
    albumId, waiting: results.reduce((sum, { waiting }) => sum + waiting, 0), found: results.flatMap(({ found }) => found),
  };
}

/** Without an album it stays as it was, because published apps and open pages may still hold such a token. */
const scopeOf = (text, albumId) => albumId ? JSON.stringify(["photo-search", albumId, text]) : `photo-search:${text}`;
const cursorFor = (scope, offset) => Buffer.from(JSON.stringify({ scope, offset })).toString("base64url");

function offsetFrom(token, wantedScope) {
  if (!token) return 0;
  try {
    if (token.length > 8192) throw new Error();
    const { scope, offset } = JSON.parse(Buffer.from(token, "base64url").toString());
    if (scope !== wantedScope || !Number.isSafeInteger(offset) || offset < 0) throw new Error();
    return offset;
  } catch { throw new ApiError(400, "Invalid continuation token for this query."); }
}

/** The photos to show from a position in the ranking. A photo that left its album meanwhile is skipped. */
async function photosFrom(ranking, offset, get) {
  const photos = [];
  while (photos.length < pageItems && offset < ranking.length) {
    const next = ranking.slice(offset, offset + pageItems - photos.length);
    offset += next.length;
    const rows = await Promise.all(next.map(({ rowKey }) => get(rowKey)));
    photos.push(...rows.flatMap((row, index) => row?.state === "ready" ? [{ ...row, match: next[index].match }] : []));
  }
  return { photos, offset };
}

/**
 * Finds the photos that fit a text best by what is in them, the best first. These are guesses: every photo has a score.
 * The score stays here. Each photo says in words how well it matches, and `nextMatch` how well the one after them does.
 * Only albums with photo search on that this person can open take part, also in the number of photos still being processed.
 * With `album` only that one can. When it does not take part, the answer is the same as for an album that does not exist.
 */
async function searchByContent(request, identity, { table, get, liveAlbum, memberFor, photoDtos, describeText }) {
  const params = new URL(request.url).searchParams;
  const q = short(params, "q", 200);
  if (!q) throw new ApiError(400, "Enter what to search for.", "q");
  const albumId = identifier(params, "album", /^[a-zA-Z0-9_-]{1,100}$/);
  const { sides, understood } = readSearch(q);
  const explained = understood === undefined ? {} : { understood };
  const scope = scopeOf(q, albumId);
  const start = offsetFrom(params.get("cursor"), scope);
  const searchable = async (album) => {
    const member = album?.photoSearch === true && await memberFor(album, identity);
    return member ? { album, member } : undefined;
  };
  const opened = (await inGroups(await candidates(identity, albumId, { table, liveAlbum }), 10, ({ album }) => searchable(album))).filter(Boolean);
  if (!opened.length) return { items: [], waiting: 0, cursor: null, nextMatch: null, ...explained };

  // After a pause the model needs seconds to load, so the rows are read meanwhile.
  const wanted = fingerprintsOf(sides, describeText);
  wanted.catch(() => {});
  const inTurn = limiter(pagesAtOnce);
  const compared = await inGroups(opened, 8, ({ album }) => compareAlbum(table, album.id, wanted, inTurn));

  // An album that closed for this person while the rows were read must not leave anything in the answer.
  const current = new Map(await inGroups(opened, 10, async ({ album: { id } }) => [id, await searchable(await liveAlbum(id))]));
  const allowed = compared.filter(({ albumId }) => current.get(albumId));
  const ranking = weakLast(rankPhotos(allowed.flatMap(({ found }) => found), pageItems));
  const { photos, offset } = await photosFrom(ranking, start, get);

  const described = new Map();
  await Promise.all([...Map.groupBy(photos, ({ albumId }) => albumId)].map(async ([albumId, rows]) => {
    const { album, member } = current.get(albumId);
    for (const item of await photoDtos(albumId, rows, member, identity)) {
      described.set(`${albumId}!${item.id}`, { ...item, albumId, albumTitle: album.title });
    }
  }));
  return {
    items: photos.map(({ albumId, id, match }) => ({ ...described.get(`${albumId}!${id}`), match })),
    waiting: allowed.reduce((sum, { waiting }) => sum + waiting, 0),
    cursor: offset < ranking.length ? cursorFor(scope, offset) : null,
    nextMatch: ranking[offset]?.match ?? null,
    ...explained,
  };
}

module.exports = { searchByContent };
