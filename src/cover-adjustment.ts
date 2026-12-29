import { albumRow, albumTile } from "./albums-view";
import { centeredCover, coverMedia, dragCover, fitCover, frameCover, minimumZoom } from "./cover-framing";
import type { CoverAdjustment, CoverFocus } from "./cover-framing";
import { el } from "./dom";
import { createFeaturedAlbum } from "./featured-album";
import { field, segmented, submitForm } from "./forms";
import { icon } from "./icons";
import { loadMedia } from "./media";
import { albumDate } from "./photo-dates";
import type { Album } from "./store";

export function coverAdjustment({ album, featured: isFeatured = false, load, save, onSaved, onFailure }: {
  album: Album;
  featured?: boolean;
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
  const previewNames = [["card", "Card"], ["timeline", "Timeline card"], ["banner", "Featured banner"], ["list", "List"]] as const;
  let preview: typeof previewNames[number][0] = isFeatured ? "banner" : "card";
  const images: HTMLImageElement[] = [];
  const heading = el("h2", { id: "cover-adjustment-heading" }, "Adjust cover");
  const message = el("p", { id: "cover-adjustment-help" },
    "Drag the photo or use arrow keys to move it (Shift for larger steps). Zoom out to reveal more; blurred colors fill the gaps. Previews match All albums. Changes apply to every layout, not the original photo.");
  const error = el("p", { className: "form-error", role: "alert" });
  const status = el("p", { role: "status" }, "Loading cover…");
  const x = el("input", { type: "range", min: "-100", max: "200", step: "1", value: "50",
    oninput: () => change({ ...focus, x: Number(x.value) / 100 }) });
  const y = el("input", { type: "range", min: "-100", max: "200", step: "1", value: "50",
    oninput: () => change({ ...focus, y: Number(y.value) / 100 }) });
  const zoom = el("input", { type: "range", min: String(minimumZoom * 100), max: "300", step: "1", value: "100",
    oninput: () => changeZoom(Number(zoom.value) / 100) });
  const zoomValue = el("output", {}, "100%");
  const zoomOut = el("button", { type: "button", className: "button icon-button", title: "Zoom out",
    onclick: () => changeZoom((focus.zoom ?? 1) - 0.1) }, icon("minus"));
  const zoomIn = el("button", { type: "button", className: "button icon-button", title: "Zoom in",
    onclick: () => changeZoom((focus.zoom ?? 1) + 0.1) }, icon("plus"));
  zoomOut.setAttribute("aria-label", "Zoom out");
  zoomIn.setAttribute("aria-label", "Zoom in");
  const fit = el("button", { type: "button", className: "button", onclick: fitPhoto }, "Fit whole photo");
  const reset = el("button", { type: "button", className: "button", onclick: () => {
    if (!basedOn) return;
    automatic = true;
    dirty = true;
    focus = basedOn.automatic;
    refresh();
  } }, "Reset to automatic");
  const cancel = el("button", { type: "button", className: "button", onclick: () => dialog.close() }, "Cancel");
  const confirm = el("button", { type: "submit", className: "button primary", disabled: true }, "Save");
  const controls = el("fieldset", { disabled: true },
    field("Zoom", zoom), el("div", { className: "cover-zoom-actions" }, zoomOut, zoomValue, zoomIn, fit), status,
    field("Horizontal position", x), field("Vertical position", y), reset);

  function refresh(): void {
    x.value = String(focus.x * 100);
    y.value = String(focus.y * 100);
    zoom.value = String((focus.zoom ?? 1) * 100);
    zoomValue.value = `${Math.round((focus.zoom ?? 1) * 100)}%`;
    zoomOut.disabled = (focus.zoom ?? 1) <= minimumZoom;
    zoomIn.disabled = (focus.zoom ?? 1) >= 3;
    for (const image of images) frameCover(image, focus);
    status.textContent = automatic ? "Automatic position (face-region hint or centered default)."
      : "Custom cover position";
  }
  function changeZoom(value: number): void {
    change({ ...focus, zoom: Math.max(minimumZoom, Math.min(3, Math.round(value * 100) / 100)) });
  }
  function change(next: CoverFocus): void {
    if (!basedOn || saving || !loaded || failedCover) return;
    focus = { x: next.x, y: next.y, ...(next.zoom !== undefined && { zoom: next.zoom }) };
    dirty = true;
    automatic = false;
    refresh();
  }
  /** One zoom serves every layout, so the photo is fitted to the preview being looked at. */
  function fitPhoto(): void {
    const image = panels[preview].querySelector<HTMLImageElement>("img.album-cover");
    // Exact size: whole pixels are too coarse for the small previews.
    const frame = image?.parentElement?.getBoundingClientRect();
    if (!image?.naturalWidth || !frame?.width || !frame.height) return;
    const fitted = fitCover({ width: image.naturalWidth, height: image.naturalHeight }, frame);
    change(fitted.focus);
    const name = previewNames.find(([value]) => value === preview)![1];
    status.textContent = fitted.whole ? `The whole photo fits the ${name} preview. Other layouts may still crop it.`
      : `The whole photo cannot fit the ${name} preview. It is zoomed out as far as possible.`;
  }
  function cover(): HTMLElement {
    const image = el("img", { className: "album-cover", alt: "", draggable: false,
      onload: () => {
        loaded++;
        if (basedOn && !saving && !failedCover) confirm.disabled = controls.disabled = false;
      } });
    images.push(image);
    return coverMedia(image);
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
      const image = surface.querySelector<HTMLImageElement>("img");
      if (!image?.naturalWidth) return;
      const frame = image.parentElement;
      if (!frame) return;
      const step = (event.shiftKey ? 0.1 : 0.01) * Math.min(frame.clientWidth, frame.clientHeight);
      change(dragCover(focus,
        event.key === "ArrowRight" ? step : event.key === "ArrowLeft" ? -step : 0,
        event.key === "ArrowDown" ? step : event.key === "ArrowUp" ? -step : 0,
        { width: image.naturalWidth, height: image.naturalHeight },
        { width: frame.clientWidth, height: frame.clientHeight }));
    };
    let drag: { id: number; x: number; y: number; focus: CoverFocus; image: HTMLImageElement; frame: HTMLElement; scale: number } | undefined;
    surface.onpointerdown = (event) => {
      if (event.button !== 0 || !basedOn || saving || !loaded) return;
      const image = surface.querySelector<HTMLImageElement>("img");
      if (!image?.naturalWidth) return;
      const frame = image.parentElement;
      if (!frame) return;
      event.preventDefault();
      surface.focus({ preventScroll: true });
      surface.setPointerCapture(event.pointerId);
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, focus, image, frame,
        scale: surface.getBoundingClientRect().width / surface.offsetWidth };
    };
    surface.onpointermove = (event) => {
      if (!drag || drag.id !== event.pointerId) return;
      change(dragCover(drag.focus, (event.clientX - drag.x) / drag.scale, (event.clientY - drag.y) / drag.scale,
        { width: drag.image.naturalWidth, height: drag.image.naturalHeight },
        { width: drag.frame.clientWidth, height: drag.frame.clientHeight }));
    };
    surface.onpointerup = surface.onpointercancel = surface.onlostpointercapture = () => { drag = undefined; };
    for (const button of element.querySelectorAll("button")) button.tabIndex = -1;
    if (element instanceof HTMLButtonElement) element.tabIndex = -1;
    return surface;
  }
  const collectionRole = album.role === "Admin" ? null : album.role;
  const tile = adjustable(albumTile(album, cover(), () => {}, collectionRole), "Card");
  const timelineTile = adjustable(albumTile(album, cover(), () => {}, collectionRole), "Timeline card");
  const row = adjustable(albumRow(album, cover(), () => {}, collectionRole), "List");
  const featured = createFeaturedAlbum({ featured: () => album, cover, onOpen: () => {}, onRemove: () => {}, onRetry: async () => true });
  const banner = adjustable(featured.element, "Featured banner");
  const hover = el("button", { type: "button", className: "button icon-button cover-hover-preview",
    title: "Hold to preview hover zoom",
    onpointerdown: (event) => {
      if (event.button !== 0) return;
      hover.setPointerCapture(event.pointerId);
      previewHover(true);
    },
    onpointerup: () => previewHover(false),
    onpointercancel: () => previewHover(false),
    onlostpointercapture: () => previewHover(false),
    onblur: () => previewHover(false),
    onkeydown: (event) => {
      if (event.key !== " " && event.key !== "Enter") return;
      event.preventDefault();
      previewHover(true);
    },
    onkeyup: (event) => {
      if (event.key !== " " && event.key !== "Enter") return;
      event.preventDefault();
      previewHover(false);
    },
    oncontextmenu: (event) => event.preventDefault(),
  }, icon("original"));
  hover.setAttribute("aria-label", "Hold to preview hover zoom");
  hover.setAttribute("aria-pressed", "false");
  function previewHover(pressed: boolean): void {
    previews.classList.toggle("is-hovered", pressed);
    hover.setAttribute("aria-pressed", String(pressed));
  }
  function cardPreview(surface: HTMLElement, timeline = false) {
    const track = el("li");
    const grid = el("ul", { className: "album-grid" }, track);
    const sizing = el("div", { className: "album-results cover-adjustment-sizing" },
      timeline ? el("section", { className: `timeline-period${albumDate(album) ? "" : " is-undated"}` }, el("h2"), grid) : grid);
    sizing.setAttribute("aria-hidden", "true");
    const panel = el("div", { className: timeline ? "cover-adjustment-timeline" : "cover-adjustment-card" }, sizing, surface);
    return { panel, resize(width: number, available: number): void {
      if (panel.hidden) return;
      sizing.style.width = `${width}px`;
      const cardWidth = Number.parseFloat(getComputedStyle(track).width);
      if (!cardWidth) return;
      panel.style.width = `${cardWidth}px`;
      panel.style.zoom = String(Math.min(1, available / cardWidth));
    } };
  }
  const cardPreviewer = cardPreview(tile);
  const timelinePreviewer = cardPreview(timelineTile, true);
  const cardPanel = cardPreviewer.panel;
  const panels = { card: cardPanel, timeline: timelinePreviewer.panel, banner, list: row };
  cardPanel.hidden = isFeatured;
  banner.hidden = !isFeatured;
  row.hidden = timelinePreviewer.panel.hidden = true;
  const previewImage = el("div", { className: "cover-adjustment-image" }, ...Object.values(panels));
  const stage = el("div", { className: `cover-adjustment-stage${isFeatured ? "" : " is-card"}` }, previewImage, hover);
  hover.hidden = isFeatured;
  function sizePreviews(): void {
    const width = document.querySelector<HTMLElement>(".gallery-content")?.clientWidth;
    if (!width || !previewImage.clientWidth) return;
    // Lay out at the collection's width, then scale the whole preview without changing its crop.
    banner.style.width = `${width}px`;
    banner.style.zoom = String(Math.min(1, previewImage.clientWidth / width));
    cardPreviewer.resize(width, previewImage.clientWidth);
    timelinePreviewer.resize(width, previewImage.clientWidth);
  }
  const sizing = new ResizeObserver(sizePreviews);
  const events = new AbortController();
  window.addEventListener("blur", () => previewHover(false), { signal: events.signal });
  const previews = el("div", { className: "cover-adjustment-previews" },
    segmented("Preview", previewNames, preview,
      (chosen) => {
        preview = chosen;
        previewHover(false);
        hover.hidden = chosen === "banner";
        stage.classList.toggle("is-card", chosen === "card" || chosen === "timeline");
        for (const [name, panel] of Object.entries(panels)) panel.hidden = chosen !== name;
        sizePreviews();
      }),
    stage);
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
  } }, heading, message, error, previews, controls,
  el("p", { className: "muted" }, "Reset uses currently confirmed face regions, not subject detection. Some crops cannot show everyone. Editing or replacing the cover resets its position."),
  el("div", { className: "form-actions" }, cancel, confirm)));
  dialog.setAttribute("aria-labelledby", heading.id);
  dialog.addEventListener("close", () => { sizing.disconnect(); events.abort(); });
  sizing.observe(previewImage);
  const collection = document.querySelector<HTMLElement>(".gallery-content");
  if (collection) sizing.observe(collection);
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
