/** Whether a file is a HEIC photo. Like the server, this looks at the content, because the name and type can be wrong or missing. */
export async function isHeic(file: Blob): Promise<boolean> {
  try {
    const start = await file.slice(0, 256).arrayBuffer();
    const text = new TextDecoder("latin1").decode(start);
    if (text.slice(4, 8) !== "ftyp") return false;
    // The file begins with its own length and a list of the formats it follows. Only the second entry is a version number.
    const brands = text.slice(8, new DataView(start).getUint32(0)).match(/[^]{4}/g) ?? [];
    return brands.some((brand, index) => index !== 1 && (brand === "heic" || brand === "heix"));
  } catch {
    return false;
  }
}
