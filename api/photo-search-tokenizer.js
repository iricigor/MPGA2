/**
 * Turns a search text into the numbers that SigLIP 2 knows for its words and parts of words. The result is that of the
 * tokenizer.json of the model, whose vocabulary would take about 250 MB of memory and seconds to load. The server
 * only needs the numbers of single characters and a table of which two parts become one, so its file has just these:
 * the length of a JSON text in 4 bytes, the JSON text, and the table. Its rows are the left part, the right part,
 * the rank and the result, as 32-bit numbers in the order of the parts.
 */
const endOfText = 1;
const byteName = (byte) => `<0x${byte.toString(16).toUpperCase().padStart(2, "0")}>`;

/** Makes the content of the file from that of tokenizer.json. */
function packTokenizer({ model: { vocab, merges }, added_tokens: added }) {
  const rows = merges.map((merge, rank) => {
    const [left, right] = Array.isArray(merge) ? merge : merge.split(" ");
    const row = [vocab[left], vocab[right], rank, vocab[left + right]];
    if (row.includes(undefined)) throw new Error("The tokenizer has an unknown part.");
    return row;
  }).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const characters = Object.entries(vocab).filter(([part]) => [...part].length === 1 || /^<0x[0-9A-F]{2}>$/.test(part));
  const text = Buffer.from(JSON.stringify({ characters, added: added.map(({ content, id }) => [content, id]) }));
  // The table has to start at a multiple of 4 bytes.
  const header = Buffer.alloc(4 + Math.ceil(text.length / 4) * 4, " ");
  header.writeInt32LE(header.length - 4);
  text.copy(header, 4);
  return Buffer.concat([header, Buffer.from(Int32Array.from(rows.flat()).buffer)]);
}

/** Returns a function that gives the numbers of a text. */
function readTokenizer(data) {
  const start = 4 + data.readInt32LE();
  const { characters, added } = JSON.parse(data.toString("utf8", 4, start));
  const table = new Int32Array(data.buffer, data.byteOffset + start, (data.length - start) / 4);
  const single = new Map(characters);
  const whole = new Map(added);
  const separator = new RegExp(`(${added.map(([content]) => content).sort((a, b) => b.length - a.length)
    .map((content) => content.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`);

  /** The place in the table of two parts that can become one, or -1. */
  const find = (left, right) => {
    let low = 0;
    let high = table.length / 4 - 1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      const order = table[middle * 4] - left || table[middle * 4 + 1] - right;
      if (!order) return middle * 4;
      if (order < 0) low = middle + 1;
      else high = middle - 1;
    }
    return -1;
  };

  const join = (text) => {
    const parts = [...text].flatMap((character) => single.get(character)
      ?? [...Buffer.from(character)].map((byte) => single.get(byteName(byte))));
    for (;;) {
      let best = -1;
      let place = 0;
      for (let index = 1; index < parts.length; index++) {
        const row = find(parts[index - 1], parts[index]);
        if (row >= 0 && (best < 0 || table[row + 2] < table[best + 2])) [best, place] = [row, index - 1];
      }
      if (best < 0) return parts;
      parts.splice(place, 2, table[best + 3]);
    }
  };

  return (text) => [...text.split(separator)
    .flatMap((part, index) => index % 2 ? whole.get(part) : join(part.replaceAll(" ", "\u2581"))), endOfText];
}

module.exports = { packTokenizer, readTokenizer };
