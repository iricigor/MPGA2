const { createHash } = require("node:crypto");
const { readFile } = require("node:fs/promises");
const path = require("node:path");
const { storageTarget } = require("./storage");

/**
 * SigLIP 2 turns a photo and a text into the same kind of numbers: a fingerprint. The files are fixed by their
 * checksums and are neither in the repository nor in the deployment package; see scripts/photo-search-models.mjs.
 */
const model = {
  name: "siglip2-base-patch16-224-dedd1e35",
  source: "https://huggingface.co/onnx-community/siglip2-base-patch16-224-ONNX/resolve/dedd1e35000301332db9d8d769b3c0f9d5af72ad/",
  files: {
    vision: {
      name: "vision_model_quantized.onnx", path: "onnx/vision_model_quantized.onnx", size: 94_553_333,
      sha256: "5f2b401c1a4fc095702a5d45348e17ad46c4f87064085365b43c6e8eaa5c0070",
    },
    text: {
      name: "text_model_quantized.onnx", path: "onnx/text_model_quantized.onnx", size: 283_438_275,
      sha256: "3a0603d3a00c05a80a6ded4743c16aaac7b1e62cdcc7e362e7ce418659b96400",
    },
    tokenizer: {
      name: "tokenizer.json", path: "tokenizer.json", size: 34_363_039,
      sha256: "cb9140fae3ac5122c972d37adf83e1248471a38147ad76f8215c8872c6fd8322",
    },
  },
};
const localFolder = path.join(__dirname, "models");
const dimensions = 768;
const side = 224;
const textLength = 64;

const matches = (file, data) => data.length === file.size && createHash("sha256").update(data).digest("hex") === file.sha256;

/** The private container for model files. The storage account of the Functions host has it, not the one with the photos. */
function modelContainer(env) {
  const { BlobServiceClient } = require("@azure/storage-blob");
  const { ManagedIdentityCredential } = require("@azure/identity");
  return new BlobServiceClient(`https://${env.AzureWebJobsStorage__accountName}.blob.core.windows.net`,
    new ManagedIdentityCredential({ clientId: env.GALLERY_IDENTITY_CLIENT_ID })).getContainerClient("models");
}

async function readModelFile(file, env = process.env) {
  const data = storageTarget(env).local
    ? await readFile(path.join(localFolder, file.name))
    : await modelContainer(env).getBlobClient(`${model.name}/${file.name}`)
      .downloadToBuffer(0, file.size, { blockSize: 8_000_000, concurrency: 8 });
  if (!matches(file, data)) throw new Error(`The model file ${file.name} has unexpected content.`);
  return data;
}

/** Loads something at first use. A failure is not kept, so the next use tries again. */
const once = (load) => {
  let result;
  return () => result ??= load().catch((error) => {
    result = undefined;
    throw error;
  });
};

async function session(file) {
  const data = await readModelFile(file);
  // The function app has one processor core. Memory kept between runs would only add to the peak.
  return require("onnxruntime-node").InferenceSession.create(data, {
    intraOpNumThreads: 1, interOpNumThreads: 1, enableCpuMemArena: false,
  });
}

const visionModel = once(() => session(model.files.vision));
const textModel = once(() => session(model.files.text));
const tokenizer = once(async () => {
  const [{ Tokenizer }, data] = await Promise.all([import("@huggingface/tokenizers"), readModelFile(model.files.tokenizer)]);
  return new Tokenizer(JSON.parse(data), {});
});

const loadPhotoModel = visionModel;
const loadTextModel = () => Promise.all([textModel(), tokenizer()]);

function toUnitLength(values) {
  const length = Math.sqrt(values.reduce((sum, value) => sum + value * value, 0));
  if (values.length !== dimensions || !(length > 0) || !Number.isFinite(length)) throw new Error("The model returned no fingerprint.");
  return Float32Array.from(values, (value) => value / length);
}

/** The fingerprint of a photo: 768 numbers with length 1. */
async function describePhoto(data) {
  const vision = await visionModel();
  const pixels = await require("sharp")(data).flatten({ background: "#fff" }).toColourspace("srgb")
    .resize(side, side, { fit: "fill", kernel: "linear" }).removeAlpha().raw().toBuffer();
  const area = side * side;
  const input = new Float32Array(3 * area);
  for (let index = 0; index < area; index++) {
    for (let channel = 0; channel < 3; channel++) {
      input[channel * area + index] = pixels[index * 3 + channel] / 127.5 - 1;
    }
  }
  const { Tensor } = require("onnxruntime-node");
  const { pooler_output: output } = await vision.run({ pixel_values: new Tensor("float32", input, [1, 3, side, side]) });
  return toUnitLength(output.data);
}

/** The fingerprint of a search text. Its dot product with the fingerprint of a photo says how well they fit. */
async function describeText(query) {
  const [text, words] = await loadTextModel();
  const ids = new BigInt64Array(textLength);
  ids.set(words.encode(`this is a photo of ${query.toLowerCase()}.`).ids.slice(0, textLength).map(BigInt));
  const { Tensor } = require("onnxruntime-node");
  const { pooler_output: output } = await text.run({ input_ids: new Tensor("int64", ids, [1, textLength]) });
  return toUnitLength(output.data);
}

module.exports = {
  model, localFolder, dimensions, matches, modelContainer, readModelFile, loadPhotoModel, loadTextModel, describePhoto, describeText,
};
