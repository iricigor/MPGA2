const { ApiError, batchKey, memberKey, orderedPhotoId, photoPrefix } = require("./gallery");
const { descriptionOf } = require("./descriptions");
const { nameKey, peopleByPhoto, readPeople } = require("./faces");
const { ownerPrefix } = require("./favorites");
const { listRows, withPrefix } = require("./photos");
const { uploaderId } = require("./uploaders");

/**
 * Table Storage cannot search text, so a search reads the photo rows of the person's own albums.
 * Every request reads a bounded part of them and says where the next one continues.
 */
const stepRows = 2000;
const stepMs = 4000;

const letters = { đ: "d", ð: "d", ł: "l", ø: "o", ħ: "h", ı: "i", ß: "ss", æ: "ae", œ: "oe", þ: "th" };

/** Texts that differ only in letter case or accents become the same. The website and the Android app have the same rule. */
const fold = (value) => value.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  .replace(/[đðłøħıßæœþ]/g, (letter) => letters[letter]);

function short(params, name, max) {
  const value = (params.get(name) ?? "").trim();
  if (value.length > max) throw new ApiError(400, `Search for at most ${max} characters.`, name);
  return value || undefined;
}

function flag(params, name) {
  const value = params.get(name);
  if (value !== null && value !== "1") throw new ApiError(400, `Supply ${name}=1 or leave it out.`, name);
  return value === "1" || undefined;
}

function identifier(params, name, pattern) {
  const value = params.get(name) || undefined;
  if (value && !pattern.test(value)) throw new ApiError(400, `Supply a valid ${name}.`, name);
  return value;
}

function day(params, name) {
  const value = params.get(name) || undefined;
  if (value && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) ||
      new Date(value).toISOString().slice(0, 10) !== value)) {
    throw new ApiError(400, "Enter a valid ISO date (yyyy-mm-dd).", name);
  }
  return value;
}

/** Returns the calendar day of a timestamp where the person is. */
function dayIn(zone) {
  const options = { calendar: "gregory", numberingSystem: "latn", year: "numeric", month: "2-digit", day: "2-digit" };
  let format;
  try { format = new Intl.DateTimeFormat("en", { ...options, timeZone: zone || "UTC" }); }
  catch { format = new Intl.DateTimeFormat("en", { ...options, timeZone: "UTC" }); }
  return (timestamp) => {
    const date = new Date(timestamp || "");
    if (Number.isNaN(date.getTime())) return "";
    const parts = Object.fromEntries(format.formatToParts(date).map(({ type, value }) => [type, value]));
    return `${parts.year.padStart(4, "0")}-${parts.month}-${parts.day}`;
  };
}

/** The best date of a photo, by the same rule that arranges the photos of an album. */
function photoDate({ photo, captured }, album, localDay) {
  return photo.date || captured || album.date || localDay(photo.fileDate) ||
    localDay(photo.uploadedAt || photo.timestamp) || localDay(album.createdAt);
}

/** What a search looks at in a photo row. */
function factsOf(photo) {
  const properties = new Map(JSON.parse(photo.properties || "[]"));
  const taken = properties.get("Date taken") ?? "";
  return {
    photo, tags: descriptionOf(photo).tags, camera: properties.get("Camera") ?? "",
    location: properties.get("Location") ?? "", captured: /^\d{4}-\d{2}-\d{2}/.test(taken) ? taken : "",
  };
}

/**
 * `read` takes the filter from the address; undefined means that it is not used.
 * `open` prepares it for one album and returns the test for a photo of that album,
 * or nothing when no photo there can pass, so that the album need not be read.
 */
