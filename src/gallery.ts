import "./gallery.css";
import { createStore, roles, ValidationError } from "./store";
import type { Album, Field, Role, User } from "./store";

type View =
  | { name: "albums" }
  | { name: "album"; id: string }
  | { name: "users" };

type Child = Node | string;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = Object.assign(document.createElement(tag), props);
  element.append(...children);
  return element;
}

const count = (total: number, noun: string) =>
  `${total} ${noun}${total === 1 ? "" : "s"}`;

function canDisplay(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const image = new Image();
    image.onload = () => resolve(true);
    image.onerror = () => resolve(false);
    image.src = url;
  });
}

let fieldCount = 0;

function field(label: string, control: HTMLInputElement | HTMLSelectElement) {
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
 */
export function startGallery(
  container: HTMLElement,
  signedInUser: Omit<User, "id">,
  onLogout: () => void,
): void {
  const store = createStore(signedInUser);
  const photoUrls = new Set<string>();
  let view: View = { name: "albums" };
  let active = true;

  const status = el("p", { className: "gallery-status" });
  status.setAttribute("role", "status");
  const content = el("main", { className: "gallery-content" });

  const albumsLink = el(
    "button",
    { type: "button", onclick: () => navigate({ name: "albums" }) },
    "Albums",
  );
  const usersLink = el(
    "button",
    { type: "button", onclick: () => navigate({ name: "users" }) },
    "Users",
  );
  const nav = el("nav", { className: "gallery-nav" }, albumsLink, usersLink);
  nav.setAttribute("aria-label", "Main");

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
    announce("");
    render();
    window.scrollTo(0, 0);
    content.querySelector<HTMLElement>("h1")?.focus();
  }

  function render(): void {
    const album = view.name === "album" ? store.album(view.id) : undefined;
    const onUsers = view.name === "users";
    albumsLink.setAttribute("aria-current", String(!onUsers));
    usersLink.setAttribute("aria-current", String(onUsers));
    if (onUsers) {
      content.replaceChildren(...usersView());
    } else if (album) {
      content.replaceChildren(...albumView(album));
    } else {
      content.replaceChildren(...albumsView());
    }
  }

  function pageHeader(title: string, ...actions: Child[]): HTMLElement {
    return el(
      "div",
      { className: "page-header" },
      el("h1", { tabIndex: -1 }, title),
      ...actions,
    );
  }

  function albumsView(): Node[] {
    const dialog = createAlbumDialog();
    const header = pageHeader(
      "Albums",
      el(
        "button",
        {
          type: "button",
          className: "button primary",
          onclick: () => dialog.showModal(),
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
        dialog,
      ];
    }
    return [
      header,
      el(
        "ul",
        { className: "album-grid" },
        ...albums.map((album) => el("li", {}, albumCard(album))),
      ),
      dialog,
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
        { className: "album-count" },
        count(album.photos.length, "photo"),
      ),
    );
  }

  function createAlbumDialog(): HTMLDialogElement {
    const title = el("input", { type: "text", maxLength: 100 });
    const error = el("p", { className: "form-error" });
    error.setAttribute("role", "alert");
    const heading = el("h2", { id: "create-album-heading" }, "Create album");

    const form = el(
      "form",
      {
        noValidate: true,
        onsubmit: (event) => {
          event.preventDefault();
          submitForm(error, { title }, () => {
            const album = store.createAlbum(title.value);
            dialog.close();
            navigate({ name: "album", id: album.id });
            announce(`Album "${album.title}" created.`);
          });
        },
      },
      heading,
      field("Album title", title),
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
          "Create",
        ),
      ),
    );
    const dialog = el(
      "dialog",
      {
        className: "dialog",
        onclose: () => {
          form.reset();
          error.textContent = "";
          title.removeAttribute("aria-invalid");
        },
      },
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
    );
    const back = el(
      "button",
      {
        type: "button",
        className: "back-link",
        onclick: () => navigate({ name: "albums" }),
      },
      "← All albums",
    );
    if (album.photos.length === 0) {
      return [
        back,
        header,
        el(
          "p",
          { className: "empty-state" },
          "This album is empty. Add photos from your device.",
        ),
      ];
    }
    return [
      back,
      header,
      el("p", { className: "muted" }, count(album.photos.length, "photo")),
      el(
        "ul",
        { className: "photo-grid" },
        ...album.photos.map((photo) =>
          el("li", {}, el("img", { src: photo.url, alt: photo.name })),
        ),
      ),
    ];
  }

  async function addPhotos(albumId: string, files: File[]): Promise<void> {
    if (files.length === 0) {
      return;
    }
    announce("Adding photos…");
    const accepted: { name: string; url: string }[] = [];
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
        accepted.push({ name: file.name, url });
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

  function usersView(): Node[] {
    const name = el("input", { type: "text", autocomplete: "off" });
    const email = el("input", { type: "email", autocomplete: "off" });
    const role = roleSelect("Reader");
    const error = el("p", { className: "form-error" });
    error.setAttribute("role", "alert");
    const list = el("ul", { className: "user-list" });
    const renderList = () => list.replaceChildren(...store.users().map(userRow));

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
        store.setRole(user.id, select.value as Role);
        announce(`${user.name} is now ${select.value}.`);
      };
      const remove = el(
        "button",
        {
          type: "button",
          className: "button",
          onclick: () => {
            store.removeUser(user.id);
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
            const user = store.addUser({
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
      pageHeader("Users"),
      el(
        "p",
        { className: "muted" },
        "Adding a user here does not send an invitation or create an account.",
      ),
      form,
      list,
    ];
  }

  function onPopState(event: PopStateEvent): void {
    content.querySelector("dialog")?.close();
    show((event.state as View | null) ?? { name: "albums" });
  }

  function logOut(): void {
    active = false;
    window.removeEventListener("popstate", onPopState);
    history.replaceState(null, "");
    photoUrls.forEach((url) => URL.revokeObjectURL(url));
    container.replaceChildren();
    onLogout();
  }

  container.replaceChildren(
    el(
      "header",
      { className: "gallery-header" },
      el("span", { className: "gallery-brand" }, "Photo Gallery App"),
      nav,
      el(
        "span",
        { className: "muted" },
        `${signedInUser.name} · ${signedInUser.role}`,
      ),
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
}
