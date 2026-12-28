const { randomUUID } = require("node:crypto");
const sharp = require("sharp");
const { ApiError, partitionKey, editKey, editPrefixOf } = require("./gallery");
const { allowed, retryConflict, listRows, withPrefix, storedImage, derivatives } = require("./photos");

const sliders = ["brightness", "contrast", "saturation"];
const isWhole = (value, least, most) => Number.isInteger(value) && value >= least && value <= most;

/** Checks the steps of an edit. An edit without effect is the same as none, which shows the original again. */
async function editInput({ version, edit, ...rest }) {
  const { maxAngle, minCrop, sameEdit, tidyArea } = await import("./edit-math.mjs");
  if (Object.keys(rest).length || !Number.isInteger(version) || version < 0 || edit === undefined) {
    throw new ApiError(400, "Supply only the edit and the version it is based on.");
  }
  if (edit === null) return { version, edit: null };
  const invalid = new ApiError(400, "Supply turns, angle, crop, brightness, contrast and saturation within their limits.", "edit");
  if (typeof edit !== "object" || Array.isArray(edit)) throw invalid;
  const { turns, angle, crop, brightness, contrast, saturation, ...others } = edit;
  const colors = { brightness, contrast, saturation };
  if (Object.keys(others).length || !isWhole(turns, 0, 3) || !isWhole(angle, -maxAngle, maxAngle) ||
      sliders.some((slider) => !isWhole(colors[slider], -100, 100)) || typeof crop !== "object" || !crop) throw invalid;
  const { x, y, width, height, ...more } = crop;
  // Clients calculate with fractions, so allow for rounding.
  const slack = 0.0001;
  if (Object.keys(more).length || ![x, y, width, height].every(Number.isFinite) ||
      Math.min(x, y) < -slack || Math.min(width, height) < minCrop - slack || x + width > 1 + slack || y + height > 1 + slack) throw invalid;
  const steps = { turns, angle, crop: tidyArea({ x, y, width, height }), ...colors };
  return { version, edit: sameEdit(steps, null) ? null : steps };
}

/** What a photo row says about its edit. `shownWidth` and `shownHeight` are the size of the edited picture. */
const editOf = (photo) => ({
  edit: photo.edit ? JSON.parse(photo.edit) : null, editVersion: photo.editVersion || 0,
  ...(photo.edit ? { shownWidth: photo.shownWidth, shownHeight: photo.shownHeight } : {}),
});

/**
 * Converts the areas of faces between the unedited photo, which is what is stored, and the picture
 * that members see. `shown` returns null for a face that was cropped out.
 */
async function faceAreas(photo) {
  const { shownArea, sourceArea } = await import("./edit-math.mjs");
  const { edit } = editOf(photo);
  const size = { width: photo.uprightWidth, height: photo.uprightHeight };
  return {
    shown: (area) => area && shownArea(size, edit, area),
    source: (area) => area && sourceArea(size, edit, area),
  };
}

/** The folder of the files that members see: `original` and `unedited` always come from `blobPrefix`. */
const mediaLink = (media, photo, variant) => variant === "unedited" ? media.link(photo.blobPrefix, "preview")
  : media.link(variant === "original" ? photo.blobPrefix : photo.editPrefix || photo.blobPrefix, variant);

const linkVariants = ["original", "preview", "thumbnail", "unedited"];

/** Where a place of the upright photo is in a file with this EXIF orientation. Both are fractions. */
const placements = {
  1: ({ x, y }) => ({ x, y }), 2: ({ x, y }) => ({ x: 1 - x, y }),
  3: ({ x, y }) => ({ x: 1 - x, y: 1 - y }), 4: ({ x, y }) => ({ x, y: 1 - y }),
  5: ({ x, y }) => ({ x: y, y: x }), 6: ({ x, y }) => ({ x: y, y: 1 - x }),
  7: ({ x, y }) => ({ x: 1 - y, y: 1 - x }), 8: ({ x, y }) => ({ x: 1 - y, y: x }),
};

/** Creates the preview and thumbnail of an edited photo from the original file, which is only read. */
async function renderEdit(data, edit) {
  const { planEdit, drawEdit } = await import("./edit-math.mjs");
  return storedImage(data, async ({ image, width, height, orientation }) => {
    const stored = { width, height };
    const upright = orientation >= 5 ? { width: height, height: width } : stored;
    const plan = planEdit(upright, edit, { stored, place: placements[orientation] ?? placements[1] });
    const { region } = plan;
    if (region.width < width || region.height < height) image.extract(region);
    if (plan.width !== region.width || plan.height !== region.height) image.resize(plan.width, plan.height, { fit: "fill" });
    const { data: pixels, info } = await image.raw().toBuffer({ resolveWithObject: true });
    const result = sharp(drawEdit(plan, edit, pixels, info.channels), { raw: { ...plan.size, channels: 4 } });
    if (info.channels % 2) result.removeAlpha();
    return { upright, size: plan.size, ...await derivatives(result) };
  });
}

/**
 * Takes over the files of an unfinished save and removes them. If the save was published after all,
 * for example when only its response got lost, this fails before any file is removed.
 */
