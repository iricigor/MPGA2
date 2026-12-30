import { fullRows, photoRows, squareRows } from "./photo-rows";
import type { PhotoRow } from "./photo-rows";

/** Between photos next to each other, and between rows. */
const gap = 6;
/** Tiles that left the page are kept with their pictures, because browsers would often have to download those again. */
const keptTiles = 300;
/** The page has come to rest once it hasn't moved for this many milliseconds. */
const rest = 200;

/**
 * Rows after photos turned out to have other shapes, by their first photo, the width and the wanted height.
 * With them a page that is built again looks the same.
 */
const knownRows = new Map<string, { photos: number; height: number }>();

export interface WindowTile {
  readonly item: HTMLElement;
  readonly button: HTMLButtonElement;
  /** Whether the picture is loaded or on its way. */
  readonly hasImage: () => boolean;
}

/** A row in its place. Photos count from the first one of their group, and pixels from the top of its list. */
interface Row extends PhotoRow {
  readonly top: number;
  readonly bottom: number;
}

interface Group {
  readonly header: HTMLElement;
  readonly list: HTMLElement;
  /** Its photos among all photos, from `first` up to but not including `end`. */
  readonly first: number;
  readonly end: number;
  shapes: number[];
  rows: Row[];
}

/** What keeps its place while others move: the row of a photo, or else the heading of a group. */
interface Anchor {
  readonly group: Group;
  readonly photo?: number;
}

/** What rows depend on besides the shapes of their photos. */
interface Layout {
  readonly width: number;
  readonly wanted: number;
  readonly square: boolean;
}

/** Where the anchor begins, from the top of a window of this height. */
interface Place {
  readonly top: number;
  readonly windowHeight: number;
}

/** The first row for which something is true that is then true for all rows after it as well. */
function firstRow(rows: readonly Row[], holds: (row: Row) => boolean): number {
  let [from, to] = [0, rows.length];
  while (from < to) {
    const middle = (from + to) >> 1;
    if (holds(rows[middle])) to = middle;
    else from = middle + 1;
  }
  return from;
}

/**
 * Groups of photos of which only those near the visible area are on the page. Each list is as high as all its photos,
 * and what is in view keeps its place when photos turn out to have another shape than expected.
 * Photos are numbered through all groups.
 */
