import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { detectorFile, recognizerFile } from "../src/recognition/models.ts";

/**
 * Fetches the models for face recognition into public/recognition, from where the website publishes
 * them. They are too large for the Git history. Only files with the expected fingerprint are kept, so
 * it does not matter which of the addresses delivers them.
 */
const upstream = "https://media.githubusercontent.com/media/opencv/opencv_zoo/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/";
const files = [
  [detectorFile, "face_detection_yunet/face_detection_yunet_2026may.onnx"],
  [recognizerFile, "face_recognition_sface/face_recognition_sface_2021dec.onnx"],
];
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

/** Returns the folder that then contains every model. */
export async function fetchModels() {
  await mkdir(folder, { recursive: true });
  for (const [file, path] of files) {
    const target = new URL(file.name, folder);
    const present = await readFile(target).catch(() => undefined);
    if (present && matches(file, present)) continue;
    const data = await download(file, [upstream + path, `https://galleb.iric.online/recognition/${file.name}`]);
    // Several tests may do this at the same time.
    const partial = new URL(`${file.name}.${process.pid}.part`, folder);
    await writeFile(partial, data);
    await rename(partial, target).catch(async (error) => {
      await rm(partial, { force: true });
      if (!matches(file, await readFile(target).catch(() => Buffer.alloc(0)))) throw error;
    });
    console.log(`Fetched ${file.name}, ${data.length} bytes.`);
  }
  return fileURLToPath(folder);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await fetchModels();
