const { randomUUID } = require("node:crypto");
const { ApiError, batchKey, partitionKey, photoKey } = require("./gallery");
const { addToAlbum, allowed, deletingRow, discard, finishPhoto, removeFromAlbum, retryConflict } = require("./photos");
const { movedIn, movedOut, recordAll, withEntries } = require("./activity");
const { removeUnused } = require("./faces");
const { photosAdded } = require("./photo-search-albums");

/** At most this many photos per request, so that it finishes within the browser's 15-second limit. */
const maxPhotos = 20;

const validId = (id) => typeof id === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(id);

function moveInput({ photoIds, targetAlbumId, ...rest }) {
  if (Object.keys(rest).length || !validId(targetAlbumId) || !Array.isArray(photoIds) || !photoIds.length ||
      photoIds.length > maxPhotos || !photoIds.every(validId) || new Set(photoIds).size !== photoIds.length) {
    throw new ApiError(400, `Supply targetAlbumId and between 1 and ${maxPhotos} different photoIds.`);
  }
  return { photoIds, targetAlbumId };
}

/** Runs the action for all items, a few at a time. */
async function each(items, action, workers = 5) {
  const queue = [...items];
  await Promise.all(Array.from({ length: workers }, async () => {
    while (queue.length) await action(queue.shift());
  }));
}

/**
 * Moves photos to another album. The files are copied first, to rows that nobody sees yet. One
 * transaction then publishes the copies and takes the originals out of their album, so every
 * photo is in exactly one of the two albums at any time.
 *
 * An interrupted request leaves hidden copies for the hourly cleanup, or originals that are being
 * deleted already. The original's row remembers where the photo went, so a repeated request
 * finds the photo moved and does not move it twice.
 */
