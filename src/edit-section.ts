import { el } from "./dom";
import { previewSide } from "./photo-edit";
import type { Photo } from "./store";

interface EditSectionOptions {
  current: () => Photo | undefined;
  /** Asks for confirmation and calls the callback once the photo is reverted. Omitted where the user may not edit. */
  onRevert?: (photo: Photo, onReverted: () => void) => void;
  onReverted: () => void;
}

const extensions: Readonly<Record<string, string>> = { "image/webp": "webp", "image/png": "png", "image/jpeg": "jpg" };
const loadingTime = 180_000;

async function read(photo: Photo, variant: "original" | "preview"): Promise<Blob> {
  const { media } = photo;
  if (!media && variant === "original" && photo.file) return photo.file;
  const get = async (refresh: boolean) =>
    fetch(media ? await media(variant, refresh) : photo.url, { signal: AbortSignal.timeout(loadingTime), credentials: "omit" });
  let response = await get(false);
  if (!response.ok && media) response = await get(true);
  if (!response.ok) throw new Error("The photo could not be downloaded.");
  return response.blob();
}

function saveFile(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  el("a", { href: url, download: name }).click();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** The part of the photo information that says that a photo was edited, and leads back to the original. */
export function createEditSection(options: EditSectionOptions) {
  let shownId = "";
  let loading = false;
  const error = el("p", { className: "form-error" });
  error.setAttribute("role", "alert");

  const editedButton = el("button", { type: "button", className: "button", onclick: () => void download(editedButton, "preview") }, "Download edited version");
  const originalButton = el("button", { type: "button", className: "button", onclick: () => void download(originalButton, "original") }, "Download original");
  const revertButton = el("button", {
    type: "button", className: "button",
    onclick: () => {
      const photo = options.current();
      if (photo) options.onRevert?.(photo, options.onReverted);
    },
  }, "Revert to original");

  async function download(button: HTMLButtonElement, variant: "original" | "preview"): Promise<void> {
    const photo = options.current();
    if (loading || !photo) return;
    loading = true;
    const label = button.textContent;
    button.textContent = "Downloading…";
    button.setAttribute("aria-disabled", "true");
    error.textContent = "";
    try {
      const file = await read(photo, variant);
      const name = variant === "original" ? photo.name
        : `${photo.name.replace(/\.[^.]+$/, "")} (edited).${extensions[file.type] ?? "webp"}`;
      saveFile(file, name);
    } catch (reason) {
      if (shownId === photo.id) {
        error.textContent = reason instanceof DOMException && reason.name === "TimeoutError" ? "The download took too long. Try again."
          : reason instanceof Error ? reason.message : "The photo could not be downloaded.";
      }
    }
    loading = false;
    button.textContent = label;
    button.removeAttribute("aria-disabled");
  }

  const element = el("section", { className: "viewer-edit", hidden: true },
    el("h3", {}, "Edited"),
    el("p", {}, "Everyone in the album sees the edited version. The original is kept."),
    el("div", { className: "description-actions" }, editedButton, originalButton, revertButton),
    error,
    el("p", { className: "muted" }, `The edited version is up to ${previewSide} pixels long. ZIP downloads contain originals.`));

  return {
    element,
    show(photo: Photo): void {
      element.hidden = !photo.edit;
      revertButton.hidden = !options.onRevert || !photo.canDescribe;
      if (photo.id !== shownId) error.textContent = "";
      shownId = photo.id;
    },
  };
}