const filters = [
  {
    read: (params) => short(params, "q", 200),
    open(text, { album }) {
      const words = fold(text).split(/\s+/).filter(Boolean);
      const title = fold(album.title);
      return ({ photo, tags, camera }) => {
        const content = fold([photo.name, photo.caption || "", camera, ...tags].join("\n"));
        return words.every((word) => title.includes(word) || content.includes(word));
      };
    },
  },
  {
    read(params) {
      const from = day(params, "from");
      const to = day(params, "to");
      if (!from && !to) return undefined;
      return from && to && from > to ? { from: to, to: from } : { from, to };
    },
    open({ from = "", to = "9999-12-31" }, { album, localDay }) {
      return (facts) => {
        // A photo known only by its month or year is found when that touches the period.
        const value = photoDate(facts, album, localDay).slice(0, 10);
        return Boolean(value) && value >= from.slice(0, value.length) && value <= to.slice(0, value.length);
      };
    },
  },
  {
    read: (params) => identifier(params, "uploader", /^[\da-f]{32}$/),
    open: (id, { uploadedBy }) => async ({ photo }) => {
      const subject = await uploadedBy(photo);
      return Boolean(subject) && uploaderId(subject) === id;
    },
  },
  {
    // Somebody tagged in photos, including every connected person in the albums the caller can open.
    read: (params) => identifier(params, "person", /^[a-zA-Z0-9_-]{1,100}$/),
    async open(id, { album, table, people }) {
      const personId = people?.get(album.id);
      if (!personId) return undefined;
      const photos = await peopleByPhoto(table, album.id, personId);
      return photos.size ? ({ photo }) => photos.has(photo.id) : undefined;
    },
  },
  {
    read: (params) => short(params, "tag", 50),
    open: (tag) => ({ tags }) => tags.some((candidate) => fold(candidate) === fold(tag)),
  },
  {
    read: (params) => short(params, "camera", 1024),
    open: (camera) => (facts) => fold(facts.camera) === fold(camera),
  },
  {
    read: (params) => flag(params, "location"),
    open: () => ({ location }) => Boolean(location),
  },
  {
    read: (params) => flag(params, "favorite"),
    async open(_, { album, favorites }) {
      const marked = (await favorites()).get(album.id);
      return marked && (({ photo }) => marked.has(photo.id));
    },
  },
];

/** This person's own favorites by album. Nobody else's can be asked for. */
async function favoritesByAlbum(table, identity, albumId) {
  const marked = new Map();
  const prefix = `${ownerPrefix(identity)}${albumId ? `${albumId}!` : ""}`;
  for await (const row of listRows(table, withPrefix(prefix))) {
    if (!marked.has(row.albumId)) marked.set(row.albumId, new Set());
    marked.get(row.albumId).add(row.photoId);
  }
  return marked;
}

/** Finds the account behind a photo. The batches of older photos are read together, and only when one needs them. */
function uploaderFinder(table, albumId) {
  const prefix = batchKey(albumId, "");
  let batches;
  async function readBatches() {
    const subjects = new Map();
    for await (const row of listRows(table, withPrefix(prefix))) subjects.set(row.rowKey.slice(prefix.length), row.subject);
    return subjects;
  }
  return async (photo) => {
    if (photo.uploadedBy) return photo.uploadedBy;
    if (!orderedPhotoId.test(photo.id)) return undefined;
    batches ??= readBatches();
    return (await batches).get(photo.id.slice(22));
  };
}

const once = (load) => {
  let result;
  return () => result ??= load();
};

async function inGroups(items, size, action) {
  const results = [];
  for (let start = 0; start < items.length; start += size) {
    results.push(...await Promise.all(items.slice(start, start + size).map(action)));
  }
  return results;
}

/**
 * The people in the albums this caller can open, grouped only through accessible
 * rows. A connection to an album the caller cannot open looks like an ordinary
 * person, so neither its shared ID nor its other names leave the response.
 */