async function movePhotos(albumId, input, identity, tools) {
  const { table, media, guard, findPhoto, deletionRule, batchUploader, albumDto } = tools;
  const { photoIds, targetAlbumId } = moveInput(input);
  if (targetAlbumId === albumId) throw new ApiError(400, "Choose another album.");
  const copyUntil = Date.now() + 6000;
  const cleanUntil = Date.now() + 9000;

  /** Who moves a photo needs the right to delete it here and to add it there. */
  async function authorize() {
    const source = await tools.access(albumId, identity, allowed);
    const target = await tools.access(targetAlbumId, identity, allowed).catch((error) => {
      if (error.status === 404) throw new ApiError(404, "The album to move the photos to was not found.");
      if (error.status === 403) throw new ApiError(403, "You may move photos only to albums where you are an Admin or a Contributor.");
      throw error;
    });
    return { source, target, mayMove: deletionRule(albumId, source.member, identity) };
  }

  const results = new Map();
  /** Says what became of a photo that cannot be moved now, or returns false. */
  async function settled(photo, id, mayMove) {
    if (photo?.movedTo === targetAlbumId) results.set(id, { id, status: "moved", newId: photo.movedId });
    else if (photo?.state !== "ready" || !photo.blobPrefix) results.set(id, { id, status: "skipped", reason: "gone" });
    else if (!await mayMove(photo)) results.set(id, { id, status: "skipped", reason: "forbidden" });
    else return false;
    return true;
  }

  const { mayMove } = await authorize();
  const uploadedBy = batchUploader(albumId);
  const waiting = [];
  const photos = await Promise.all(photoIds.map((id) => findPhoto(albumId, id)));
  for (const [index, photo] of photos.entries()) {
    const id = photoIds[index];
    if (!await settled(photo, id, mayMove)) waiting.push({ id, photo, subject: await uploadedBy(photo) || "" });
  }
  // Photos keep the order they had, which their IDs express.
  waiting.sort((first, second) => first.photo.rowKey < second.photo.rowKey ? -1 : 1);

  const discardCopies = (moves) => each(moves, async ({ newId }) => {
    // Only a copy that was not published can be claimed. The hourly cleanup removes what stays behind.
    try {
      const copy = await findPhoto(targetAlbumId, newId);
      if (copy?.state === "pending") await discard(table, media, copy);
    } catch { /* See above. */ }
  });

  if (waiting.length) {
    await allocate(waiting);
    const copied = [];
    let failure;
    await each(waiting, async (move) => {
      if (Date.now() > copyUntil) return;
      try {
        await media.copy(move.photo.blobPrefix, move.blobPrefix);
        if (move.editPrefix) await media.copy(move.photo.editPrefix, move.editPrefix, ["preview", "thumbnail"]);
        copied.push(move);
      } catch (error) { failure = error; }
    });
    // Photos that could not be copied do not keep the others from moving.
    if (copied.length) {
      failure = undefined;
      await publish(copied).catch((error) => { failure = error; });
    }
    // The answer of the storage service may have been lost, or somebody else was faster and the files are gone.
    await each(waiting.filter(({ id }) => !results.has(id)), async ({ id }) => {
      const photo = await findPhoto(albumId, id).catch(() => undefined);
      if (photo && photo.state !== "ready") await settled(photo, id, mayMove);
    });
    const failed = waiting.filter(({ id, newId }) => results.get(id)?.newId !== newId);
    await discardCopies(failed);
    if (failure && !results.size) throw failure;
    for (const { id } of failed) if (!results.has(id)) results.set(id, { id, status: "failed", reason: "retry" });
  }

  /**
   * Reserves the places in the target album. A photo's ID leads to its upload batch, which names
   * the uploader and thereby decides what a Contributor may change. So each uploader gets a batch.
   */
  async function allocate(moves) {
    await retryConflict(async () => {
      const { target: { album } } = await authorize();
      const sequence = (album.lastBatch || 0) + 1;
      const batches = new Map();
      moves.forEach((move, index) => {
        if (!batches.has(move.subject)) batches.set(move.subject, randomUUID());
        const position = String(sequence).padStart(12, "0") + String(index).padStart(9, "0");
        move.newId = `${position}-${batches.get(move.subject)}`;
        move.blobPrefix = `${targetAlbumId}/${move.newId}/${randomUUID()}`;
        if (move.photo.editPrefix) move.editPrefix = `${targetAlbumId}/${move.newId}/${randomUUID()}`;
      });
      await table.submitTransaction([guard({ ...album, lastBatch: sequence }),
        ...[...batches].map(([subject, batch]) => ["create", {
          partitionKey, rowKey: batchKey(targetAlbumId, batch), kind: "batch", sequence, subject, recorded: true,
        }]),
        ...moves.map(({ newId, blobPrefix, editPrefix }) => ["create", {
          partitionKey, rowKey: photoKey(targetAlbumId, newId), albumId: targetAlbumId, id: newId, kind: "photo", state: "pending", blobPrefix,
          ...(editPrefix ? { editPrefix } : {}),
        }])]);
    });
  }

  async function publish(moves) {
    await retryConflict(async () => {
      const { source, target, mayMove } = await authorize();
      const ready = [];
      // Read after the albums: their guards then reject photos that changed in the meantime.
      for (const move of moves) {
        const [photo, copy] = await Promise.all([findPhoto(albumId, move.id), findPhoto(targetAlbumId, move.newId)]);
        if (await settled(photo, move.id, mayMove)) continue;
        // Somebody edited the photo while it was being copied, so the copy shows the old picture.
        if ((photo.editPrefix || "") !== (move.photo.editPrefix || "")) continue;
        if (copy?.state === "pending") ready.push({ ...move, photo, copy });
      }
      if (!ready.length) return;
      await removeFromAlbum(table, source.album, ready.map(({ id }) => id));
      const changes = ready.flatMap(({ photo, copy, newId, blobPrefix, editPrefix }) => {
        const { etag, timestamp, ...details } = photo;
        addToAlbum(target.album, newId);
        const [action, original, mode, options] = deletingRow(photo);
        return [
          ["update", {
            ...details, rowKey: copy.rowKey, albumId: targetAlbumId, id: newId, blobPrefix, ...(editPrefix ? { editPrefix } : {}),
            uploadedAt: photo.uploadedAt || timestamp || "",
          }, "Replace", { etag: copy.etag }],
          [action, { ...original, movedTo: targetAlbumId, movedId: newId }, mode, options],
        ];
      });
      await recordAll({ table, guard }, [
        withEntries(source.album, { member: source.member, identity }, [movedOut(ready.length, targetAlbumId)]),
        withEntries(target.album, { member: target.member, identity }, [movedIn(ready[0].newId, albumId)]),
      ], changes);
      for (const { id, newId } of ready) results.set(id, { id, status: "moved", newId });
    });
  }

  let cleanupPending = false;
  const people = new Set();
  await each([...results.values()].filter(({ status }) => status === "moved"), async ({ id }) => {
    try {
      const photo = await findPhoto(albumId, id);
      if (photo?.state !== "deleting") return;
      if (Date.now() > cleanUntil) cleanupPending = true;
      else await finishPhoto(table, media, photo, people);
    } catch { cleanupPending = true; } // The hourly cleanup tries again.
  });
  await removeUnused(table, albumId, people).catch(() => { cleanupPending = true; });
  const { source, target } = await authorize();
  await photosAdded(tools.photoSearch, target.album, [...results.values()].flatMap(({ newId }) => newId ?? []));
  return {
    items: photoIds.map((id) => results.get(id)), cleanupPending,
    album: albumDto(source.album, source.member), target: albumDto(target.album, target.member),
  };
}

/** Explains a link to a photo that is not in the album, and tells members of its new album where it is. */
async function missingPhoto(albumId, photoId, identity, { findPhoto, liveAlbum, memberFor }) {
  let photo = await findPhoto(albumId, photoId);
  if (!photo?.movedTo) return new ApiError(404, "Photo not found.");
  const error = new ApiError(404, "This photo was moved to another album.", undefined, "photo_moved");
  for (let step = 0; photo?.movedTo && step < 10; step++) {
    const album = await liveAlbum(photo.movedTo);
    // Every album on the way counts: nobody learns about one that they are not a member of.
    if (!album || !await memberFor(album, identity)) return error;
    photo = await findPhoto(album.id, photo.movedId);
  }
  if (photo?.state === "ready") error.movedTo = { albumId: photo.albumId, photoId: photo.id };
  return error;
}

module.exports = { maxPhotos, missingPhoto, movePhotos };
