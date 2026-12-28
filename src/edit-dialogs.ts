import { el } from "./dom";
import { submitForm } from "./forms";
import { createPhotoEditor } from "./photo-editor";
import type { PhotoEdit } from "./photo-edit";
import { EditConflict } from "./store";
import type { GalleryStore, Photo } from "./store";

interface EditDialogOptions {
  store: GalleryStore;
  /** Pictures that only this page has; replaced ones leave it. */
  photoUrls: Set<string>;
  openDialog: (dialog: HTMLDialogElement) => void;
  onChange: (albumId: string) => void;
  /** A change failed after somebody had left its dialog. */
  onFailure: (message: string) => void;
}

/** Edits photos and takes edits back. */
export function createEditDialogs({ store, photoUrls, openDialog, onChange, onFailure }: EditDialogOptions) {
  async function save(albumId: string, photo: Photo, edit: PhotoEdit | null): Promise<Photo> {
    const saved = await store.editPhoto(albumId, photo.id, edit, photo.editVersion ?? 0);
    if (saved.url !== photo.url) {
      if (saved.edit) photoUrls.add(saved.url);
      if (photo.edit && photoUrls.delete(photo.url)) URL.revokeObjectURL(photo.url);
    }
    return saved;
  }

  /** Going back in the browser takes the dialog away while it is saving, so then the page has to hear how that ended. */
  async function follow(dialog: HTMLDialogElement, albumId: string, photo: Photo, edit: PhotoEdit | null): Promise<Photo> {
    try {
      const saved = await save(albumId, photo, edit);
      if (!dialog.isConnected) onChange(albumId);
      return saved;
    } catch (reason) {
      if (!dialog.isConnected) {
        const isConflict = reason instanceof EditConflict;
        if (isConflict) onChange(albumId);
        onFailure(`The change to "${photo.name}" was not saved. ${isConflict ? "Someone else changed the photo in the meantime."
          : reason instanceof Error && reason.name !== "TimeoutError" ? reason.message : "Saving took too long."}`);
      }
      throw reason;
    }
  }

  function revertDialog(albumId: string, shown: Photo, onReverted: () => void): HTMLDialogElement {
    let photo = shown;
    const error = el("p", { className: "form-error" });
    error.setAttribute("role", "alert");
    const heading = el("h2", { id: "revert-dialog-heading" }, "Revert to original?");
    const message = el("p", { id: "revert-dialog-message" },
      `Everyone in the album will see "${photo.name}" as it was before it was edited. The edit cannot be brought back.`);
    const cancel = el("button", { type: "button", className: "button", autofocus: true, onclick: () => dialog.close() }, "Cancel");
    const confirm = el("button", { type: "submit", className: "button primary" }, "Revert to original");
    const dialog = el("dialog", {
      className: "dialog",
      oncancel: (event) => { if (confirm.disabled) event.preventDefault(); },
      onclose: () => {
        dialog.remove();
        if (photo === shown) return;
        onChange(albumId);
        onReverted();
      },
    }, el("form", {
      onsubmit: async (event) => {
        event.preventDefault();
        if (confirm.disabled) return;
        confirm.disabled = cancel.disabled = true;
        confirm.textContent = "Reverting…";
        await submitForm(error, {}, async () => {
          try {
            photo = await follow(dialog, albumId, photo, null);
          } catch (reason) {
            if (!(reason instanceof EditConflict)) throw reason;
            photo = reason.latest;
            if (photo.edit) throw new Error("Someone else edited this photo in the meantime. Revert again to remove their edit too.");
          }
          dialog.close();
        });
        confirm.disabled = cancel.disabled = false;
        confirm.textContent = "Revert to original";
      },
    }, heading, message, error, el("div", { className: "form-actions" }, cancel, confirm)));
    dialog.setAttribute("aria-labelledby", heading.id);
    dialog.setAttribute("aria-describedby", message.id);
    return dialog;
  }

  return {
    /** What the photo viewer needs, or nothing where the service cannot edit photos. */
    of(albumId: string) {
      if (!store.album(albumId)?.editPhotos) return {};
      return {
        onEdit: (photo: Photo, onEdited: () => void) => {
          const dialog = createPhotoEditor({
            photo,
            save: (latest, edit) => follow(dialog, albumId, latest, edit),
            onClose: (changed) => {
              if (changed) onChange(albumId);
              onEdited();
            },
          });
          openDialog(dialog);
        },
        onRevert: (photo: Photo, onReverted: () => void) => openDialog(revertDialog(albumId, photo, onReverted)),
      };
    },
  };
}
