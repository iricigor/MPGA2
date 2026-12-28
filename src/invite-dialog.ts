import { copyInvitation } from "./addresses";
import { el } from "./dom";
import type { Child } from "./dom";
import { field, submitForm } from "./forms";
import { albumsText, describeInvitations, inviteToAlbums, isOpen, roleHelp } from "./invitations";
import type { AlbumInvitation } from "./invitations";
import { checkEmail, roles, ValidationError } from "./store";
import type { Album, GalleryStore, Role } from "./store";

interface Draft {
  readonly name: string;
  readonly email: string;
  readonly role: Role;
}

/**
 * Gives one person the same role in several albums: the form, a confirmation, the progress and a result for each
 * album. Closing it early stops after the current album.
 */
export function openInviteDialog({ store, albums, albumId, draft, openDialog, announce, onAdded }: {
  store: GalleryStore;
  /** The albums whose people this user manages. */
  albums: readonly Album[];
  /** Selected from the start. */
  albumId: string;
  /** What was already typed. */
  draft: Draft;
  openDialog: (dialog: HTMLDialogElement) => void;
  announce: (message: string, isError?: boolean) => void;
  /** Called after each run that gave access to an album. */
  onAdded: () => void;
}): void {
  const title = el("h2", { id: "invite-dialog-heading", tabIndex: -1 });
  const main = el("div", { className: "bulk-body" });
  const error = el("p", { className: "form-error" });
  error.setAttribute("role", "alert");
  const actions = el("div", { className: "form-actions" });

  const email = el("input", { type: "email", autocomplete: "off", value: draft.email });
  const name = el("input", { type: "text", autocomplete: "off", value: draft.name });
  const role = el("select", {}, ...roles.map((value) => el("option", { value }, value)));
  role.value = draft.role;
  const boxes = albums.map((album) => ({
    album, box: el("input", { type: "checkbox", checked: album.id === albumId, onchange: chosenChanged }),
  }));
  const all = el("input", {
    type: "checkbox",
    onchange: () => {
      for (const { box } of boxes) box.checked = all.checked;
      chosenChanged();
    },
  });
  const total = el("p", { className: "muted" });
  total.setAttribute("aria-live", "polite");
  const form = [
    field("Email", email),
    field("Name (optional)", name),
    field("Role", role),
    el("fieldset", { className: "invite-albums" },
      el("legend", {}, "Albums"),
      el("label", { className: "choice" }, all, el("span", {}, `Select all ${albumsText(albums.length)}`)),
      el("div", { className: "invite-list" },
        ...boxes.map(({ album, box }) => el("label", { className: "choice" }, box, el("span", {}, album.title)))),
      total),
  ];

  let invitations: readonly AlbumInvitation[] = [];
  let running: AbortController | undefined;
  let next: (() => void | Promise<void>) | undefined;

  const button = (label: string, onclick: () => void) => el("button", { type: "button", className: "button", onclick }, label);
  const primary = (label: string) => el("button", { type: "submit", className: "button primary" }, label);
  const person = (): Draft => ({ name: name.value.trim(), email: email.value.trim(), role: role.value as Role });
  const addedTo = () => invitations.filter(({ state }) => state === "added").map(({ album }) => album);

  function show(heading: string, body: readonly Child[], buttons: readonly HTMLElement[], onSubmit?: typeof next): void {
    title.textContent = heading;
    error.textContent = "";
    main.replaceChildren(...body);
    actions.replaceChildren(...buttons);
    next = onSubmit;
    dialog.scrollTop = 0;
  }

  function showChosen(): void {
    const count = boxes.filter(({ box }) => box.checked).length;
    all.checked = count === boxes.length;
    all.indeterminate = count > 0 && count < boxes.length;
    total.textContent = `${count} of ${albumsText(boxes.length)} selected`;
  }

  function chosenChanged(): void {
    error.textContent = "";
    showChosen();
  }

  function showForm(): void {
    show("Add a person to several albums", form, [button("Cancel", () => dialog.close()), primary("Continue")],
      () => submitForm(error, { email, name }, () => {
        if (checkEmail(email.value).toLowerCase() === store.currentUser.email.toLowerCase()) {
          throw new ValidationError("email", "This is your own email address. You already have access to these albums.");
        }
        const chosen = boxes.filter(({ box }) => box.checked);
        if (!chosen.length) {
          all.focus();
          throw new Error("Select at least one album.");
        }
        invitations = chosen.map(({ album }) => ({ album: { id: album.id, title: album.title }, state: "waiting" }));
        showConfirmation();
      }));
    showChosen();
    email.focus();
  }

  function showConfirmation(): void {
    const who = person();
    show(`Give access to ${albumsText(invitations.length)}?`, [
      el("p", {}, el("strong", {}, who.name || who.email), who.name ? ` (${who.email})` : "", " gets the role ",
        el("strong", {}, who.role), ` in ${invitations.length === 1 ? "this album" : "each of these albums"}:`),
      el("ul", { className: "invite-list" }, ...invitations.map(({ album }) => el("li", {}, album.title))),
      el("p", { className: "muted" }, `${who.role}: ${roleHelp[who.role]}`),
      el("p", { className: "muted" }, "Where they already have access, their role does not change. Galleb sends no email."),
    ], [button("Back", showForm), primary("Give access")], run);
    title.focus();
  }

  async function run(): Promise<void> {
    const who = person();
    const count = invitations.filter(isOpen).length;
    const before = addedTo().length;
    const { signal } = running = new AbortController();
    const bar = el("progress", { max: count, value: 0 });
    bar.setAttribute("aria-label", "Progress");
    const text = el("p", {}, `0 of ${albumsText(count)}`);
    const stop = button("Stop", () => {
      running?.abort();
      stop.disabled = true;
      stop.textContent = "Stopping…";
    });
    show("Giving access…", [text, bar], [stop]);
    stop.focus();
    let refused: unknown;
    try {
      invitations = await inviteToAlbums(invitations, (id) => store.addUser(id, who), {
        signal,
        onProgress(finished) {
          text.textContent = `${finished} of ${albumsText(count)}`;
          bar.value = finished;
          // Going back in the browser closes the dialog.
          if (!dialog.isConnected) running?.abort();
        },
      });
    } catch (reason) {
      refused = reason;
    }
    running = undefined;
    if (addedTo().length > before) onAdded();
    if (!dialog.isConnected) {
      announce(refused instanceof Error ? refused.message : describeInvitations(invitations, who),
        refused !== undefined || invitations.some(isOpen));
    } else if (refused !== undefined) {
      showForm();
      await submitForm(error, { email, name }, () => { throw refused; });
    } else {
      showResult(who);
    }
  }

  function showResult(who: Draft): void {
    const added = addedTo();
    const left = invitations.filter(isOpen);
    const stopped = left.some(({ state }) => state === "waiting");
    const summary = el("p", {}, describeInvitations(invitations, who));
    summary.setAttribute("role", "alert");
    const resultOf = ({ state, message }: AlbumInvitation) => state === "added" ? `Added as ${who.role}`
      : state === "known" ? "Already had access, role not changed"
      : state === "failed" ? `Not added: ${message}` : "Not tried";
    const copied = el("p", { className: "muted" });
    copied.setAttribute("role", "status");
    show(stopped ? "Stopped" : left.length ? "Not everything is done" : added.length ? "Access given" : "Nothing changed", [
      summary,
      el("ul", { className: "invite-list" }, ...[...left, ...invitations.filter((invitation) => !isOpen(invitation))].map((invitation) => el("li", {},
        el("strong", {}, invitation.album.title),
        el("span", { className: invitation.state === "failed" ? "form-error" : "muted" }, resultOf(invitation))))),
      ...(added.length ? [
        el("p", { className: "muted" }, "Galleb sends no email: copy the message with the links and send it yourself."), copied] : []),
    ], [
      button("Close", () => dialog.close()),
      ...(added.length ? [button("Copy message", async () => {
        copied.textContent = (await copyInvitation(added, who)).message;
      })] : []),
      ...(left.length ? [primary(`${stopped ? "Continue with" : "Retry"} ${albumsText(left.length)}`)] : []),
    ], left.length ? run : undefined);
    title.focus();
  }

  const dialog = el("dialog", {
    className: "dialog",
    oncancel: (event) => { if (running) event.preventDefault(); },
    onclose: () => dialog.remove(),
  }, el("form", {
    noValidate: true,
    onsubmit: (event) => {
      event.preventDefault();
      if (!running) void next?.();
    },
  }, title, main, error, actions));
  dialog.setAttribute("aria-labelledby", title.id);
  openDialog(dialog);
  showForm();
}
