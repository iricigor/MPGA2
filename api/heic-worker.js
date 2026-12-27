const { parentPort, workerData } = require("node:worker_threads");
const heif = require("libheif-js/wasm-bundle");

function decode({ data, width, height, maxPixels }) {
  // HeifDecoder.decode parses the container. Only display decodes pixels.
  const decoder = new heif.HeifDecoder();
  const images = decoder.decode(data);
  const [image] = images;
  if (images.length !== 1 || !image.is_primary() ||
      image.get_width() !== width || image.get_height() !== height) {
    throw new Error("Invalid HEIC primary image");
  }

  // The pinned Emscripten bindings expose these C functions with raw pointers.
  const handle = image.handle.$$.ptr;
  const codedWidth = heif._heif_image_handle_get_ispe_width(handle);
  const codedHeight = heif._heif_image_handle_get_ispe_height(handle);
  if (codedWidth * codedHeight > maxPixels) {
    parentPort.postMessage({ overLimit: true });
    return;
  }
  const item = heif._heif_image_handle_get_item_id(handle);
  const transformed = ["irot", "imir"].some((type) =>
    heif._heif_item_get_properties_of_type(decoder.decoder.$$.ptr, item, Buffer.from(type).readUInt32BE(), 0, 0) > 0);
  const pixels = new Uint8ClampedArray(width * height * 4);
  image.display({ data: pixels, width, height }, (result) => {
    if (!result) throw new Error("Invalid HEIC pixels");
    parentPort.postMessage({ pixels, transformed }, [pixels.buffer]);
  });
}

decode(workerData);
