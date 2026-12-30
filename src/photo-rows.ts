/** Photos next to each other, from `start` up to but not including `end`. */
export interface PhotoRow {
  readonly start: number;
  readonly end: number;
  readonly height: number;
}

/** The height at which photos fill a row from edge to edge. */
const filled = (width: number, gap: number, photos: number, ratio: number) => (width - gap * (photos - 1)) / ratio;

/**
 * The row that begins with this photo. It ends where its height comes closest to the wanted one, so that a photo which
 * does not fit is shared between rows instead of leaving its neighbor alone and enlarged.
 */
function rowFrom(start: number, ratios: readonly number[], width: number, wanted: number, gap: number): PhotoRow {
  let sum = 0;
  let without = Infinity;
  for (let end = start + 1; end <= ratios.length; end++) {
    sum += ratios[end - 1];
    const height = filled(width, gap, end - start, sum);
    if (height < wanted && without / wanted <= wanted / height) return { start, end: end - 1, height: without };
    if (height <= wanted) return { start, end, height };
    without = height;
  }
  // The last row keeps the wanted height unless it is almost full already.
  return { start, end: ratios.length, height: without <= wanted * 1.25 ? without : wanted };
}

/**
 * Fills rows from edge to edge with whole photos, beginning with the photo at `first`.
 * `earlier` tells which row began with a photo before. It stays as it was if its photos have the same shapes.
 */
export function photoRows(
  ratios: readonly number[], width: number, wanted: number, gap: number, first = 0,
  earlier: (start: number) => { photos: number; height: number } | undefined = () => undefined,
): PhotoRow[] {
  const rows: PhotoRow[] = [];
  for (let start = first; start < ratios.length; start = rows[rows.length - 1].end) {
    const { photos, height } = earlier(start) ?? { photos: 0, height: 0 };
    const end = start + photos;
    const sum = ratios.slice(start, end).reduce((total, ratio) => total + ratio, 0);
    const isSame = photos > 0 && end <= ratios.length && Math.abs(filled(width, gap, photos, sum) - height) < 0.01;
    rows.push(isSame ? { start, end, height } : rowFrom(start, ratios, width, wanted, gap));
  }
  return rows;
}

/**
 * Rows that are all full, the last one too, and together come closest to the wanted height.
 * For photos above others that must stay where they are.
 */
export function fullRows(ratios: readonly number[], width: number, wanted: number, gap: number): PhotoRow[] {
  /** The best last row for that many photos, and how far all rows up to it are from the wanted height. */
  const last: PhotoRow[] = [];
  const costs = [0];
  for (let end = 1; end <= ratios.length; end++) {
    costs[end] = Infinity;
    let sum = 0;
    for (let start = end - 1; start >= 0; start--) {
      sum += ratios[start];
      const height = filled(width, gap, end - start, sum);
      if (height < wanted / 2 && start < end - 1) break;
      // Only where nothing else is possible, like a single photo before a panorama, a row has a gap.
      const isFull = height <= wanted * 2;
      const cost = costs[start] + (isFull ? Math.log(height / wanted) ** 2 : 100);
      if (cost >= costs[end]) continue;
      costs[end] = cost;
      last[end] = { start, end, height: isFull ? height : wanted };
    }
  }
  const rows: PhotoRow[] = [];
  for (let end = ratios.length; end > 0; end = last[end].start) rows.push(last[end]);
  return rows.reverse();
}

/** Rows of equal squares that fill the width and are at least 85% as large as wanted. */
export function squareRows(photos: number, width: number, wanted: number, gap: number): PhotoRow[] {
  const columns = Math.max(1, Math.floor((width + gap) / (Math.min(width, wanted * 0.85) + gap)));
  const height = filled(width, gap, columns, columns);
  return Array.from({ length: Math.ceil(photos / columns) }, (_, row) =>
    ({ start: row * columns, end: Math.min(photos, (row + 1) * columns), height }));
}
