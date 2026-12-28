/**
 * The files that face recognition needs on every device. The website publishes them under
 * /recognition/, and both the website and the Android app check them against these fingerprints
 * before use, so that everybody calculates face data with exactly the same models.
 */
export interface RecognitionFile {
  readonly name: string;
  readonly bytes: number;
  readonly sha256: string;
}

/**
 * Names the models and the steps in pipeline.ts. Face data of different versions is never compared.
 * A new version needs the same change in api\recognition.js, in FaceModels.kt of the Android app and
 * in recognition\tests\expected.json, and leads to a new scan of every album.
 */
export const recognitionVersion = "yunet-2026may.sface-2021dec.1";

/** Finds faces: YuNet, MIT licence. */
export const detectorFile: RecognitionFile = {
  name: "yunet-2026may-ebafce4e.onnx",
  bytes: 229_738,
  sha256: "ebafce4e3c118d6554634be5c27ab333b4c047a9a8c3faf1d7cf93101c22f0f0",
};

/** Describes a face in numbers: SFace, Apache 2.0 licence. */
export const recognizerFile: RecognitionFile = {
  name: "sface-2021dec-0ba9fbfa.onnx",
  bytes: 38_696_353,
  sha256: "0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79",
};

/** What runs the models in a browser: ONNX Runtime Web, MIT licence. The Android app brings its own. */
export interface RuntimeFile extends RecognitionFile {
  /** Its name in onnxruntime-web/dist. */
  readonly source: string;
  /** About how much is downloaded. The hosting does not compress such files, so they are published compressed. */
  readonly packedBytes: number;
}

/** A new version of onnxruntime-web needs new values here, or `npm run models` fails. */
export const runtimeFiles: Readonly<Record<"cpu" | "gpu", RuntimeFile>> = {
  cpu: {
    name: "onnxruntime-1.31.1-4b884c20.wasm.gzip",
    source: "ort-wasm-simd-threaded.wasm",
    bytes: 14_848_852,
    packedBytes: 3_830_000,
    sha256: "4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d",
  },
  gpu: {
    name: "onnxruntime-1.31.1-ca319e95.wasm.gzip",
    source: "ort-wasm-simd-threaded.asyncify.wasm",
    bytes: 28_747_738,
    packedBytes: 7_130_000,
    sha256: "ca319e9539cd0f1e291cf56074760121eaf39650f5dbf84b6e52c07f4b2944ec",
  },
};

/** What the second model answers to `checkInput` on every device, as face data in Base64. */
const expectedAnswer = "KhsaU8YHqQIf48j7ycRWmkPc1xTarvUx1kkXevYY3RTNAhGn4Tz7ItTbKCDCF7wQAKbt90YEFSjRcgARABPsStY12i/q6tABxhIG" +
  "5H8OFirnEjTs1zpD7Ryb/SwGTkv+yDIpLQ7nQL/vsAAXTyO0O3fjFBsw1/YNGvioKD72QRw=";

/** A pattern instead of a face, to check a device before it stores any results. */
export function checkInput(): Float32Array {
  const input = new Float32Array(3 * 112 * 112);
  for (let channel = 0, i = 0; channel < 3; channel++) {
    for (let y = 0; y < 112; y++) {
      for (let x = 0; x < 112; x++) input[i++] = (x * 7 + y * 13 + channel * 29) % 256;
    }
  }
  return input;
}

/** Whether a device calculates like all others. */
export function checkAnswer(data: Int8Array): boolean {
  const expected = Int8Array.from(atob(expectedAnswer), (character) => character.charCodeAt(0));
  let [product, a, b] = [0, 0, 0];
  for (let i = 0; i < 128; i++) {
    product += data[i] * expected[i];
    a += data[i] * data[i];
    b += expected[i] * expected[i];
  }
  return product / Math.sqrt(a * b) > 0.999;
}
