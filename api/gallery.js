const { randomUUID, createHash } = require("node:crypto");
const { describeUploaders, publicName } = require("./uploaders");
const { albumAliases } = require("./album-aliases");

const roles = ["Admin", "Contributor", "Reader"];
const partitionKey = "gallery";
const albumKey = (id) => `a!${id}`;
const emailKey = (email) => createHash("sha256").update(email.toLowerCase()).digest("hex");
const memberKey = (albumId, email) => `m!${emailKey(email)}!${albumId}`;
const photoPrefix = (albumId) => `p!${albumId}!`;
const photoKey = (albumId, id) => `${photoPrefix(albumId)}${id.split("-", 1)[0]}!${id}`;
const orderedPhotoId = /^\d{21}-[\da-f-]{36}$/;
const batchKey = (albumId, batch) => `b!${albumId}!${batch}`;
/** Reactions and comments have rows of their own, because writing to a photo's row would make other edits of it fail. */
const reactionPrefix = (albumId, photoId) => `r!${albumId}!${photoId}!`;
const commentPrefix = (albumId, photoId) => `c!${albumId}!${photoId}!`;
/** People who are tagged in the photos of an album, and where they are tagged; see faces.js. */
const personPrefix = (albumId) => `n!${albumId}!`;
const faceTagPrefix = (albumId, photoId) => `t!${albumId}!${photoId}!`;
/** Files that an edit of a photo replaced, or that a save has not published yet; see edits.js. */
const editPrefixOf = (albumId, photoId) => photoId ? `v!${albumId}!${photoId}!` : `v!${albumId}!`;
const editKey = (albumId, photoId, id) => editPrefixOf(albumId, photoId) + id;
/** What is known about the dates and places of an album's photos; see overview.js. */
const overviewPrefix = (albumId) => `l!${albumId}!`;
const quote = (value) => `'${value.replaceAll("'", "''")}'`;
const baseFilter = `PartitionKey eq '${partitionKey}'`;
/** Every query needs a range of keys: without one, it reads all rows of the gallery, also those of every photo. */
const withPrefix = (prefix) => `RowKey ge ${quote(prefix)} and RowKey lt ${quote(`${prefix}~`)}`;
const memberships = withPrefix("m!");

class ApiError extends Error {
  constructor(status, message, field, code) {
    super(message);
    this.status = status;
    this.field = field;
    this.code = code;
  }
}

function text(input, field, max, required = false) {
  if (typeof input !== "string" || input.trim().length > max || (required && !input.trim())) {
    throw new ApiError(400, `Enter a valid ${field}${required ? " (required)" : ""}, up to ${max} characters.`, field);
  }
  return input.trim();
}

function details(input, partial = false) {
  const result = {};
  const limits = { title: 100, description: 1000, location: 100, date: 10 };
  for (const [field, max] of Object.entries(limits)) {
    if (partial && !(field in input)) continue;
    result[field] = text(input[field] ?? (field === "title" ? undefined : ""), field, max, field === "title");
  }
  if (result.date && (!/^\d{4}-\d{2}-\d{2}$/.test(result.date) ||
      !Number.isFinite(Date.parse(result.date)) ||
      new Date(result.date).toISOString().slice(0, 10) !== result.date)) {
    throw new ApiError(400, "Enter a valid ISO date (yyyy-mm-dd) or clear it.", "date");
  }
  if (!Object.keys(result).length || Object.keys(input).some((key) => !(key in limits))) {
    throw new ApiError(400, "Supply only album title, description, location and date.");
  }
  return result;
}

function membershipInput(input) {
  if (Object.keys(input).some((key) => !["name", "email", "role"].includes(key))) {
    throw new ApiError(400, "Supply only name, email and role.");
  }
  const name = text(input.name ?? "", "name", 200);
  const email = text(input.email, "email", 254, true).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new ApiError(400, "Enter a valid email address.", "email");
  }
  if (!roles.includes(input.role)) throw new ApiError(400, "Choose a valid album role.", "role");
  return { name, email, role: input.role };
}

/** How long deleted photos stay in the recycle bin. */
const binDays = 30;

/** How long entries stay in the activity of an album. */
const activityDays = 90;

