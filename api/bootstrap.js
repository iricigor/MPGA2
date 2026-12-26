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
  await seed(table, { subject, email, name, title });
}

async function seed(table, { subject, email, name, title }, deployment = false) {
  for await (const entity of table.listEntities({ queryOptions: { filter: `PartitionKey eq '${partitionKey}' and kind eq 'album'` } })) {
    if (deployment) return false;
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
  return true;
}

async function seedProduction(env, connect = TableClient.fromConnectionString) {
  const email = env.BOOTSTRAP_EMAIL?.trim().toLowerCase();
  const connection = env.BOOTSTRAP_TABLE_CONNECTION_STRING;
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      !connection || !/^TableEndpoint=https:\/\/[^;]+;SharedAccessSignature=.+$/i.test(connection)) {
    throw new Error("Production bootstrap requires an email and an HTTPS Table SAS connection.");
  }
  const table = connect(connection, "Mpga2Production");
  // As with any email assignment, only a verified Clerk identity can claim it.
  return seed(table, { subject: "", email, name: "Gallery Admin", title: "First album" }, true);
}

if (require.main === module) {
  const deployment = process.argv[2] === "--production-deploy";
  (deployment ? seedProduction(process.env) : bootstrap()).then(
    (created) => console.log(created === false ? "Gallery already initialized; no changes." : "The first album and Admin membership were seeded."),
    () => { console.error("Bootstrap failed. Check the target table, configuration, verified identity and whether the gallery is already seeded."); process.exitCode = 1; },
  );
}

module.exports = { bootstrap, seedProduction };
