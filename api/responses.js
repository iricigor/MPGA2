const { ApiError, partitionKey, reactionPrefix, commentPrefix } = require("./gallery");
const { listRows, withPrefix, retryConflict } = require("./photos");
const { inGroups } = require("./search");
const { uploaderFields, uploaderId } = require("./uploaders");

/** What the album announces to clients. The first reaction is the like, and clients keep this order. */
const responseOptions = { reactions: ["❤️", "😂", "😮", "👏", "🎉", "😢"], commentLength: 1000 };

/** Any member can read these, so everything here is reachable only through a photo that is in the album. */
async function responseRoute(request, identity, { table, get, access, readyPhoto, findPhoto, body, page, describePeople }) {
  const { albumId, resource, recordId: photoId, variant: commentId } = request.params;
  const { method } = request;
  const { member } = await access(albumId, identity);
  if (!photoId || !await readyPhoto(albumId, photoId)) throw new ApiError(404, "Photo not found.");

  const reactions = reactionPrefix(albumId, photoId);
  const comments = commentPrefix(albumId, photoId);
  const isAuthor = (row) => row.uploadedBy === identity.subject;
  const removeRow = (rowKey) => table.deleteEntity(partitionKey, rowKey).catch((error) => {
    if (error.statusCode !== 404) throw error;
  });

  /** A permanent deletion that began after the check above may already have looked for this row. */
  async function confirm(rowKey) {
    const photo = await findPhoto(albumId, photoId);
    if (["ready", "binned"].includes(photo?.state)) return;
    await removeRow(rowKey);
    throw new ApiError(404, "Photo not found.");
  }

  async function reactionList() {
    const rows = [];
    for await (const row of listRows(table, withPrefix(reactions))) rows.push(row);
    rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const person = await describePeople(albumId, rows, identity);
    return {
      mine: rows.find(isAuthor)?.reaction ?? null,
      items: rows.map((row) => ({ reaction: row.reaction, person: person(row) })),
    };
  }

  async function commentDtos(rows) {
    const author = await describePeople(albumId, rows, identity);
    return rows.map((row) => ({
      id: row.id, text: row.text, createdAt: row.createdAt, editedAt: row.editedAt || "", author: author(row),
      canEdit: isAuthor(row), canDelete: isAuthor(row) || member.role === "Admin",
    }));
  }

  function commentText(input) {
    const text = typeof input === "string" ? input.replace(/\r\n?/g, "\n").trim() : "";
    if (!text || text.length > responseOptions.commentLength) {
      throw new ApiError(400, `Enter a comment of up to ${responseOptions.commentLength} characters.`, "text");
    }
    return text;
  }

  if (resource === "reactions" && !commentId) {
    // One row for each person and photo: people never overwrite each other, and nobody counts twice.
    const rowKey = reactions + uploaderId(identity.subject);
    if (method === "PUT") {
      const { reaction, ...rest } = await body(request);
      if (!responseOptions.reactions.includes(reaction) || Object.keys(rest).length) {
        throw new ApiError(400, `Supply only a reaction: ${responseOptions.reactions.join(" ")}`);
      }
      await table.upsertEntity({
        partitionKey, rowKey, kind: "reaction", albumId, photoId, id: uploaderId(identity.subject),
        reaction, createdAt: new Date().toISOString(), ...uploaderFields(member, identity),
      }, "Replace");
      await confirm(rowKey);
    } else if (method === "DELETE") await removeRow(rowKey);
    if (["GET", "PUT", "DELETE"].includes(method)) return reactionList();
  }

  if (resource === "comments" && !commentId) {
    if (method === "GET") {
      const { items, cursor } = await page(request, `comments:${albumId}:${photoId}`, withPrefix(comments));
      return { items: await commentDtos(items), cursor };
    }
    if (method === "POST") {
      const { text: input, requestId, ...rest } = await body(request);
      if (typeof requestId !== "string" || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(requestId) || Object.keys(rest).length) {
        throw new ApiError(400, "Supply only a comment text and a request UUID.");
      }
      const text = commentText(input);
      // Clients repeat a request after a lost response, which must not post the comment twice.
      for await (const row of listRows(table, `${withPrefix(comments)} and requestId eq '${requestId}'`)) {
        if (isAuthor(row)) return (await commentDtos([row]))[0];
      }
      const now = Date.now();
      // The time comes first, so that the rows are read in the order in which they were written.
      const id = `${String(now).padStart(15, "0")}-${requestId}`;
      const row = {
        partitionKey, rowKey: comments + id, kind: "comment", albumId, photoId, id, requestId,
        text, createdAt: new Date(now).toISOString(), editedAt: "", ...uploaderFields(member, identity),
      };
      await table.createEntity(row);
      await confirm(row.rowKey);
      return (await commentDtos([row]))[0];
    }
  }

  if (resource === "comments" && commentId) {
    if (!/^\d{15}-[\da-f-]{36}$/.test(commentId)) throw new ApiError(400, "Invalid record ID.");
    const deleted = () => new ApiError(404, "This comment was deleted.");
    if (method === "PATCH") {
      const { text: input, ...rest } = await body(request);
      if (Object.keys(rest).length) throw new ApiError(400, "Supply only a comment text.");
      const text = commentText(input);
      return retryConflict(async () => {
        const row = await get(comments + commentId);
        if (!row) throw deleted();
        if (!isAuthor(row)) throw new ApiError(403, "You can edit only your own comments.");
        if (row.text !== text) {
          const editedAt = new Date().toISOString();
          // The ETag keeps an edit from bringing back a comment that is deleted at the same moment.
          await table.updateEntity({ partitionKey, rowKey: row.rowKey, text, editedAt }, "Merge", { etag: row.etag })
            .catch((error) => { throw error.statusCode === 404 ? deleted() : error; });
          Object.assign(row, { text, editedAt });
        }
        return (await commentDtos([row]))[0];
      });
    }
    if (method === "DELETE") {
      const row = await get(comments + commentId);
      if (row && !isAuthor(row) && member.role !== "Admin") throw new ApiError(403, "Only the author or an album Admin can delete this comment.");
      if (row) await removeRow(row.rowKey);
      return null;
    }
  }
  throw new ApiError(405, "This method or route is not supported.");
}

