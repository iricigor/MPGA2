import { createDescriptionPanel } from "./description-panel";
import { el } from "./dom";
import { createEditSection } from "./edit-section";
import type { FacePanel } from "./face-panel";
import { icon } from "./icons";
import type { IconName } from "./icons";
import { loadMedia, loadUrl } from "./media";
import { createNearbyDetails } from "./nearby-details";
import { dateSources, formatDate } from "./photo-dates";
import type { BestDate } from "./photo-dates";
import { createDeparture, createPhotoMotion, isLoaded } from "./photo-motion";
import { createPreviews } from "./photo-previews";
import { formatBytes, readMetadata } from "./photo-properties";
import type { Property } from "./photo-properties";
import { photoName } from "./photo-tile";
import { preference } from "./preferences";
import { createSlideshow } from "./slideshow";
import type { Description, Photo } from "./store";
import { uploadDetails } from "./uploader";
import { createViewerStrip } from "./viewer-strip";

interface ViewerOptions {
  /** Read on every step, so photos added while the viewer is open are included. */
  photos: () => readonly Photo[];
  /** Completes photos of which only the short entry is known, and calls `refresh` before it resolves. */
  loadDetails?: (photoIds: readonly string[]) => Promise<unknown>;
  photoId: string;
  albumTitle: (photo: Photo) => string;
  /** Names the row of small photos. */
  collection?: string;
  dateOf: (photo: Photo) => BestDate | undefined;
  coverId: () => string | undefined;
  /** Whether `photos` lacks some that are still loading. */
  isPartial?: () => boolean;
  /** Omitted when the user may not change the album cover. */
  onSetCover?: (photoId: string) => Promise<void>;
  onAdjustCover?: () => void;
  /** Asks for a date and calls `onSaved` once `photos` has it. Omitted when the user may not edit. */
  onEditDate?: (photo: Photo, onSaved: () => void) => void;
  /** Saves the favorite mark, which `photos` then has. */
  onFavorite: (photo: Photo, favorite: boolean) => Promise<void>;
  /** Tags to suggest, most used first. */
  knownTags?: () => readonly string[];
  /** Saves the caption and tags. Omitted where they are only shown. */
  onDescribe?: (photo: Photo, description: Description, version: number) => Promise<Photo>;
  /** Opens the editor and calls `onEdited` once `photos` has another version. Omitted where editing is not possible. */
  onEdit?: (photo: Photo, onEdited: () => void) => void;
  /** Asks for confirmation and calls `onReverted` once `photos` has the original again. */
  onRevert?: (photo: Photo, onReverted: () => void) => void;
  /** Leads to the photo in its album, from a list that crosses albums. */
  onOpenAlbum?: (photo: Photo) => void;
  onShow: (photoId: string) => void;
  /** Copies the address of the photo and returns what to say about it. */
  onCopyLink: (photoId: string) => Promise<string>;
  /** Asks for confirmation and calls `onDeleted` once the photo has left `photos`. */
  onDelete?: (photo: Photo, onDeleted: () => void) => void;
  onClose: () => void;
  /** Shown under the photo information. */
  privacyNote?: string;
  /** The people in the photo. Omitted where they cannot be tagged. */
  faces?: FacePanel;
  /** What members say about the photo, at the end of the panel. `show` gets nothing while the panel is closed. */
  responses?: { element: HTMLElement; show: (photo: Photo | undefined) => void };
}

const idleDelay = 2500;
/** The photos to complete first, counted from the current one. */
const nearSteps = [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5];

/** A button that is really disabled would lose the focus. */
function setDisabled(button: HTMLElement, isDisabled: boolean): void {
  if (isDisabled) button.setAttribute("aria-disabled", "true");
  else button.removeAttribute("aria-disabled");
}

function sizeOf(photo: Photo | undefined) {
  const width = photo?.shownWidth ?? photo?.width;
  const height = photo?.shownHeight ?? photo?.height;
  return width && height ? { width, height } : undefined;
}

export interface PhotoViewer {
  dialog: HTMLDialogElement;
  /** Shows what is new in `photos`, such as details that arrived. The image stays as it is. */
  refresh: () => void;
  startSlideshow: () => void;
  /** Lets the open viewer grow out of a thumbnail, or fade in without one. */
  appear: (thumbnail?: HTMLImageElement) => void;
  /** Keeps the photo in sight while the viewer closes, until `finishClose` brings it to its thumbnail. */
  beginClose: () => void;
  finishClose: (thumbnail?: HTMLImageElement) => void;
}

