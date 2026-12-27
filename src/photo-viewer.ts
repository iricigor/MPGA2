import { el } from "./dom";
import { loadMedia } from "./media";
import { formatBytes, readMetadata } from "./photo-properties";
import type { Property } from "./photo-properties";
import type { Photo } from "./store";

interface ViewerOptions {
  /** Read on every step, so photos added while the viewer is open are included. */
  photos: () => readonly Photo[];
  photoId: string;
  coverId: () => string | undefined;
  /** Omitted when the user may not change the album cover. */
  onSetCover?: (photoId: string) => Promise<void>;
  onShow: (photoId: string) => void;
  /** Asks for confirmation and calls `onDeleted` once the photo has left `photos`. */
  onDelete: (photo: Photo, onDeleted: () => void) => void;
  onClose: () => void;
}

/** Creates a dialog that fills the window with one photo at a time. */
export function createPhotoViewer(options: ViewerOptions): HTMLDialogElement {
  let photoId = options.photoId;
  let latestRead = 0;

  const caption = el("p", { className: "viewer-caption" });
  caption.setAttribute("aria-live", "polite");
  let image = el("img", { className: "viewer-image" });
  const original = el("button", {
    type: "button", className: "viewer-button", hidden: true,
  }, "View original");
  let savingCover = false;
  const coverStatus = el("p", { className: "viewer-cover", role: "status" });
  const coverButton = el("button", {
    type: "button", className: "viewer-button",
    onclick: () => void setCover(),
  }, "Set as album cover");
  const properties = el("aside", { className: "viewer-properties", hidden: true });
  properties.setAttribute("aria-label", "Photo properties");

  const propertiesButton = el(
    "button",
    {
      type: "button",
      className: "viewer-button",
      onclick: () => {
        properties.hidden = !properties.hidden;
        propertiesButton.setAttribute(
          "aria-expanded",
          String(!properties.hidden),
        );
        void showProperties();
      },
    },
    "Properties",
  );
  propertiesButton.setAttribute("aria-expanded", "false");

  const deleteButton = el("button", {
    type: "button", className: "viewer-button", hidden: true,
    onclick: () => {
      const before = options.photos();
      const index = before.findIndex((photo) => photo.id === photoId);
      if (!before[index]) return;
      options.onDelete(before[index], () => {
        if (!dialog.open) return;
        if (photoId !== before[index].id) {
          show();
          return;
        }
        const remaining = new Set(options.photos().map((photo) => photo.id));
        const target = [...before.slice(index + 1), ...before.slice(0, index).reverse()]
          .find((photo) => remaining.has(photo.id));
        if (!target) {
          dialog.close();
          return;
        }
        photoId = target.id;
        show();
        options.onShow(photoId);
        if (deleteButton.hidden) closeButton.focus();
      });
    },
  }, "Delete photo");

  const closeButton = el(
    "button",
    {
      type: "button",
      className: "viewer-button",
      autofocus: true,
      onclick: () => dialog.close(),
    },
    "Close",
  );

  function stepButton(label: string, symbol: string, step: number) {
    const button = el(
      "button",
      {
        type: "button",
        className: "viewer-button viewer-step",
        onclick: () => move(step),
      },
      symbol,
    );
    button.setAttribute("aria-label", label);
    return button;
  }
  const previous = stepButton("Previous photo", "‹", -1);
  const next = stepButton("Next photo", "›", 1);

  function showCover(error = ""): void {
    const isCover = photoId === options.coverId();
    coverStatus.textContent = error || (isCover ? "Album cover" : "");
    coverStatus.classList.toggle("is-error", Boolean(error));
    const hide = !options.onSetCover || isCover;
    // Hiding a focused button would drop focus and stop the arrow keys working.
    if (hide && document.activeElement === coverButton) propertiesButton.focus();
    coverButton.hidden = hide;
  }

  async function setCover(): Promise<void> {
    const photo = options.photos().find(({ id }) => id === photoId);
    if (savingCover || !photo || !options.onSetCover) return;
    savingCover = true;
    coverButton.setAttribute("aria-disabled", "true");
    let error = "";
    try {
      await options.onSetCover(photo.id);
    } catch (reason) {
      error = `${photo.name} was not set as the album cover. ${reason instanceof Error ? reason.message : "Please retry."}`;
    }
    savingCover = false;
    coverButton.removeAttribute("aria-disabled");
    showCover(error);
  }

  function show(fullSize = false): void {
    const photos = options.photos();
    const index = photos.findIndex((photo) => photo.id === photoId);
    const photo = photos[index];
    if (!photo) {
      return;
    }
    const nextImage = el("img", { className: "viewer-image", alt: photo.name });
    image.replaceWith(nextImage);
    image = nextImage;
    caption.textContent = `${photo.name} (${index + 1} of ${photos.length})`;
    original.hidden = !photo.media;
    deleteButton.hidden = !photo.canDelete;
    if (photo.contentType === "image/heic" && photo.media) {
      const link = photo.media;
      original.textContent = "Download original";
      original.onclick = async () => {
        try {
          const url = await link("original");
          if (image === nextImage && dialog.open) window.location.assign(url);
        } catch (error) {
          if (image === nextImage) caption.textContent = error instanceof Error ? error.message : "Photo access failed.";
        }
      };
    } else {
      original.textContent = fullSize ? "View preview" : "View original";
      original.onclick = () => show(!fullSize);
    }
    if (photo.media) {
      void loadMedia(image, photo.media, fullSize ? "original" : "preview", (message) => {
        caption.textContent = `${photo.name} · ${message}`;
      });
    } else image.src = photo.url;
    previous.hidden = next.hidden = photos.length < 2;
    showCover();
    void showProperties();
  }

  function move(step: number): void {
    const photos = options.photos();
    const index = photos.findIndex((photo) => photo.id === photoId);
    const target = photos[(index + step + photos.length) % photos.length];
    if (target && target.id !== photoId) {
      photoId = target.id;
      show();
      options.onShow(photoId);
    }
  }

  async function showProperties(): Promise<void> {
    const photo = options.photos().find(({ id }) => id === photoId);
    if (properties.hidden || !photo) {
      return;
    }
    const read = ++latestRead;
    properties.replaceChildren(el("p", {}, "Reading properties…"));
    if (photo.loadProperties) {
      try {
        const rows = await photo.loadProperties();
        if (read !== latestRead || properties.hidden) return;
        renderProperties(rows);
      } catch (reason) {
        if (read !== latestRead || properties.hidden) return;
        properties.replaceChildren(el("p", { role: "alert" },
          reason instanceof Error ? reason.message : "Photo properties could not be loaded."));
      }
      return;
    }
    if (!photo.file) {
      properties.replaceChildren(el("p", { role: "alert" }, "Photo properties are unavailable."));
      return;
    }
    const [dimensions, metadata] = await Promise.all([
      image.decode().then(
        () => `${image.naturalWidth} × ${image.naturalHeight} pixels`,
        () => "",
      ),
      readMetadata(photo.file).catch(() => undefined),
    ]);
    if (read !== latestRead) {
      return;
    }

    const rows: Property[] = [
      ["File name", photo.name],
      ["Type", photo.file.type],
      ["Size", formatBytes(photo.file.size)],
    ];
    if (dimensions) {
      rows.push(["Dimensions", dimensions]);
    }
    rows.push(...(metadata ?? []));

    renderProperties(rows);
    if (!metadata) {
      properties.append(
        el("p", {}, "Camera and location details could not be read."),
      );
    } else if (metadata.length === 0) {
      properties.append(
        el("p", {}, "This file has no camera or location details."),
      );
    }
  }

  function renderProperties(rows: readonly Property[]): void {
    properties.replaceChildren(
      el("h2", {}, "Properties"),
      el(
        "dl",
        {},
        ...rows.flatMap(([label, value]) => [
          el("dt", {}, label),
          el("dd", {}, value),
        ]),
      ),
    );
  }

  const dialog = el(
    "dialog",
    {
      className: "viewer",
      onclose: options.onClose,
      onkeydown: (event) => {
        // Alt+Arrow is the browser's own Back and Forward shortcut.
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
          return;
        }
        if (event.key === "ArrowLeft") {
          move(-1);
        } else if (event.key === "ArrowRight") {
          move(1);
        }
      },
    },
    el(
      "div",
      { className: "viewer-bar" },
      caption,
      coverStatus,
      coverButton,
      original,
      propertiesButton,
      deleteButton,
      closeButton,
    ),
    el(
      "div",
      { className: "viewer-body" },
      el("div", { className: "viewer-stage" }, previous, image, next),
      properties,
    ),
  );
  dialog.setAttribute("aria-label", "Photo viewer");
  show();
  return dialog;
}
