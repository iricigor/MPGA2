const { createHash } = require("node:crypto");
const { createReadStream } = require("node:fs");
const { mkdir, open, readFile, rename, stat } = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { pipeline } = require("node:stream/promises");
const { readTokenizer } = require("./photo-search-tokenizer");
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
      name: "vision_model_q4.onnx", path: "onnx/vision_model_q4.onnx", size: 63_267_466,
      sha256: "03e61be280fb24114facd87a1e1e6b2b654aad49845686da2f930c72740914aa",
    },
    text: {
      name: "text_model.onnx", size: 780_585,
      sha256: "3c9b23727a4b33e762258761d4ef0613dc2f8d9daf3c1eaeb72baf7125fd3c06",
    },
    textWeights: {
      name: "text_model.data", size: 290_258_944,
      sha256: "d204b8995d504e02ea502cf68c8064850b7acae03e257d172d9035bbc176ae54",
    },
    tokenizer: {
      name: "tokenizer.bin", size: 9_611_724,
      sha256: "71dd879130c40734c64b74db8c29faca94fd6e95a4c6b553bdf20c1a0730aaf6",
    },
  },
  // Becomes `text` and `textWeights`. With its weights in a file of their own, the server reads only the parts it uses.
  textSource: {
    name: "text_model_quantized.onnx", path: "onnx/text_model_quantized.onnx", size: 283_438_275,
    sha256: "3a0603d3a00c05a80a6ded4743c16aaac7b1e62cdcc7e362e7ce418659b96400",
  },
  // Becomes `tokenizer`; see photo-search-tokenizer.js.
  tokenizerSource: {
    name: "tokenizer.json", path: "tokenizer.json", size: 34_363_039,
    sha256: "cb9140fae3ac5122c972d37adf83e1248471a38147ad76f8215c8872c6fd8322",
  },
};
const localFolder = path.join(__dirname, "models");
const dimensions = 768;
const side = 224;
const textLength = 64;

/** Whether there is a file with the expected content at this place. */
async function matches(file, place) {
  if ((await stat(place).catch(() => undefined))?.size !== file.size) return false;
  const hash = createHash("sha256");
  await pipeline(createReadStream(place, { highWaterMark: 1_048_576 }), hash);
  return hash.digest("hex") === file.sha256;
}

/** The private container for model files. The storage account of the Functions host has it, not the one with the photos. */
function modelContainer(env) {
  const { BlobServiceClient } = require("@azure/storage-blob");
  const { ManagedIdentityCredential } = require("@azure/identity");
  return new BlobServiceClient(`https://${env.AzureWebJobsStorage__accountName}.blob.core.windows.net`,
    new ManagedIdentityCredential({ clientId: env.GALLERY_IDENTITY_CLIENT_ID })).getContainerClient("models");
}

/**
 * Makes sure that a model file is on the disk of this server and returns its place. It is copied there in small
 * parts, because a large file in memory together with the conversion of a HEIC photo would be too much.
 */
async function modelFile(file, env = process.env) {
  if (storageTarget(env).local) {
    const place = path.join(localFolder, file.name);
    if (!await matches(file, place)) throw new Error(`The model file ${file.name} is missing or has unexpected content.`);
    return place;
  }
  const folder = path.join(os.tmpdir(), model.name);
  const place = path.join(folder, file.name);
  // A restarted process finds the files of the previous one.
  if (await matches(file, place)) return place;
  await mkdir(folder, { recursive: true });
  const source = modelContainer(env).getBlobClient(`${model.name}/${file.name}`);
  const part = 8_000_000;
  const target = await open(`${place}.part`, "w");
  try {
    let next = 0;
    await Promise.all(Array.from({ length: 6 }, async () => {
      while (next < file.size) {
        const start = next;
        next += part;
        const data = await source.downloadToBuffer(start, Math.min(part, file.size - start));
        await target.write(data, 0, data.length, start);
      }
    }));
  } finally {
    await target.close();
  }
  if (!await matches(file, `${place}.part`)) throw new Error(`The model file ${file.name} has unexpected content.`);
  await rename(`${place}.part`, place);
  return place;
}

/** Loads something at first use. A failure is not kept, so the next use tries again. */
const once = (load) => {
  let result;
  return () => result ??= load().catch((error) => {
    result = undefined;
    throw error;
  });
};

/** Opens a model from the disk. Weights in a file of their own are not copied into memory. */
async function session(file, weights) {
  const [place] = await Promise.all([modelFile(file), weights && modelFile(weights)]);
  // The function app has one processor core. Memory kept between runs would only add to the peak.
  return require("onnxruntime-node").InferenceSession.create(place, {
    intraOpNumThreads: 1, interOpNumThreads: 1, enableCpuMemArena: false,
  });
}

const visionModel = once(() => session(model.files.vision));
const textModel = once(() => session(model.files.text, model.files.textWeights));
const tokenizer = once(async () => readTokenizer(await readFile(await modelFile(model.files.tokenizer))));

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
  const [text, numbersOf] = await loadTextModel();
  const ids = new BigInt64Array(textLength);
  ids.set(numbersOf(`this is a photo of ${query.toLowerCase()}.`).slice(0, textLength).map(BigInt));
  const { Tensor } = require("onnxruntime-node");
  const { pooler_output: output } = await text.run({ input_ids: new Tensor("int64", ids, [1, textLength]) });
  return toUnitLength(output.data);
}

module.exports = {
  model, localFolder, dimensions, matches, modelContainer, modelFile, loadPhotoModel, loadTextModel, describePhoto, describeText,
};
