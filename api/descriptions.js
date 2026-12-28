const { ApiError } = require("./gallery");
const { allowed, retryConflict } = require("./photos");

const maxCaption = 500;
const maxTags = 20;
const maxTag = 50;

/** Tags are the same when they differ only in letter case or spacing. */
const tagKey = (tag) => tag.normalize("NFC").toLowerCase();

const plain = (value) => value.toWellFormed().replace(/[\x00-\x09\x0b-\x1f\x7f]/g, " ");

/** Checks and tidies a caption and its tags. `version` is the one the person started from. */
function descriptionInput({ caption, tags, version, ...rest }) {
  if (Object.keys(rest).length || !Number.isInteger(version) || version < 0) {
    throw new ApiError(400, "Supply only caption, tags and the version they are based on.");
  }
  if (typeof caption !== "string") throw new ApiError(400, "Enter a caption or leave it empty.", "caption");
  const text = plain(caption.replaceAll("\r\n", "\n")).trim();
  if (text.length > maxCaption) throw new ApiError(400, `Enter a caption of up to ${maxCaption} characters.`, "caption");
  if (!Array.isArray(tags) || tags.some((tag) => typeof tag !== "string")) throw new ApiError(400, "Supply tags as a list of texts.", "tags");
  const known = new Map();
  for (const entry of tags) {
    const tag = plain(entry).replace(/\s+/g, " ").trim();
    if (!tag || tag.length > maxTag || tag.includes(",")) {
      throw new ApiError(400, `Enter tags of 1 to ${maxTag} characters, without commas.`, "tags");
    }
    // The first spelling wins.
    if (!known.has(tagKey(tag))) known.set(tagKey(tag), tag);
  }
  if (known.size > maxTags) throw new ApiError(400, `Use at most ${maxTags} tags.`, "tags");
  return { caption: text, tags: [...known.values()], version };
}

/** What a photo row says about its caption and tags. Photos from before this feature have neither. */
const descriptionOf = (photo) => ({
  caption: photo.caption || "", tags: JSON.parse(photo.tags || "[]"), descriptionVersion: photo.descriptionVersion || 0,
});

/**
 * Saves the caption and tags of one photo. The original file stays unchanged.
 *
 * A counter tells whether somebody else saved in the meantime. The ETag of the row
 * cannot, because it also changes with the date, a favorite or the recycle bin.
 */
async function describe(albumId, photoId, input, identity, { table, access, guard, findPhoto, deletionRule }) {
  const { caption, version } = input;
  const tags = JSON.stringify(input.tags);
  await retryConflict(async () => {
    const { album, member } = await access(albumId, identity, allowed);
    // Read after the album: its guard then rejects a photo removed in the meantime.
    const photo = await findPhoto(albumId, photoId);
    if (photo?.state !== "ready") throw new ApiError(404, "Photo not found.");
    if (!await deletionRule(albumId, member, identity)(photo)) {
      throw new ApiError(403, "Contributors can describe only photos they uploaded.");
    }
    // Also answers a repeated request after a lost response.
    if ((photo.caption || "") === caption && (photo.tags || "[]") === tags) return;
    if ((photo.descriptionVersion || 0) !== version) {
      throw new ApiError(412, "Someone else changed the caption or tags of this photo.", undefined, "description_changed");
    }
    await table.submitTransaction([guard(album), ["update", {
      ...photo, caption, tags, descriptionVersion: version + 1,
      // This write replaces the row timestamp, so keep the upload date it stood for.
      uploadedAt: photo.uploadedAt || photo.timestamp || "",
    }, "Replace", { etag: photo.etag }]]);
  });
  const photo = await findPhoto(albumId, photoId);
  if (photo?.state !== "ready") throw new ApiError(404, "Photo not found.");
  return photo;
}

module.exports = { descriptionInput, descriptionOf, describe };
