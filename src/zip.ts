/** Photos are compressed already, so entries are stored as they are. */

const table = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value;
});

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let index = 0; index < bytes.length; index++) crc = table[(crc ^ bytes[index]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** Values from here on do not fit the original format and go into ZIP64 records. */
const most16 = 0xffff;
const most32 = 0xffffffff;
const extension = /(\.[^.\s]{1,10})$/;

/** A file name that every system can unpack, and that can only ever end up inside the chosen folder. */
export function safeName(name: string, fallback = "photo"): string {
  const clean = name.normalize("NFC").replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069<>:"/\\|?*]/g, "_")
    .replace(/^[\s.]+|[\s.]+$/g, "");
  const [end = ""] = extension.exec(clean) ?? [];
  // 200 characters leave room for a number, also when each needs several bytes.
  const letters = [...clean.slice(0, clean.length - end.length)];
  let stem = "";
  for (const letter of letters) {
    if (new TextEncoder().encode(stem + letter + end).length > 200) break;
    stem += letter;
  }
  stem = stem.trimEnd();
  if (!stem) stem = fallback;
  // Windows reserves these names, with any ending.
  return `${/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(stem.split(".")[0]) ? "_" : ""}${stem}${end}`;
}

/** Gives files with the same name a number, because many systems see "A.jpg" and "a.jpg" as one file. */
export function distinctNames(names: readonly string[]): string[] {
  const safe = names.map((name) => safeName(name));
  const keyOf = (name: string) => name.toLowerCase();
  // A numbered name must not take the name of a later file.
  const taken = new Set(safe.map(keyOf));
  const used = new Set<string>();
  const numbers = new Map<string, number>();
  return safe.map((name) => {
    let result = name;
    const [end = ""] = extension.exec(name) ?? [];
    let number = numbers.get(keyOf(name)) ?? 2;
    for (; used.has(keyOf(result)) || (result !== name && taken.has(keyOf(result))); number++) {
      result = `${name.slice(0, name.length - end.length)} (${number})${end}`;
    }
    numbers.set(keyOf(name), number);
    used.add(keyOf(result));
    return result;
  });
}

function dosTime(date: Date): [time: number, day: number] {
  const year = date.getFullYear();
  if (!(year >= 1980)) return [0, (1 << 5) | 1];
  if (year > 2107) return [0, (127 << 9) | (1 << 5) | 1];
  return [(date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
    ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()];
}

/** Joins little-endian fields; a pair is [bytes, value]. */
const record = (...fields: readonly RecordField[]) => join(fields);
type RecordField = readonly [bytes: 2 | 4 | 8, value: number] | Uint8Array;
function join(fields: readonly RecordField[]): Uint8Array<ArrayBuffer> {
  const result = new Uint8Array(fields.reduce((total, field) => total + (field instanceof Uint8Array ? field.length : field[0]), 0));
  const view = new DataView(result.buffer);
  let at = 0;
  for (const field of fields) {
    if (field instanceof Uint8Array) {
      result.set(field, at);
      at += field.length;
      continue;
    }
    const [bytes, value] = field;
    if (bytes === 2) view.setUint16(at, value, true);
    else if (bytes === 4) view.setUint32(at, value, true);
    else view.setBigUint64(at, BigInt(value), true);
    at += bytes;
  }
  return result;
}

export interface ZipEntry {
  readonly name: string;
  readonly modified: Date;
  readonly crc: number;
  readonly size: number;
}

/** What to write in front of each file and at the end. The caller writes the files themselves. */
export function createZip() {
  const central: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0;

  return {
    /** The number of bytes so far. */
    get size() { return offset; },

    /** Returns the header that comes directly before the bytes of this file. */
    add({ name, modified, crc, size }: ZipEntry): Uint8Array<ArrayBuffer> {
      const text = new TextEncoder().encode(name);
      const [time, day] = dosTime(modified);
      const large = size >= most32;
      const far = offset >= most32;
      const needed = large || far ? 45 : 20;
      const size32 = large ? most32 : size;
      // Flag 11 says that names are UTF-8.
      const common = [[2, 0x0800], [2, 0], [2, time], [2, day], [4, crc], [4, size32], [4, size32], [2, text.length]] as const;
      const sizes = large ? record([2, 1], [2, 16], [8, size], [8, size]) : record();
      const header = record([4, 0x04034b50], [2, large ? 45 : 20], ...common, [2, sizes.length], text, sizes);
      const wide = large || far
        ? record([2, 1], [2, (large ? 16 : 0) + (far ? 8 : 0)], ...(large ? [[8, size], [8, size]] as const : []),
          ...(far ? [[8, offset]] as const : []))
        : record();
      central.push(record([4, 0x02014b50], [2, needed], [2, needed], ...common, [2, wide.length], [2, 0], [2, 0], [2, 0], [4, 0],
        [4, far ? most32 : offset], text, wide));
      offset += header.length + size;
      return header;
    },

    /** The list of files that ends the ZIP. */
    end(): Uint8Array<ArrayBuffer> {
      const list = join(central);
      const total = central.length;
      const wide = total >= most16 || offset >= most32 || list.length >= most32;
      const listEnd = offset + list.length;
      return record(list, ...(wide ? [
        record([4, 0x06064b50], [8, 44], [2, 45], [2, 45], [4, 0], [4, 0], [8, total], [8, total], [8, list.length], [8, offset]),
        record([4, 0x07064b50], [4, 0], [8, listEnd], [4, 1]),
      ] : []),
      record([4, 0x06054b50], [2, 0], [2, 0], [2, Math.min(total, most16)], [2, Math.min(total, most16)],
        [4, Math.min(list.length, most32)], [4, Math.min(offset, most32)], [2, 0]));
    },
  };
}
