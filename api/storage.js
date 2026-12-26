const { TableClient } = require("@azure/data-tables");
const { ManagedIdentityCredential, AzureCliCredential } = require("@azure/identity");

function storageTarget(env) {
  const mode = env.GALLERY_ENVIRONMENT;
  if (mode === "local" && !env.WEBSITE_SITE_NAME) {
    return { name: "Mpga2Local", local: true };
  }
  if (!["development", "production"].includes(mode) ||
      !/^[a-z0-9]{3,24}$/.test(env.GALLERY_STORAGE_ACCOUNT || "")) {
    throw new Error("Expected a cloud gallery environment and storage account name.");
  }
  return {
    name: mode === "development" ? "Mpga2Development" : "Mpga2Production",
    endpoint: `https://${env.GALLERY_STORAGE_ACCOUNT}.table.core.windows.net`,
  };
}

function galleryTable(env, operator = false) {
  const target = storageTarget(env);
  if (target.local) return TableClient.fromConnectionString("UseDevelopmentStorage=true", target.name);
  if (!operator && !env.GALLERY_IDENTITY_CLIENT_ID) throw new Error("Missing gallery managed identity.");
  const credential = operator
    ? new AzureCliCredential()
    : new ManagedIdentityCredential({ clientId: env.GALLERY_IDENTITY_CLIENT_ID });
  return new TableClient(target.endpoint, target.name, credential);
}

module.exports = { storageTarget, galleryTable };
