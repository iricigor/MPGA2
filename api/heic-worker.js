const { parentPort, workerData } = require("node:worker_threads");
const heif = require("libheif-js/wasm-bundle");
const sharp = require("sharp");
const { uprightDerivatives, editedDerivatives } = require("./pictures");

/**
 * Decodes a HEIC photo and makes its preview and thumbnail, with an edit if there is one. All of this happens here,
 * so that the pixels exist only once and their memory is free again as soon as the worker ends.
 */
async function convert({ data, width, height, maxPixels, orientation, edit }) {
  // HeifDecoder.decode parses the container. The pixels are decoded below.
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
  if (codedWidth * codedHeight > maxPixels) return { overLimit: true };
  const item = heif._heif_image_handle_get_item_id(handle);
  const transformed = ["irot", "imir"].some((type) =>
    heif._heif_item_get_properties_of_type(decoder.decoder.$$.ptr, item, Buffer.from(type).readUInt32BE(), 0, 0) > 0);

  // HeifImage.display does the same, but always with transparency and with a copy of all pixels.
  const { heif_colorspace: colors, heif_chroma: layouts, heif_channel: channelTypes } = heif;
  const channels = image.has_alpha_channel() ? 4 : 3;
  const decoded = await heif.heif_js_decode_image2(image.handle, colors.heif_colorspace_RGB,
    channels === 4 ? layouts.heif_chroma_interleaved_RGBA : layouts.heif_chroma_interleaved_RGB);
  const plane = decoded.channels?.find(({ id }) => id === channelTypes.heif_channel_interleaved);
  if (plane?.width !== width || plane.height !== height) throw new Error("Invalid HEIC pixels");

  // A view of libheif's own memory. It stays valid because nothing calls libheif from here on.
  const { buffer, byteOffset, byteLength } = plane.data;
  const pixels = Buffer.from(buffer, byteOffset, byteLength);
  const row = width * channels;
  if (plane.stride !== row) {
    for (let y = 1; y < height; y++) pixels.copyWithin(y * row, y * plane.stride, y * plane.stride + row);
  }
  const open = () => sharp(pixels.subarray(0, row * height), { raw: { width, height, channels } });

  // libheif applies container transforms. Use EXIF only when these are absent.
  const remaining = transformed ? 1 : orientation ?? 1;
  return edit ? editedDerivatives(open, { width, height, orientation: remaining }, edit) : uprightDerivatives(open, remaining);
}

convert(workerData).then((result) => parentPort.postMessage(result));
