import "./gallery.css";
import { el } from "./dom";
import type { Child } from "./dom";
import { createPhotoViewer } from "./photo-viewer";
import { createStore, roles, ValidationError } from "./store";
import type { Album, Field, Photo, Role, User } from "./store";
import { profileInformation } from "./user-profile";
import type { ProfileInformation } from "./user-profile";

type GalleryView =
  | { name: "albums" }
  | { name: "album"; id: string; photoId?: string }
  | { name: "users"; albumId: string };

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
function submitForm(
  error: HTMLElement,
  inputs: Partial<Record<Field, HTMLElement>>,
  action: () => void,
): void {
  error.textContent = "";
  for (const input of Object.values(inputs)) {
    input.removeAttribute("aria-invalid");
  }
  try {
    action();
  } catch (reason) {
    if (!(reason instanceof ValidationError)) {
      throw reason;
    }
    error.textContent = reason.message;
    inputs[reason.field]?.setAttribute("aria-invalid", "true");
    inputs[reason.field]?.focus();
  }
}

/**
 * Shows the gallery for a signed-in user. All data belongs to this call and is
 * discarded when the user logs out or the page is refreshed.
 *
 * Returns a function that logs out, as the gallery's own button does.
 */
export function startGallery(
  container: HTMLElement,
  signedInUser: Omit<User, "id"> & ProfileInformation,
  onLogout: () => void,
): () => void {
  const healthPosition = document.getElementById("api-health-position");
  const healthIndicator = document.getElementById("api-health");
  if (!healthPosition || !healthIndicator) {
    throw new Error("API health indicator is missing.");
  }
  const store = createStore(signedInUser);
  const photoUrls = new Set<string>();
  let view: View = { name: "albums" };
  let active = true;

  const status = el("p", { className: "gallery-status" });
  status.setAttribute("role", "status");
  const content = el("main", { className: "gallery-content" });
  const profile = profileInformation(signedInUser);
  const profileButton = el("button", {
    type: "button",
    className: "back-link profile-link",
    onclick: () => {
      if (view.name !== "profile") navigate({ name: "profile", returnTo: view });
    },
  });

  function announce(message: string, isError = false): void {
    status.textContent = message;
    status.classList.toggle("is-error", isError);
  }

  function navigate(next: View): void {
    history.pushState(next, "");
    show(next);
  }

  function show(next: View): void {
    view = next;
    closeDialogs();
    announce("");
    render();
    window.scrollTo(0, 0);
    content.querySelector<HTMLElement>("h1")?.focus();
    if (next.name === "album" && next.photoId) {
      openViewer(next.id, next.photoId);
    }
  }

  function render(): void {
    const albumId = view.name === "album" ? view.id : "";
    const usersAlbumId = view.name === "users" ? view.albumId : "";
    const album = store.album(albumId || usersAlbumId);
    const albumRole = album?.users.find((user) => user.id === store.currentUser.id)?.role;
    profileButton.textContent = joinDetails(
      profile.name,
      albumRole ? `Album role: ${albumRole}` : "Profile",
    );
    profileButton.setAttribute("aria-label", `${profileButton.textContent}. Open your profile`);
    profileButton.setAttribute("aria-current", view.name === "profile" ? "page" : "false");
    if (view.name === "profile") {
      content.replaceChildren(...profileView(view.returnTo));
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
      const user = album.users.find((user) => user.id === store.currentUser.id);
      return user ? [el("li", {}, `${album.title}: ${user.role}`)] : [];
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

  function albumCard(album: Album): HTMLElement {
    const cover = album.photos[0];
    return el(
      "button",
      {
        type: "button",
        className: "album-card",
        onclick: () => navigate({ name: "album", id: album.id }),
      },
      cover
        ? el("img", { className: "album-cover", src: cover.url, alt: "" })
        : el("span", { className: "album-cover" }, "No photos"),
      el("span", { className: "album-title" }, album.title),
      el(
        "span",
        { className: "album-meta" },
        joinDetails(album.date && formatDate(album.date), album.location),
      ),
      el(
        "span",
        { className: "album-meta" },
        count(album.photos.length, "photo"),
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

    function save(): void {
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
        store.updateAlbum(album.id, details);
        dialog.close();
        render();
        content.querySelector<HTMLElement>("h1")?.focus();
        announce("Album details saved.");
      } else {
        const created = store.createAlbum(details);
        navigate({ name: "album", id: created.id });
        announce(`Album "${created.title}" created.`);
      }
    }

    const form = el(
      "form",
      {
        noValidate: true,
        onsubmit: (event) => {
          event.preventDefault();
          submitForm(error, { title, date }, save);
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

  function albumView(album: Album): Node[] {
    const picker = el("input", {
      type: "file",
      accept: "image/*",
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
          },
          "Add photos",
        ),
        el(
          "button",
          {
            type: "button",
            className: "button",
            onclick: () => openDialog(albumDialog(store.album(album.id))),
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
          "Manage users",
        ),
      ),
    );
    const meta = el(
      "p",
      { className: "muted" },
      joinDetails(
        album.date && formatDate(album.date),
        album.location,
        count(album.photos.length, "photo"),
        count(album.users.length, "user"),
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
            "This album is empty. Add photos from your device.",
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
      el("img", { src: photo.url, alt: photo.name }),
    );
    button.dataset.photoId = photo.id;
    return button;
  }

  function openViewer(albumId: string, photoId: string): void {
    const photos = () => store.album(albumId)?.photos ?? [];
    if (!photos().some((photo) => photo.id === photoId)) {
      return;
    }
    openDialog(
      createPhotoViewer({
        photos,
        photoId,
        onShow: (shownId) => {
          view = { name: "album", id: albumId, photoId: shownId };
          history.replaceState(view, "");
        },
        // Opening added a history entry, so closing goes back over it.
        onClose: () => history.back(),
      }),
    );
  }

  async function addPhotos(albumId: string, files: File[]): Promise<void> {
    if (files.length === 0) {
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
    const name = el("input", { type: "text", autocomplete: "off" });
    const email = el("input", { type: "email", autocomplete: "off" });
    const role = roleSelect("Reader");
    const error = el("p", { className: "form-error" });
    error.setAttribute("role", "alert");
    const list = el("ul", { className: "user-list" });
    const renderList = () =>
      list.replaceChildren(...(store.album(album.id)?.users ?? []).map(userRow));

    function userRow(user: User): HTMLElement {
      const isSelf = user.id === store.currentUser.id;
      const details = el(
        "div",
        { className: "user-details" },
        el("strong", {}, isSelf ? `${user.name} (you)` : user.name),
        el("span", { className: "muted" }, user.email),
      );
      if (isSelf) {
        return el("li", {}, details, el("span", {}, user.role));
      }

      const select = roleSelect(user.role);
      select.setAttribute("aria-label", `Role for ${user.name}`);
      select.onchange = () => {
        store.setRole(album.id, user.id, select.value as Role);
        announce(`${user.name} is now ${select.value}.`);
      };
      const remove = el(
        "button",
        {
          type: "button",
          className: "button",
          onclick: () => {
            store.removeUser(album.id, user.id);
            renderList();
            announce(`${user.name} removed.`);
            content.querySelector<HTMLElement>("h1")?.focus();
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
        onsubmit: (event) => {
          event.preventDefault();
          submitForm(error, { name, email }, () => {
            const user = store.addUser(album.id, {
              name: name.value,
              email: email.value,
              role: role.value as Role,
            });
            name.value = "";
            email.value = "";
            role.value = "Reader";
            renderList();
            announce(`${user.name} added.`);
            name.focus();
          });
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
      form,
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
      show(next);
      return;
    }
    // Only the viewer closed: keep the album as it was, including scrolling.
    view = next;
    closeDialogs();
    content
      .querySelector<HTMLElement>(`[data-photo-id="${closedPhotoId}"]`)
      ?.focus();
  }

  const logOut = (): void => {
    active = false;
    window.removeEventListener("popstate", onPopState);
    history.replaceState(null, "");
    photoUrls.forEach((url) => URL.revokeObjectURL(url));
    healthPosition.append(healthIndicator);
    container.replaceChildren();
    onLogout();
  };

  container.replaceChildren(
    el(
      "header",
      { className: "gallery-header" },
      el("span", { className: "gallery-brand" }, "Photo Gallery App"),
      profileButton,
      healthIndicator,
      el(
        "button",
        { type: "button", className: "button", onclick: logOut },
        "Log out",
      ),
    ),
    el(
      "p",
      { className: "session-notice" },
      "Demo session: everything you add stays in this browser tab and is lost when you refresh or log out.",
    ),
    status,
    content,
  );

  // History entries let the browser's Back button move between views instead of
  // leaving the page, which would discard the session.
  history.replaceState(view, "");
  window.addEventListener("popstate", onPopState);
  show(view);
  return logOut;
}
