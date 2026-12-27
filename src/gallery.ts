import "./gallery.css";
import { el } from "./dom";
import type { Child } from "./dom";
import { createPhotoViewer } from "./photo-viewer";
import { createStore, roles, ValidationError } from "./store";
import type { Album, Deletion, Field, GalleryStore, MediaLink, Photo, Role, StorageUsage, User } from "./store";
import { loadMedia } from "./media";
import { storageView } from "./storage-view";
import { createUploadHistory } from "./upload-history";
import { GalleryApiError } from "./gallery-api";
import { profileInformation } from "./user-profile";
import type { ProfileInformation } from "./user-profile";

type GalleryView =
  | { name: "albums" }
  | { name: "album"; id: string; photoId?: string }
  | { name: "users"; albumId: string }
  | { name: "storage" };

type View = GalleryView | { name: "profile"; returnTo: GalleryView };

const count = (total: number, noun: string) =>
  `${total} ${noun}${total === 1 ? "" : "s"}`;

const formatDate = (isoDate: string) =>
  new Intl.DateTimeFormat(undefined, {
    dateStyle: "long",
    timeZone: "UTC",
  }).format(new Date(isoDate));

const joinDetails = (...details: string[]) =>
  details.filter(Boolean).join(" · ");

function canDisplay(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const image = new Image();
    image.onload = () => resolve(true);
    image.onerror = () => resolve(false);
    image.src = url;
  });
}

let fieldCount = 0;

function field(
  label: string,
  control: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
) {
  control.id = `field-${++fieldCount}`;
  return el(
    "div",
    { className: "field" },
    el("label", { htmlFor: control.id }, label),
    control,
  );
}

/** Runs a form action, showing any validation error next to the form fields. */
async function submitForm(
  error: HTMLElement,
  inputs: Partial<Record<Field, HTMLElement>>,
  action: () => void | Promise<void>,
): Promise<void> {
  error.textContent = "";
  for (const input of Object.values(inputs)) {
    input.removeAttribute("aria-invalid");
  }
  try {
    await action();
  } catch (reason) {
    if (!(reason instanceof ValidationError)) {
      error.textContent = reason instanceof Error ? reason.message : "The gallery action failed. Please retry.";
      return;
    }
    error.textContent = reason.message;
    inputs[reason.field]?.setAttribute("aria-invalid", "true");
    inputs[reason.field]?.focus();
  }
}

/**
 * Shows either the isolated demo or a server-backed signed-in gallery.
 *
 * Returns a function that logs out, as the gallery's own button does.
 */
