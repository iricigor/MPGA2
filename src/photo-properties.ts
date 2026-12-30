import { describeMetadata } from "../api/metadata.mjs";
export { describeMetadata };

export type Property = readonly [label: string, value: string];

const units = [
  { name: "GB", size: 1024 ** 3, from: 1000 * 1024 ** 2, digits: 1 },
  { name: "MB", size: 1024 ** 2, from: 1024 ** 2, digits: 1 },
  { name: "KB", size: 1024, from: 1024, digits: 0 },
];

const unitFor = (bytes: number) => units.find(({ from }) => bytes >= from) ?? { name: "B", size: 1, digits: 0 };

export function formatBytes(bytes: number): string {
  const { name, size, digits } = unitFor(bytes);
  return `${(bytes / size).toFixed(digits)} ${name}`;
}

/** Shows both in the unit of the total, as in "4.2 of 10.0 GB". */
export function formatBytesOf(part: number, total: number): string {
  const { size, digits } = unitFor(total);
  return `${(part / size).toFixed(digits)} of ${formatBytes(total)}`;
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