async function discardEdit(table, media, row) {
  const { etag } = await table.updateEntity({ ...row, state: "cleaning" }, "Replace", { etag: row.etag });
  await finishEdit(table, media, { ...row, etag });
}

/** Removes the files that a row names, then the row. */
async function finishEdit(table, media, row) {
  if (row.blobPrefix) await media.remove(row.blobPrefix);
  await table.deleteEntity(partitionKey, row.rowKey, { etag: row.etag });
}

/**
 * Saves the edit of a photo for everybody, or reverts to the original with `edit: null`.
 *
 * The steps are kept in the photo row, together with the folder of a new preview and thumbnail. An
 * extra row names the files that have to be removed: first the new ones, in case the save does not
 * finish, and from the moment of publication the replaced ones. The hourly cleanup removes those, so
 * links that others have just received keep working. A counter tells whether somebody else saved first.
 */
async function saveEdit(albumId, photoId, { version, edit }, identity, { table, media, access, guard, findPhoto, deletionRule }) {
  const steps = edit ? JSON.stringify(edit) : "";
  async function check() {
    const { album, member } = await access(albumId, identity, allowed);
    // Read after the album: its guard then rejects a photo removed in the meantime.
    const photo = await findPhoto(albumId, photoId);
    if (photo?.state !== "ready") throw new ApiError(404, "Photo not found.");
    if (!await deletionRule(albumId, member, identity)(photo)) {
      throw new ApiError(403, "Contributors can edit only photos they uploaded.");
    }
    // Also answers a repeated request after a lost response.
    if ((photo.edit || "") === steps) return { album, photo, isSaved: true };
    if ((photo.editVersion || 0) !== version) {
      throw new ApiError(412, "Someone else edited this photo.", undefined, "photo_edited");
    }
    return { album, photo };
  }
  const { photo: before, isSaved } = await check();
  if (isSaved) return before;

  const files = randomUUID();
  let row = {
    partitionKey, rowKey: editKey(albumId, photoId, files), kind: "edit", albumId, photoId, state: "pending", blobPrefix: `${albumId}/${photoId}/${files}`,
  };
  let result;
  if (edit) {
    try {
      result = await renderEdit(await media.read(before.blobPrefix, "original"), edit);
    } catch (error) {
      if (error instanceof ApiError) throw error;
      console.error("A photo could not be edited:", error.message);
      throw new ApiError(503, "The edited picture could not be created. The photo is unchanged. Please retry.");
    }
    row = { ...row, etag: (await table.createEntity(row)).etag };
  }
  let replaced = false;
  try {
    if (result) {
      await media.write(row.blobPrefix, "preview", result.preview, "image/webp");
      await media.write(row.blobPrefix, "thumbnail", result.thumbnail, "image/webp");
    }
    const saved = await retryConflict(async () => {
      const { album, photo, isSaved } = await check();
      if (isSaved) return false;
      const { edit: _, editPrefix, uprightWidth, uprightHeight, shownWidth, shownHeight, ...rest } = photo;
      const { etag, blobPrefix, ...details } = row;
      const old = { ...details, state: "replaced", ...(editPrefix ? { blobPrefix: editPrefix } : {}) };
      await table.submitTransaction([
        // Clients see from this counter that the cover may look different.
        guard({ ...album, editCount: (album.editCount || 0) + 1 }),
        ["update", {
          ...rest, editVersion: version + 1,
          // This write replaces the row timestamp, so keep the upload date it stood for.
          uploadedAt: photo.uploadedAt || photo.timestamp || "",
          ...(result ? {
            edit: steps, editPrefix: blobPrefix,
            uprightWidth: result.upright.width, uprightHeight: result.upright.height,
            shownWidth: result.size.width, shownHeight: result.size.height,
          } : {}),
        }, "Replace", { etag: photo.etag }],
        etag ? ["update", old, "Replace", { etag }] : ["create", old],
      ]);
      replaced = Boolean(editPrefix);
      return true;
    });
    // Two equal saves at the same time need only one set of files.
    if (!saved && result) await discardEdit(table, media, row).catch(() => {});
    // There is nothing to clean up after the first edit of a photo.
    else if (saved && !replaced) await table.deleteEntity(partitionKey, row.rowKey).catch(() => {});
  } catch (error) {
    // The hourly cleanup repeats this if it fails.
    if (result) await discardEdit(table, media, row).catch(() => {});
    throw error;
  }
  const photo = await findPhoto(albumId, photoId);
  if (photo?.state !== "ready") throw new ApiError(404, "Photo not found.");
  return photo;
}

/** Everything that was replaced in one photo or album. An unfinished save cleans up after itself, or the sweep does. */
const replacedEdits = (albumId, photoId) => `${withPrefix(editPrefixOf(albumId, photoId))} and state ne 'pending'`;

/** Removes the files of replaced edits and of saves that did not finish. */
async function sweepEdits(table, media, cutoff, attempt) {
  for await (const row of listRows(table, `${withPrefix("v!")} and Timestamp lt datetime'${cutoff}'`)) {
    await attempt(() => row.state === "replaced" ? finishEdit(table, media, row) : discardEdit(table, media, row));
  }
}

module.exports = { editInput, editOf, faceAreas, mediaLink, linkVariants, renderEdit, saveEdit, finishEdit, replacedEdits, sweepEdits };
