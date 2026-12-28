import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { parseArgs } from "node:util";

const require = createRequire(new URL("../api/index.js", import.meta.url));
const { localFolder, matches, model } = require("./photo-search-model.js");

/**
 * Fetches the model for photo search into api/models, where a local API reads it. With `--upload <account>`
 * it also copies the files to the private `models` container of a Functions storage account, signed in with `az`.
 * Only files with the expected checksum are kept.
 */
const { values: { upload } } = parseArgs({ options: { upload: { type: "string" } } });

async function fetchFile(file) {
  const target = join(localFolder, file.name);
  const present = await readFile(target).catch(() => undefined);
  if (present && matches(file, present)) return present;
  const response = await fetch(model.source + file.path);
  if (!response.ok) throw new Error(`${file.name} could not be downloaded: HTTP ${response.status}.`);
  const data = Buffer.from(await response.arrayBuffer());
  if (!matches(file, data)) throw new Error(`${file.name} has unexpected content.`);
  await writeFile(`${target}.part`, data);
  await rename(`${target}.part`, target);
  return data;
}

await mkdir(localFolder, { recursive: true });
let container;
if (upload) {
  if (!/^gallebhost[a-z0-9]+$/.test(upload)) throw new Error("Supply the storage account of the Functions host.");
  const { BlobServiceClient } = require("@azure/storage-blob");
  const { AzureCliCredential } = require("@azure/identity");
  container = new BlobServiceClient(`https://${upload}.blob.core.windows.net`, new AzureCliCredential()).getContainerClient("models");
}
for (const file of Object.values(model.files)) {
  const data = await fetchFile(file);
  await container?.getBlockBlobClient(`${model.name}/${file.name}`).uploadData(data);
  console.log(`${container ? "Uploaded" : "Ready"}: ${file.name}, ${data.length} bytes.`);
}
