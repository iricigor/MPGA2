const { ApiError } = require("./gallery");

const center = { x: 0.5, y: 0.5 };
const framingOf = (album) => album.coverFraming ? JSON.parse(album.coverFraming) : { ...center, mode: "automatic" };
const validFocus = (focus) => focus && typeof focus === "object" && !Array.isArray(focus) &&
  Object.keys(focus).every((key) => ["x", "y", "zoom"].includes(key)) &&
  ["x", "y"].every((key) => Number.isFinite(focus[key]) && focus[key] >= -1 && focus[key] <= 2) &&
  (focus.zoom === undefined || Number.isFinite(focus.zoom) && focus.zoom >= 0.25 && focus.zoom <= 3);

/** Only explicit cover actions read confirmed tags; collection reads use the stored, non-identifying snapshot. */
async function automaticFraming(table, albumId, photo) {
  const areas = await require("./faces").coverAreas(table, albumId, photo);
  if (!areas.length) return { ...center, mode: "automatic" };
  const left = Math.max(0, Math.min(...areas.map((area) => area.x)));
  const top = Math.max(0, Math.min(...areas.map((area) => area.y)));
  const right = Math.min(1, Math.max(...areas.map((area) => area.x + area.width)));
  const bottom = Math.min(1, Math.max(...areas.map((area) => area.y + area.height)));
  return { x: (left + right) / 2, y: (top + bottom) / 2, mode: "automatic" };
}

async function coverFramingRoute(request, identity, { table, access, readyPhoto, guard, body, requireMatch, albumDto }) {
  const { albumId, recordId } = request.params;
  if (recordId || !["GET", "PUT"].includes(request.method)) throw new ApiError(405, "This method or route is not supported.");
  const { album, member } = await access(albumId, identity, ["Admin", "Contributor"]);
  const photo = album.coverPhotoId && await readyPhoto(albumId, album.coverPhotoId);
  if (!photo) throw new ApiError(404, "The album cover is no longer available.");
  const version = photo.editVersion || 0;
  if (request.method === "GET") {
    return {
      photoId: photo.id, editVersion: version, etag: album.etag,
      framing: framingOf(album), automatic: await automaticFraming(table, albumId, photo),
    };
  }
  requireMatch(request, album);
  const { photoId, editVersion, focus, automatic, ...rest } = await body(request);
  if (Object.keys(rest).length || typeof photoId !== "string" || !Number.isInteger(editVersion) || editVersion < 0 ||
      (focus === null ? !validFocus(automatic) || automatic.zoom !== undefined : !validFocus(focus) || automatic !== undefined)) {
    throw new ApiError(400, "Supply photoId, editVersion and a focus (x and y between -1 and 2, optional zoom between 0.25 and 3), or null and the previewed automatic position.");
  }
  if (photoId !== photo.id || editVersion !== version) {
    throw new ApiError(412, "The cover photo changed. Reopen Adjust cover before saving.");
  }
  const framing = focus ? { ...focus, mode: "manual" } : await automaticFraming(table, albumId, photo);
  if (!focus && (framing.x !== automatic.x || framing.y !== automatic.y)) {
    throw new ApiError(412, "The face regions changed. Reopen Adjust cover to preview automatic framing before saving.");
  }
  await table.submitTransaction([guard({ ...album, coverFraming: JSON.stringify(framing) })]);
  const current = await access(albumId, identity);
  return albumDto(current.album, current.member);
}

module.exports = { framingOf, automaticFraming, coverFramingRoute };
