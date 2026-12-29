import { albumRow, albumTile } from "./albums-view";
import { centeredCover, dragCover, frameCover } from "./cover-framing";
import type { CoverAdjustment, CoverFocus } from "./cover-framing";
import { el } from "./dom";
import { createFeaturedAlbum } from "./featured-album";
import { field, segmented, submitForm } from "./forms";
import { loadMedia } from "./media";
import type { Album } from "./store";

export function coverAdjustment({ album, load, save, onSaved, onFailure }: {
  album: Album;
  load: () => Promise<CoverAdjustment>;
  save: (basedOn: CoverAdjustment, focus: CoverFocus | null) => Promise<void>;
  onSaved: () => void;
  onFailure: (message: string) => void;
}): HTMLDialogElement {
  let basedOn: CoverAdjustment | undefined;
  let focus: CoverFocus = centeredCover;
  let automatic = false;
  let dirty = false;
  let saving = false;
  let loaded = 0;
  let failedCover = false;
  const images: HTMLImageElement[] = [];
  const heading = el("h2", { id: "cover-adjustment-heading" }, "Adjust cover");
  const message = el("p", { id: "cover-adjustment-help" },
    "Drag the photo, use arrow keys (Shift for larger steps), or adjust the sliders. One position is shared by all cover shapes. The original photo is unchanged.");
  const error = el("p", { className: "form-error", role: "alert" });
  const status = el("p", { role: "status" }, "Loading cover…");
  const x = el("input", { type: "range", min: "0", max: "100", step: "1", value: "50",
    oninput: () => change({ x: Number(x.value) / 100, y: focus.y }) });
  const y = el("input", { type: "range", min: "0", max: "100", step: "1", value: "50",
    oninput: () => change({ x: focus.x, y: Number(y.value) / 100 }) });
  const reset = el("button", { type: "button", className: "button", onclick: () => {
    if (!basedOn) return;
    automatic = true;
    dirty = true;
    focus = basedOn.automatic;
    refresh();
  } }, "Reset to automatic");
  const cancel = el("button", { type: "button", className: "button", onclick: () => dialog.close() }, "Cancel");
  const confirm = el("button", { type: "submit", className: "button primary", disabled: true }, "Save");
  const controls = el("fieldset", { disabled: true }, field("Horizontal position", x), field("Vertical position", y), reset);

  function refresh(): void {
    x.value = String(focus.x * 100);
    y.value = String(focus.y * 100);
    for (const image of images) frameCover(image, focus);
    status.textContent = automatic ? "Automatic position (face-region hint or centered default)."
      : "Custom cover position";
  }
  function change(next: CoverFocus): void {
    if (!basedOn || saving || !loaded) return;
    focus = next;
    dirty = true;
    automatic = false;
    refresh();
  }
  function cover(): HTMLImageElement {
    const image = el("img", { className: "album-cover", alt: "", draggable: false,
      onload: () => {
        loaded++;
        if (basedOn && !saving && !failedCover) confirm.disabled = controls.disabled = false;
      } });
    images.push(image);
    return image;
  }
  function adjustable(element: HTMLElement, name: string): HTMLElement {
    element.setAttribute("aria-hidden", "true");
    const surface = el("div", { className: "cover-positioning", tabIndex: 0 }, element);
    surface.setAttribute("role", "group");
    surface.setAttribute("aria-label", `${name} positioning`);
    surface.setAttribute("aria-describedby", message.id);
    surface.onkeydown = (event) => {
      if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
      event.preventDefault();
      const step = event.shiftKey ? 0.1 : 0.01;
      const clamp = (n: number) => Math.max(0, Math.min(1, n));
      change({ x: clamp(focus.x + (event.key === "ArrowRight" ? step : event.key === "ArrowLeft" ? -step : 0)),
        y: clamp(focus.y + (event.key === "ArrowDown" ? step : event.key === "ArrowUp" ? -step : 0)) });
    };
    let drag: { id: number; x: number; y: number; focus: CoverFocus; image: HTMLImageElement } | undefined;
    surface.onpointerdown = (event) => {
      if (event.button !== 0 || !basedOn || saving || !loaded) return;
      const image = surface.querySelector<HTMLImageElement>("img");
      if (!image?.naturalWidth) return;
      event.preventDefault();
      surface.focus({ preventScroll: true });
      surface.setPointerCapture(event.pointerId);
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, focus, image };
    };
    surface.onpointermove = (event) => {
      if (!drag || drag.id !== event.pointerId) return;
      change(dragCover(drag.focus, event.clientX - drag.x, event.clientY - drag.y,
        { width: drag.image.naturalWidth, height: drag.image.naturalHeight },
        { width: drag.image.clientWidth, height: drag.image.clientHeight }));
    };
    surface.onpointerup = surface.onpointercancel = surface.onlostpointercapture = () => { drag = undefined; };
    for (const button of element.querySelectorAll("button")) button.tabIndex = -1;
    if (element instanceof HTMLButtonElement) element.tabIndex = -1;
    return surface;
  }
  const tile = adjustable(albumTile(album, cover(), () => {}), "Card");
  const row = adjustable(albumRow(album, cover(), () => {}), "List");
  const featured = createFeaturedAlbum({ featured: () => album, cover, onOpen: () => {}, onRemove: () => {}, onRetry: async () => true });
  const banner = adjustable(featured.element, "Featured banner");
  const hover = el("input", { type: "checkbox", onchange: () => previews.classList.toggle("is-hovered", hover.checked) });
  const cardPanel = el("div", { className: "cover-adjustment-card" }, tile);
  const panels = { card: cardPanel, banner, list: row };
  banner.hidden = row.hidden = true;
  const previews = el("div", { className: "cover-adjustment-previews" },
    segmented("Preview", [["card", "Card"], ["banner", "Featured banner"], ["list", "List"]], "card",
      (chosen) => { for (const [name, panel] of Object.entries(panels)) panel.hidden = chosen !== name; }),
    cardPanel, banner, row,
    el("label", {}, hover, " Preview card/list hover zoom"));
  const dialog = el("dialog", {
    className: "dialog cover-adjustment",
    oncancel: (event) => { if (saving) event.preventDefault(); },
    onclose: () => dialog.remove(),
  }, el("form", { onsubmit: async (event) => {
    event.preventDefault();
    if (!basedOn || confirm.disabled || saving) return;
    if (!dirty) { dialog.close(); return; }
    saving = true;
    controls.disabled = confirm.disabled = cancel.disabled = true;
    confirm.textContent = "Saving…";
    const snapshot = basedOn;
    await submitForm(error, {}, async () => {
      try { await save(snapshot, automatic ? null : focus); }
      catch (reason) {
        if (!dialog.isConnected) onFailure(`Cover positioning was not saved. ${reason instanceof Error ? reason.message : "Please retry."}`);
        throw reason;
      }
      dialog.close();
      onSaved();
    });
    saving = false;
    controls.disabled = confirm.disabled = cancel.disabled = false;
    confirm.textContent = "Save";
  } }, heading, message,
  el("p", { className: "muted" }, "Reset uses currently confirmed face regions, not subject detection. Some crops cannot show everyone. Editing or replacing the cover resets its position."),
  error, status, previews, controls, el("div", { className: "form-actions" }, cancel, confirm)));
  dialog.setAttribute("aria-labelledby", heading.id);
  void (async () => {
    try {
      basedOn = await load();
      if (!dialog.isConnected) return;
      // The selected cover may have changed since the page was loaded. Never preview another photo against this save token.
      if (basedOn.photoId !== (album.coverPhotoId ?? album.photos[0]?.id)) throw new Error("The cover changed. Reopen this album before adjusting it.");
      focus = basedOn.framing;
      automatic = basedOn.framing.mode === "automatic";
      refresh();
      const photo = album.photos.find(({ id }) => id === basedOn!.photoId);
      if (photo && (photo.editVersion ?? 0) !== basedOn.editVersion) throw new Error("The photo was edited. Reopen this album before adjusting its cover.");
      const link = album.cover ?? photo?.media;
      const failed = () => {
        failedCover = true;
        controls.disabled = confirm.disabled = true;
        error.textContent = "The cover could not be loaded. Close this dialog and try again.";
      };
      for (const image of images) {
        if (link) void loadMedia(image, link, "preview", failed);
        else if (photo?.url) { image.onerror = failed; image.src = photo.url; }
        else failed();
      }
    } catch (reason) {
      error.textContent = reason instanceof Error ? reason.message : "Cover positioning could not be loaded.";
      status.textContent = "";
    }
  })();
  return dialog;
}
