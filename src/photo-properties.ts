import { describeMetadata } from "../api/metadata.mjs";
export { describeMetadata };

export type Property = readonly [label: string, value: string];

export function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const kilobytes = bytes / 1024;
  if (kilobytes < 1024) return `${kilobytes.toFixed(0)} KB`;
  const megabytes = kilobytes / 1024;
  return megabytes < 1000 ? `${megabytes.toFixed(1)} MB` : `${(megabytes / 1024).toFixed(1)} GB`;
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
