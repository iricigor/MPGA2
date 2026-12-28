const { ApiError, activityDays, orderedPhotoId, partitionKey, photoPrefix } = require("./gallery");
const { listRows, withPrefix } = require("./photos");
const { publicName, uploaderId } = require("./uploaders");

// photos.js records uploads and cleans up here, so it loads this module on use.

const oldest = (now = Date.now()) => new Date(now - activityDays * 86_400_000).toISOString();

const entryPrefix = (albumId) => `e!${albumId}!`;
/** Keys count down, so that reading them in order gives the newest entry first. */
const entryId = (time) => String(9_999_999_999_999 - time).padStart(13, "0");
const seenPrefix = (subject) => `s!${uploaderId(subject)}!`;
/** Photo IDs start with the 12 digits of their upload, which therefore stand together. */
const uploadOf = (photoId) => orderedPhotoId.test(photoId) ? photoId.slice(0, 12) : "";
const shownPhotos = 4;
/** Photos are moved one request at a time. Moves this close together read as one. */
const togetherMs = 10 * 60_000;

/**
 * Stores an action and its activity entries in one transaction. Whatever stops a repeated
 * request from acting twice therefore also stops it from adding a second entry.
 *
 * The album remembers the time of its latest entry, and of the latest one by somebody else
 * than the author of that entry. This is enough to tell each member whether others did something.
 *
 * `more` belongs to an entry recorded earlier, and `marks` are changes that only make sense with the entries.
 */
function record(tools, album, changes, { member, identity }, entries, { more = false, marks = [] } = {}) {
  if (!entries.length && !more) return tools.table.submitTransaction([tools.guard(album), ...changes]);
  return recordAll(tools, [withEntries(album, { member, identity }, entries)], changes, marks);
}

/** The album as it is once the entries are stored, and their rows. */
function withEntries(album, { member, identity }, entries) {
  const by = identity.subject;
  // Always later than earlier entries, even when the clocks of two servers differ.
  const first = Math.max(Date.now(), (Date.parse(album.activityAt) || 0) + 1);
  const rows = entries.map((entry, index) => {
    const id = entryId(first + index);
    return ["create", {
      partitionKey, rowKey: entryPrefix(album.id) + id, kind: "activity", albumId: album.id, id,
      at: new Date(first + index).toISOString(), by, byName: publicName(member.name) || publicName(identity.name), ...entry,
    }];
  });
  const latest = {
    activityAt: rows.at(-1)?.[1].at ?? new Date(first).toISOString(), activityBy: by,
    activityByOthersAt: (album.activityBy === by ? album.activityByOthersAt : album.activityAt) || "",
  };
  return { album, latest, rows };
}

/** Stores the changes together with the entries of every album they concern; see `withEntries`. */
async function recordAll({ table, guard }, parts, changes, marks = []) {
  try {
    await table.submitTransaction([...parts.map(({ album, latest }) => guard({ ...album, ...latest })), ...changes, ...marks,
      ...parts.flatMap(({ rows }) => rows)]);
  } catch (error) {
    if ([404, 409, 412].includes(error.statusCode)) throw error;
    // The action matters more than its entry. If it was stored after all, the album has a new ETag.
    await table.submitTransaction([...parts.map(({ album }) => guard(album)), ...changes]);
  }
}

/**
 * The entries for photos that moved from one album to another. Each album remembers only the ID of
 * the other one, so that its title is shown to nobody but the members of both.
 */
const movedOut = (count, targetId) => ({ type: "photos-moved-out", moved: count, other: targetId });
const movedIn = (photoId, sourceId) => ({ type: "photos-moved-in", upload: uploadOf(photoId), other: sourceId });

/** What a person entry keeps about a member, who may leave the album later. */
const memberFields = (member) => ({
  memberId: member.id, memberName: publicName(member.name), memberSubject: member.subject || "",
});

/** The entries for a change of the album's own details; clients send all of them every time. */
function detailEntries(album, changes) {
  const entries = [];
  if ("title" in changes && changes.title !== album.title) {
    entries.push({ type: "album-renamed", title: changes.title, previousTitle: album.title || "" });
  }
  if ("date" in changes && changes.date !== (album.date || "")) entries.push({ type: "album-date", date: changes.date });
  return entries;
}

