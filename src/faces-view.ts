import { el } from "./dom";
import { faceCrop } from "./face-areas";
import type { FaceArea } from "./face-areas";
import type { Person, PersonPhotos } from "./faces";
import { field, submitForm } from "./forms";
import { icon } from "./icons";
import type { Field, MediaLink, Photo } from "./store";
import type { LoadThumbnail } from "./thumbnails";

export const photoTotal = (total: number): string => `${total} photo${total === 1 ? "" : "s"}`;

/** A face with a smaller share of its photo than this is cut out of the larger preview instead of the thumbnail. */
const thumbnailShare = 0.2;

/**
 * A face cut out of its photo by the page itself: the browser may show private photos, but not read
 * them. The name next to it describes the picture.
 */
export function faceImage(photo: Photo | undefined, area: FaceArea | null | undefined, load: LoadThumbnail): HTMLElement {
  const frame = el("span", { className: "face-image" });
  const showNobody = () => frame.replaceChildren(icon("person"));
  if (!photo || !area) {
    showNobody();
    return frame;
  }
  const image = el("img", {
    alt: "",
    onload: () => {
      const crop = faceCrop(area, { width: image.naturalWidth, height: image.naturalHeight });
      for (const [side, percent] of Object.entries(crop)) image.style.setProperty(side, `${percent}%`);
    },
  });
  frame.append(image);
  const { media } = photo;
  const fromPreview: MediaLink | undefined = media && ((_, refresh) => media("preview", refresh));
  if (media && fromPreview) load(image, Math.max(area.width, area.height) < thumbnailShare ? fromPreview : media, showNobody);
  else image.src = photo.url;
  return frame;
}

/** Everybody who is tagged in the photos of an album. The caller supplies the page heading. */
export function facesView({ photos, people, canTag, load, onOpen }: {
  photos: readonly Photo[];
  people: readonly Person[];
  canTag: boolean;
  load: LoadThumbnail;
  onOpen: (personId: string) => void;
}): Node[] {
  if (!people.length) {
    return [el("div", { className: "empty-state" },
      el("p", {}, "Nobody is tagged in this album yet."),
      ...(canTag ? [el("p", {}, "Open a photo, choose Info and then Tag people.")] : []))];
  }
  const byId = new Map(photos.map((photo) => [photo.id, photo]));
  return [
    el("p", { className: "muted" }, "People tagged in the photos. These are only names in this album, not members or accounts."),
    el("ul", { className: "face-grid" }, ...people.map((person) => {
      const button = el("button", { type: "button", className: "face-card", onclick: () => onOpen(person.id) },
        faceImage(byId.get(person.face?.photoId ?? ""), person.face?.area, load),
        el("span", { className: "face-card-name" }, person.name),
        el("span", { className: "muted" }, person.photoCount ? photoTotal(person.photoCount) : "Only in the recycle bin"));
      button.dataset.personId = person.id;
      return el("li", {}, button);
    })),
  ];
}

/** Asks something in a form. The actions close the dialog. */
export function formDialog({ title, label, danger, content, inputs, action, other }: {
  title: string;
  label: string;
  danger?: boolean;
  content: readonly Node[];
  inputs: Partial<Record<Field, HTMLElement>>;
  action: () => Promise<void>;
  /** Another way to answer. */
  other?: readonly [label: string, action: () => Promise<void>];
}): HTMLDialogElement {
  const error = el("p", { className: "form-error" });
  error.setAttribute("role", "alert");
  const heading = el("h2", { id: "face-dialog-heading" }, title);
  const confirm = el("button", { type: "submit", className: `button ${danger ? "danger" : "primary"}` }, label);
  const second = other && el("button", { type: "button", className: "button", onclick: () => void run(other[1]) }, other[0]);
  const answers = [confirm, ...(second ? [second] : [])];
  async function run(answer: () => Promise<void>): Promise<void> {
    if (confirm.getAttribute("aria-disabled")) return;
    for (const button of answers) button.setAttribute("aria-disabled", "true");
    await submitForm(error, inputs, answer);
    for (const button of answers) button.removeAttribute("aria-disabled");
  }
  const dialog = el("dialog", { className: "dialog", onclose: () => dialog.remove() }, el("form", {
    noValidate: true,
    onsubmit: (event) => {
      event.preventDefault();
      void run(action);
    },
  }, heading, ...content, error, el("div", { className: "form-actions" },
    el("button", { type: "button", className: "button", onclick: () => dialog.close() }, "Cancel"), ...(second ? [second] : []), confirm)));
  dialog.setAttribute("aria-labelledby", heading.id);
  return dialog;
}

/** Asks for another name. `save` closes the dialog. */
export function renameDialog(name: string, nameLength: number, save: (name: string) => Promise<void>): HTMLDialogElement {
  const input = el("input", { type: "text", autocomplete: "off", maxLength: nameLength, value: name, autofocus: true });
  return formDialog({
    title: "Rename person", label: "Save", inputs: { name: input },
    content: [field("Name", input, el("p", {}, "The new name appears in all their photos in this album."))],
    action: () => save(input.value),
  });
}

/** Asks who somebody really is. `merge` closes the dialog. */
export function mergeDialog({ person, others, photos, withBin, load, merge }: {
  person: PersonPhotos;
  others: readonly Person[];
  photos: readonly Photo[];
  /** The album has a recycle bin, whose photos are not counted. */
  withBin: boolean;
  load: LoadThumbnail;
  merge: (into: Person) => Promise<void>;
}): HTMLDialogElement {
  const byId = new Map(photos.map((photo) => [photo.id, photo]));
  let chosen: Person | undefined;
  const effect = el("p", {}, `“${person.name}” is in ${photoTotal(person.photoCount)}.`);
  effect.setAttribute("aria-live", "polite");
  const list = el("fieldset", { className: "merge-people" }, el("legend", {}, `Who is “${person.name}”?`), ...others.map((other) =>
    el("label", { className: "choice" },
      el("input", {
        type: "radio", name: "merge-into",
        onchange: () => {
          chosen = other;
          effect.textContent = `${photoTotal(person.photoCount)} of “${person.name}” will show “${other.name}” instead, and ` +
            `“${person.name}” will be gone from this album.${withBin ? " Photos in the recycle bin change too." : ""} This cannot be undone.`;
        },
      }),
      faceImage(byId.get(other.face?.photoId ?? ""), other.face?.area, load),
      el("span", { className: "merge-name" }, other.name, el("span", { className: "muted" }, photoTotal(other.photoCount))))));
  return formDialog({
    title: "Merge with another person", label: "Merge", danger: true, inputs: {}, content: [list, effect],
    action: async () => {
      if (!chosen) throw new Error("Choose the other person first.");
      await merge(chosen);
    },
  });
}

/** Says what deleting somebody does. */
export const removalEffect = ({ name, photoCount }: PersonPhotos, withBin: boolean): string =>
  `The name “${name}” and its boxes will be removed from ${photoTotal(photoCount)}` +
  `${withBin ? ", and from any photos in the recycle bin" : ""}. The photos stay in the album. This cannot be undone.`;
