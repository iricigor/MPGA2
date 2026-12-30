const { partitionKey } = require("./gallery");
const { listRows, withPrefix } = require("./photos");
const { dimensions } = require("./photo-search-model");
const { galleryTable, storageTarget } = require("./storage");

const queueName = "photo-search";
const messageVersion = 1;
/** Belongs to the model, the picture given to it and the number format. A change of any of them needs a new version. */
const fingerprintVersion = 2;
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

/** One row per photo. Saving again replaces the row. `together` holds other changes that must succeed with it. */
async function saveFingerprint(table, albumId, photoId, fingerprint, together = []) {
  await table.submitTransaction([...together, ["upsert", {
    partitionKey, rowKey: fingerprintKey(albumId, photoId), kind: "fingerprint", version: fingerprintVersion, data: packFingerprint(fingerprint),
  }, "Replace"]]);
}

/** Every fingerprint of an album that can be compared with a search text of today, as { photoId, data } for `scoreAt`. */
async function* listFingerprints(table, albumId) {
  const prefix = fingerprintPrefix(albumId);
  for await (const { rowKey, data } of listRows(table, `${withPrefix(prefix)} and kind eq 'fingerprint' and version eq ${fingerprintVersion}`,
    ["rowKey", "data"])) {
    yield { photoId: rowKey.slice(prefix.length), data: Buffer.from(data) };
  }
}

const isId = (value) => typeof value === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(value);

/** A message without a photo stands for the whole album. */
function messageFrom(value) {
  if (value?.version !== messageVersion || !isId(value.albumId) || !(value.photoId === undefined || isId(value.photoId))) {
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

/** Asks for photos to be processed, apart from the current request. Undefined while the feature is off. */
function photoSearchQueue(env = process.env) {
  if (!photoSearchEnabled(env)) return undefined;
  async function send(albumId, photoId) {
    const message = { version: messageVersion, albumId, photoId };
    messageFrom(message);
    // An upload waits for this, so it must not take long.
    await photoQueue(env).sendMessage(Buffer.from(JSON.stringify(message)).toString("base64"), { abortSignal: AbortSignal.timeout(5000) });
  }
  return {
    queuePhoto: send,
    queueAlbum: (albumId) => send(albumId),
    /** Photos being processed at this moment count as waiting. */
    isEmpty: async () => (await photoQueue(env).getProperties()).approximateMessagesCount === 0,
  };
}

/** Adds the queue to the function app. With the setting off there is no trigger and nothing of the model is loaded. */
function registerPhotoSearch(app, env = process.env) {
  if (!photoSearchEnabled(env)) return;
  let tools;
  app.storageQueue("photoSearch", {
    queueName, connection: "AzureWebJobsStorage",
    async handler(value, { triggerMetadata }) {
      tools ??= { table: galleryTable(env), media: require("./media").galleryMedia(env), queue: photoSearchQueue(env) };
      await require("./photo-search-albums").processMessage(messageFrom(value), Number(triggerMetadata.dequeueCount), tools);
    },
  });
}

module.exports = {
  bytesPerFingerprint, fingerprintKey, fingerprintPrefix, fingerprintVersion, listFingerprints, messageFrom, packFingerprint, photoSearchEnabled,
  photoSearchQueue, queueName, registerPhotoSearch, saveFingerprint, scoreAt,
};
