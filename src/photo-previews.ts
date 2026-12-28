import { el } from "./dom";
import { loadMedia, loadUrl } from "./media";
import { isLoaded } from "./photo-motion";
import type { Photo } from "./store";

const keyOf = ({ id, editVersion = 0 }: Photo) => `${id}:${editVersion}`;

/**
 * Loads the photos next to the current one, so that they are there when somebody moves on. It keeps the
 * image elements themselves: photos may not be stored by the browser, so another element would load them again.
 */
export function createPreviews() {
  const images = new Map<string, HTMLImageElement>();

  async function load(photo: Photo, image: HTMLImageElement): Promise<void> {
    const drop = () => { if (images.get(keyOf(photo)) === image && !image.isConnected) images.delete(keyOf(photo)); };
    try {
      const url = photo.media ? await photo.media("preview") : photo.url;
      // By now the viewer may show the photo by itself.
      if (images.get(keyOf(photo)) !== image) return;
      image.onerror = drop;
      image.src = url;
    } catch {
      // The viewer tries again, and says what is wrong, once somebody looks at the photo.
      drop();
    }
  }

  return {
    /** An image element for the photo, and whether its preview is loaded or on its way. */
    take(photo: Photo, failed: (message: string) => void): { image: HTMLImageElement; isLoading: boolean } {
      const known = images.get(keyOf(photo));
      if (known?.src && (isLoaded(known) || !known.complete)) {
        for (const animation of known.getAnimations()) animation.cancel();
        known.removeAttribute("aria-hidden");
        known.removeAttribute("style");
        known.onerror = () => {
          if (!known.isConnected) return;
          if (photo.media) void loadMedia(known, photo.media, "preview", failed, true);
          else loadUrl(known, photo.url, failed);
        };
        return { image: known, isLoading: true };
      }
      const image = el("img");
      images.set(keyOf(photo), image);
      return { image, isLoading: false };
    },

    /** Loads these photos and forgets all others but the current one. */
    prepare(current: Photo, neighbours: readonly Photo[]): void {
      const wanted = new Map([current, ...neighbours].map((photo) => [keyOf(photo), photo]));
      for (const key of images.keys()) if (!wanted.has(key)) images.delete(key);
      const { connection } = navigator as Navigator & { connection?: { saveData?: boolean } };
      if (connection?.saveData) return;
      for (const [key, photo] of wanted) {
        if (images.has(key) || photo === current) continue;
        const image = el("img");
        images.set(key, image);
        void load(photo, image);
      }
    },

    clear: () => images.clear(),
  };
}