/** Creates a dialog that fills the window with one photo at a time. The slideshow needs it to be open. */
export function createPhotoViewer(options: ViewerOptions): PhotoViewer {
  let photoId = options.photoId;
  /** The photo as it is shown, and the order in which it has its neighbours. */
  let shown: Photo | undefined;
  let order: readonly string[] = [];
  let isPartial = false;
  let isFullSize = false;
  let problem = "";
  let latestRead = 0;
  const information = preference("photo-information", ["automatic", "open", "closed"], "automatic");
  const motion = createPhotoMotion();
  const previews = createPreviews();
  let finishClose: PhotoViewer["finishClose"] | undefined;

  const caption = el("p", { className: "viewer-caption" });
  caption.setAttribute("aria-live", "polite");
  let image = el("img", { className: "viewer-image" });
  const loading = el("div", { className: "viewer-loading" }, icon("picture"));
  // Full screen hides the caption, so problems are repeated on the stage there.
  const stageMessage = el("p", { className: "viewer-message" });
  stageMessage.setAttribute("aria-hidden", "true");
  const notice = el("p", { className: "viewer-notice", role: "status" });

  function tool(label: string, glyph: IconName, onclick: () => void) {
    const text = el("span", {}, label);
    return { button: el("button", { type: "button", className: "viewer-button", title: label, onclick }, icon(glyph), text), text };
  }

  const { button: original, text: originalText } = tool("View original", "original", () => {});
  original.hidden = true;
  const { button: editButton } = tool("Edit", "edit", () => {
    const photo = known();
    if (photo && mayLeave()) options.onEdit?.(photo, () => showEdited(editButton));
  });
  editButton.hidden = true;
  const { button: favoriteButton } = tool("Favorite", "star", () => void setFavorite());
  const { button: slideshowButton } = tool("Slideshow", "slideshow", () => startSlideshow());
  const { button: linkButton } = tool("Copy link", "link", () => void copyLink());
  const { button: informationButton } = tool("Info", "info", () => {
    if (!panel.hidden && !mayLeaveFaces()) return;
    information.value = panel.hidden ? "open" : "closed";
    showPanel(panel.hidden);
  });
  const { button: fullScreenButton } = tool("Full screen", "expand", () => void enterFullScreen());
  const { button: closeButton } = tool("Close", "close", () => {
    if (!mayLeave()) return;
    beginClose();
    dialog.close();
  });
  closeButton.autofocus = true;

  let savingCover = false;
  const coverStatus = el("p", { className: "viewer-cover", role: "status" });
  const coverButton = el("button", { type: "button", className: "button", onclick: () => void setCover() }, "Set as album cover");
  const adjustCover = el("button", { type: "button", className: "button", hidden: true,
    onclick: () => options.onAdjustCover?.() }, "Adjust cover");
  const date = el("p", { className: "viewer-date" });
  const dateSource = el("p", { className: "muted" });
  const editDate = el("button", {
    type: "button", className: "button", hidden: !options.onEditDate,
    onclick: () => {
      const photo = current();
      if (photo) options.onEditDate?.(photo, () => {
        // The photo may have moved to another place in the order.
        if (!dialog.open) return;
        describe();
        showOrder();
        editDate.focus();
      });
    },
  }, "Edit date");
  const description = createDescriptionPanel({
    current: () => current(),
    knownTags: () => options.knownTags?.() ?? [],
    save: options.onDescribe,
  });
  const edited = createEditSection({
    current: () => current(), onRevert: options.onRevert,
    onReverted: () => showEdited(editButton.hidden ? closeButton : editButton),
  });
  const albumButton = el("button", {
    type: "button", className: "button", hidden: !options.onOpenAlbum,
    onclick: () => {
      const photo = current();
      if (photo) options.onOpenAlbum?.(photo);
    },
  }, "Show in album");
  const upload = el("dl", { className: "viewer-upload" });
  const properties = el("div", { className: "viewer-properties" });

  const deleteButton = el("button", {
    type: "button", className: "button danger", hidden: true,
    onclick: () => {
      const photo = known();
      if (!photo) return;
      options.onDelete?.(photo, () => {
        if (!dialog.open) return;
        if (photoId !== photo.id) {
          show();
          return;
        }
        leave();
        if (deleteButton.hidden) closeButton.focus();
      });
    },
  }, "Delete photo");

  const panel = el("aside", { className: "viewer-panel", hidden: true },
    el("h2", {}, "Photo information"),
    el("div", { className: "viewer-cover-actions" }, coverStatus, coverButton, adjustCover),
    description.element,
    edited.element,
    ...(options.faces ? [options.faces.element] : []),
    el("div", { className: "viewer-dates" }, date, dateSource, editDate),
    upload,
    properties,
    el("div", { className: "viewer-actions" }, albumButton, deleteButton),
    ...(options.privacyNote ? [el("p", { className: "muted" }, options.privacyNote)] : []),
    ...(options.responses ? [options.responses.element] : []));
  panel.setAttribute("aria-label", "Photo information");

  function showPanel(open: boolean): void {
    panel.hidden = !open;
    informationButton.setAttribute("aria-expanded", String(open));
    void showProperties();
  }

  function stepButton(label: string, glyph: IconName, step: number, className: string) {
    const button = el("button", {
      type: "button", className: `viewer-button viewer-step ${className}`, title: label, onclick: () => move(step),
    }, icon(glyph));
    button.setAttribute("aria-label", label);
    return button;
  }
  const previous = stepButton("Previous photo", "previous", -1, "is-previous");
  const next = stepButton("Next photo", "next", 1, "is-next");
  const exitText = el("span", {}, "Exit full screen");
  const exitButton = el("button", {
    type: "button", className: "viewer-button viewer-exit", onclick: () => leaveFullScreen(),
  }, icon("shrink"), exitText);

  const strip = createViewerStrip(options.collection ?? "Photos in this album", go);

  const current = () => options.photos().find(({ id }) => id === photoId);
  /** The current photo, unless it is still unknown what one may do with it. */
  const known = () => {
    const photo = current();
    return photo?.details === "missing" ? undefined : photo;
  };
  const details = options.loadDetails && createNearbyDetails({ photos: options.photos, load: options.loadDetails });

  function showCover(error = ""): void {
    const isCover = photoId === options.coverId();
    adjustCover.hidden = !isCover || !options.onAdjustCover;
    coverStatus.textContent = error || (isCover ? "Album cover" : "");
    coverStatus.classList.toggle("is-error", Boolean(error));
    const hide = !options.onSetCover || isCover;
    // Hiding a focused button would drop focus and stop the arrow keys working.
    if (hide && document.activeElement === coverButton) informationButton.focus();
    coverButton.hidden = hide;
  }

  async function setCover(): Promise<void> {
    const photo = current();
    if (savingCover || !photo || !options.onSetCover) return;
    savingCover = true;
    coverButton.setAttribute("aria-disabled", "true");
    let error = "";
    try {
      await options.onSetCover(photo.id);
    } catch (reason) {
      error = `${photoName(photo)} was not set as the album cover. ${reason instanceof Error ? reason.message : "Please retry."}`;
    }
    savingCover = false;
    coverButton.removeAttribute("aria-disabled");
    showCover(error);
  }

  let noticeTimer = 0;
  function showNotice(message = ""): void {
    window.clearTimeout(noticeTimer);
    notice.textContent = message;
    if (message) noticeTimer = window.setTimeout(showNotice, 6000);
  }

  async function copyLink(): Promise<void> {
    const copied = photoId;
    const message = await options.onCopyLink(copied);
    if (dialog.open && photoId === copied) showNotice(message);
  }

  let savingFavorite = false;
  async function setFavorite(): Promise<void> {
    const photo = known();
    if (savingFavorite || !photo) return;
    savingFavorite = true;
    showFavorite();
    try {
      await options.onFavorite(photo, !photo.favorite);
    } catch (reason) {
      showNotice(`Your favorites were not changed. ${reason instanceof Error ? reason.message : "Please retry."}`);
    }
    savingFavorite = false;
    showFavorite();
  }

  function showFavorite(): void {
    const isUnknown = !known();
    const favorite = current()?.favorite;
    setDisabled(favoriteButton, savingFavorite || isUnknown);
    favoriteButton.hidden = favorite === undefined && !isUnknown;
    favoriteButton.setAttribute("aria-pressed", String(favorite === true));
    favoriteButton.title = favorite ? "Remove from your favorites" : "Add to your favorites";
  }

  /** Keeps an unsaved caption on screen instead of losing it. */
  function mayLeave(): boolean {
    if (!description.release()) {
      showNotice("Save or cancel the caption and tags first.");
      return false;
    }
    return mayLeaveFaces();
  }

  function mayLeaveFaces(): boolean {
    if (options.faces?.release() ?? true) return true;
    showNotice("Save or cancel the person first.");
    return false;
  }

  const showCaption = el("p", { className: "slideshow-caption" });
  const slideshow = createSlideshow({
    ids: () => options.photos().map(({ id }) => id),
    currentId: () => photoId,
    go: (id) => go(id),
    onEnd: () => showNotice("That was the last photo."),
    onChange: () => {
      describeSlide();
      wake();
    },
  });

  function describeSlide(): void {
    const text = slideshow.active && slideshow.showsCaptions ? current()?.caption : "";
    showCaption.textContent = text ?? "";
    if (known()) slideshow.captionButton.hidden = current()?.caption === undefined;
  }

  function startSlideshow(): void {
    if (options.photos().length < 2 || !mayLeave()) return;
    motion.settle();
    frame.classList.add("is-slideshow");
    exitText.textContent = "Exit slideshow";
    slideshow.start();
    if (isLoaded(image)) loadAhead();
    loadNear();
    void enterFullScreen();
    slideshow.playButton.focus();
  }

  /** The texts about the photo, or what went wrong with its image. */
  function describe(message = ""): void {
    problem = message;
    const photos = options.photos();
    const index = photos.findIndex(({ id }) => id === photoId);
    const photo = photos[index];
    if (!photo) return;
    // Keeps the line for a name that arrives later.
    caption.replaceChildren(el("strong", {}, photo.name || "\u00a0"),
      el("span", {}, problem || (options.isPartial?.() ? "" : `Photo ${index + 1} of ${photos.length} · `) + options.albumTitle(photo)));
    stageMessage.textContent = problem;
    const best = options.dateOf(photo);
    const time = best?.value.slice(11) ?? "";
    date.textContent = best ? formatDate(best.value) + (time && `, ${time}`) : "No date yet";
    dateSource.textContent = best ? dateSources[best.source] : "";
    upload.replaceChildren(...uploadDetails(photo));
    showFavorite();
    describeSlide();
  }

  /** The photo some steps further in the slideshow. */
  function slide(photos: readonly Photo[], step: number): Photo | undefined {
    const id = slideshow.neighbour(step);
    return photos.find((photo) => photo.id === id);
  }

  /** Loads the photos on both sides, once the current one no longer needs the connection. */
  function loadAhead(): void {
    const photos = options.photos();
    const index = photos.findIndex(({ id }) => id === photoId);
    const photo = photos[index];
    if (!photo) return;
    const neighbours = [1, -1].flatMap((step) => slideshow.active
      ? slide(photos, step) ?? []
      : photos[(index + step + photos.length) % photos.length] ?? []);
    previews.prepare(photo, neighbours);
  }

  /** Asks for the details of this photo and of those that are likely to be next. */
  function loadNear(): void {
    if (!details) return;
    const photos = options.photos();
    const index = photos.findIndex(({ id }) => id === photoId);
    // In a small album, some steps lead to the same photo.
    const near = new Set(slideshow.active
      ? [0, 1, 2].map((step) => slide(photos, step))
      : nearSteps.map((step) => photos[(index + step + photos.length) % photos.length]));
    details.near([...near].flatMap((photo) => photo?.details ? [photo.id] : []));
  }

  /** Hiding what has the focus would drop it and stop the arrow keys working. */
  function keepFocus(change: () => void): void {
    const hasFocus = () => frame.contains(document.activeElement) && !document.activeElement!.closest("[hidden]");
    const hadFocus = hasFocus();
    change();
    if (hadFocus && !hasFocus()) (immersive ? exitButton : closeButton).focus();
  }

  /** Shows everything about the photo but its image. While details are missing, buttons wait as they were before. */
  function showDetails(photo: Photo): void {
    shown = photo;
    const shownImage = image;
    image.alt = photoName(photo);
    describe(problem);
    edited.show(photo);
    original.hidden = !photo.media && !photo.edit;
    const isKnown = photo.details !== "missing";
    for (const button of [original, editButton, deleteButton]) setDisabled(button, !isKnown);
    original.onclick = null;
    if (!isKnown) return;
    editButton.hidden = !options.onEdit || !photo.canDescribe;
    deleteButton.hidden = !photo.canDelete || !options.onDelete;
    if (photo.contentType === "image/heic" && !photo.edit && photo.media) {
      const link = photo.media;
      setOriginal("Download original");
      original.onclick = async () => {
        try {
          const url = await link("original");
          if (image === shownImage && dialog.open) window.location.assign(url);
        } catch (error) {
          if (image === shownImage) describe(error instanceof Error ? error.message : "Photo access failed.");
        }
      };
    } else {
      setOriginal(!isFullSize ? "View original" : photo.edit ? "View edited version" : "View preview");
      original.onclick = () => show(!isFullSize);
    }
  }

  /** Shows where the photo is among the others. */
  function showOrder(): void {
    const photos = options.photos();
    order = photos.map(({ id }) => id);
    isPartial = options.isPartial?.() ?? false;
    previous.hidden = next.hidden = photos.length < 2;
    slideshowButton.hidden = previous.hidden && !isPartial;
    setDisabled(slideshowButton, previous.hidden);
    strip.show(photos, photoId, isPartial);
  }

  /** Goes on with the next photo after the current one left the album. */
  function leave(): void {
    const remaining = new Set(options.photos().map(({ id }) => id));
    const index = order.indexOf(photoId);
    const target = [...order.slice(index + 1), ...order.slice(0, index).reverse()].find((id) => remaining.has(id));
    if (!target) {
      dialog.close();
      return;
    }
    photoId = target;
    show();
    options.onShow(photoId);
  }

  function refresh(): void {
    if (!dialog.open) return;
    const photo = current();
    const photos = options.photos();
    const isMoved = isPartial !== (options.isPartial?.() ?? false) ||
      photos.length !== order.length || photos.some(({ id }, index) => id !== order[index]);
    if (!isMoved && photo === shown) return;
    // Whoever is writing keeps the text. Saving it tells what happened to the photo.
    const isWriting = description.editing || options.faces?.editing;
    if (!photo) {
      if (isWriting) return;
      leave();
      if (dialog.open) showNotice("That photo is no longer in the album.");
      return;
    }
    if (!isWriting && (photo.editVersion ?? 0) !== (shown?.editVersion ?? 0)) {
      show();
      return;
    }
    keepFocus(() => {
      showDetails(photo);
      description.refresh();
      if (isMoved) showOrder();
    });
    if (isMoved) {
      options.faces?.placeOver(image, previous.hidden, isFullSize && Boolean(photo.edit));
      showCover();
      if (isLoaded(image)) loadAhead();
    }
    loadNear();
  }

  /** Shows the current photo. With a direction, it moves in from that side. */
  function show(fullSize = false, direction = 0): void {
    const photo = current();
    if (!photo) return;
    isFullSize = fullSize;
    problem = "";
    const failed = (problem: string) => {
      motion.settle();
      loading.hidden = true;
      describe(problem);
    };
    const { image: nextImage, isLoading } = fullSize ? { image: el("img"), isLoading: false } : previews.take(photo, failed);
    Object.assign(nextImage, { className: "viewer-image", draggable: false, decoding: "sync" });
    motion.change(image, nextImage, slideshow.active ? 0 : direction);
    image = nextImage;
    keepFocus(() => {
      showDetails(photo);
      description.showText();
    });
    showNotice();
    // Not every browser can show a HEIC file, but there is always a preview of it.
    const variant = !fullSize ? "preview" : photo.edit && photo.contentType === "image/heic" ? "unedited" : "original";
    if (isLoading) {
      // The preview was requested while the photo before it was shown.
    } else if (photo.media) void loadMedia(image, photo.media, variant, failed);
    else loadUrl(image, (fullSize && photo.unedited?.url) || photo.url, failed);
    loading.hidden = isLoaded(image);
    if (isLoaded(image)) loadAhead();
    else image.addEventListener("load", () => {
      if (image !== nextImage) return;
      loading.hidden = true;
      if (dialog.open) loadAhead();
    }, { once: true });
    slideshow.photoShown(image);
    keepFocus(showOrder);
    options.faces?.placeOver(image, previous.hidden, fullSize && Boolean(photo.edit));
    showCover();
    void showProperties();
    loadNear();
  }

  /** Shows the photo again after it got another version. */
  function showEdited(focused: HTMLElement): void {
    if (!dialog.open) return;
    show();
    focused.focus();
  }

  function setOriginal(label: string): void {
    originalText.textContent = original.title = label;
  }

  function go(id: string, direction?: number): void {
    if (id === photoId || !mayLeave()) return;
    const indexOf = (wanted: string) => options.photos().findIndex((photo) => photo.id === wanted);
    const side = direction ?? indexOf(id) - indexOf(photoId);
    photoId = id;
    show(false, side);
    options.onShow(photoId);
  }

  function move(step: number): void {
    if (slideshow.active) {
      const id = slideshow.neighbour(step);
      if (id) go(id);
      return;
    }
    const photos = options.photos();
    const index = photos.findIndex((photo) => photo.id === photoId);
    const target = photos[(index + step + photos.length) % photos.length];
    if (target) go(target.id, step);
  }

  async function showProperties(): Promise<void> {
    const photo = current();
    const read = ++latestRead;
    // A slideshow hides the panel, so nothing is loaded for photos that only pass by.
    const isShown = !panel.hidden && !slideshow.active;
    options.responses?.show(isShown ? photo : undefined);
    options.faces?.show(isShown ? photo : undefined);
    if (!isShown || !photo) return;
    const outdated = () => read !== latestRead || panel.hidden;
    properties.replaceChildren(el("p", { className: "muted" }, "Reading details…"));
    if (photo.loadProperties) {
      try {
        const rows = await photo.loadProperties();
        if (!outdated()) renderProperties(photo, rows);
      } catch (reason) {
        if (!outdated()) properties.replaceChildren(el("p", {},
          reason instanceof Error ? reason.message : "Photo details could not be loaded."));
      }
      return;
    }
    if (!photo.file) {
      properties.replaceChildren(el("p", {}, "Photo details are unavailable."));
      return;
    }
    const [dimensions, metadata] = await Promise.all([
      image.decode().then(
        () => {
          const { width, height } = photo.unedited ?? { width: image.naturalWidth, height: image.naturalHeight };
          return `${width} × ${height} pixels`;
        },
        () => "",
      ),
      readMetadata(photo.file).catch(() => undefined),
    ]);
    if (outdated()) return;
    const rows: Property[] = [
      ["File name", photo.name],
      ["Type", photo.file.type],
      ["Size", formatBytes(photo.file.size)],
    ];
    if (dimensions) rows.push(["Dimensions", dimensions]);
    renderProperties(photo, [...rows, ...(metadata ?? [])]);
    if (!metadata?.length) {
      properties.append(el("p", { className: "muted" }, metadata
        ? "This file has no camera or location details." : "Camera and location details could not be read."));
    }
  }

  function renderProperties(photo: Photo, rows: readonly Property[]): void {
    const captured = options.dateOf(photo)?.source === "captured";
    properties.replaceChildren(el("dl", {}, ...rows
      .filter(([label]) => !(captured && label === "Date taken"))
      .flatMap(([label, value]) => [el("dt", {}, label), el("dd", {}, value)])));
  }

  let immersive = false;
  let idle = 0;
  /** Shows the full-screen controls until nothing has happened for a while. */
  function wake(): void {
    window.clearTimeout(idle);
    frame.classList.remove("is-idle");
    if (immersive && (!slideshow.active || slideshow.playing)) idle = window.setTimeout(() => frame.classList.add("is-idle"), idleDelay);
  }

  async function enterFullScreen(): Promise<void> {
    immersive = true;
    frame.classList.add("is-immersive");
    exitButton.focus();
    wake();
    try {
      // The dialog itself cannot be made full screen, only what is inside it.
      await frame.requestFullscreen();
      if (!immersive || !dialog.open) await document.exitFullscreen();
    } catch {
      // Not every browser allows this. The photo then fills the window instead.
    }
  }

  function leaveFullScreen(): void {
    if (!immersive) return;
    immersive = false;
    const button = slideshow.active ? slideshowButton : fullScreenButton;
    const missed = slideshow.active;
    slideshow.stop();
    frame.classList.remove("is-immersive", "is-slideshow");
    exitText.textContent = "Exit full screen";
    describe();
    if (missed) void showProperties();
    wake();
    if (document.fullscreenElement === frame) void document.exitFullscreen().catch(() => {});
    button.focus();
  }

  const onFullScreenChange = () => { if (!document.fullscreenElement) leaveFullScreen(); };
  document.addEventListener("fullscreenchange", onFullScreenChange);

  let swipe: { x: number; y: number } | undefined;
  const stage = el("div", {
    className: "viewer-stage",
    onpointerdown: (event) => {
      const zoomed = (window.visualViewport?.scale ?? 1) > 1;
      const drawing = options.faces?.editing && !immersive;
      swipe = event.pointerType === "touch" && event.isPrimary && !zoomed && !drawing ? { x: event.clientX, y: event.clientY } : undefined;
    },
    onpointercancel: () => { swipe = undefined; },
    onpointerup: (event) => {
      if (!swipe) return;
      const across = event.clientX - swipe.x;
      const down = event.clientY - swipe.y;
      swipe = undefined;
      if (Math.abs(across) > 50 && Math.abs(across) > 1.5 * Math.abs(down)) move(across < 0 ? 1 : -1);
    },
  }, loading, image, ...(options.faces ? [options.faces.layer] : []), exitButton, previous, next,
  el("div", { className: "viewer-foot" }, stageMessage, notice, showCaption, slideshow.controls));

  const frame = el("div", { className: "viewer-frame", onpointermove: wake, onpointerdown: wake },
    el("div", { className: "viewer-bar" }, caption, favoriteButton, original, editButton, linkButton, informationButton,
      slideshowButton, fullScreenButton, closeButton),
    el("div", { className: "viewer-body" }, el("div", { className: "viewer-main" }, stage, strip.element), panel));
  frame.addEventListener("focusin", wake);

  /** Closes what is open inside the viewer, one thing at a time. */
  function escape(): boolean {
    if (immersive) leaveFullScreen();
    else if (description.editing) description.close();
    else return options.faces?.escape() ?? false;
    return true;
  }

  function beginClose(): void {
    if (finishClose || immersive || !dialog.open || !dialog.parentElement) return;
    finishClose = createDeparture(dialog.parentElement, stage, image);
  }

  const dialog = el(
    "dialog",
    {
      className: "viewer",
      onclose: options.onClose,
      oncancel: (event) => {
        if (escape()) event.preventDefault();
        else if (event.target === dialog) beginClose();
      },
      onkeydown: (event) => {
        wake();
        // Alt+Arrow is the browser's own Back and Forward shortcut.
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (event.key === "Escape" && !event.defaultPrevented && escape()) {
          event.preventDefault();
          return;
        }
        const control = event.target instanceof Element ? event.target.closest("button, input, textarea, select") : null;
        // Space has nothing left to do on the chosen number of seconds, which keeps the focus after a click.
        const chosen = control instanceof HTMLInputElement && control.type === "radio" && control.checked;
        if (event.key === " " && slideshow.active && (!control || chosen)) {
          event.preventDefault();
          slideshow.toggle();
          return;
        }
        if (control && !(control instanceof HTMLButtonElement)) return;
        if (event.key === "ArrowLeft") move(-1);
        else if (event.key === "ArrowRight") move(1);
      },
    },
    frame,
  );
  dialog.setAttribute("aria-label", "Photo viewer");
  dialog.addEventListener("close", () => {
    document.removeEventListener("fullscreenchange", onFullScreenChange);
    slideshow.stop();
    window.clearTimeout(idle);
    window.clearTimeout(noticeTimer);
    immersive = false;
    strip.dispose();
    details?.dispose();
    previews.clear();
    options.responses?.show(undefined);
    options.faces?.show(undefined);
  });
  options.faces?.attach({ stage, mayLeave, move, refresh: () => show() });
  show();
  showPanel(information.value === "open" || (information.value === "automatic" && window.innerWidth >= 1100));
  return {
    dialog,
    refresh,
    startSlideshow,
    appear: (thumbnail) => motion.appear({ dialog, frame, stage, image, thumbnail, size: sizeOf(current()) }),
    beginClose,
    finishClose: (thumbnail) => finishClose?.(thumbnail),
  };
}