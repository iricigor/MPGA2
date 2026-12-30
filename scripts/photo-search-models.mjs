import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { parseArgs } from "node:util";

const require = createRequire(new URL("../api/index.js", import.meta.url));
const { localFolder, matches, model } = require("./photo-search-model.js");
const { packTokenizer } = require("./photo-search-tokenizer.js");

/**
 * Fetches the model for photo search into api/models, where a local API reads it. With `--upload <account>`
 * it also copies the files that the server needs to the private `models` container of a Functions storage account, signed in with `az`.
 * Only files with the expected checksum are kept.
 */
const { values: { upload } } = parseArgs({ options: { upload: { type: "string" } } });

async function fetchFile(file) {
  const target = join(localFolder, file.name);
  if (await matches(file, target)) return;
  const response = await fetch(model.source + file.path);
  if (!response.ok) throw new Error(`${file.name} could not be downloaded: HTTP ${response.status}.`);
  await writeFile(`${target}.part`, response.body);
  if (!await matches(file, `${target}.part`)) throw new Error(`${file.name} has unexpected content.`);
  await rename(`${target}.part`, target);
}

/** One number of the protobuf format, in groups of 7 bits. */
function varint(value) {
  const bytes = [];
  for (; value > 127; value = Math.floor(value / 128)) bytes.push(value % 128 + 128);
  return Buffer.from([...bytes, value]);
}
const field = (number, data) => Buffer.concat([varint(number * 8 + 2), varint(data.length), data]);

/** The fields of a protobuf message: their number, their complete bytes and their content. */
function* fieldsOf(message) {
  let at = 0;
  const read = () => {
    let value = 0;
    for (let factor = 1; ; factor *= 128) {
      const byte = message[at++];
      value += byte % 128 * factor;
      if (byte < 128) return value;
    }
  };
  while (at < message.length) {
    const start = at;
    const tag = read();
    const type = tag % 8;
    let from = at;
    if (type === 0) read();
    else if (type === 1) at += 8;
    else if (type === 5) at += 4;
    else {
      const length = read();
      from = at;
      at += length;
    }
    yield { number: Math.floor(tag / 8), whole: message.subarray(start, at), content: message.subarray(from, at) };
  }
}

/** Changes the fields of a protobuf message with this number and keeps every other byte. */
const change = (message, number, action) => Buffer.concat([...fieldsOf(message)]
  .map((item) => item.number === number ? field(number, action(item.content)) : item.whole));

/**
 * Moves the weights of the text model to a file of their own, which ONNX calls external data. The model stays the
 * same. ONNX Runtime can do this as well, but its result depends on the platform.
 */
async function separateWeights({ text, textWeights }) {
  const [target, weightsTarget] = [text, textWeights].map((file) => join(localFolder, file.name));
  if (await matches(text, target) && await matches(textWeights, weightsTarget)) return;
  await fetchFile(model.textSource);
  const parts = [];
  let end = 0;
  const add = (data) => {
    parts.push(data);
    end += data.length;
  };
  // Field numbers of onnx.proto: model.graph 7, graph.initializer 5, and of a tensor raw_data 9, external_data 13, data_location 14.
  const result = change(await readFile(join(localFolder, model.textSource.name)), 7, (graph) => change(graph, 5, (tensor) => {
    const fields = [...fieldsOf(tensor)];
    const data = fields.find(({ number }) => number === 9)?.content;
    if (!data || data.length < 1024) return tensor;
    // Windows maps files at multiples of 64 KB.
    add(Buffer.alloc((65_536 - end % 65_536) % 65_536));
    const entries = Object.entries({ location: textWeights.name, offset: end, length: data.length })
      .map(([key, value]) => field(13, Buffer.concat([field(1, Buffer.from(key)), field(2, Buffer.from(String(value)))])));
    add(data);
    return Buffer.concat([...fields.filter(({ number }) => number !== 9).map(({ whole }) => whole), ...entries, varint(14 * 8), varint(1)]);
  }));
  await writeFile(target, result);
  await writeFile(weightsTarget, parts);
  if (!await matches(text, target) || !await matches(textWeights, weightsTarget)) {
    throw new Error("The text model was not converted to the expected files.");
  }
}

/** Makes the small tokenizer file of the server. */
async function convertTokenizer({ tokenizer }) {
  const target = join(localFolder, tokenizer.name);
  if (await matches(tokenizer, target)) return;
  await fetchFile(model.tokenizerSource);
  await writeFile(target, packTokenizer(JSON.parse(await readFile(join(localFolder, model.tokenizerSource.name), "utf8"))));
  if (!await matches(tokenizer, target)) throw new Error("The tokenizer was not converted to the expected file.");
}

await mkdir(localFolder, { recursive: true });
let container;
if (upload) {
  if (!/^gallebhost[a-z0-9]+$/.test(upload)) throw new Error("Supply the storage account of the Functions host.");
  const { BlobServiceClient } = require("@azure/storage-blob");
  const { AzureCliCredential } = require("@azure/identity");
  container = new BlobServiceClient(`https://${upload}.blob.core.windows.net`, new AzureCliCredential()).getContainerClient("models");
}
await separateWeights(model.files);
await convertTokenizer(model.files);
for (const file of Object.values(model.files)) {
  if (file.path) await fetchFile(file);
  await container?.getBlockBlobClient(`${model.name}/${file.name}`).uploadFile(join(localFolder, file.name));
  console.log(`${container ? "Uploaded" : "Ready"}: ${file.name}, ${file.size} bytes.`);
}