/** One entry for a whole upload, made with its first photo. The later ones only count as news. */
function recordPhoto(tools, album, changes, actor, photoId, batch) {
  if (!batch || batch.recorded) return record(tools, album, changes, actor, [], { more: true });
  return record(tools, album, changes, actor, [{ type: "photos-added", upload: uploadOf(photoId) }], {
    marks: [["update", { ...batch, recorded: true }, "Replace", { etag: batch.etag }]],
  });
}

/** Whether others did something since this member last looked, or joined. */
function hasNews(album, member, identity, seenAt = "") {
  const latest = album.activityBy === identity.subject ? album.activityByOthersAt : album.activityAt;
  return Boolean(latest) && [seenAt, member.joinedAt || "", oldest()].every((since) => latest > since);
}

/** Tells the reader of an album whether its activity is new to them. */
const withNews = (dto, album, member, identity, seen) => member
  ? { ...dto, newActivity: hasNews(album, member, identity, seen.get(album.id)) } : dto;

/** When this person last looked at the activity of each album. */
async function lastSeen(table, identity) {
  const seen = new Map();
  for await (const row of listRows(table, withPrefix(seenPrefix(identity.subject)))) seen.set(row.albumId, row.seenAt);
  return seen;
}

/** Counts the photos of one upload that still exist, and names the first ones that are in the album. */
async function uploadedPhotos(table, albumId, upload) {
  const photos = table.listEntities({ queryOptions: {
    filter: `PartitionKey eq '${partitionKey}' and ${withPrefix(photoPrefix(albumId) + upload)} and (state eq 'ready' or state eq 'binned')`,
    select: ["id", "state"],
  } });
  const photoIds = [];
  let count = 0;
  for await (const { id, state } of photos) {
    count++;
    if (state === "ready" && photoIds.length < shownPhotos) photoIds.push(id);
  }
  return { count, photoIds };
}

/** Turns rows into entries for this reader, with people and photos as they are now. */
async function describe(rows, albumId, identity, { table, people, findPhoto, liveAlbum, memberFor }) {
  const members = [];
  for await (const member of listRows(table, `${withPrefix("m!")} and albumId eq '${albumId}'`)) members.push(member);
  const bySubject = new Map(members.filter(({ subject }) => subject).map((member) => [member.subject, member]));
  const byId = new Map(members.map((member) => [member.id, member]));
  const subjects = [...new Set(rows.flatMap(({ by, memberSubject }) => [by, memberSubject]))].filter(Boolean);
  // Pictures are extras: the activity stays available when the account service does not answer.
  const accounts = subjects.length ? await people(subjects).catch(() => new Map()) : new Map();

  function person(subject, storedName, member = bySubject.get(subject)) {
    const account = accounts.get(subject);
    return {
      id: subject ? uploaderId(subject) : "",
      // Without a name, clients still know the kind of person: the reader or somebody else.
      name: publicName(member?.name) || storedName || publicName(account?.name),
      // As with photos, people who left keep only the name they are remembered by.
      imageUrl: (member && account?.imageUrl) || "", isSelf: subject === identity.subject,
    };
  }

  const others = new Map();
  for (const id of new Set(rows.map(({ other }) => other).filter(Boolean))) {
    const album = await liveAlbum(id);
    if (album && await memberFor(album, identity)) others.set(id, { id, title: album.title });
  }

  const described = await Promise.all(rows.map(async (row) => {
    const { id, type, at } = row;
    const entry = { id, type, at, actor: person(row.by, row.byName) };
    if (type === "photos-added") {
      const uploaded = await uploadedPhotos(table, albumId, row.upload);
      return uploaded.count ? { ...entry, ...uploaded } : undefined;
    }
    if (type === "photos-moved-in" || type === "photos-moved-out") {
      const moved = row.upload ? await uploadedPhotos(table, albumId, row.upload) : { count: row.moved, photoIds: [] };
      return moved.count ? { ...entry, ...moved, album: others.get(row.other) ?? null } : undefined;
    }
    if (type === "photos-binned" || type === "photos-restored") {
      const photo = await findPhoto(albumId, row.photoId);
      if (!["ready", "binned"].includes(photo?.state)) return undefined;
      return { ...entry, count: 1, photoIds: photo.state === "ready" ? [photo.id] : [] };
    }
    if (row.memberId) {
      const member = byId.get(row.memberId);
      entry.person = person(member?.subject || row.memberSubject, row.memberName, member);
    }
    for (const field of ["role", "previousRole", "invited", "title", "previousTitle", "date"]) {
      if (row[field] !== undefined) entry[field] = row[field];
    }
    return entry;
  }));
  const entries = [];
  let together;
  described.forEach((entry, index) => {
    if (!entry) return;
    const { by, at, photoId, other } = rows[index];
    if (together?.type === entry.type && together.by === by && together.other === other &&
        Date.parse(together.at) - Date.parse(at) <= togetherMs) {
      const latest = entries.at(-1);
      latest.count += entry.count;
      latest.photoIds = [...new Set([...latest.photoIds, ...entry.photoIds])].slice(0, shownPhotos);
    } else entries.push(entry);
    together = photoId || other ? { type: entry.type, by, at, other } : undefined;
  });
  return entries;
}