async function searchPeople(albums, identity, { table, memberFor }) {
  const loaded = (await inGroups(albums, 10, async ({ album }) => {
    if (!await memberFor(album, identity)) return undefined;
    return { album, people: await readPeople(table, album.id) };
  })).filter(Boolean);
  const groups = Map.groupBy(loaded.flatMap(({ album, people }) =>
    people.list().map((person) => ({ album, person }))), ({ person }) => person.sharedId || person.id);
  const byId = new Map();
  const humans = [...groups.values()].map((entries) => {
    const visible = [...new Map(entries.map(({ person, album }) => [person.id, {
      id: person.id, name: person.name, albumId: album.id,
    }])).values()];
    const shared = entries[0].person.sharedId;
    const id = shared && visible.length > 1 ? shared : visible[0].id;
    const human = { id, people: visible };
    for (const { id: personId } of visible) byId.set(personId, human);
    byId.set(id, human);
    return human;
  });
  for (const { people, album } of loaded) {
    for (const row of people.all.values()) {
      const person = people.live(row.id);
      if (!person) continue;
      const human = humans.find((candidate) =>
        candidate.people.some(({ id, albumId }) => id === person.id && albumId === album.id));
      if (human) byId.set(row.id, human);
    }
  }
  return { byId, of: (human) => new Map(human.people.map(({ id, albumId }) => [albumId, id])) };
}

/** Where an album stands in the order of the search. */
const placeOf = (album) => [album.date || (album.createdAt || "").slice(0, 10), album.id];
const isBefore = ([date, id], [otherDate, otherId]) => date < otherDate || (date === otherDate && id < otherId);

/**
 * The albums that may be this person's, in the order of the search. Which ones
 * really are is decided by `memberFor`, right before the photos of an album are read.
 */
async function candidates(identity, albumId, { table, liveAlbum }) {
  const ids = new Set(albumId ? [albumId] : []);
  if (!albumId) {
    const ranges = [
      ...identity.emails.map((email) => withPrefix(memberKey("", email))),
      // Memberships stay with an account whose email address changed.
      `${withPrefix("m!")} and subject eq '${identity.subject.replaceAll("'", "''")}'`,
    ];
    for (const range of ranges) {
      for await (const member of listRows(table, range)) {
        if (!member.subject || member.subject === identity.subject) ids.add(member.albumId);
      }
    }
  }
  const albums = (await inGroups([...ids], 20, liveAlbum)).filter(Boolean);
  return albums.map((album) => ({ album, place: placeOf(album) })).sort((a, b) => isBefore(a.place, b.place) ? -1 : 1);
}

function positionFrom(token, scope) {
  if (!token) return { place: ["", ""], row: "" };
  try {
    if (token.length > 8192) throw new Error();
    const { scope: known, place, row } = JSON.parse(Buffer.from(token, "base64url").toString());
    if (known !== scope || !Array.isArray(place) || place.length !== 2 || !place.every((part) => typeof part === "string") ||
        typeof row !== "string" || !/^[\w!-]{0,400}$/.test(row)) throw new Error();
    return { place, row };
  } catch { throw new ApiError(400, "Invalid continuation token for this query."); }
}

const tokenFor = (scope, next) => next ? Buffer.from(JSON.stringify({ scope, ...next })).toString("base64url") : null;

/** How much one request may read. `spent` says that the rest is for the next one. */
function pace(rows, ms) {
  const started = Date.now();
  let read = 0;
  let size = 100;
  return {
    spent: () => read > 0 && (read >= rows || Date.now() - started >= ms),
    async page(pages) {
      const { value: rows = [] } = await pages(size).next();
      read += rows.length;
      size = Math.min(size * 4, 1000);
      return rows;
    },
  };
}

/**
 * Reads the photos of an album that are on show, after the row with the given key, until the step is used up
 * or `visit` returns false. Returns the key to continue after, or undefined when the album is finished.
 */
async function readPhotos(albumId, row, { table, step, visit, columns }) {
  const prefix = photoPrefix(albumId);
  const range = `RowKey ${row ? `gt '${row}'` : `ge '${prefix}'`} and RowKey lt '${prefix}~'`;
  let continuationToken;
  do {
    const rows = await step.page((maxPageSize) => listRows(table, range, columns).byPage({ maxPageSize, continuationToken }));
    for (const photo of rows) {
      row = photo.rowKey;
      if (photo.state === "ready" && await visit(photo) === false) return row;
    }
    continuationToken = rows.continuationToken;
    if (continuationToken && step.spent()) return row;
  } while (continuationToken);
  return undefined;
}

