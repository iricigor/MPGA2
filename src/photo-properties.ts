import { describeMetadata } from "../api/metadata.mjs";
export { describeMetadata };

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
