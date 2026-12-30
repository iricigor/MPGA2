const { randomUUID } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { galleryTable } = require("./storage");
const { partitionKey, albumKey, memberKey } = require("./gallery");
const { albumAliases } = require("./album-aliases");

/** Explicit operator-only seeding, not an HTTP endpoint or an admission bypass. */
async function bootstrap(env = process.env, connect = galleryTable) {
  if (env.MPGA2_BOOTSTRAP_CONFIRM !== "yes") throw new Error("Set MPGA2_BOOTSTRAP_CONFIRM=yes only after checking the target environment and table.");
  const subject = env.BOOTSTRAP_USER_ID?.trim();
  const email = env.BOOTSTRAP_EMAIL?.trim().toLowerCase();
  const name = env.BOOTSTRAP_NAME?.trim();
  const title = env.BOOTSTRAP_ALBUM_TITLE?.trim();
  if (!/^user_[a-zA-Z0-9]+$/.test(subject || "") || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email || "") ||
      !name || name.length > 200 || !title || title.length > 100) {
    throw new Error("Supply a verified Clerk user ID/email, name (up to 200 characters) and album title (up to 100 characters) in BOOTSTRAP_* environment variables.");
  }
  const table = connect(env, true);
  await seed(table, { subject, email, name, title });
}

async function seed(table, { subject, email, name, title }, deployment = false) {
  for await (const entity of table.listEntities({ queryOptions: { filter: `PartitionKey eq '${partitionKey}' and kind eq 'album'` } })) {
    if (deployment) return false;
    if (entity) throw new Error("This table already has an album. Bootstrap is only for an empty gallery.");
  }
  const id = randomUUID();
  await albumAliases(table, partitionKey).allocate(id, (alias) => [
    ["create", { partitionKey, rowKey: "bootstrap!done", kind: "bootstrap" }],
    ["create", {
      partitionKey, rowKey: albumKey(id), kind: "album", id, title, alias,
      description: "", location: "", date: "", photoCount: 0, coverPhotoId: "", revision: 0,
    }],
    ["create", {
      partitionKey, rowKey: memberKey(id, email), kind: "membership", albumId: id, id: randomUUID(),
      subject, name, email, role: "Admin",
    }],
  ]);
  return true;
}

async function seedDeployment(env, connect = galleryTable) {
  const email = env.BOOTSTRAP_EMAIL?.trim().toLowerCase();
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("Deployment bootstrap requires an admin email.");
  }
  const table = connect(env, true);
  // Wait for the new deployment principal's data-plane role before any writes.
  for (let attempt = 0; ; attempt++) {
    try {
      await table.listEntities({ queryOptions: { select: ["RowKey"] } }).byPage({ maxPageSize: 1 }).next();
      break;
    } catch (error) {
      if (error.statusCode !== 403 || attempt >= 30) throw error;
      await delay(10_000);
    }
  }
  if (env.RESET_CONFIRMATION) {
    if (env.GALLERY_ENVIRONMENT !== "development" || table.tableName !== "Mpga2Development" ||
        env.RESET_CONFIRMATION !== "RESET DEVELOPMENT") {
      throw new Error("Reset is restricted to the development gallery.");
    }
    // Keep the table and its scoped RBAC assignment; drain only gallery records.
    const pages = table.listEntities({ queryOptions: {
      filter: `PartitionKey eq '${partitionKey}'`, select: ["PartitionKey", "RowKey", "blobPrefix", "kind"],
    } });
    for await (const page of pages.byPage({ maxPageSize: 100 })) {
      const disposable = page.filter(({ kind }) => kind !== "album-alias" && kind !== "album-alias-count");
      // Retain only cleanup pointers for the runtime identity, not media permissions for CI.
      if (disposable.length) await table.submitTransaction(disposable.map((row) => row.blobPrefix
        ? ["update", { ...row, kind: "photo", state: "cleaning" }, "Replace", { etag: row.etag }]
        : ["delete", row]));
    }
  }
  // As with any email assignment, only a verified Clerk identity can claim it.
  return seed(table, { subject: "", email, name: "Gallery Admin", title: "First album" }, true);
}

if (require.main === module) {
  const deployment = process.argv[2] === "--deploy";
  (deployment ? seedDeployment(process.env) : bootstrap()).then(
    (created) => console.log(created === false ? "Gallery already initialized; no changes." : "The first album and Admin membership were seeded."),
    () => { console.error("Bootstrap failed. Check the target table, configuration, verified identity and whether the gallery is already seeded."); process.exitCode = 1; },
  );
}

module.exports = { bootstrap, seedDeployment };