/** The row to continue after, if it belongs to the album. */
const rowIn = (albumId, { row }) => row.startsWith(photoPrefix(albumId)) ? row : "";

/**
 * Reads photo rows from the given position until the step is used up or `visit` returns false.
 * The position only says where to continue: it can neither add an album nor leave one.
 *
 * `enter` returns what `visit` needs for the album, or a number: photos that need no reading.
 */
async function walk(albums, position, { table, enter, visit }) {
  const step = pace(stepRows, stepMs);
  let checked = 0;
  for (const { album, place } of albums) {
    if (isBefore(place, position.place)) continue;
    if (step.spent()) return { checked, next: { place, row: "" } };
    const row = rowIn(album.id, position);
    const context = await enter(album);
    if (typeof context === "number") {
      if (!row) checked += context;
      continue;
    }
    const last = await readPhotos(album.id, row, {
      table, step,
      visit(photo) {
        checked += 1;
        return visit(photo, context);
      },
    });
    if (last) return { checked, next: { place, row: last } };
  }
  return { checked, next: undefined };
}

/** What the filters can be set to: the tags, cameras, people and uploaders of the person's photos. */
async function choices(albums, position, { table, identity, memberFor, describePeople, people, albumId }) {
  const tags = new Map();
  const cameras = new Map();
  const uploads = new Map();
  const tagged = new Map();
  const count = (human, personId, photoId) => {
    const known = tagged.get(human.id) ?? { human, photos: new Map() };
    const photos = known.photos.get(personId) ?? new Set();
    photos.add(photoId);
    known.photos.set(personId, photos);
    tagged.set(human.id, known);
  };
  const note = (known, value) => { if (value && !known.has(fold(value))) known.set(fold(value), value); };
  const { checked, next } = await walk(albums, position, {
    table,
    async enter(album) {
      if (!await memberFor(album, identity)) return 0;
      const uploaders = { uploadedBy: uploaderFinder(table, album.id), photos: new Map() };
      uploads.set(album.id, uploaders);
      return { ...uploaders, albumId: album.id, faces: await peopleByPhoto(table, album.id) };
    },
    async visit(photo, { uploadedBy, photos, albumId, faces }) {
      const facts = factsOf(photo);
      for (const tag of facts.tags) note(tags, tag);
      note(cameras, facts.camera);
      const named = new Map((faces.get(photo.id) ?? []).map(({ id, name }) => [id, name]));
      for (const [personId] of named) {
        const human = people.byId.get(personId);
        if (human) count(human, personId, photo.id);
      }
      const subject = await uploadedBy(photo);
      if (subject && !photos.has(subject)) photos.set(subject, photo);
    },
  });
  const uploaders = new Map();
  for (const [albumId, { uploadedBy, photos }] of uploads) {
    const unnamed = [...photos].filter(([subject]) => !uploaders.has(uploaderId(subject))).map(([, photo]) => photo);
    if (!unnamed.length) continue;
    const describe = await describePeople(albumId, unnamed, identity, uploadedBy);
    for (const person of unnamed.map(describe)) if (person) uploaders.set(person.id, person);
  }
  const taggedPeople = [...tagged.values()].flatMap(({ human, photos }) => {
    const parts = human.people.map((person) => ({ ...person, photoCount: photos.get(person.id)?.size ?? 0 }));
    const shown = parts.filter(({ photoCount }) => photoCount);
    if (!shown.length) return [];
    let id = human.id;
    let name;
    if (albumId) {
      const local = parts.find(({ albumId: partAlbum }) => partAlbum === albumId);
      if (local) ({ id, name } = local);
    } else {
      const names = new Map();
      for (const { name: partName, photoCount } of shown) {
        const key = nameKey(partName);
        const known = names.get(key);
        names.set(key, { name: known?.name ?? partName, count: (known?.count ?? 0) + photoCount });
      }
      ({ name } = [...names.values()].sort((a, b) => b.count - a.count)[0]);
    }
    const own = parts.find((part) => part.id === id) ?? shown[0];
    return [{
      id, name, albumId: own.albumId,
      ...(parts.length > 1 && { ...(albumId && { groupId: human.id }), people: parts }),
    }];
  });
  return {
    result: {
      tags: [...tags.values()], cameras: [...cameras.values()], uploaders: [...uploaders.values()], people: taggedPeople, checked,
    },
    next,
  };
}

