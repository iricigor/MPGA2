const { randomUUID } = require("node:crypto");
const { TableClient } = require("@azure/data-tables");
const { partitionKey, albumKey, memberKey } = require("./gallery");
const { configuration } = require("./gallery-runtime");

/** Explicit operator-only seeding, not an HTTP endpoint or an admission bypass. */
async function bootstrap(env = process.env) {
  const { mode } = configuration(env);
  if (env.MPGA2_BOOTSTRAP_CONFIRM !== "yes") throw new Error("Set MPGA2_BOOTSTRAP_CONFIRM=yes only after checking the target environment and table.");
  const subject = env.BOOTSTRAP_USER_ID?.trim();
  const email = env.BOOTSTRAP_EMAIL?.trim().toLowerCase();
  const name = env.BOOTSTRAP_NAME?.trim();
  const title = env.BOOTSTRAP_ALBUM_TITLE?.trim();
  if (!/^user_[a-zA-Z0-9]+$/.test(subject || "") || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email || "") ||
      !name || name.length > 200 || !title || title.length > 100) {
    throw new Error("Supply a verified Clerk user ID/email, name (up to 200 characters) and album title (up to 100 characters) in BOOTSTRAP_* environment variables.");
  }
  const table = TableClient.fromConnectionString(env.TABLE_STORAGE_CONNECTION_STRING, env.TABLE_STORAGE_TABLE, {
    allowInsecureConnection: mode === "local",
  });
  for await (const entity of table.listEntities({ queryOptions: { filter: `PartitionKey eq '${partitionKey}' and kind eq 'album'` } })) {
    if (entity) throw new Error("This table already has an album. Bootstrap is only for an empty gallery.");
  }
  const id = randomUUID();
  await table.submitTransaction([
    ["create", { partitionKey, rowKey: "bootstrap!done", kind: "bootstrap" }],
    ["create", {
      partitionKey, rowKey: albumKey(id), kind: "album", id, title,
      description: "", location: "", date: "", photoCount: 0, coverPhotoId: "", revision: 0,
    }],
    ["create", {
      partitionKey, rowKey: memberKey(id, email), kind: "membership", albumId: id, id: randomUUID(),
      subject, name, email, role: "Admin",
    }],
  ]);
}

if (require.main === module) {
  bootstrap().then(
    () => console.log("The first album and Admin membership were seeded."),
    () => { console.error("Bootstrap failed. Check the target table, configuration, verified identity and whether the gallery is already seeded."); process.exitCode = 1; },
  );
}

module.exports = { bootstrap };
