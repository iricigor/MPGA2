import { el } from "./dom";
import { shownRectangle } from "./face-areas";

interface Size {
  width: number;
  height: number;
}

interface Box extends Size {
  left: number;
  top: number;
}

const easing = "cubic-bezier(0.2, 0, 0, 1)";
const stepTime = 220;
const zoomTime = 260;

export const motionAllowed = () => !window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export const isLoaded = (image: HTMLImageElement) => image.complete && image.naturalWidth > 0;

/** Runs `next` when the animation is over, and not at all when it was cancelled. */
function after(animation: Animation, next: () => void): void {
  animation.finished.then(next, () => {});
}

/** The part of the window that a photo in the stage fills. */
function placeIn(stage: HTMLElement, width: number, height: number): Box {
  const frame = stage.getBoundingClientRect();
  const shown = shownRectangle(frame, { width, height }, false);
  return { ...shown, left: frame.left + shown.left, top: frame.top + shown.top };
}

/**
 * How a photo at `full` looks like its thumbnail at `small`. A thumbnail may cut off the edges, so the
 * photo covers it and what sticks out is clipped.
 */
function asThumbnail(full: Box, small: Box): Keyframe {
  const scale = Math.max(small.width / full.width, small.height / full.height);
  const across = small.left + small.width / 2 - full.left - full.width / 2;
  const down = small.top + small.height / 2 - full.top - full.height / 2;
  const sides = Math.max(0, (full.width - small.width / scale) / 2);
  const ends = Math.max(0, (full.height - small.height / scale) / 2);
  return { transform: `translate(${across}px, ${down}px) scale(${scale})`, clipPath: `inset(${ends}px ${sides}px)` };
}

const asPhoto: Keyframe = { transform: "none", clipPath: "inset(0px 0px)" };

/** The thumbnail, if it is loaded and at least partly in the window. */
export function visibleThumbnail(image: HTMLImageElement | null): HTMLImageElement | undefined {
  if (!image?.isConnected || !isLoaded(image)) return undefined;
  const { left, top, right, bottom, width, height } = image.getBoundingClientRect();
  const isVisible = width > 0 && height > 0 && right > 0 && bottom > 0 && left < window.innerWidth && top < window.innerHeight;
  return isVisible ? image : undefined;
}

