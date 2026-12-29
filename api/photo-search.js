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
  const measure = ["local", "development"].includes(env.GALLERY_ENVIRONMENT) ? require("./photo-search-measure") : undefined;
  app.storageQueue("photoSearch", {
    queueName, connection: "AzureWebJobsStorage",
    async handler(value) {
      const message = messageFrom(value);
      await measure?.photo(message);
    },
  });
  measure?.register(app);
}

module.exports = {
  bytesPerFingerprint, fingerprintVersion, messageFrom, packFingerprint, photoSearchEnabled, queueName, queuePhoto, registerPhotoSearch, scoreAt,
};
