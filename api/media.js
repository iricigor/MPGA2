const { BlobServiceClient, BlobSASPermissions, SASProtocol, generateBlobSASQueryParameters } = require("@azure/storage-blob");
const { ManagedIdentityCredential } = require("@azure/identity");
const { storageTarget } = require("./storage");

function galleryMedia(env) {
  const { local } = storageTarget(env);
  if (!local && !env.GALLERY_IDENTITY_CLIENT_ID) throw new Error("Missing gallery managed identity.");
  const service = local
    ? BlobServiceClient.fromConnectionString("UseDevelopmentStorage=true")
    : new BlobServiceClient(`https://${env.GALLERY_STORAGE_ACCOUNT}.blob.core.windows.net`,
      new ManagedIdentityCredential({ clientId: env.GALLERY_IDENTITY_CLIENT_ID }));
  return mediaStore(service, local);
}

function mediaStore(service, local = false) {
  const container = service.getContainerClient("photos");
  const blob = (prefix, variant) => container.getBlockBlobClient(`${prefix}/${variant}`);
  let delegation;
  return {
    async write(prefix, variant, data, contentType) {
      await blob(prefix, variant).uploadData(data, {
        conditions: { ifNoneMatch: "*" },
        blobHTTPHeaders: {
          blobContentType: contentType, blobCacheControl: "private, no-store",
          ...(contentType === "image/heic" && { blobContentDisposition: 'attachment; filename="photo.heic"' }),
        },
      });
    },
    async remove(prefix) {
      for (const variant of ["original", "preview", "thumbnail"]) {
        await blob(prefix, variant).deleteIfExists();
      }
    },
    async *files() {
      for await (const { name, properties } of container.listBlobsFlat()) yield { name, size: properties.contentLength };
    },
    async link(prefix, variant) {
      const target = blob(prefix, variant);
      const now = Date.now();
      const expiresOn = new Date(now + 300_000);
      const options = { permissions: BlobSASPermissions.parse("r"), expiresOn };
      if (local) return { url: await target.generateSasUrl(options), expiresOn };
      if (!delegation || delegation.until < expiresOn.getTime()) {
        const until = now + 3600_000;
        delegation = { until, key: service.getUserDelegationKey(new Date(now - 300_000), new Date(until)) };
      }
      const current = delegation;
      const key = await current.key.catch((error) => {
        if (current === delegation) delegation = undefined;
        throw error;
      });
      const sas = generateBlobSASQueryParameters({
        ...options, protocol: SASProtocol.Https, containerName: container.containerName, blobName: target.name,
      }, key, service.accountName);
      return { url: `${target.url}?${sas}`, expiresOn };
    },
  };
}

module.exports = { galleryMedia, mediaStore };