function place(element: HTMLElement, { left, top, width, height }: Box): void {
  Object.assign(element.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
}

/** Moves the photos of the viewer. With reduced motion it only exchanges them. */
export function createPhotoMotion() {
  /** The previous photo, which stays until the next one can be seen. */
  let leaving: HTMLImageElement | undefined;
  /** The enlarged thumbnail, which stays until the photo itself can be seen. */
  let ghost: HTMLImageElement | undefined;
  let waiting: { image: HTMLImageElement; reveal: () => void } | undefined;

  /** Shows the current photo as it is and forgets everything else. */
  function settle(): void {
    waiting?.image.classList.remove("is-waiting");
    waiting = undefined;
    leaving?.remove();
    leaving = undefined;
    ghost?.remove();
    ghost = undefined;
  }

  /** Hides the image until it is loaded, and then calls `reveal`. */
  function wait(image: HTMLImageElement, reveal: () => void): void {
    const next = { image, reveal: () => {
      if (waiting !== next) return;
      waiting = undefined;
      image.classList.remove("is-waiting");
      reveal();
    } };
    waiting = next;
    if (isLoaded(image)) next.reveal();
    else {
      image.classList.add("is-waiting");
      image.addEventListener("load", next.reveal, { once: true });
    }
  }

  return {
    settle,

    /** Replaces a photo by the next one, which comes from the right for a positive direction. */
    change(outgoing: HTMLImageElement, incoming: HTMLImageElement, direction: number): void {
      if (outgoing === incoming) return;
      const kept = isLoaded(outgoing) && !outgoing.classList.contains("is-waiting") ? outgoing : leaving;
      if (!direction || !kept || !motionAllowed()) {
        settle();
        outgoing.replaceWith(incoming);
        return;
      }
      if (kept === outgoing) {
        settle();
        for (const animation of outgoing.getAnimations()) animation.cancel();
        outgoing.className = "viewer-leaving";
        outgoing.alt = "";
        outgoing.onerror = null;
        outgoing.setAttribute("aria-hidden", "true");
        outgoing.before(incoming);
        leaving = outgoing;
      } else {
        waiting = undefined;
        outgoing.replaceWith(incoming);
      }
      const away = kept;
      away.classList.add("is-waiting");
      wait(incoming, () => {
        const distance = 28 * Math.sign(direction);
        const opacity = getComputedStyle(away).opacity;
        away.classList.remove("is-waiting");
        incoming.animate([{ transform: `translateX(${distance}px)`, opacity: 0 }, { transform: "none", opacity: 1 }],
          { duration: stepTime, easing });
        after(away.animate([{ transform: "none", opacity }, { transform: `translateX(${-distance}px)`, opacity: 0 }],
          { duration: stepTime, easing, fill: "forwards" }), () => {
          if (leaving !== away) return;
          away.remove();
          leaving = undefined;
        });
      });
    },

    /** Lets the viewer grow out of a thumbnail, or fade in without one. The dialog must be open. */
    appear({ dialog, frame, stage, image, thumbnail, size }: {
      dialog: HTMLDialogElement;
      frame: HTMLElement;
      stage: HTMLElement;
      image: HTMLImageElement;
      thumbnail?: HTMLImageElement;
      /** Its size, if that is known before it is loaded. It may be the size before the photo was turned. */
      size?: Size;
    }): void {
      if (!motionAllowed()) return;
      dialog.animate([{ backgroundColor: "transparent" }, {}], { duration: zoomTime, easing: "ease-out" });
      frame.animate([{ opacity: 0 }, { opacity: 1 }], { duration: zoomTime, easing: "ease-out" });
      if (!thumbnail) return;
      const { naturalWidth, naturalHeight } = isLoaded(image) ? image : thumbnail;
      // The thumbnail has the right proportions. The size only tells whether the photo fills the stage;
      // without one, a thumbnail of the full 512 pixels stands for a photo that is larger still.
      const scale = isLoaded(image) ? 1 : size ? Math.max(size.width, size.height) / Math.max(naturalWidth, naturalHeight)
        : Math.max(naturalWidth, naturalHeight) >= 512 ? 100 : 1;
      const full = placeIn(stage, naturalWidth * scale, naturalHeight * scale);
      if (!full.width || !full.height) return;
      const growing = el("img", { className: "viewer-ghost", alt: "", src: thumbnail.currentSrc || thumbnail.src });
      growing.setAttribute("aria-hidden", "true");
      place(growing, full);
      dialog.append(growing);
      ghost = growing;
      image.classList.add("is-waiting");
      waiting = { image, reveal: () => {} };
      after(growing.animate([asThumbnail(full, thumbnail.getBoundingClientRect()), asPhoto], { duration: zoomTime, easing }), () => {
        if (ghost !== growing) return;
        // Among the parts of the stage, it does not cover the buttons while the photo is still loading.
        const frame = stage.getBoundingClientRect();
        place(growing, { ...full, left: full.left - frame.left, top: full.top - frame.top });
        growing.classList.add("is-placed");
        image.after(growing);
        const resized = new ResizeObserver(() => {
          const now = stage.getBoundingClientRect();
          if (ghost !== growing) resized.disconnect();
          else if (now.width !== frame.width || now.height !== frame.height) settle();
        });
        resized.observe(stage);
        wait(image, () => {
          after(growing.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 120, fill: "forwards" }), () => {
            resized.disconnect();
            growing.remove();
            if (ghost === growing) ghost = undefined;
          });
        });
      });
    },
  };
}

/**
 * Keeps the photo in sight while its viewer closes, and then lets it shrink into its thumbnail. Call this
 * while the viewer is still open. Nothing in it can be used, so the page below works at once.
 */
export function createDeparture(container: HTMLElement, stage: HTMLElement, image: HTMLImageElement): (thumbnail?: HTMLImageElement) => void {
  if (!motionAllowed()) return () => {};
  const backdrop = el("div", { className: "viewer-flight-backdrop" });
  const flight = el("div", { className: "viewer-flight" }, backdrop);
  flight.setAttribute("aria-hidden", "true");
  let full: Box | undefined;
  if (isLoaded(image) && !image.classList.contains("is-waiting")) {
    full = placeIn(stage, image.naturalWidth, image.naturalHeight);
    for (const animation of image.getAnimations()) animation.cancel();
    // The element itself, because a copy would have to be loaded again.
    image.className = "viewer-ghost";
    image.alt = "";
    place(image, full);
    flight.append(image);
  }
  container.append(flight);
  const fade: Keyframe[] = [{ opacity: 1 }, { opacity: 0 }];
  // In case the page behind it never says that it is ready.
  const expiry = flight.animate(fade, { delay: 800, duration: 200, fill: "forwards" });
  after(expiry, () => flight.remove());
  let landed = false;
  return (thumbnail) => {
    if (landed) return;
    landed = true;
    expiry.cancel();
    if (!full || !thumbnail) {
      after(flight.animate(fade, { duration: 180, fill: "forwards" }), () => flight.remove());
      return;
    }
    backdrop.animate(fade, { duration: zoomTime, easing: "ease-out", fill: "forwards" });
    after(image.animate([asPhoto, asThumbnail(full, thumbnail.getBoundingClientRect())], { duration: zoomTime, easing, fill: "forwards" }),
      () => flight.remove());
  };
}
