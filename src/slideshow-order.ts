/** The order of a slideshow, which follows photos that are added or removed while it runs. */
export class SlideshowOrder {
  private order: string[] = [];

  /** Starts over. A shuffled order begins at the given photo, so that every photo is still to come. */
  reset(ids: readonly string[], current: string, shuffle: boolean, random: () => number = Math.random): void {
    this.order = [...ids];
    if (!shuffle) return;
    for (let last = this.order.length - 1; last > 0; last--) {
      const chosen = Math.floor(random() * (last + 1));
      [this.order[last], this.order[chosen]] = [this.order[chosen], this.order[last]];
    }
    this.order = [current, ...this.order.filter((id) => id !== current)];
  }

  /** The photo some steps away, or nothing beyond the ends unless the slideshow repeats. */
  neighbour(ids: readonly string[], current: string, step: number, repeat: boolean): string | undefined {
    const known = new Set(this.order);
    const present = new Set(ids);
    this.order = [...this.order.filter((id) => present.has(id)), ...ids.filter((id) => !known.has(id))];
    const target = this.order.indexOf(current) + step;
    return this.order[repeat ? (target + this.order.length) % this.order.length : target];
  }
}