function describeAlbum(album, member, photoSearch) {
  if (!member) return { id: album.id, title: album.title, role: null };
  return {
    id: album.id, alias: album.alias, title: album.title, description: album.description,
    location: album.location, date: album.date, photoCount: album.photoCount,
    coverPhotoId: album.coverPhotoId || null, role: member.role, etag: album.etag,
    // Tells clients that deleted photos can be restored, and for how long.
    createdAt: album.createdAt, binDays,
    // Tells clients that members can react and comment, with which emoji and how long a comment may be.
    responses: require("./responses").responseOptions,
    // Tells clients that the album has a list of activity, and for how long.
    activityDays,
    // Tells clients that people can be tagged in photos, and how long their names may be.
    faces: require("./faces").faceOptions,
    // Tells clients which version of face recognition is supported, and whether the album uses it.
    recognition: require("./recognition").describeRecognition(album),
    // Tells clients that photos can be found by what they show, and whether the album takes part.
    ...(photoSearch && { photoSearch: { on: Boolean(album.photoSearch) } }),
    // Tells clients that photos can be moved to another album, and how many at once.
    movePhotos: require("./moves").maxPhotos,
    // Tells clients that the album has a short list of its photos, and for how many of them they can get the details at once.
    photoList: require("./photo-list").maxPhotos,
    // Tells clients that photos can be edited, and when to load the cover again because a photo looks different now.
    editPhotos: true, coverVersion: album.editCount || 0,
    coverFraming: require("./cover-framing").framingOf(album),
  };
}

function memberDto(member, identity) {
  return {
    // Clients, among them older versions of the Android app, can rely on a name: it is the email address
    // until a better one is known.
    id: member.id, name: member.name || member.email, email: member.email, role: member.role,
    isSelf: member.subject === identity.subject, etag: member.etag,
    // Nobody signed in with this membership yet. When older members were added is unknown.
    pending: !member.subject, addedAt: member.addedAt || "",
  };
}

function photoDto(photo, canDelete) {
  const { descriptionOf } = require("./descriptions");
  const { editOf } = require("./edits");
  return {
    id: photo.id, name: photo.name, contentType: photo.contentType, size: photo.size,
    width: photo.width, height: photo.height, properties: JSON.parse(photo.properties || "[]"),
    canDelete, date: photo.date || "", fileDate: photo.fileDate || "",
    // Older photos have no recorded upload date, but nothing rewrote their rows after publication.
    uploadedAt: photo.uploadedAt || photo.timestamp || "", digest: photo.digest || "",
    ...descriptionOf(photo), ...editOf(photo),
  };
}

/** A day, month or year, as precise as the person knows it. An empty date clears the correction. */
function photoDatesInput({ photoIds, date, ...rest }) {
  if (Object.keys(rest).length || !Array.isArray(photoIds) || !photoIds.length || photoIds.length > 50 ||
      new Set(photoIds).size !== photoIds.length ||
      photoIds.some((id) => typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(id))) {
    throw new ApiError(400, "Supply a date and between 1 and 50 different photoIds.");
  }
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
  const valid = typeof date === "string" && (!date || (/^\d{4}(-\d{2}(-\d{2})?)?$/.test(date) &&
    date >= "1800" && date <= tomorrow.slice(0, date.length) && Number.isFinite(Date.parse(date)) &&
    new Date(date).toISOString().startsWith(date)));
  if (!valid) throw new ApiError(400, "Enter a past year, month or day (yyyy, yyyy-mm or yyyy-mm-dd), or clear the date.", "date");
  return { photoIds, date };
}

function requireMatch(request, entity) {
  const etag = request.headers.get("if-match");
  if (!etag) throw new ApiError(428, "Reload the record and supply its ETag in If-Match.");
  if (etag !== entity.etag) throw new ApiError(412, "This record changed. Reload it before trying again.");
}