export function createPhotoWindow<T extends WindowTile>({ root, groups, rowSize, keyOf, shapeOf, build, prune, onNear, onScroll }: {
  root: HTMLElement;
  /** What is above the photos of a group, the list they belong into, and how many there are. */
  groups: readonly { header: HTMLElement; list: HTMLElement; photos: number }[];
  /** The wanted height of rows, and whether all photos are cut to squares. */
  rowSize: () => { wanted: number; square: boolean };
  /** What names a photo on any page. */
  keyOf: (photo: number) => string;
  /** The width of a photo divided by its height, as far as it is known. */
  shapeOf: (photo: number) => number;
  build: (photo: number) => T;
  /** Called after tiles have left the page. */
  prune: () => void;
  /** Receives the photos that are on the page now: those in view first, then the others by their distance from it. */
  onNear: (photos: readonly number[]) => void;
  /** Called at most once per frame while somebody scrolls, but not during a jump. */
  onScroll: () => void;
}) {
  const groupOf: Group[] = [];
  const all = groups.map(({ header, list, photos }) => {
    const first = groupOf.length;
    const group: Group = { header, list, first, end: first + photos, shapes: [], rows: [] };
    for (let photo = first; photo < group.end; photo++) groupOf.push(group);
    return group;
  });
  /** The tiles on the page. */
  const tiles = new Map<number, T>();
  /** The tiles that left it, beginning with the one that has been away longest. */
  const kept = new Map<number, T>();
  /** Photos whose new shape has not been applied yet. */
  const waiting = new Set<number>();
  let laidOut: Layout = { width: 0, wanted: 0, square: false };
  /** Whether rows changed since the tiles got their places. */
  let moved = false;
  /**
   * What was in view where somebody last scrolled to, its place in the window, and all rows as they were there. It keeps
   * that place with other widths too, and a phone that is turned back shows the same rows again.
   */
  let remembered: { anchor: Anchor; place: Place; layout: Layout; groups: Pick<Group, "shapes" | "rows">[] } | undefined;
  /** Where the page was put to keep something in its place. */
  let corrected: number | undefined;
  let scrolled = false;
  /** Where the page was after somebody last scrolled, and how far it had moved then. */
  let last = { top: window.scrollY, by: 0 };
  /** How far the page will probably move until the next frame. In that direction, rows are built that much earlier. */
  let ahead = 0;
  let fingerDown = false;
  /** From the first touch until the page has come to rest again. */
  let touched = false;
  let jumping = false;
  let frame = 0;
  let restTimer = 0;
  let restFrame = 0;

  const rowKey = (photo: number) => `${keyOf(photo)} ${laidOut.width} ${laidOut.wanted}`;

  function rowOf(photo: number): Row {
    const { first, rows } = groupOf[photo];
    return rows[firstRow(rows, ({ end }) => end > photo - first)];
  }

  const rowsBetween = ({ rows }: Group, from: number, to: number) =>
    rows.slice(firstRow(rows, ({ bottom }) => bottom > from), firstRow(rows, ({ top }) => top >= to));

  /** Where something begins and ends, seen from the top of the window. */
  function span({ group, photo }: Anchor): { top: number; bottom: number } {
    if (photo === undefined) return group.header.getBoundingClientRect();
    const { top } = group.list.getBoundingClientRect();
    const row = rowOf(photo);
    return { top: top + row.top, bottom: top + row.bottom };
  }

  const placeOf = (anchor: Anchor): Place => ({ top: span(anchor).top, windowHeight: window.innerHeight });

  function isInView(anchor: Anchor): boolean {
    const { top, bottom } = span(anchor);
    return bottom > 0 && top < window.innerHeight;
  }

  function focused(): Anchor | undefined {
    const active = document.activeElement;
    if (!active || !root.contains(active)) return undefined;
    for (const [photo, { item }] of tiles) if (item.contains(active)) return { group: groupOf[photo], photo };
    const group = all.find(({ header }) => header.contains(active));
    return group && { group };
  }

  /**
   * What should keep its place when these rows change, or all of them: what has the focus, or else the first of the
   * most rows in view that stay the same. Nothing at the top of the page, where photos may only move down.
   */
  function anchorFor(changed?: ReadonlySet<Row>): Anchor | undefined {
    if (window.scrollY <= 0) return undefined;
    const focus = focused();
    if (focus && isInView(focus)) return focus;
    const visible = all.flatMap((group) => {
      const { top } = group.list.getBoundingClientRect();
      return rowsBetween(group, -top, window.innerHeight - top).map((row) =>
        ({ row, top: top + row.top, bottom: top + row.bottom, anchor: { group, photo: group.first + row.start } }));
    });
    let best = visible.find(({ top }) => top >= 0) ?? visible[0];
    let most = 0;
    let begin = best;
    let height = 0;
    for (const each of changed ? visible : []) {
      if (changed?.has(each.row)) {
        height = 0;
        continue;
      }
      if (!height) begin = each;
      height += Math.min(each.bottom, window.innerHeight) - Math.max(each.top, 0);
      if (height > most) [best, most] = [begin, height];
    }
    return best?.anchor;
  }

  /** Changes rows and keeps the anchor where it is in the window, or puts it back to where it was. */
  function hold(anchor: Anchor | undefined, change: () => void, place = anchor && placeOf(anchor)): void {
    change();
    moved = true;
    if (!anchor || !place) return;
    const { top, bottom } = span(anchor);
    // If the window is lower now, for example because a phone was turned, all of the anchor must still be in view.
    const lowest = window.innerHeight < place.windowHeight ? Math.max(0, window.innerHeight - (bottom - top)) : Infinity;
    const by = Math.round(top - Math.min(place.top, lowest));
    if (by) window.scrollBy({ top: by, behavior: "instant" });
    corrected = window.scrollY;
  }

  /** Puts rows below each other, at whole pixels so that all gaps look the same. */
  function stack(group: Group, rows: readonly PhotoRow[]): void {
    let next = 0;
    group.rows = rows.map((row) => {
      const top = next;
      const bottom = top + Math.round(row.height);
      next = bottom + gap;
      return { ...row, top, bottom };
    });
    group.list.style.height = `${Math.max(0, next - gap)}px`;
  }

  /** Applies new shapes. Those that could move something in view wait while a finger or a jump moves the page. */
  function reshape(): void {
    if (jumping) return;
    const ready = [...waiting].filter((photo) => !touched || span({ group: groupOf[photo], photo }).top >= window.innerHeight);
    if (!ready.length) return;
    const changed = new Set(ready.map(rowOf));
    const anchor = anchorFor(changed);
    // In each group with a part in view, one row begins with the same photo as before: the anchor or else the first in view.
    const fixedRows = new Map([...new Set(ready.map((photo) => groupOf[photo]))].map((group) => {
      if (anchor?.photo !== undefined && anchor.group === group) return [group, rowOf(anchor.photo)];
      const { top } = group.list.getBoundingClientRect();
      return [group, rowsBetween(group, -top, window.innerHeight - top)[0]];
    }));
    hold(anchor, () => {
      const { width, wanted } = laidOut;
      for (const photo of ready) {
        waiting.delete(photo);
        groupOf[photo].shapes[photo - groupOf[photo].first] = shapeOf(photo);
      }
      for (const [group, fixedRow] of fixedRows) {
        const { rows, shapes } = group;
        const fixed = fixedRow ? rows.indexOf(fixedRow) : 0;
        const isChanged = rows.map((row) => changed.has(row));
        const last = isChanged.slice(0, fixed).lastIndexOf(true);
        const first = isChanged.indexOf(true, fixed);
        stack(group, [
          // The rows above that one must end where it begins, so they can't leave a gap like the last row of a month.
          ...(last < 0 ? [] : fullRows(shapes.slice(0, rows[last].end), width, wanted, gap)),
          ...rows.slice(last + 1, first < 0 ? rows.length : first),
          ...(first < 0 ? [] : photoRows(shapes, width, wanted, gap, rows[first].start)),
        ]);
        for (const { start, end, height } of group.rows) knownRows.set(rowKey(group.first + start), { photos: end - start, height });
      }
    });
  }

  function place(photo: number, { item }: T): void {
    const { first, shapes } = groupOf[photo];
    const { start, height, top, bottom } = rowOf(photo);
    const left = shapes.slice(start, photo - first).reduce((sum, shape) => sum + height * shape + gap, 0);
    Object.assign(item.style, {
      left: `${left}px`, top: `${top}px`, width: `${height * shapes[photo - first]}px`, height: `${bottom - top}px`,
    });
  }

  function take(photo: number): T {
    let tile = kept.get(photo);
    kept.delete(photo);
    if (!tile?.hasImage()) {
      tile = build(photo);
      // For screen readers, which only find a part of the list on the page.
      const { first, end } = groupOf[photo];
      tile.item.setAttribute("aria-setsize", String(end - first));
      tile.item.setAttribute("aria-posinset", String(photo - first + 1));
    }
    place(photo, tile);
    tiles.set(photo, tile);
    return tile;
  }

  /** The photos within one screen of the window, beginning with those in view, and those the keyboard can reach next. */
  function nearby(): Set<number> {
    // At least as far as thumbnails.ts loads them. If somebody zooms in on an iPhone, innerHeight is only the part in
    // view, and moving around in the rest of the window doesn't count as scrolling.
    const margin = Math.max(window.innerHeight, document.documentElement.clientHeight, 300);
    const [from, to] = [Math.min(0, ahead) - margin, Math.max(0, ahead) + window.innerHeight + margin];
    const rows = all.flatMap((group) => {
      const { top } = group.list.getBoundingClientRect();
      return rowsBetween(group, from - top, to - top).map((row) => ({
        first: group.first + row.start, end: group.first + row.end,
        away: Math.max(0, top + row.top - window.innerHeight, -(top + row.bottom)),
      }));
    }).sort((a, b) => a.away - b.away);
    const photos = new Set<number>();
    for (const { first, end } of rows) for (let photo = first; photo < end; photo++) photos.add(photo);
    photos.add(0).add(groupOf.length - 1);
    const focus = focused();
    if (focus) {
      const photo = focus.photo ?? focus.group.first;
      for (const each of [photo - 1, photo, photo + 1]) if (groupOf[each]) photos.add(each);
    }
    return photos;
  }

  /** Builds the tiles that belong on the page now, with one more if somebody asks for it, and removes the others. */
  function show(asked?: number): void {
    if (!laidOut.width || !groupOf.length) return;
    const wanted = nearby();
    if (asked !== undefined && groupOf[asked]) wanted.add(asked);
    if (!remembered || remembered.layout === laidOut) {
      const anchor = anchorFor();
      const groups = all.map(({ shapes, rows }) => ({ shapes, rows }));
      remembered = anchor && { anchor, place: placeOf(anchor), layout: laidOut, groups };
    }
    let removed = false;
    for (const [photo, tile] of tiles) {
      if (wanted.has(photo)) {
        if (moved) place(photo, tile);
        continue;
      }
      tiles.delete(photo);
      tile.item.remove();
      if (tile.hasImage()) kept.set(photo, tile);
      removed = true;
    }
    moved = false;
    for (const photo of kept.keys()) {
      if (kept.size <= keptTiles) break;
      kept.delete(photo);
    }
    // From the end, so that each one can be put before the next, and those on the page don't have to be touched.
    let next: HTMLElement | null = null;
    for (const photo of [...wanted].sort((a, b) => b - a)) {
      const { list } = groupOf[photo];
      if (next?.parentElement !== list) next = null;
      let tile = tiles.get(photo);
      if (!tile) {
        tile = take(photo);
        list.insertBefore(tile.item, next);
      }
      next = tile.item;
    }
    if (removed) prune();
    onNear([...wanted]);
  }

  function layOut(asked?: number): void {
    if (!root.clientWidth) return;
    const { wanted, square } = rowSize();
    // Whole photos leave one pixel free. With it, some rows would end at another photo than they always did.
    const width = root.clientWidth - (square ? 0 : 1);
    const isLike = (layout: Layout) => width === layout.width && wanted === layout.wanted && square === layout.square;
    if (!isLike(laidOut)) {
      const before = remembered && isLike(remembered.layout) ? remembered : undefined;
      // Where the anchor was, because something above the photos may already have another height with this width.
      hold(remembered ? remembered.anchor : anchorFor(), () => {
        laidOut = before?.layout ?? { width, wanted, square };
        waiting.clear();
        all.forEach((group, index) => {
          const photos = Array.from({ length: group.end - group.first }, (_, photo) => group.first + photo);
          const shapes = photos.map((photo) => square ? 1 : shapeOf(photo));
          if (before) {
            group.shapes = before.groups[index].shapes;
            stack(group, before.groups[index].rows);
            // Those that got another shape since then.
            for (const photo of photos) if (shapes[photo - group.first] !== group.shapes[photo - group.first]) waiting.add(photo);
          } else {
            group.shapes = shapes;
            stack(group, square ? squareRows(photos.length, width, wanted, gap)
              : photoRows(shapes, width, wanted, gap, 0, (start) => knownRows.get(rowKey(group.first + start))));
          }
        });
      }, remembered?.place);
    }
    if (waiting.size) reshape();
    show(asked);
  }

  /** A slow device may need so long for a frame that somebody who scrolls quickly would see an empty page. */
  function lookAhead(): void {
    const by = window.scrollY - last.top;
    // One large step alone is a jump, after which the page stays where it is.
    const steady = !jumping && by * last.by > 0;
    ahead = steady ? Math.sign(by) * Math.min(Math.abs(by), Math.abs(last.by), window.innerHeight) : 0;
    last = { top: window.scrollY, by };
    if (ahead) restSoon();
  }

  const soon = () => {
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      if (scrolled) {
        if (!jumping) onScroll();
        lookAhead();
      }
      scrolled = false;
      layOut();
    });
  };

  /** Waits until the page has come to rest after a touch, a jump or quick scrolling. */
  function restSoon(): void {
    clearTimeout(restTimer);
    cancelAnimationFrame(restFrame);
    if (!touched && !jumping && !ahead) return;
    restTimer = window.setTimeout(() => {
      // On a busy page the next movement may only be overdue. It is reported before this frame then.
      restFrame = requestAnimationFrame(() => {
        if (fingerDown) return;
        touched = jumping = false;
        ahead = last.by = 0;
        layOut();
      });
    }, rest);
  }

  const listening = new AbortController();
  const listen = { passive: true, signal: listening.signal };
  window.addEventListener("scroll", () => {
    if (window.scrollY !== corrected) {
      corrected = remembered = undefined;
      restSoon();
    }
    scrolled = true;
    soon();
  }, listen);
  window.addEventListener("resize", soon, listen);
  for (const type of ["wheel", "keydown"] as const) window.addEventListener(type, () => { jumping = false; }, listen);
  // iPhones ignore a new position while a finger is on the screen, and many stop there while the page still moves on.
  for (const type of ["touchstart", "touchend", "touchcancel"] as const) {
    window.addEventListener(type, ({ touches }) => {
      fingerDown = touches.length > 0;
      touched = true;
      jumping = false;
      restSoon();
    }, listen);
  }
  root.addEventListener("focusin", () => {
    const { group, photo } = focused() ?? {};
    // When the viewer closes, the photo opened in it gets the focus back, and maybe the page its scroll bar and old width.
    if (group !== remembered?.anchor.group || photo !== remembered?.anchor.photo) remembered = undefined;
    show();
  }, listen);
  // The body, because the photos also move when something above them grows.
  const resized = new ResizeObserver(() => layOut());
  resized.observe(root);
  resized.observe(document.body);

  return {
    /** Gives the photos their places at once, for a page that then scrolls to one of them. */
    layOut: () => layOut(),
    /** Follows a photo if it turned out to have another shape than its place here. */
    changeShape(photo: number): void {
      const { first, shapes } = groupOf[photo];
      if (laidOut.square || shapes[photo - first] === shapeOf(photo)) return;
      waiting.add(photo);
      soon();
    },
    /** The button of any photo. One that is far away stays on the page only if it gets the focus or comes into view. */
    buttonOf(photo: number): HTMLButtonElement | undefined {
      layOut(photo);
      return tiles.get(photo)?.button;
    },
    /** The tile of a photo, if it is on the page or kept for later. */
    tileOf: (photo: number) => tiles.get(photo) ?? kept.get(photo),
    /** All tiles, on the page and kept for later. */
    tiles: () => [...tiles, ...kept],
    /** To be called before scrolling to a group. New shapes wait, so that it is still there when the page arrives. */
    startJump(): void {
      layOut();
      jumping = true;
      restSoon();
    },
    dispose(): void {
      listening.abort();
      resized.disconnect();
      cancelAnimationFrame(frame);
      cancelAnimationFrame(restFrame);
      clearTimeout(restTimer);
    },
  };
}