async function activityRoute(request, identity, tools) {
  const { table, access, page, body, albumDto } = tools;
  const { albumId, recordId } = request.params;
  if (request.method === "GET" && !recordId) {
    const { album } = await access(albumId, identity);
    const { items, cursor } = await page(request, `activity:${albumId}`,
      `${withPrefix(entryPrefix(albumId))} and at gt '${oldest()}'`);
    // Read before the entries, so whoever reports having seen up to here has not missed one.
    return { items: await describe(items, albumId, identity, tools), cursor, latest: album.activityAt || "" };
  }
  if (request.method === "PUT" && !recordId) {
    const { album, member } = await access(albumId, identity);
    const { seen, ...rest } = await body(request);
    if (Object.keys(rest).length || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(seen)) {
      throw new ApiError(400, "Supply only seen, the latest time returned with the activity.");
    }
    const known = (await lastSeen(table, identity)).get(albumId) ?? "";
    const latest = album.activityAt || "";
    const seenAt = [known, seen < latest ? seen : latest].sort().at(-1);
    if (seenAt !== known) {
      await table.upsertEntity({
        partitionKey, rowKey: seenPrefix(identity.subject) + albumId, kind: "activity-seen", albumId, seenAt,
      }, "Replace");
    }
    return withNews(albumDto(album, member), album, member, identity, new Map([[albumId, seenAt]]));
  }
  throw new ApiError(405, "This method or route is not supported.");
}

/** A person who leaves takes along when they last looked. The hourly cleanup removes what this misses. */
async function forgetSeen(table, albumId, subject) {
  if (subject) await table.deleteEntity(partitionKey, seenPrefix(subject) + albumId).catch(() => {});
}

const attempt = (action) => action.catch((error) => { if (![404, 412].includes(error.statusCode)) throw error; });
const remove = (table, { rowKey, etag }) => attempt(table.deleteEntity(partitionKey, rowKey, { etag }));

/** Removes what the activity knows about a photo that is deleted for good. Safe to repeat. */
async function forgetPhoto(table, albumId, photoId) {
  const upload = uploadOf(photoId);
  const mentions = `photoId eq '${photoId}'${upload ? ` or upload eq '${upload}'` : ""}`;
  for await (const entry of listRows(table, `${withPrefix(entryPrefix(albumId))} and (${mentions})`)) {
    if (entry.upload) {
      const others = listRows(table, `${withPrefix(photoPrefix(albumId) + upload)} and state ne 'deleting' and state ne 'deleted'`);
      if (!(await others.next()).done) continue;
    }
    await remove(table, entry);
  }
}

/** Which rows belong to an album, for removing them with it. */
const albumFilters = (albumId) => [withPrefix(entryPrefix(albumId)), `${withPrefix("s!")} and albumId eq '${albumId}'`];

/** Removes old entries, and when people last looked at albums that are gone or that they left. */
async function sweepActivity(table, now, attempt) {
  for await (const entry of listRows(table, `${withPrefix("e!")} and at lt '${oldest(now)}'`)) {
    await attempt(() => remove(table, entry));
  }
  const seen = [];
  for await (const row of listRows(table, withPrefix("s!"))) seen.push(row);
  if (!seen.length) return;
  // Read after those rows, so that nobody who has just joined seems to be missing.
  const members = new Set();
  for await (const { subject, albumId } of listRows(table, withPrefix("m!"))) {
    if (subject) members.add(seenPrefix(subject) + albumId);
  }
  for (const row of seen) if (!members.has(row.rowKey)) await attempt(() => remove(table, row));
}

module.exports = {
  activityRoute, albumFilters, detailEntries, forgetPhoto, forgetSeen, lastSeen, memberFields, movedIn, movedOut, record,
  recordAll, recordPhoto, sweepActivity, withEntries, withNews,
};
