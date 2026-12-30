const { randomInt } = require("node:crypto");

const alphabet = "23456789abcdefghjkmnpqrstuvwxyz";
const isAlbumAlias = (value) => /^[23456789abcdefghjkmnpqrstuvwxyz]{4,100}$/.test(value);
const aliasKey = (alias) => `alias!${alias}`;
const counterKey = (length) => `alias-count!${length}`;

function albumAliases(table, partitionKey, randomIndex = randomInt) {
  async function get(rowKey) {
    try { return await table.getEntity(partitionKey, rowKey); }
    catch (error) { if (error.statusCode === 404) return undefined; throw error; }
  }

  async function resolve(alias) {
    if (isAlbumAlias(alias)) return (await get(aliasKey(alias)))?.albumId;
  }

  async function allocate(albumId, changes) {
    for (let attempt = 0; attempt < 32; attempt++) {
      let length = 4;
      let counter, count;
      for (; length <= 100; length++) {
        counter = await get(counterKey(length));
        count = BigInt(counter?.count ?? 0);
        // Round up to approximately 1% of the space at each length.
        if (count < (BigInt(alphabet.length) ** BigInt(length) + 99n) / 100n) break;
      }
      if (length > 100) throw new Error("Album alias space is exhausted.");
      const alias = Array.from({ length }, () => alphabet[randomIndex(alphabet.length)]).join("");
      const reservation = { partitionKey, rowKey: aliasKey(alias), kind: "album-alias", albumId };
      const next = { partitionKey, rowKey: counterKey(length), kind: "album-alias-count", count: String(count + 1n) };
      const increment = counter ? ["update", next, "Replace", { etag: counter.etag }] : ["create", next];
      // The reservation is permanent. Commit it with the counter and album or none of them.
      try {
        await table.submitTransaction([["create", reservation], increment, ...changes(alias)]);
        return;
      } catch (error) {
        // Only retry conflicts on allocation rows, not unrelated failures in the batch.
        if (error.statusCode === 409) {
          const reserved = await get(reservation.rowKey);
          if (reserved?.albumId === albumId) return;
          if (reserved) continue;
        }
        if ([409, 412].includes(error.statusCode) && (await get(next.rowKey))?.etag !== counter?.etag) continue;
        throw error;
      }
    }
    throw new Error("Album alias allocation could not obtain a reservation.");
  }

  return { allocate, resolve };
}

module.exports = { albumAliases };
