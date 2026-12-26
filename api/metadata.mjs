/** Shared by browser-only demo files and server-side ingestion. */
export function describeMetadata({ exif = {}, gps = {} }) {
  const text = (tag) => typeof tag?.description === "string" ? tag.description.trim() : "";
  const date = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}:\d{2})/.exec(text(exif.DateTimeOriginal));
  const make = text(exif.Make);
  const model = text(exif.Model);
  const exposure = text(exif.ExposureTime);
  const { Latitude, Longitude, Altitude } = gps;
  return [
    ["Date taken", date && date[1] !== "0000" ? `${date[1]}-${date[2]}-${date[3]} ${date[4]}` : ""],
    ["Camera", model.toLowerCase().startsWith(make.toLowerCase()) ? model : `${make} ${model}`.trim()],
    ["Lens", text(exif.LensModel)],
    ["Exposure", exposure ? `${exposure} s` : ""],
    ["Aperture", text(exif.FNumber)],
    ["ISO", text(exif.ISOSpeedRatings)],
    ["Focal length", text(exif.FocalLength)],
    ["Location", Number.isFinite(Latitude) && Number.isFinite(Longitude)
      ? `${Latitude.toFixed(5)}, ${Longitude.toFixed(5)}` : ""],
    ["Altitude", Number.isFinite(Altitude) ? `${Altitude.toFixed(0)} m` : ""],
  ].filter(([, value]) => value !== "");
}
