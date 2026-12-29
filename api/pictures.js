const sharp = require("sharp");

/**
 * The preview and thumbnail of a picture. `open` starts reading the picture from the beginning: sharp's `clone`
 * would copy the whole input, which is 200 MB for the pixels of a large HEIC photo.
 */
async function derivatives(open) {
  const resize = (size, quality) => open()
    .resize(size, size, { fit: "inside", withoutEnlargement: true }).webp({ quality }).toBuffer();
  return { preview: await resize(2048, 85), thumbnail: await resize(512, 80) };
}

/** The same with an EXIF orientation applied, for pixels that have no metadata of their own. */
function uprightDerivatives(open, orientation) {
  return derivatives(() => {
    const image = open();
    if ([2, 5, 7].includes(orientation)) image.flop();
    if (orientation === 4) image.flip();
    if (orientation === 3) image.rotate(180);
    if ([6, 7].includes(orientation)) image.rotate(90);
    if ([5, 8].includes(orientation)) image.rotate(270);
    return image;
  });
}

/** Where a place of the upright photo is in a file with this EXIF orientation. Both are fractions. */
const placements = {
  1: ({ x, y }) => ({ x, y }), 2: ({ x, y }) => ({ x: 1 - x, y }),
  3: ({ x, y }) => ({ x: 1 - x, y: 1 - y }), 4: ({ x, y }) => ({ x, y: 1 - y }),
  5: ({ x, y }) => ({ x: y, y: x }), 6: ({ x, y }) => ({ x: y, y: 1 - x }),
  7: ({ x, y }) => ({ x: 1 - y, y: 1 - x }), 8: ({ x, y }) => ({ x: 1 - y, y: x }),
};

/** The preview and thumbnail of an edited photo, from the picture as it is in the file. */
async function editedDerivatives(open, { width, height, orientation }, edit) {
  const { planEdit, drawEdit } = await import("./edit-math.mjs");
  const stored = { width, height };
  const upright = orientation >= 5 ? { width: height, height: width } : stored;
  const plan = planEdit(upright, edit, { stored, place: placements[orientation] ?? placements[1] });
  const { region } = plan;
  const image = open();
  if (region.width < width || region.height < height) image.extract(region);
  if (plan.width !== region.width || plan.height !== region.height) image.resize(plan.width, plan.height, { fit: "fill" });
  const { data: pixels, info } = await image.raw().toBuffer({ resolveWithObject: true });
  const drawn = drawEdit(plan, edit, pixels, info.channels);
  return {
    upright, size: plan.size,
    ...await derivatives(() => {
      const result = sharp(drawn, { raw: { ...plan.size, channels: 4 } });
      return info.channels % 2 ? result.removeAlpha() : result;
    }),
  };
}

module.exports = { derivatives, uprightDerivatives, editedDerivatives };
