const { partitionKey } = require("./gallery");
const { listRows, withPrefix } = require("./photos");
const { dimensions } = require("./photo-search-model");
const { storageTarget } = require("./storage");

const queueName = "photo-search";
const messageVersion = 1;
/** Belongs to the model, the picture given to it and the number format. A change of any of them needs a new version. */
const fingerprintVersion = 1;
const scale = 32767;
const bytesPerFingerprint = dimensions * 2;

/** The one setting for the whole feature. Off unless it is exactly "true". */
const photoSearchEnabled = (env = process.env) => env.GALLERY_PHOTO_SEARCH === "true";

/** Two bytes per number, little-endian. One byte per number lost an expected photo in the quality test of #180. */
function packFingerprint(fingerprint) {
  const data = Buffer.alloc(bytesPerFingerprint);
  fingerprint.forEach((value, index) => data.writeInt16LE(Math.round(value * scale), index * 2));
  return data;
}

/** The score of the packed fingerprint at a position, from -1 to 1. Higher fits better. */
function scoreAt(data, offset, query) {
  let sum = 0;
  for (let index = 0; index < dimensions; index++) sum += data.readInt16LE(offset + index * 2) * query[index];
  return sum / scale;
}

const fingerprintPrefix = (albumId) => `g!${albumId}!`;
const fingerprintKey = (albumId, photoId) => `${fingerprintPrefix(albumId)}${photoId}`;

/** One row per photo, so photos of one album can be saved at the same time. Saving again replaces the row. */
async function saveFingerprint(table, albumId, photoId, fingerprint) {
  await table.upsertEntity({
    partitionKey, rowKey: fingerprintKey(albumId, photoId), kind: "fingerprint", version: fingerprintVersion, data: packFingerprint(fingerprint),
  }, "Replace");
}

/** Every fingerprint of an album that can be compared with a search text of today, as { photoId, data } for `scoreAt`. */
async function* listFingerprints(table, albumId) {
  const prefix = fingerprintPrefix(albumId);
  for await (const { rowKey, data } of listRows(table, `${withPrefix(prefix)} and version eq ${fingerprintVersion}`, ["rowKey", "data"])) {
    yield { photoId: rowKey.slice(prefix.length), data: Buffer.from(data) };
  }
}

const isId = (value) => typeof value === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(value);

function messageFrom(value) {
  if (value?.version !== messageVersion || !isId(value.albumId) || !isId(value.photoId)) {
    throw new Error("Unexpected photo search message.");
  }
  return { albumId: value.albumId, photoId: value.photoId };
}

let queue;
function photoQueue(env) {
  if (!queue) {
    const { QueueServiceClient } = require("@azure/storage-queue");
    const { ManagedIdentityCredential } = require("@azure/identity");
    const service = storageTarget(env).local
      ? QueueServiceClient.fromConnectionString("UseDevelopmentStorage=true")
      : new QueueServiceClient(`https://${env.AzureWebJobsStorage__accountName}.queue.core.windows.net`,
        new ManagedIdentityCredential({ clientId: env.GALLERY_IDENTITY_CLIENT_ID }));
    queue = service.getQueueClient(queueName);
  }
  return queue;
}

/** Asks for a photo to be processed, apart from the current request. Does nothing while the feature is off. */
async function queuePhoto(albumId, photoId, env = process.env) {
  if (!photoSearchEnabled(env)) return;
  const message = { version: messageVersion, albumId, photoId };
  messageFrom(message);
  await photoQueue(env).sendMessage(Buffer.from(JSON.stringify(message)).toString("base64"));
}

/** Adds the queue to the function app. With the setting off there is no trigger and nothing of the model is loaded. */
function registerPhotoSearch(app, env = process.env) {
  if (!photoSearchEnabled(env)) return;
  app.storageQueue("photoSearch", {
    queueName, connection: "AzureWebJobsStorage",
    async handler(value) {
      messageFrom(value);
      // Fails instead of dropping the message. Nothing sends messages yet, processing photos is #181.
      throw new Error("Photos cannot be processed for search yet.");
    },
  });
}

module.exports = {
  bytesPerFingerprint, fingerprintKey, fingerprintPrefix, fingerprintVersion, listFingerprints, messageFrom, packFingerprint, photoSearchEnabled,
  queueName, queuePhoto, registerPhotoSearch, saveFingerprint, scoreAt,
};
