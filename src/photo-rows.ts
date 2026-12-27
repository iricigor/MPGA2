/**
 * Fills rows from edge to edge with whole photos, and returns the height of each photo.
 * A row ends where its height comes closest to the wanted one, so that a photo which
 * does not fit is shared between rows instead of leaving its neighbor alone and enlarged.
 */
export function photoRows(ratios: readonly number[], width: number, wanted: number, gap: number): number[] {
  const heights: number[] = [];
  let sum = 0;
  let count = 0;
  const heightOf = (ratio: number, photos: number) => (width - gap * (photos - 1)) / ratio;
  const end = (height: number) => {
    for (; count > 0; count--) heights.push(height);
    sum = 0;
  };
  for (const ratio of ratios) {
    if (count) {
      const without = heightOf(sum, count);
      const including = heightOf(sum + ratio, count + 1);
      if (including < wanted && without / wanted <= wanted / including) end(without);
    }
    sum += ratio;
    count++;
    if (heightOf(sum, count) <= wanted) end(heightOf(sum, count));
  }
  // The last row keeps the wanted height unless it is almost full already.
  if (count) {
    const full = heightOf(sum, count);
    end(full <= wanted * 1.25 ? full : wanted);
  }
  return heights;
}