/** One step of a search. `checked` is how many of the person's photos it covered. */
async function matches(albums, position, wanted, size, { table, identity, localDay, albumId, memberFor, photoDtos, people }) {
  const found = new Map();
  const favorites = once(() => favoritesByAlbum(table, identity, albumId));
  let count = 0;
  const { checked, next } = await walk(albums, position, {
    table,
    async enter(album) {
      const member = await memberFor(album, identity);
      if (!member) return 0;
      const tests = [];
      for (const { filter, value } of wanted) {
        const targets = filter === filters[3] ? people?.get(value) : undefined;
        const test = await filter.open(value, {
          album, table, identity, localDay, favorites, uploadedBy: uploaderFinder(table, album.id), people: targets,
        });
        if (!test) return album.photoCount;
        tests.push(test);
      }
      return { album, member, tests };
    },
    async visit(photo, { album, member, tests }) {
      const facts = factsOf(photo);
      for (const test of tests) if (!await test(facts)) return true;
      if (!found.has(album.id)) found.set(album.id, { album, member, photos: [] });
      found.get(album.id).photos.push(photo);
      count += 1;
      return count < size;
    },
  });
  const items = await inGroups([...found.values()], 8, async ({ album, member, photos }) =>
    (await photoDtos(album.id, photos, member, identity)).map((photo) => ({ ...photo, albumId: album.id, albumTitle: album.title })));
  return { result: { items: items.flat(), checked }, next };
}

/**
 * Finds photos in the albums this person is a member of. An album they are not in
 * behaves like one that does not exist: it adds no results, no count and no error.
 */
async function search(request, identity, { table, liveAlbum, memberFor, photoDtos, describePeople }) {
  const params = new URL(request.url).searchParams;
  const albumId = identifier(params, "album", /^[a-zA-Z0-9_-]{1,100}$/);
  const zone = short(params, "zone", 100);
  const size = Number(params.get("limit") ?? 50);
  if (!Number.isInteger(size) || size < 1 || size > 50) throw new ApiError(400, "Page limit must be between 1 and 50.");
  const listChoices = flag(params, "choices");
  const values = listChoices ? [] : filters.map((filter) => filter.read(params));
  const wanted = filters.map((filter, index) => ({ filter, value: values[index] })).filter(({ value }) => value !== undefined);
  const scope = JSON.stringify([listChoices, albumId, zone, values]);
  const position = positionFrom(params.get("cursor"), scope);

  const albums = await candidates(identity, albumId, { table, liveAlbum });
  const personId = wanted.find(({ filter }) => filter === filters[3])?.value;
  let humans;
  if (personId || listChoices) {
    const openAlbums = albumId ? await candidates(identity, undefined, { table, liveAlbum }) : albums;
    humans = await searchPeople(openAlbums, identity, { table, memberFor });
  }
  let people;
  if (personId && humans) {
    const human = humans.byId.get(personId);
    people = human ? new Map([[personId, humans.of(human)]]) : new Map();
  }
  const { result, next } = listChoices
    ? await choices(albums, position, { table, identity, memberFor, describePeople, people: humans, albumId })
    : await matches(albums, position, wanted, size, {
      table, identity, localDay: dayIn(zone), albumId, memberFor, photoDtos, people,
    });
  return { ...result, cursor: tokenFor(scope, next) };
}

module.exports = {
  search,
  searchPeople, candidates, dayIn, day, factsOf, identifier, inGroups, isBefore, pace, photoDate, positionFrom, readPhotos,
  rowIn, short, tokenFor,
};