async function body(request, limit = 16_384) {
  const raw = await request.text();
  if (Buffer.byteLength(raw) > limit) throw new ApiError(413, "The request body is too large.");
  let value;
  try { value = JSON.parse(raw); } catch { throw new ApiError(400, "Supply a JSON object."); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ApiError(400, "Supply a JSON object.");
  return value;
}

function pageOptions(request, scope, defaultSize = 25) {
  const url = new URL(request.url);
  const size = Number(url.searchParams.get("limit") ?? defaultSize);
  if (!Number.isInteger(size) || size < 1 || size > 50) throw new ApiError(400, "Page limit must be between 1 and 50.");
  let continuation;
  const token = url.searchParams.get("cursor");
  if (token) {
    try {
      if (token.length > 4096) throw new Error();
      const parsed = JSON.parse(Buffer.from(token, "base64url").toString());
      if (parsed.scope !== scope || typeof parsed.token !== "string" || !parsed.token) throw new Error();
      const storageCursor = JSON.parse(Buffer.from(parsed.token, "base64").toString());
      if (typeof storageCursor.nextPartitionKey !== "string" || !storageCursor.nextPartitionKey ||
          (storageCursor.nextRowKey !== undefined && typeof storageCursor.nextRowKey !== "string")) throw new Error();
      continuation = parsed.token;
    } catch { throw new ApiError(400, "Invalid continuation token for this query."); }
  }
  return { size, continuation };
}

function nextCursor(scope, token) {
  return token ? Buffer.from(JSON.stringify({ scope, token })).toString("base64url") : null;
}

/**
 * One environment-specific table/partition keeps permission checks and writes atomic.
 * `photoSearch` is the queue for photos to process, and undefined while that feature is off.
 */
function createGalleryApi({ table, authenticate, media, globalAdminEmail, people = async () => new Map(), storagePricing, photoSearch, aliasRandom,
  describeText = (text) => require("./photo-search-model").describeText(text) }) {
  const albumDto = (album, member) => describeAlbum(album, member, photoSearch);
  const globalAdmin = globalAdminEmail?.trim().toLowerCase();
  /** Set by the operator, never by an album role. Identity emails are verified; without a setting nobody qualifies. */
  const isGlobalAdmin = (identity) => Boolean(globalAdmin) && identity.emails.includes(globalAdmin);

  async function get(key) {
    try { return await table.getEntity(partitionKey, key); }
    catch (error) { if (error.statusCode === 404) return undefined; throw error; }
  }

  /** A deleted album leaves a cleanup marker under its key, which must never read as an album. */
  async function liveAlbum(id) {
    const album = await get(albumKey(id));
    return album?.kind === "album" ? album : undefined;
  }

  const aliases = albumAliases(table, partitionKey, aliasRandom);

  /** Existing albums get an alias the first time a member reads them. */
  async function ensureAlias(album) {
    for (let attempt = 0; album && !album.alias; attempt++) {
      try {
        await aliases.allocate(album.id, (alias) => [
          ["update", { partitionKey, rowKey: album.rowKey, alias }, "Merge", { etag: album.etag }],
        ]);
      } catch (error) {
        if (![404, 412].includes(error.statusCode) || attempt >= 7) throw error;
      }
      album = await liveAlbum(album.id);
    }
    return album;
  }

  const guard = (album) => ["update", { ...album, revision: (album.revision || 0) + 1 }, "Replace", { etag: album.etag }];

  const activity = () => require("./activity");

  /** Stores changes together with the activity entries they cause; see activity.js. */
  const record = (album, changes, actor, entries) => activity().record({ table, guard }, album, changes, actor, entries);

  /** Application access: membership in any album, bound to this identity or claimable by it. */
  async function requireAnyMembership(identity) {
    const usable = (member) => member.subject === identity.subject ||
      (!member.subject && identity.emails.includes(member.email));
    const filters = identity.emails.map((email) => withPrefix(`m!${emailKey(email)}!`));
    // Bound identities keep access after an email change; this scan runs only without an email match.
    filters.push(`${memberships} and subject eq ${quote(identity.subject)}`);
    for (const filter of filters) {
      for await (const member of table.listEntities({ queryOptions: { filter: `${baseFilter} and ${filter}` } })) {
        if (usable(member) && await liveAlbum(member.albumId)) return;
      }
    }
    throw new ApiError(403, "You don't have access to this gallery. Ask an album Admin to add you.", undefined, "no_membership");
  }

  async function memberFor(album, identity) {
    for (const email of identity.emails) {
      let member = await get(memberKey(album.id, email));
      if (!member || (member.subject && member.subject !== identity.subject)) continue;
      if (!member.subject) {
        // Bind once to a verified Clerk subject, never to an email supplied by the browser.
        // The first sign-in is also when the person joins, which only the request that binds them records.
        await record(album, [["update", {
          ...member, subject: identity.subject, joinedAt: new Date().toISOString(),
          // The account names people who were added without a name. A name that an Admin typed stays.
          name: member.name || publicName(identity.name).slice(0, 200),
        }, "Replace", { etag: member.etag }]], { member, identity }, [{ type: "member-joined" }]);
        // Read the guard before the membership: a later demotion/removal must
        // invalidate the guard, not pair stale privileges with a newer ETag.
        const current = await liveAlbum(album.id);
        if (!current) return undefined;
        Object.assign(album, current);
        member = await get(member.rowKey);
      }
      return member;
    }
    // A bound identity retains its membership if its verified email later changes.
    const members = table.listEntities({ queryOptions: {
      filter: `${baseFilter} and ${memberships} and albumId eq ${quote(album.id)} and subject eq ${quote(identity.subject)}`,
    } });
    for await (const member of members) return member;
    return undefined;
  }

  async function access(albumId, identity, permitted = roles) {
    const album = await liveAlbum(albumId);
    if (!album) throw new ApiError(404, "Album not found.");
    const member = await memberFor(album, identity);
    if (!member || !permitted.includes(member.role)) throw new ApiError(403, "Your album role does not permit this action.");
    return { album, member };
  }

  async function readyPhoto(albumId, photoId, needsMedia) {
    const usable = (photo) => photo?.state === "ready" && (!needsMedia || photo.blobPrefix);
    if (/^\d{21}-[\da-f-]{36}$/.test(photoId)) {
      const photo = await get(photoKey(albumId, photoId));
      return usable(photo) ? photo : undefined;
    }
    const photos = table.listEntities({ queryOptions: {
      filter: `${baseFilter} and ${withPrefix(photoPrefix(albumId))} and id eq ${quote(photoId)} and state eq 'ready'`,
    } });
    for await (const photo of photos) if (usable(photo)) return photo;
    return undefined;
  }

  async function canCreate(identity) {
    const candidates = table.listEntities({ queryOptions: {
      filter: `${baseFilter} and ${memberships} and (role eq 'Admin' or role eq 'Contributor') and (` +
        [`subject eq ${quote(identity.subject)}`, ...identity.emails.map((email) => `email eq ${quote(email)}`)].join(" or ") + ")",
    } });
    for await (const candidate of candidates) {
      const album = await liveAlbum(candidate.albumId);
      if (!album) continue;
      const member = await memberFor(album, identity);
      if (member && ["Admin", "Contributor"].includes(member.role)) return { album, member };
    }
    return undefined;
  }

  async function findPhoto(albumId, id) {
    if (orderedPhotoId.test(id)) return get(photoKey(albumId, id));
    const photos = table.listEntities({ queryOptions: {
      filter: `${baseFilter} and ${withPrefix(photoPrefix(albumId))} and id eq ${quote(id)}`,
    } });
    for await (const photo of photos) return photo;
    return undefined;
  }

  /** Finds the account that uploaded a photo's batch, reading each batch once. The oldest photos have none. */
  function batchUploader(albumId) {
    const batches = new Map();
    return async ({ id }) => {
      if (!orderedPhotoId.test(id)) return undefined;
      const key = batchKey(albumId, id.slice(22));
      if (!batches.has(key)) batches.set(key, get(key).then((batch) => batch?.subject));
      return batches.get(key);
    };
  }

  /** Admins may delete any photo; Contributors only photos from batches they uploaded. */
  function deletionRule(albumId, member, identity, uploadedBy = batchUploader(albumId)) {
    return async (photo) => member.role === "Admin" ||
      (member.role === "Contributor" && await uploadedBy(photo) === identity.subject);
  }

  /** Names the people behind rows that carry `uploadedBy` and `uploaderName`. */
  function describePeople(albumId, rows, identity, uploadedBy = async () => undefined) {
    return describeUploaders(rows, identity, { uploadedBy, people, listMembers: async () => {
      const members = [];
      const filter = `${baseFilter} and ${memberships} and albumId eq ${quote(albumId)}`;
      for await (const entry of table.listEntities({ queryOptions: { filter } })) members.push(entry);
      return members;
    } });
  }

  async function photoDtos(albumId, photos, member, identity) {
    const uploadedBy = batchUploader(albumId);
    const canDelete = deletionRule(albumId, member, identity, uploadedBy);
    const [uploader, responses, favorites, own] = await Promise.all([
      describePeople(albumId, photos, identity, uploadedBy),
      require("./responses").countResponses(table, albumId, photos),
      require("./favorites").favoritesAmong(albumId, photos, identity, table),
      Promise.all(photos.map(canDelete)),
    ]);
    // Who may delete a photo may also describe it. A favorite is only ever the caller's own.
    return photos.map((photo, index) => ({
      ...photoDto(photo, own[index]), uploader: uploader(photo), canDescribe: own[index], favorite: favorites.has(photo.id), ...responses.get(photo.id),
    }));
  }

  async function page(request, scope, filter, defaultSize) {
    const { size, continuation } = pageOptions(request, scope, defaultSize);
    const iterator = table.listEntities({ queryOptions: { filter: `${baseFilter} and ${filter}` } })
      .byPage({ maxPageSize: size, continuationToken: continuation });
    const { value } = await iterator.next();
    return { items: value ? [...value] : [], cursor: nextCursor(scope, value?.continuationToken) };
  }

  async function route(request, identity) {
    const { albumId, resource, recordId, alias } = request.params;
    for (const id of [albumId, recordId].filter(Boolean)) {
      if (!/^[a-zA-Z0-9_-]{1,100}$/.test(id)) throw new ApiError(400, "Invalid record ID.");
    }
    const method = request.method;
    if (alias !== undefined) {
      if (method === "GET") {
        const id = await aliases.resolve(alias);
        if (!id) throw new ApiError(404, "Album not found.");
        const { album } = await access(id, identity);
        if (album.alias !== alias) throw new ApiError(404, "Album not found.");
        return { id };
      }
    } else if (!albumId && resource === "storage") {
      if (!isGlobalAdmin(identity)) throw new ApiError(403, "Only the global administrator can view storage usage.");
      if (method === "GET") {
        const currency = new URL(request.url).searchParams.get("currency") ?? "none";
        if (!["none", "USD", "EUR", "CZK"].includes(currency)) throw new ApiError(400, "Choose a supported storage currency.");
        const usage = await require("./storage-usage").measureStorage({ table, media });
        return { ...usage, ...(currency !== "none" && storagePricing && { pricing: await storagePricing(currency) }) };
      }
    } else if (!albumId && resource === "favorites") {
      if (method === "GET") {
        return require("./favorites").listFavorites(request, identity, { liveAlbum, memberFor, findPhoto, page, photoDtos });
      }
    } else if (!albumId && resource === "featured") {
      return require("./featured").featuredRoute(request, identity, { table, access, liveAlbum, memberFor, body });
    } else if (!albumId && resource === "search") {
      if (method === "GET") {
        return require("./search").search(request, identity, { table, liveAlbum, memberFor, photoDtos, describePeople });
      }
    } else if (!albumId && resource === "photo-search") {
      if (!photoSearch) throw new ApiError(404, "Photo search is not available.");
      if (method === "GET") {
        return require("./photo-content-search").searchByContent(request, identity, { table, get, liveAlbum, memberFor, photoDtos, describeText });
      }
    } else if (!albumId && resource === "overview") {
      const { overview, listedPhotos } = require("./overview");
      if (method === "GET") return overview(request, identity, { table, liveAlbum, memberFor });
      if (method === "POST") return listedPhotos(await body(request), identity, { liveAlbum, memberFor, findPhoto, photoDtos });
    } else if (!albumId && resource === "people") {
      return require("./connections").peopleRoute(request, identity, { table, access, guard, liveAlbum, memberFor });
    } else if (!albumId) {
      if (method === "GET") {
        const { lastSeen, withNews } = activity();
        // Nothing appears before this list is there, so it comes in as few steps as possible.
        const [result, seen] = await Promise.all([
          page(request, "albums", "RowKey ge 'a!' and RowKey lt 'a!~' and kind eq 'album'", 50), lastSeen(table, identity),
        ]);
        const members = await Promise.all(result.items.map((album) => memberFor(album, identity)));
        const items = [];
        // New aliases share a counter, so they can't be made at the same time.
        for (const [index, album] of result.items.entries()) {
          const member = members[index];
          const current = member ? await ensureAlias(album) : album;
          if (current) items.push(withNews(albumDto(current, member), current, member, identity, seen));
        }
        return { items, cursor: result.cursor, canCreate: Boolean(await canCreate(identity)), canViewStorage: isGlobalAdmin(identity),
          // Tells clients that this service has favorites.
          favorites: true,
          // The album this person chose for the top, on the first page. Also tells clients that they can choose one.
          ...(!new URL(request.url).searchParams.get("cursor") &&
            { featured: await require("./featured").featuredForList(identity, { table, liveAlbum, memberFor }) }),
          // Tells clients that they can search the photos of their albums.
          search: true,
          // Tells clients that they can ask for the dates and places of the photos in all their albums.
          overview: true };
      }
      if (method === "POST") {
        const eligible = await canCreate(identity);
        if (!eligible) throw new ApiError(403, "An existing Admin or Contributor album membership is required to create albums.");
        const input = details(await body(request));
        const id = randomUUID();
        const album = { partitionKey, rowKey: albumKey(id), kind: "album", id, ...input, photoCount: 0, coverPhotoId: "", revision: 0, createdAt: new Date().toISOString() };
        const member = {
          partitionKey, rowKey: memberKey(id, identity.emails[0]), kind: "membership",
          albumId: id, id: randomUUID(), subject: identity.subject,
          name: identity.name, email: identity.emails[0], role: "Admin",
          addedAt: album.createdAt, joinedAt: album.createdAt,
        };
        await aliases.allocate(id, (alias) => [guard(eligible.album), ["create", { ...album, alias }], ["create", member]]);
        return albumDto(await get(album.rowKey), member);
      }
    } else if (!resource) {
      if (method === "GET") {
        const album = await liveAlbum(albumId);
        if (!album) throw new ApiError(404, "Album not found.");
        const member = await memberFor(album, identity);
        if (!member) return albumDto(album);
        const current = await ensureAlias(album);
        if (!current) throw new ApiError(404, "Album not found.");
        const { lastSeen, withNews } = activity();
        return withNews(albumDto(current, member), current, member, identity, await lastSeen(table, identity));
      }
      if (method === "PATCH") {
        const { album, member } = await access(albumId, identity, ["Admin", "Contributor"]);
        requireMatch(request, album);
        const changes = details(await body(request), true);
        await record({ ...album, ...changes }, [], { member, identity }, activity().detailEntries(album, changes));
        return albumDto(await get(album.rowKey), member);
      }
      if (method === "DELETE") {
        const { cleanupPending } = await require("./photos").deleteAlbum(request, identity, { table, media, access, guard, requireMatch });
        return cleanupPending ? { cleanupPending } : null;
      }
    } else if (resource === "photos" && recordId && request.params.variant === "favorite" && ["PUT", "DELETE"].includes(method)) {
      return require("./favorites").setFavorite(albumId, recordId, method === "PUT", identity, { table, access, findPhoto });
    } else if (resource === "photos" && recordId && request.params.variant === "description" && method === "PUT") {
      await access(albumId, identity, ["Admin", "Contributor"]);
      const { descriptionInput, describe } = require("./descriptions");
      const photo = await describe(albumId, recordId, descriptionInput(await body(request)), identity,
        { table, access, guard, findPhoto, deletionRule });
      const { album, member } = await access(albumId, identity);
      return { photo: (await photoDtos(albumId, [photo], member, identity))[0], album: albumDto(album, member) };
    } else if (resource === "photos" && recordId && request.params.variant === "edit" && method === "PUT") {
      await access(albumId, identity, ["Admin", "Contributor"]);
      const { editInput, saveEdit } = require("./edits");
      const photo = await saveEdit(albumId, recordId, await editInput(await body(request)), identity,
        { table, media, access, guard, findPhoto, deletionRule });
      const { album, member } = await access(albumId, identity);
      return { photo: (await photoDtos(albumId, [photo], member, identity))[0], album: albumDto(album, member) };
    } else if (resource === "photos" && method === "DELETE" && recordId && !request.params.variant) {
      const { cleanupPending } = await require("./recycle-bin").moveToBin(request, identity,
        { table, access, guard, findPhoto, deletionRule });
      const { album, member } = await access(albumId, identity);
      return { cleanupPending, album: albumDto(album, member) };
    } else if (resource === "bin") {
      return require("./recycle-bin").binRoute(request, identity,
        { table, media, access, guard, findPhoto, deletionRule, page, photoDto, photoDtos, albumDto, photoSearch });
    } else if (resource === "reactions" || resource === "comments") {
      return require("./responses").responseRoute(request, identity,
        { table, get, access, readyPhoto, findPhoto, body, page, describePeople });
    } else if (resource === "faces" || resource === "face-tags") {
      return require("./faces").faceRoute(request, identity,
        { table, get, access, guard, readyPhoto, findPhoto, liveAlbum, memberFor, body, albumDto });
    } else if (resource === "people") {
      return require("./connections").peopleRoute(request, identity, { table, access, guard, liveAlbum, memberFor });
    } else if (resource === "recognition") {
      return require("./recognition").recognitionRoute(request, identity,
        { table, access, guard, readyPhoto, findPhoto, deletionRule, liveAlbum, memberFor, body, albumDto });
    } else if (resource === "photo-search" && photoSearch) {
      return require("./photo-search-albums").photoSearchRoute(request, identity, { table, access, guard, body, albumDto, photoSearch });
    } else if (resource === "activity") {
      return activity().activityRoute(request, identity, { table, people, access, liveAlbum, memberFor, findPhoto, page, body, albumDto });
    } else if (resource === "move" && method === "POST" && !recordId) {
      return require("./moves").movePhotos(albumId, await body(request), identity,
        { table, media, access, guard, findPhoto, deletionRule, batchUploader, albumDto, photoSearch });
    } else if (resource === "duplicates" && method === "POST" && !recordId) {
      return require("./duplicates").findDuplicates(albumId, await body(request), identity, { table, access, deletionRule });
    } else if (resource === "photo-list" && !recordId) {
      const { photoList, photoDetails } = require("./photo-list");
      if (method === "GET") return photoList(request, albumId, identity, { table, access, liveAlbum });
      if (method === "POST") return photoDetails(albumId, await body(request), identity, { table, media, access, findPhoto, photoDtos });
    } else if (resource === "cover-framing") {
      return require("./cover-framing").coverFramingRoute(request, identity,
        { table, access, readyPhoto, guard, body, requireMatch, albumDto });
    } else if (resource === "cover" && method === "PUT" && !recordId) {
      await access(albumId, identity, ["Admin", "Contributor"]);
      const { photoId, ...rest } = await body(request);
      if (typeof photoId !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(photoId) || Object.keys(rest).length) {
        throw new ApiError(400, "Supply only a valid photoId.");
      }
      const { album, member } = await require("./photos").setCover(albumId, photoId, identity, { table, access, readyPhoto, guard });
      return albumDto(album, member);
    } else if (resource === "photos" && method === "PATCH" && !recordId) {
      await access(albumId, identity, ["Admin", "Contributor"]);
      const { photoIds, date } = photoDatesInput(await body(request));
      const { album, member, photos } = await require("./photos").setDate(albumId, photoIds, date, identity,
        { table, access, guard, findPhoto });
      return { items: await photoDtos(albumId, photos, member, identity), album: albumDto(album, member) };
    } else if (resource === "photos" && method === "POST" && !recordId) {
      return require("./photos").upload(request, identity, { table, media, get, access, guard, photoSearch });
    } else if (resource === "photos" && method === "GET") {
      const { member } = await access(albumId, identity);
      if (!recordId) {
        const result = await page(request, `photos:${albumId}`, `${withPrefix(photoPrefix(albumId))} and state eq 'ready'`);
        return { items: await photoDtos(albumId, result.items, member, identity), cursor: result.cursor };
      }
      const { variant } = request.params;
      const { linkVariants, mediaLink } = require("./edits");
      if (variant && !linkVariants.includes(variant)) throw new ApiError(404, "Unknown photo variant.");
      const photo = await readyPhoto(albumId, recordId, Boolean(variant));
      if (!photo) throw await require("./moves").missingPhoto(albumId, recordId, identity, { findPhoto, liveAlbum, memberFor });
      return variant ? mediaLink(media, photo, variant) : (await photoDtos(albumId, [photo], member, identity))[0];
    } else if (resource === "users") {
      const { album, member: admin } = await access(albumId, identity, method === "GET" ? roles : ["Admin"]);
      const { forgetSeen, memberFields } = activity();
      if (method === "GET" && !recordId) {
        const result = await page(request, `users:${albumId}`, `${memberships} and albumId eq ${quote(albumId)}`);
        return { items: result.items.map((member) => memberDto(member, identity)), cursor: result.cursor };
      }
      if (method === "POST" && !recordId) {
        const input = membershipInput(await body(request));
        if (identity.emails.includes(input.email)) throw new ApiError(400, "You cannot add another membership for yourself.", "email");
        const rowKey = memberKey(albumId, input.email);
        const add = async (album, admin) => {
          const actor = { member: admin, identity };
          const existing = await get(rowKey);
          if (!existing) {
            const member = { partitionKey, rowKey, kind: "membership", albumId, id: randomUUID(), subject: "", ...input, addedAt: new Date().toISOString() };
            await record(album, [["create", member]], actor, [{ type: "member-added", ...memberFields(member), role: member.role }]);
            return memberDto(await get(rowKey), identity);
          }
          // The email address of an account can change after it was bound.
          if (existing.subject === identity.subject) throw new ApiError(400, "You cannot add another membership for yourself.", "email");
          const { role: previousRole } = existing;
          const { role } = input;
          const name = input.name || existing.name;
          if (role === previousRole && name === existing.name) {
            throw new ApiError(409, "This person already has this role in this album. Nothing was changed.", "email", "already_member");
          }
          await record(album, [["update", { ...existing, name, role }, "Replace", { etag: existing.etag }]], actor, role === previousRole ? [] :
            [{ type: "member-role", ...memberFields(existing), role, previousRole }]);
          // Clients tell from the previous role that nobody was added. It is the same role if only the name is new.
          return { ...memberDto(await get(rowKey), identity), previousRole };
        };
        try {
          return await add(album, admin);
        } catch (error) {
          // Somebody else may have added or changed the same person at the same time. The latest role applies.
          if (![409, 412].includes(error.statusCode) || !await get(rowKey)) throw error;
          const latest = await access(albumId, identity, ["Admin"]);
          return await add(latest.album, latest.member);
        }
      }
      if (recordId && ["PATCH", "DELETE"].includes(method)) {
        const members = table.listEntities({ queryOptions: {
          filter: `${baseFilter} and ${memberships} and albumId eq ${quote(albumId)} and id eq ${quote(recordId)}`,
        } });
        let target;
        for await (const member of members) { target = member; break; }
        if (!target) throw new ApiError(404, "Membership not found.");
        if (target.subject === identity.subject || (!target.subject && identity.emails.includes(target.email))) {
          throw new ApiError(400, `You cannot ${method === "PATCH" ? "change your own role" : "remove yourself"}.`, "role");
        }
        requireMatch(request, target);
        if (method === "PATCH") {
          const input = await body(request);
          if (Object.keys(input).length !== 1 || !roles.includes(input.role)) throw new ApiError(400, "Supply only a valid role.", "role");
          await record(album, [["update", { ...target, role: input.role }, "Replace", { etag: target.etag }]],
            { member: admin, identity }, input.role === target.role ? [] :
              [{ type: "member-role", ...memberFields(target), role: input.role, previousRole: target.role }]);
          return memberDto(await get(target.rowKey), identity);
        }
        // SDK batch deletes are unconditional; the album ETag guards every
        // membership write in this same transaction, including this delete.
        await record(album, [["delete", target]], { member: admin, identity },
          [{ type: "member-removed", ...memberFields(target), invited: !target.subject }]);
        await forgetSeen(table, albumId, target.subject);
        return null;
      }
    }
    throw new ApiError(405, "This method or route is not supported.");
  }

  return async (request, context) => {
    const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
    try {
      const identity = await authenticate(request);
      await requireAnyMembership(identity);
      const result = await route(request, identity);
      if (result?.etag) headers.ETag = result.etag;
      return { status: result === null ? 204 : request.method === "POST" ? 201 : 200, headers, ...(result === null ? {} : { jsonBody: result }) };
    } catch (error) {
      if (error instanceof ApiError) return { status: error.status, headers, jsonBody: {
        error: error.message, field: error.field, code: error.code, ...(error.movedTo && { movedTo: error.movedTo }),
      } };
      const status = error.statusCode;
      if ([409, 412].includes(status)) {
        return { status, headers, jsonBody: { error: status === 409 ? "A duplicate membership or concurrent change occurred. Reload before retrying." : "The album or membership changed. Reload before retrying." } };
      }
      // Do not log request bodies, identities, storage credentials or SDK messages.
      context?.error("Gallery API failed.", { statusCode: status || 500, code: error.code || "unknown" });
      return { status: 503, headers, jsonBody: { error: "Gallery storage or authentication is unavailable. Please retry." } };
    }
  };
}

module.exports = { createGalleryApi, ApiError, activityDays, binDays, partitionKey, albumKey, memberKey, photoPrefix, photoKey, batchKey, reactionPrefix, commentPrefix, personPrefix, faceTagPrefix, overviewPrefix, editPrefixOf, editKey, orderedPhotoId };
