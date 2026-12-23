import type { ExpandedTags } from "exifreader";

export type Property = readonly [label: string, value: string];

export function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const kilobytes = bytes / 1024;
  return kilobytes < 1024
    ? `${kilobytes.toFixed(0)} KB`
    : `${(kilobytes / 1024).toFixed(1)} MB`;
}

/** EXIF dates look like "2026:07:01 18:30:00" and carry no time zone. */
function formatExifDate(value = ""): string {
  const match = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}:\d{2})/.exec(value);
  return match && match[1] !== "0000"
    ? `${match[1]}-${match[2]}-${match[3]} ${match[4]}`
    : "";
}

function formatCamera(make = "", model = ""): string {
  return model.toLowerCase().startsWith(make.toLowerCase())
    ? model
    : `${make} ${model}`.trim();
}

function formatCoordinates({ Latitude, Longitude }: NonNullable<ExpandedTags["gps"]>): string {
  return Number.isFinite(Latitude) && Number.isFinite(Longitude)
    ? `${Latitude?.toFixed(5)}, ${Longitude?.toFixed(5)}`
    : "";
}

/** Picks the camera and location details worth showing, skipping missing ones. */
export function describeMetadata({ exif = {}, gps = {} }: ExpandedTags): Property[] {
  const text = (tag?: { description: string }) => tag?.description.trim();
  const exposure = text(exif.ExposureTime);
  const altitude = gps.Altitude;
  const properties: Property[] = [
    ["Date taken", formatExifDate(text(exif.DateTimeOriginal))],
    ["Camera", formatCamera(text(exif.Make), text(exif.Model))],
    ["Lens", text(exif.LensModel) ?? ""],
    ["Exposure", exposure ? `${exposure} s` : ""],
    ["Aperture", text(exif.FNumber) ?? ""],
    ["ISO", text(exif.ISOSpeedRatings) ?? ""],
    ["Focal length", text(exif.FocalLength) ?? ""],
    ["Location", formatCoordinates(gps)],
    [
      "Altitude",
      altitude !== undefined && Number.isFinite(altitude)
        ? `${altitude.toFixed(0)} m`
        : "",
    ],
  ];
  return properties.filter(([, value]) => value !== "");
}

/** Reads metadata embedded in the file. The file never leaves the browser. */
export async function readMetadata(file: File): Promise<Property[]> {
  const { load, errors } = await import("exifreader");
  try {
    return describeMetadata(await load(file, { expanded: true }));
  } catch (reason) {
    if (
      reason instanceof errors.MetadataMissingError ||
      reason instanceof errors.UnsupportedFormatError
    ) {
      return [];
    }
    throw reason;
  }
}