export function startGallery(
  container: HTMLElement,
  signedInUser: Omit<User, "id"> & ProfileInformation,
  onLogout: () => void,
  galleryStore?: GalleryStore,
  session?: {
    /** Leaves the signed-in gallery and opens the demo. */
    onDemo: () => void;
  },
): () => void {
  const healthPosition = document.getElementById("api-health-position");
  const appearance = document.querySelector(".appearance");
  const appearancePosition = appearance?.parentElement;
  const healthIndicator = document.getElementById("api-health");
  if (!healthPosition || !healthIndicator) {
    throw new Error("API health indicator is missing.");
  }
  const store: GalleryStore = galleryStore ?? createStore(signedInUser);
  const photoUrls = new Set<string>();
  const uploads = createUploadHistory();
  const thumbnails = new Map<HTMLImageElement, MediaLink>();
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting || !(entry.target instanceof HTMLImageElement)) continue;
      const image = entry.target;
      const link = thumbnails.get(image);
      observer.unobserve(image);
      thumbnails.delete(image);
      if (link) void loadMedia(image, link, "thumbnail", (message) => {
        image.replaceWith(el("span", { role: "alert" }, joinDetails(image.alt, message)));
      });
    }
  }, { rootMargin: "300px" });

  function thumbnail(link: MediaLink, alt: string, className = "") {
    const image = el("img", { alt, className });
    thumbnails.set(image, link);
    observer.observe(image);
    return image;
  }
  let view: View = { name: "albums" };
  let active = true;
  let navigation = 0;
  let usage: StorageUsage | undefined;

  const status = el("p", { className: "gallery-status" });
  status.setAttribute("role", "status");
  const content = el("main", { className: "gallery-content" });
  const profile = profileInformation(signedInUser);
  const providerBadges = ["Google", "Microsoft"]
    .filter((provider) => signedInUser.providerBadgeNeeded === true && profile.provider.split(" / ").some(
      (label) => label === provider || label === `${provider} (linked accounts)`,
    ))
    .map((provider) => {
      const badge = el("span", {
        className: `provider-badge provider-${provider.toLowerCase()}`,
        title: profile.provider,
      }, ...(provider === "Google" ? ["G"] : Array.from({ length: 4 }, () => el("span"))));
      badge.setAttribute("aria-hidden", "true");
      return badge;
    });
  const profileLabel = el("span");
  const profileButton = el("button", {
    type: "button",
    className: "back-link profile-link",
    onclick: () => {
      if (view.name !== "profile") navigate({ name: "profile", returnTo: view });
    },
  }, ...providerBadges, profileLabel);

  const storageButton = el("button", {
    type: "button",
    className: "back-link",
    hidden: true,
    onclick: () => { if (view.name !== "storage") navigate({ name: "storage" }); },
  }, "Storage overview");

  function announce(message: string, isError = false): void {
    status.textContent = message;
    status.classList.toggle("is-error", isError);
  }

  function navigate(next: View): void {
    history.pushState(next, "");
    void show(next);
  }

  async function show(next: View): Promise<void> {
    const current = ++navigation;
    view = next;
    closeDialogs();
    if (store.persistent) {
      content.replaceChildren(el("p", { className: "empty-state" },
        next.name === "storage" ? "Measuring storage…" : "Loading gallery…"));
      announce(next.name === "storage" ? "Measuring storage…" : "Loading…");
      try {
        if (next.name === "albums" || next.name === "profile") await store.load?.();
        else if (next.name === "storage") {
          const measured = await store.storageUsage?.();
          if (current === navigation) usage = measured;
        } else await store.loadAlbum?.(next.name === "album" ? next.id : next.albumId);
      } catch (reason) {
        if (!active || current !== navigation) return;
        if (reason instanceof GalleryApiError && reason.noAccess) {
          showNoAccess();
          return;
        }
        if (next.name === "album") forgetInaccessible(next.id, reason);
        if (next.name === "users") forgetInaccessible(next.albumId, reason);
        announce(reason instanceof Error ? reason.message : "The gallery could not be loaded.", true);
        content.replaceChildren(
          backButton("All albums", { name: "albums" }),
          el("button", { type: "button", className: "button", onclick: () => void show(next) }, "Retry"),
        );
        return;
      }
    }
    if (!active || current !== navigation) return;
    announce("");
    render();
    window.scrollTo(0, 0);
    content.querySelector<HTMLElement>("h1")?.focus();
    if (next.name === "album" && next.photoId) {
      openViewer(next.id, next.photoId);
    }
  }

  /** The server answers an album load with 403 or 404 once the album is closed to this user. */
  function forgetInaccessible(albumId: string, reason: unknown): void {
    if (reason instanceof GalleryApiError && [403, 404].includes(reason.status)) uploads.removeAlbum(albumId);
  }

  function showNoAccess(): void {
    uploads.clear();
    announce("");
    profileButton.hidden = true;
    storageButton.hidden = true;
    notice.hidden = true;
    content.replaceChildren(
      pageHeader("You don't have access"),
      el("p", {}, `You're signed in as ${profile.email}, but you aren't a member of any album.`),
      el("p", {}, "Ask an album Admin to add this email address, then reload this page."),
      el("div", { className: "access-actions" },
        el("button", { type: "button", className: "button primary", onclick: logOut }, "Sign out"),
        ...(session ? [el("button", { type: "button", className: "button", onclick: () => leave(session.onDemo) },
          "Sign out and try the demo")] : []),
      ),
    );
    content.querySelector<HTMLElement>("h1")?.focus();
  }

  function render(): void {
    uploads.sync(store.albums());
    observer.disconnect();
    thumbnails.clear();
    profileButton.hidden = false;
    storageButton.hidden = !store.canViewStorage?.();
    storageButton.setAttribute("aria-current", view.name === "storage" ? "page" : "false");
    notice.hidden = false;
    const albumId = view.name === "album" ? view.id : "";
    const usersAlbumId = view.name === "users" ? view.albumId : "";
    const album = store.album(albumId || usersAlbumId);
    const albumRole = album?.role ?? album?.users.find((user) => user.id === store.currentUser.id)?.role;
    profileLabel.textContent = joinDetails(
      profile.name,
      albumRole ? `Album role: ${albumRole}` : "Profile",
    );
    profileButton.setAttribute("aria-label",
      `${profileLabel.textContent}.${providerBadges.length ? ` ${profile.provider}.` : ""} Open your profile`);
    profileButton.setAttribute("aria-current", view.name === "profile" ? "page" : "false");
    if (view.name === "profile") {
      content.replaceChildren(...profileView(view.returnTo));
    } else if (view.name === "storage" && usage) {
      content.replaceChildren(
        backButton("All albums", { name: "albums" }),
        pageHeader("Storage by album"),
        ...storageView(usage, {
          onAlbum: (id) => navigate({ name: "album", id }),
          measure: () => store.storageUsage!(),
          announce,
        }),
      );
    } else if (!album) {
      content.replaceChildren(...albumsView());
    } else if (usersAlbumId) {
      content.replaceChildren(...usersView(album));
    } else {
      content.replaceChildren(...albumView(album));
    }
  }

  /** Dialogs live outside the content, so re-rendering never discards them. */
  function openDialog(dialog: HTMLDialogElement): void {
    container.append(dialog);
    dialog.showModal();
  }

  function closeDialogs(): void {
    container.querySelectorAll("dialog").forEach((dialog) => {
      dialog.onclose = null;
      dialog.close();
      dialog.remove();
    });
  }

  function backButton(label: string, target: View): HTMLElement {
    return el(
      "button",
      {
        type: "button",
        className: "back-link",
        onclick: () => navigate(target),
      },
      `← ${label}`,
    );
  }

  function pageHeader(title: string, ...actions: Child[]): HTMLElement {
    return el(
      "div",
      { className: "page-header" },
      el("h1", { tabIndex: -1 }, title),
      ...actions,
    );
  }

  function profileView(returnTo: GalleryView): Node[] {
    const initials = el("span", { className: "profile-initials" }, profile.initials);
    const avatar = el("div", { className: "profile-picture" }, initials);
    if (profile.imageUrl) {
      const image = el("img", {
        src: profile.imageUrl,
        alt: `Avatar for ${profile.name}`,
        referrerPolicy: "no-referrer",
        onerror: () => {
          image.remove();
          initials.hidden = false;
        },
      });
      initials.hidden = true;
      avatar.append(image);
    }
    const memberships = store.albums().flatMap((album) => {
      const role = album.role ?? album.users.find((user) => user.id === store.currentUser.id)?.role;
      return role ? [el("li", {}, `${album.title}: ${role}`)] : [];
    });
    return [
      backButton("Return to gallery", returnTo),
      pageHeader("Your profile"),
      el("section", { className: "profile-details" },
        avatar,
        el("dl", {},
          el("dt", {}, "Name"), el("dd", {}, profile.name),
          el("dt", {}, "Email"), el("dd", {}, profile.email),
          el("dt", {}, "Sign-in provider"), el("dd", {}, profile.provider),
        ),
        el("h2", {}, "Album roles"),
        el("p", { className: "muted" },
          "Roles apply to individual albums, not to the application as a whole.",
        ),
        memberships.length
          ? el("ul", { className: "profile-memberships" }, ...memberships)
          : el("p", {}, "You do not belong to any albums yet."),
      ),
    ];
  }

  function albumsView(): Node[] {
    const header = pageHeader(
      "Albums",
      el(
        "button",
        {
          type: "button",
          className: "button primary",
          onclick: () => openDialog(albumDialog()),
          disabled: store.persistent && !store.canCreateAlbum?.(),
        },
        "Create album",
      ),
    );
    const albums = store.albums();
    if (albums.length === 0) {
      return [
        header,
        el(
          "p",
          { className: "empty-state" },
          "No albums yet. Create your first album to start adding photos.",
        ),
      ];
    }
    return [
      header,
      el(
        "ul",
        { className: "album-grid" },
        ...albums.map((album) => el("li", {}, albumCard(album))),
      ),
    ];
  }

  /** The server resolves its own default cover; the demo falls back to the first photo. */
  function coverPhoto(album?: Album): Photo | undefined {
    return album?.photos.find(({ id }) => id === album.coverPhotoId) ??
      (store.persistent ? undefined : album?.photos[0]);
  }

  function albumCard(album: Album): HTMLElement {
    const cover = coverPhoto(album);
    return el(
      "button",
      {
        type: "button",
        className: "album-card",
        onclick: () => navigate({ name: "album", id: album.id }),
      },
      album.cover ? thumbnail(album.cover, "", "album-cover") : cover?.url
        ? el("img", { className: "album-cover", src: cover.url, alt: "" })
        : el("span", { className: "album-cover" },
            album.role === null ? "Private photos" :
              (album.photoCount ?? album.photos.length) > 0 ? "Cover unavailable" : "No photos"),
      el("span", { className: "album-title" }, album.title),
      el(
        "span",
        { className: "album-meta" },
        joinDetails(album.date && formatDate(album.date), album.location),
      ),
      el(
        "span",
        { className: "album-meta" },
        album.role === null ? "Not a member · title only" : count(album.photoCount ?? album.photos.length, "photo"),
      ),
    );
  }

  /** Edits the given album, or creates a new one when there is none. */
  function albumDialog(album?: Album): HTMLDialogElement {
    const title = el("input", {
      type: "text",
      maxLength: 100,
      value: album?.title ?? "",
    });
    const description = el("textarea", {
      rows: 3,
      maxLength: 1000,
      value: album?.description ?? "",
    });
    const location = el("input", {
      type: "text",
      maxLength: 100,
      value: album?.location ?? "",
    });
    const date = el("input", { type: "date", value: album?.date ?? "" });
    const error = el("p", { className: "form-error" });
    error.setAttribute("role", "alert");
    const heading = el(
      "h2",
      { id: "album-dialog-heading" },
      album ? "Edit album" : "Create album",
    );

    async function save(): Promise<void> {
      if (date.validity.badInput) {
        throw new ValidationError("date", "Enter a complete date or clear it.");
      }
      const details = {
        title: title.value,
        description: description.value,
        location: location.value,
        date: date.value,
      };
      if (album) {
        await store.updateAlbum(album.id, details);
        if (!active || !dialog.isConnected) return;
        dialog.close();
        render();
        content.querySelector<HTMLElement>("h1")?.focus();
        announce("Album details saved.");
      } else {
        const created = await store.createAlbum(details);
        if (!active || !dialog.isConnected) return;
        navigate({ name: "album", id: created.id });
        announce(`Album "${created.title}" created.`);
      }
    }

    const form = el(
      "form",
      {
        noValidate: true,
        onsubmit: async (event) => {
          event.preventDefault();
          const submit = form.querySelector<HTMLButtonElement>('[type="submit"]')!;
          if (submit.disabled) return;
          submit.disabled = true;
          await submitForm(error, { title, date }, save);
          submit.disabled = false;
        },
      },
      heading,
      field("Title", title),
      field("Description (optional)", description),
      field("Location (optional)", location),
      field("Date (optional)", date),
      error,
      el(
        "div",
        { className: "form-actions" },
        el(
          "button",
          { type: "button", className: "button", onclick: () => dialog.close() },
          "Cancel",
        ),
        el(
          "button",
          { type: "submit", className: "button primary" },
          album ? "Save" : "Create",
        ),
      ),
    );
    const dialog = el(
      "dialog",
      { className: "dialog", onclose: () => dialog.remove() },
      form,
    );
    dialog.setAttribute("aria-labelledby", heading.id);
    return dialog;
  }

  /** Asks before a permanent deletion; the action closes the dialog when it succeeds. */
  function deletionDialog(
    label: string,
    message: HTMLElement,
    action: (dialog: HTMLDialogElement) => Promise<void>,
  ): HTMLDialogElement {
    const error = el("p", { className: "form-error" });
    error.setAttribute("role", "alert");
    const heading = el("h2", { id: "deletion-dialog-heading" }, `${label}?`);
    message.id = "deletion-dialog-message";
    const cancel = el("button", {
      type: "button", className: "button", autofocus: true, onclick: () => dialog.close(),
    }, "Cancel");
    const confirm = el("button", { type: "submit", className: "button danger" }, label);
    const dialog = el(
      "dialog",
      {
        className: "dialog",
        oncancel: (event) => { if (confirm.disabled) event.preventDefault(); },
        onclose: () => dialog.remove(),
      },
      el(
        "form",
        {
          onsubmit: async (event) => {
            event.preventDefault();
            if (confirm.disabled) return;
            confirm.disabled = cancel.disabled = true;
            confirm.textContent = "Deleting…";
            await submitForm(error, {}, () => action(dialog));
            confirm.disabled = cancel.disabled = false;
            confirm.textContent = label;
          },
        },
        heading,
        message,
        error,
        el("div", { className: "form-actions" }, cancel, confirm),
      ),
    );
    dialog.setAttribute("aria-labelledby", heading.id);
    dialog.setAttribute("aria-describedby", message.id);
    return dialog;
  }

  const deletedMessage = (name: string, { cleanupPending }: Deletion) =>
    `"${name}" deleted.${cleanupPending ? " Some stored files could not be removed yet; cleanup will be retried automatically." : ""}`;

  function photoDeletionDialog(album: Album, photo: Photo, onDeleted: () => void): HTMLDialogElement {
    const message = el("p", {},
      `"${photo.name}" will be permanently deleted from "${album.title}" for all members. This cannot be undone.`);
    return deletionDialog("Delete photo", message, async (dialog) => {
      const result = await store.deletePhoto(album.id, photo.id);
      if (photoUrls.delete(photo.url)) URL.revokeObjectURL(photo.url);
      if (!active) return;
      // The dialog may already be closed, but the grid must still lose the photo.
      if (view.name === "album" && view.id === album.id) render();
      announce(deletedMessage(photo.name, result));
      dialog.close();
      onDeleted();
    });
  }

  let openingDeletion = false;
  async function confirmAlbumDeletion(albumId: string): Promise<void> {
    if (openingDeletion) return;
    openingDeletion = true;
    const current = navigation;
    const message = el("p");
    // Confirm the current count and version, not those from when the page opened.
    async function refresh(): Promise<Album | undefined> {
      await store.loadAlbum?.(albumId);
      const album = store.album(albumId);
      if (album) {
        message.textContent = `"${album.title}" and its ${count(album.photoCount ?? album.photos.length, "photo")} ` +
          "will be permanently deleted for all members. This cannot be undone.";
      }
      return album;
    }
    try {
      const album = await refresh();
      if (!active || navigation !== current || !album) return;
      openDialog(deletionDialog("Delete album", message, async () => {
        let result: Deletion;
        try {
          result = await store.deleteAlbum(albumId);
        } catch (reason) {
          if (!(reason instanceof GalleryApiError) || reason.status !== 412) throw reason;
          await refresh();
          throw new Error("This album changed. Check the photo count above before deleting it.");
        }
        uploads.removeAlbum(albumId);
        for (const photo of album.photos) {
          if (photoUrls.delete(photo.url)) URL.revokeObjectURL(photo.url);
        }
        if (!active || navigation !== current) return;
        // Replace the entry, so Back does not return to the deleted album.
        const next: View = { name: "albums" };
        history.replaceState(next, "");
        await show(next);
        if (active && view === next && !status.classList.contains("is-error")) {
          announce(deletedMessage(album.title, result));
        }
      }));
    } catch (reason) {
      if (!active || navigation !== current) return;
      if (reason instanceof GalleryApiError && reason.noAccess) showNoAccess();
      else announce(reason instanceof Error ? reason.message : "The album could not be loaded.", true);
    } finally {
      openingDeletion = false;
    }
  }

  function albumView(album: Album): Node[] {
    if (album.role === null) {
      return [
        backButton("All albums", { name: "albums" }),
        pageHeader(album.title),
        el("p", { className: "empty-state" }, "You are not a member of this album. Only its title is visible; photos, details and users are private."),
      ];
    }
    const picker = el("input", {
      type: "file",
      accept: store.persistent ? "image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif" : "image/*",
      multiple: true,
      hidden: true,
      onchange: () => {
        const files = [...(picker.files ?? [])];
        picker.value = "";
        void addPhotos(album.id, files);
      },
    });
    const header = pageHeader(
      album.title,
      el(
        "div",
        { className: "page-actions" },
        picker,
        el(
          "button",
          {
            type: "button",
            className: "button primary",
            onclick: () => picker.click(),
            hidden: store.persistent && album.role === "Reader",
          },
          "Add photos",
        ),
        el(
          "button",
          {
            type: "button",
            className: "button",
            onclick: () => openDialog(albumDialog(store.album(album.id))),
            hidden: store.persistent && album.role === "Reader",
          },
          "Edit details",
        ),
        el(
          "button",
          {
            type: "button",
            className: "button",
            onclick: () => navigate({ name: "users", albumId: album.id }),
          },
          !store.persistent || album.role === "Admin" ? "Manage users" : "View users",
        ),
        el(
          "button",
          {
            type: "button",
            className: "button danger",
            onclick: () => void confirmAlbumDeletion(album.id),
            hidden: store.persistent && album.role !== "Admin",
          },
          "Delete album",
        ),
      ),
    );
    const meta = el(
      "p",
      { className: "muted" },
      joinDetails(
        album.date && formatDate(album.date),
        album.location,
        count(album.photoCount ?? album.photos.length, "photo"),
        count(album.users.length, "user"),
        album.role ?? "",
      ),
    );
    const description = el(
      "p",
      { className: "album-description", hidden: !album.description },
      album.description,
    );
    return [
      backButton("All albums", { name: "albums" }),
      header,
      meta,
      description,
      album.photos.length === 0
        ? el(
            "p",
            { className: "empty-state" },
            album.role === "Reader" ? "This album is empty." : "This album is empty. Add photos from your device.",
          )
        : el(
            "ul",
            { className: "photo-grid" },
            ...album.photos.map((photo) =>
              el("li", {}, photoButton(album.id, photo)),
            ),
          ),
    ];
  }

  function photoButton(albumId: string, photo: Photo): HTMLElement {
    const button = el(
      "button",
      {
        type: "button",
        className: "photo-button",
        onclick: () => {
          view = { name: "album", id: albumId, photoId: photo.id };
          history.pushState(view, "");
          openViewer(albumId, photo.id);
        },
      },
      photo.media ? thumbnail(photo.media, photo.name) : el("img", { src: photo.url, alt: photo.name }),
    );
    button.dataset.photoId = photo.id;
    return button;
  }

  function openViewer(albumId: string, photoId: string): void {
    const photos = () => store.album(albumId)?.photos ?? [];
    if (!photos().some((photo) => photo.id === photoId)) {
      return;
    }
    const canEdit = !store.persistent || store.album(albumId)?.role !== "Reader";
    const viewer = createPhotoViewer({
      photos,
      photoId,
      coverId: () => coverPhoto(store.album(albumId))?.id,
      onSetCover: canEdit ? async (chosenId) => {
        try {
          await store.setCover(albumId, chosenId);
        } catch (reason) {
          if (active && !viewer.isConnected) {
            announce(`The album cover was not changed. ${reason instanceof Error ? reason.message : "Please retry."}`, true);
          }
          throw reason;
        }
      } : undefined,
      onShow: (shownId) => {
        view = { name: "album", id: albumId, photoId: shownId };
        history.replaceState(view, "");
      },
      onDelete: (photo, onDeleted) => {
        const album = store.album(albumId);
        if (album) openDialog(photoDeletionDialog(album, photo, onDeleted));
      },
      // Opening added a history entry, so closing goes back over it.
      onClose: () => history.back(),
    });
    openDialog(viewer);
  }

  async function refreshUploads(id: string) {
    if (!active || view.name !== "album" || view.id !== id) return;
    const current = navigation;
    try {
      await store.loadAlbum?.(id);
      if (active && navigation === current) render();
    } catch (error) {
      if (!active || navigation !== current) return;
      if (error instanceof GalleryApiError && error.noAccess) {
        closeDialogs();
        showNoAccess();
        return;
      }
      forgetInaccessible(id, error);
      announce(error instanceof Error ? error.message : "Reload the album.", true);
    }
  }

  async function addPhotos(albumId: string, files: File[]): Promise<void> {
    if (files.length === 0) {
      return;
    }
    if (store.uploadPhotos) {
      const album = store.album(albumId);
      if (!album) return;
      const refresh = () => refreshUploads(albumId);
      await store.uploadPhotos(albumId, files, uploads.add(album, files, refresh));
      await refresh();
      return;
    }
    announce("Adding photos…");
    const accepted: Omit<Photo, "id">[] = [];
    const rejected: string[] = [];
    for (const file of files) {
      const url = URL.createObjectURL(file);
      photoUrls.add(url);
      const usable = file.type.startsWith("image/") && (await canDisplay(url));
      if (!active) {
        URL.revokeObjectURL(url);
        return;
      }
      if (usable) {
        accepted.push({ name: file.name, url, file });
      } else {
        URL.revokeObjectURL(url);
        photoUrls.delete(url);
        rejected.push(file.name);
      }
    }

    if (!store.addPhotos) throw new Error("Missing demo photo store.");
    store.addPhotos(albumId, accepted);
    // Leave the users page alone: re-rendering would discard a half-filled form.
    if (view.name !== "users") {
      const focusedAction = content.contains(document.activeElement);
      render();
      if (focusedAction) {
        content.querySelector<HTMLElement>(".button.primary")?.focus();
      }
    }

    const messages: string[] = [];
    if (accepted.length > 0) {
      messages.push(`${count(accepted.length, "photo")} added.`);
    }
    if (rejected.length > 0) {
      messages.push(
        `Not added because this browser cannot show them as images: ${rejected.join(", ")}.`,
      );
    }
    announce(messages.join(" "), rejected.length > 0);
  }

  function roleSelect(selected: Role): HTMLSelectElement {
    const select = el(
      "select",
      {},
      ...roles.map((role) => el("option", { value: role }, role)),
    );
    select.value = selected;
    return select;
  }

  function usersView(album: Album): Node[] {
    const canManage = !store.persistent || album.role === "Admin";
    if (album.role === null) return albumView(album);
    const name = el("input", { type: "text", autocomplete: "off" });
    const email = el("input", { type: "email", autocomplete: "off" });
    const role = roleSelect("Reader");
    const error = el("p", { className: "form-error" });
    error.setAttribute("role", "alert");
    const list = el("ul", { className: "user-list" });
    const renderList = () =>
      list.replaceChildren(...(store.album(album.id)?.users ?? []).map(userRow));

    function userRow(user: User): HTMLElement {
      const isSelf = user.isSelf ?? user.id === store.currentUser.id;
      const details = el(
        "div",
        { className: "user-details" },
        el("strong", {}, isSelf ? `${user.name} (you)` : user.name),
        el("span", { className: "muted" }, user.email),
      );
      if (isSelf || !canManage) {
        return el("li", {}, details, el("span", {}, user.role));
      }

      const select = roleSelect(user.role);
      select.setAttribute("aria-label", `Role for ${user.name}`);
      select.onchange = async () => {
        const previousRole = store.album(album.id)?.users.find((candidate) => candidate.id === user.id)?.role ?? user.role;
        select.disabled = true;
        try {
          await store.setRole(album.id, user.id, select.value as Role);
          if (active && list.isConnected) announce(`${user.name} is now ${select.value}.`);
        } catch (reason) {
          select.value = previousRole;
          if (active && list.isConnected) announce(reason instanceof Error ? reason.message : "The role could not be changed.", true);
        } finally {
          select.disabled = false;
        }
      };
      const remove = el(
        "button",
        {
          type: "button",
          className: "button",
          onclick: async () => {
            remove.disabled = true;
            try {
              await store.removeUser(album.id, user.id);
              if (!active || !list.isConnected) return;
              renderList();
              announce(`${user.name} removed.`);
              content.querySelector<HTMLElement>("h1")?.focus();
            } catch (reason) {
              if (active && list.isConnected) announce(reason instanceof Error ? reason.message : "The user could not be removed.", true);
            } finally {
              remove.disabled = false;
            }
          },
        },
        "Remove",
      );
      remove.setAttribute("aria-label", `Remove ${user.name}`);
      return el("li", {}, details, select, remove);
    }

    const form = el(
      "form",
      {
        className: "user-form",
        noValidate: true,
        onsubmit: async (event) => {
          event.preventDefault();
          const submit = form.querySelector<HTMLButtonElement>('[type="submit"]')!;
          if (submit.disabled) return;
          submit.disabled = true;
          await submitForm(error, { name, email }, async () => {
            const user = await store.addUser(album.id, {
              name: name.value,
              email: email.value,
              role: role.value as Role,
            });
            if (!active || !form.isConnected) return;
            name.value = "";
            email.value = "";
            role.value = "Reader";
            renderList();
            announce(`${user.name} added.`);
            name.focus();
          });
          submit.disabled = false;
        },
      },
      field("Name", name),
      field("Email", email),
      field("Role", role),
      el("button", { type: "submit", className: "button primary" }, "Add user"),
      error,
    );

    renderList();
    return [
      backButton(album.title, { name: "album", id: album.id }),
      pageHeader("Album users"),
      el(
        "p",
        { className: "muted" },
        "These users and roles apply to this album only. Adding a user does not send an invitation or create an account.",
      ),
      ...(canManage ? [form] : []),
      list,
    ];
  }

  function onPopState(event: PopStateEvent): void {
    const next = (event.state as View | null) ?? { name: "albums" };
    const closedPhotoId =
      view.name === "album" &&
      next.name === "album" &&
      next.id === view.id &&
      !next.photoId
        ? view.photoId
        : undefined;
    if (!closedPhotoId) {
      void show(next);
      return;
    }
    // Only the viewer closed: keep the album as it was, including scrolling.
    view = next;
    closeDialogs();
    (content.querySelector<HTMLElement>(`[data-photo-id="${closedPhotoId}"]`) ??
      content.querySelector<HTMLElement>("h1"))?.focus();
  }

  const notice = el(
    "p",
    { className: "session-notice" },
    store.persistent
      ? "Album members can see original photos and GPS details. Upload still JPEG, PNG, WebP or HEIC photos up to 25 MB and 50 megapixels."
      : "Demo session: everything you add stays in this browser tab and is lost when you refresh or log out.",
  );

  const leave = (next: () => void): void => {
    active = false;
    store.dispose?.();
    observer.disconnect();
    thumbnails.clear();
    uploads.clear();
    window.removeEventListener("popstate", onPopState);
    history.replaceState(null, "");
    photoUrls.forEach((url) => URL.revokeObjectURL(url));
    healthPosition.append(healthIndicator);
    if (appearance) appearancePosition?.append(appearance);
    container.replaceChildren();
    next();
  };
  const logOut = (): void => leave(onLogout);

  container.replaceChildren(
    el(
      "header",
      { className: "gallery-header" },
      el("span", { className: "gallery-brand" },
        el("img", { className: "app-icon", src: "/favicon-128.png", width: 32, height: 32, alt: "" }),
        "Photo Gallery App",
      ),
      ...(appearance ? [appearance] : []),
      storageButton,
      profileButton,
      healthIndicator,
      el(
        "button",
        { type: "button", className: "button", onclick: logOut },
        "Log out",
      ),
    ),
    notice,
    status,
    content,
    ...uploads.elements,
  );

  // History entries let the browser's Back button move between views instead of
  // leaving the page, which would discard the session.
  history.replaceState(view, "");
  window.addEventListener("popstate", onPopState);
  void show(view);
  return logOut;
}
