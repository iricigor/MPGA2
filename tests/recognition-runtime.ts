/** Runs the published recognition models in Node.js, for the tests and for writing recognition/tests/expected.json. */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { inflateSync } from "node:zlib";
import { fetchModels } from "../scripts/recognition-models.mjs";
import type { Model, Pixels } from "../src/recognition/pipeline.ts";
import { detectorFile, recognizerFile } from "../src/recognition/models.ts";

const packageFile = createRequire(import.meta.url).resolve("onnxruntime-web");

export async function openModels(): Promise<{ readonly detector: Model; readonly recognizer: Model }> {
  const folder = await fetchModels();
  const ort = await import(new URL("./ort.node.min.mjs", pathToFileURL(packageFile)).href);
  ort.env.wasm.numThreads = 1;
  const open = async (name: string): Promise<Model> => {
    const session = await ort.InferenceSession.create(readFileSync(join(folder, name)), { executionProviders: ["wasm"], logSeverityLevel: 3 });
    return async (input, height, width) => {
      const answers = await session.run({ [session.inputNames[0]]: new ort.Tensor("float32", input, [1, 3, height, width]) });
      return Object.fromEntries(Object.entries<{ data: Float32Array }>(answers).map(([key, { data }]) => [key, data]));
    };
  };
  return { detector: await open(detectorFile.name), recognizer: await open(recognizerFile.name) };
}

/** Reads a PNG picture with 8 bits per colour, without transparency and not interlaced. */
export function readPng(file: URL): Pixels {
  const png = readFileSync(file);
  const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)];
  if (png.readUInt32BE(24) !== 0x08020000 || png[28]) throw new Error(`${file} is not in the expected PNG format.`);
  const parts: Buffer[] = [];
  for (let at = 8; at < png.length; at += 12 + png.readUInt32BE(at)) {
    if (png.toString("latin1", at + 4, at + 8) === "IDAT") parts.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
  }
  const rows = inflateSync(Buffer.concat(parts));
  const stride = width * 3;
  const before = new Uint8Array(stride);
  const data = new Uint8Array(width * height * 4).fill(255);
  for (let y = 0; y < height; y++) {
    const filter = rows[y * (stride + 1)];
    const row = rows.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const left = i < 3 ? 0 : row[i - 3];
      const up = before[i];
      const corner = i < 3 ? 0 : before[i - 3];
      row[i] += [0, left, up, left + up >> 1, nearest(left, up, corner)][filter];
      data[(y * width + (i / 3 | 0)) * 4 + i % 3] = row[i];
    }
    before.set(row);
  }
  return { width, height, data };
}

function nearest(left: number, up: number, corner: number): number {
  const [a, b, c] = [up - corner, left - corner, left + up - 2 * corner].map(Math.abs);
  return a <= b && a <= c ? left : b <= c ? up : corner;
}