/** So many rows are read together before the rest is read for each photo on its own. Table Storage returns no more at once. */
const rangeRows = 1000;

/**
 * Counts the reactions and comments of a page of photos. If the photos are neighbours in the order of their upload, or the
 * album has only few responses, one range covers them all. Neighbours by date can have thousands of other rows in between.
 */
async function countResponses(table, albumId, photos) {
  const counts = new Map(photos.map(({ id }) => [id, { reactionCount: 0, commentCount: 0 }]));
  const ids = [...counts.keys()].sort();
  if (!ids.length) return counts;
  await Promise.all([["reactionCount", reactionPrefix], ["commentCount", commentPrefix]].map(async ([field, prefix]) => {
    const rows = (after, id) => listRows(table, `RowKey gt '${after}' and RowKey lt '${prefix(albumId, id)}~'`, ["RowKey", "photoId"]);
    const add = ({ photoId }) => {
      const count = counts.get(photoId);
      if (count) count[field]++;
    };
    const start = prefix(albumId, ids[0]);
    const { value: together = [] } = await rows(start, ids.at(-1)).byPage({ maxPageSize: rangeRows }).next();
    together.forEach(add);
    if (!together.continuationToken) return;
    const last = together.at(-1)?.rowKey ?? start;
    await inGroups(ids.filter((id) => `${prefix(albumId, id)}~` > last), 25, async (id) => {
      const own = prefix(albumId, id);
      for await (const row of rows(own > last ? own : last, id)) add(row);
    });
  }));
  return counts;
}

module.exports = { responseOptions, responseRoute, countResponses };
