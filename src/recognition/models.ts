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
