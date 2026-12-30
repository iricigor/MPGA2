import { el } from "./dom";
import { hasPicture } from "./media";
import type { Photo } from "./store";
import { createThumbnails } from "./thumbnails";

/** From one small photo to the next, as in gallery.css: 56 pixels and a gap. */
const gap = 6;
const step = 56 + gap;
/** Before the first and after the last one. */
const edge = 16;
/** Photos that left the page are kept with their pictures, because browsers would often have to download those again. */
const keptItems = 200;

interface Item {
  readonly element: HTMLElement;
  readonly button: HTMLButtonElement;
  readonly image: HTMLImageElement;
}

const keyOf = ({ id, editVersion = 0 }: Photo) => `${id}:${editVersion}`;

/**
 * The row of small photos in the viewer. Only those near its visible part are on the page, with a gap as wide as the
 * photos that are missing.
 */
export function createViewerStrip(label: string, go: (photoId: string) => void) {
  const thumbnails = createThumbnails();
  const element = el("ol", { className: "viewer-strip" });
  element.setAttribute("aria-label", label);
  let photos: readonly Photo[] = [];
  let current = 0;
  /** The photos on the page. */
  const items = new Map<string, Item>();
  /** Those that left it, beginning with the one that has been away longest. */
  const kept = new Map<string, Item>();
  let isShown = false;
  let frame = 0;

  function take(key: string, photo: Photo): Item {
    let item = kept.get(key);
    kept.delete(key);
    if (!item || !hasPicture(item.image)) {
      const image = el("img", { alt: "" });
      if (photo.media) thumbnails.add(image, photo.media, () => image.remove());
      else image.src = photo.url;
      const button = el("button", { type: "button", onclick: () => go(photo.id) }, image);
      item = { element: el("li", {}, button), button, image };
    }
    items.set(key, item);
    return item;
  }

  /** The photos within one width of the visible part, and those that have the focus or can get it, in their order. */
  function nearby(left: number, width: number): number[] {
    const near = new Set([0, current, photos.length - 1]);
    for (const [key, { button }] of items) {
      if (button === document.activeElement) near.add(photos.findIndex((photo) => keyOf(photo) === key));
    }
    const end = Math.ceil((left + 2 * width - edge) / step);
    for (let index = Math.max(0, Math.floor((left - width - edge) / step)); index < end; index++) near.add(index);
    return [...near].filter((index) => photos[index]).sort((a, b) => a - b);
  }

  function render(left = element.scrollLeft, width = element.clientWidth): void {
    const near = new Map(nearby(left, width).map((index) => [keyOf(photos[index]), index]));
    for (const [key, item] of items) {
      if (near.has(key)) continue;
      items.delete(key);
      item.element.remove();
      if (hasPicture(item.image)) kept.set(key, item);
    }
    for (const key of kept.keys()) {
      if (kept.size <= keptItems) break;
      kept.delete(key);
    }
    let next = element.firstElementChild;
    let expected = 0;
    for (const [key, index] of near) {
      const item = items.get(key) ?? take(key, photos[index]);
      if (item.element === next) next = next.nextElementSibling;
      else element.insertBefore(item.element, next);
      item.element.style.marginLeft = index > expected ? `${(index - expected) * step}px` : "";
      expected = index + 1;
      // For screen readers, which only find a part of the list on the page.
      item.element.setAttribute("aria-setsize", String(photos.length));
      item.element.setAttribute("aria-posinset", String(index + 1));
      item.button.setAttribute("aria-label", `Photo ${index + 1} of ${photos.length}`);
      // One Tab stop; the arrow keys move between photos from anywhere in the viewer.
      item.button.tabIndex = index === current ? 0 : -1;
      if (index === current) item.button.setAttribute("aria-current", "true");
      else item.button.removeAttribute("aria-current");
    }
    // Until the viewer is on the page, none of its images is.
    if (element.isConnected) thumbnails.prune();
  }

  /** Brings the current photo into the middle, as far as there are photos on both sides of it. */
  function center(): void {
    // It has no width before the viewer opens and in full screen, but the space for its photos is already needed then.
    const width = element.clientWidth || window.innerWidth;
    const middle = edge + current * step + (step - gap) / 2;
    const left = Math.max(0, Math.min(middle - width / 2, 2 * edge + photos.length * step - gap - width));
    render(left, width);
    element.scrollLeft = left;
  }

  element.addEventListener("scroll", () => {
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      render();
    });
  }, { passive: true });
  const resized = new ResizeObserver(() => {
    const appears = !isShown;
    isShown = element.clientWidth > 0;
    if (appears) center();
    else render();
  });
  resized.observe(element);

  return {
    element,
    /** Shows these photos with one of them as the current one. A single one is only shown by its space, if others will follow. */
    show(shown: readonly Photo[], photoId: string, isPartial = false): void {
      const focused = element.contains(document.activeElement);
      photos = shown;
      current = Math.max(0, photos.findIndex(({ id }) => id === photoId));
      const isAlone = photos.length < 2;
      element.hidden = isAlone && !isPartial;
      element.classList.toggle("is-waiting", isAlone && isPartial);
      center();
      if (focused) element.querySelector<HTMLButtonElement>("[aria-current]")?.focus({ preventScroll: true });
    },
    dispose(): void {
      thumbnails.clear();
      resized.disconnect();
      cancelAnimationFrame(frame);
    },
  };
}
