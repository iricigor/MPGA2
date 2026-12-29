const { ApiError, partitionKey } = require("./gallery");
const { listRows, withPrefix, retryConflict } = require("./photos");
const { ignore } = require("./faces");

/**
 * A feature that Admins turn on for an album, and whose data is deleted when they turn it off: face recognition
 * and photo search. `field` of the album says whether it is on. The switch row exists while the feature is on
 * (`state` is "on") or its data is being removed ("removing"). Everything that stores data also changes this
 * row with its ETag, so that no data can arrive once the removal has begun.
 */
function albumSwitch({ field, kind, prefix, dataPrefix, removing }) {
  const key = (albumId) => prefix + albumId;

  const read = (table, albumId) => table.getEntity(partitionKey, key(albumId))
    .catch((error) => { ignore(404)(error); return undefined; });

  /** The change that has to be stored together with new data. */
  const unchanged = ({ rowKey, etag }) => ["update", { partitionKey, rowKey }, "Merge", { etag }];

  /**
   * Deletes the data of an album whose feature was turned off. Returns false if time ran out.
   * Another request can finish the same removal first and turn the feature on again. Its data must stay,
   * so every step also requires that the switch is unchanged.
   */
  async function finishRemoval(table, albumId, deadline = Infinity) {
    while (Date.now() <= deadline) {
      const row = await read(table, albumId);
      if (row?.state !== "removing") return true;
      let data = [];
      for await (const page of listRows(table, withPrefix(dataPrefix(albumId)), ["rowKey"]).byPage({ maxPageSize: 99 })) {
        data = page;
        if (data.length) break;
      }
      const step = data.length
        ? table.submitTransaction([unchanged(row), ...data.map(({ rowKey }) => ["delete", { partitionKey, rowKey }])])
        : table.deleteEntity(partitionKey, row.rowKey, { etag: row.etag });
      await step.catch(ignore(404, 409, 412));
    }
    return false;
  }

  /** Turns the feature on or off. `admin` reads the album again and checks the caller's rights. */
  async function turn(table, albumId, enabled, { admin, guard }) {
    await retryConflict(async () => {
      const { album } = await admin();
      const row = await read(table, albumId);
      if (enabled) {
        if (row?.state === "on") return;
        // Stay within the request limit; the hourly sweep removes the rest.
        if (row && !await finishRemoval(table, albumId, Date.now() + 6000)) {
          throw new ApiError(409, removing.message, undefined, removing.code);
        }
        await table.submitTransaction([guard({ ...album, [field]: true }),
          ["create", { partitionKey, rowKey: key(albumId), kind, albumId, state: "on" }]]);
      } else if (row?.state === "on") {
        await table.submitTransaction([guard({ ...album, [field]: false }),
          ["update", { partitionKey, rowKey: key(albumId), kind, albumId, state: "removing" }, "Replace", { etag: row.etag }]]);
      }
    });
    return { cleanupPending: !enabled && !await finishRemoval(table, albumId, Date.now() + 6000).catch(() => false) };
  }

  /** For an album that is being deleted. Without this row, nobody can add data. */
  const forget = (table, albumId) => table.deleteEntity(partitionKey, key(albumId)).catch(ignore(404));

  const all = (table) => listRows(table, withPrefix(prefix));

  return { all, finishRemoval, forget, read, turn, unchanged };
}

module.exports = { albumSwitch };
