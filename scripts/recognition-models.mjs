import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";
import { detectorFile, recognizerFile, runtimeFiles } from "../src/recognition/models.ts";

/**
 * Fetches the models for face recognition into public/recognition, from where the website publishes
 * them. They are too large for the Git history. Only files with the expected fingerprint are kept, so
 * it does not matter which of the addresses delivers them. The runtime from node_modules is added in
 * a compressed form, because the hosting would send it to browsers uncompressed.
 */
const upstream = "https://media.githubusercontent.com/media/opencv/opencv_zoo/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/";
const files = [
  [detectorFile, "face_detection_yunet/face_detection_yunet_2026may.onnx"],
  [recognizerFile, "face_recognition_sface/face_recognition_sface_2021dec.onnx"],
];
const runtimeFolder = new URL("../node_modules/onnxruntime-web/dist/", import.meta.url);
const folder = new URL("../public/recognition/", import.meta.url);

const matches = (file, data) => createHash("sha256").update(data).digest("hex") === file.sha256;

async function download(file, addresses) {
  const problems = [];
  for (const address of addresses) {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const response = await fetch(address, { signal: AbortSignal.timeout(180_000) });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = Buffer.from(await response.arrayBuffer());
        if (!matches(file, data)) throw new Error(`unexpected content of ${data.length} bytes`);
        return data;
      } catch (error) {
        problems.push(`${address}: ${error.message}`);
      }
    }
  }
  throw new Error(`${file.name} could not be downloaded.\n${problems.join("\n")}`);
}

/** Whether the folder already has the file. `unpack` restores what the fingerprint belongs to. */
async function isPresent(file, unpack = (data) => data) {
  try {
    return matches(file, unpack(await readFile(new URL(file.name, folder))));
  } catch {
    return false;
  }
}

async function save(file, data, unpack) {
  // Several tests may do this at the same time.
  const partial = new URL(`${file.name}.${process.pid}.part`, folder);
  await writeFile(partial, data);
  await rename(partial, new URL(file.name, folder)).catch(async (error) => {
    await rm(partial, { force: true });
    if (!await isPresent(file, unpack)) throw error;
  });
  console.log(`Saved ${file.name}, ${data.length} bytes.`);
}

/** Returns the folder that then contains every model, and what runs them in a browser. */
export async function fetchModels() {
  await mkdir(folder, { recursive: true });
  for (const [file, path] of files) {
    if (await isPresent(file)) continue;
    await save(file, await download(file, [upstream + path, `https://galleb.iric.online/recognition/${file.name}`]));
  }
  for (const file of Object.values(runtimeFiles)) {
    if (await isPresent(file, gunzipSync)) continue;
    const data = await readFile(new URL(file.source, runtimeFolder));
    if (!matches(file, data)) throw new Error("onnxruntime-web has another version. Adapt runtimeFiles in src/recognition/models.ts.");
    await save(file, gzipSync(data, { level: 9 }), gunzipSync);
  }
  return fileURLToPath(folder);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await fetchModels();
