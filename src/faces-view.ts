import { el } from "./dom";
import { faceCrop } from "./face-areas";
import type { FaceArea } from "./face-areas";
import { samePerson, tidyName } from "./faces";
import type { ConnectedPerson, NewName, Offer, Person, PersonPhotos, PersonPlace } from "./faces";
import { field, submitForm } from "./forms";
import { icon } from "./icons";
import { ValidationError } from "./store";
import type { Field, MediaLink, Photo } from "./store";
import { suggestTags } from "./tags";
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
    el("p", { className: "muted" }, "People tagged in the photos. These are only names, not members or accounts."),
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

const quoted = (name: string): string => `“${name}”`;
const listed = (texts: readonly string[]): string =>
  texts.length < 2 ? texts.join("") : `${texts.slice(0, -1).join(", ")} and ${texts[texts.length - 1]}`;

/** How somebody of another album appears among the suggestions for a name. */
export const offerText = ({ name, albums }: Offer): string =>
  `${name}, also in ${albums.length > 2 ? `${albums[0]} and ${albums.length - 1} other albums` : listed(albums)}`;

/** People of other albums whose names fit what is being typed, best first. */
export function fittingOffers(offers: readonly Offer[], typed: string): readonly Offer[] {
  if (!typed.trim()) return [];
  const names = suggestTags([...new Set(offers.map(({ name }) => name))], [], typed);
  return names.flatMap((name) => offers.filter((offer) => offer.name === name)).slice(0, 4);
}

/** A field for the name of a person, with suggestions. Only choosing somebody of another album connects the two. */
export function nameInput({ known, offers, nameLength, suggested = "", from }: {
  /** Names of the album, most used first. */
  known: readonly string[];
  offers?: Promise<readonly Offer[]>;
  nameLength: number;
  suggested?: string;
  /** Who has the suggested name in another album. */
  from?: PersonPlace;
}) {
  let others: readonly Offer[] = [];
  let chosen: PersonPlace | undefined = from;
  const input = el("input", {
    type: "text", autocomplete: "off", enterKeyHint: "done", maxLength: nameLength, value: suggested,
    autofocus: !suggested, oninput: () => { chosen = samePerson(input.value, suggested) ? from : undefined; suggest(); },
  });
  const suggestions = el("div", { className: "tag-suggestions" });
  suggestions.setAttribute("role", "group");
  suggestions.setAttribute("aria-label", "People already tagged");
  function suggest(): void {
    const typed = suggested && samePerson(input.value, suggested) ? "" : input.value;
    const choice = (text: string, name: string, offer?: Offer) => {
      const button = el("button", {
        type: "button", className: "tag-suggestion",
        onclick: () => { chosen = offer; input.value = name; suggest(); input.focus(); },
      }, text);
      if (offer) button.setAttribute("aria-pressed", String(offer === chosen));
      return button;
    };
    suggestions.replaceChildren(
      ...suggestTags(known, known.filter((other) => samePerson(other, input.value)), typed).map((name) => choice(name, name)),
      ...fittingOffers(others, typed).map((offer) => choice(offerText(offer), offer.name, offer)));
    suggestions.hidden = !suggestions.childElementCount;
  }
  suggest();
  // Without an answer, names can still be typed.
  offers?.then((found) => { others = found; suggest(); }, () => {});
  return {
    input,
    nodes: [field("Name", input), suggestions] as readonly Node[],
    read(): NewName {
      const name = tidyName(input.value);
      if (!name) throw new ValidationError("name", "Enter a name.");
      return { name, ...(chosen && { join: { albumId: chosen.albumId, personId: chosen.personId } }) };
    },
  };
}

/** One of several people to choose from. */
const personChoice = (group: string, image: Node, name: string, detail: string, onchange: () => void): HTMLLabelElement =>
  el("label", { className: "choice" }, el("input", { type: "radio", name: group, onchange }), image,
    el("span", { className: "merge-name" }, name, el("span", { className: "muted" }, detail)));

/** Asks who of another album is the same human. `connect` closes the dialog. */
export function connectDialog({ name, albumTitle, offers, photos, load, connect }: {
  name: string;
  albumTitle: string;
  offers: readonly Offer[];
  /** The photos with the faces of the others. */
  photos: readonly Photo[];
  load: LoadThumbnail;
  connect: (other: Offer) => Promise<void>;
}): HTMLDialogElement {
  const byId = new Map(photos.map((photo) => [photo.id, photo]));
  let chosen: Offer | undefined;
  // Whoever has the same name is the most likely one.
  const sorted = [...offers].sort((a, b) => Number(samePerson(b.name, name)) - Number(samePerson(a.name, name)));
  const choices = sorted.map((offer) => ({
    offer,
    element: personChoice("connect-with", faceImage(byId.get(offer.face?.photoId ?? ""), offer.face?.area, load),
      offer.name, listed(offer.albums), () => { chosen = offer; }),
  }));
  const filter = el("input", {
    type: "search", autocomplete: "off",
    oninput: () => {
      const text = tidyName(filter.value).toLowerCase();
      for (const { offer, element } of choices) {
        element.hidden = offer !== chosen && ![offer.name, ...offer.albums].some((other) => other.toLowerCase().includes(text));
      }
    },
  });
  return formDialog({
    title: "Connect with another album", label: "Connect", inputs: {},
    content: [
      el("p", {}, `Choose who is the same person as ${quoted(name)} in “${albumTitle}”. ` +
        "Their photos then appear on one page. Everybody still sees only photos from albums they can open, and each album keeps its own name."),
      ...(choices.length > 8 ? [field("Find a person or an album", filter)] : []),
      el("fieldset", { className: "merge-people" }, el("legend", {}, "People in other albums"), ...choices.map(({ element }) => element)),
    ],
    action: async () => {
      if (!chosen) throw new Error("Choose the other person first.");
      await connect(chosen);
    },
  });
}

/** Asks who does not belong to the others. `separate` closes the dialog. */
export function separateDialog({ people, imageOf, separate }: {
  /** Everybody who is connected; the person of the page comes first. */
  people: readonly ConnectedPerson[];
  imageOf: (person: ConnectedPerson) => Node;
  separate: (person: ConnectedPerson) => Promise<void>;
}): HTMLDialogElement {
  let chosen = people.length > 2 ? undefined : people[0];
  return formDialog({
    title: "Not the same person", label: "Separate", danger: true, inputs: {},
    content: [
      people.length > 2
        ? el("fieldset", { className: "merge-people" }, el("legend", {}, "Who is somebody else?"),
          ...people.map((person) => personChoice("separate", imageOf(person), person.name, person.albumTitle, () => { chosen = person; })))
        : el("p", {}, `${listed(people.map(({ name, albumTitle }) => `${quoted(name)} in “${albumTitle}”`))} will no longer be connected.`),
      el("p", {}, "Names and tags stay as they are. You can connect them again later."),
    ],
    action: async () => {
      if (!chosen) throw new Error("Choose a person first.");
      await separate(chosen);
    },
  });
}

/** Asks who is really in the chosen photos. `save` closes the dialog. */
export function correctDialog({ name, total, save, ...names }: {
  name: string;
  total: number;
  known: readonly string[];
  offers: Promise<readonly Offer[]>;
  nameLength: number;
  save: (to: NewName) => Promise<void>;
}): HTMLDialogElement {
  const { input, nodes, read } = nameInput(names);
  return formDialog({
    title: "This is someone else", label: "Save", inputs: { name: input },
    content: [
      el("p", {}, `Who is in ${total === 1 ? "this photo" : `these ${photoTotal(total)}`} instead of ${quoted(name)}? Marked faces keep their places.`),
      ...nodes,
    ],
    action: () => save(read()),
  });
}

/** Asks before somebody is taken off the chosen photos. `remove` closes the dialog. */
export const removeFromPhotosDialog = (name: string, total: number, remove: () => Promise<void>): HTMLDialogElement => formDialog({
  title: "Remove from this person", label: "Remove", danger: true, inputs: {}, action: remove,
  content: [el("p", {}, `${quoted(name)} will no longer be tagged in ${photoTotal(total)}. The photos stay where they are.`)],
});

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
            `“${person.name}” will be gone from this album.${withBin ? " Photos in the recycle bin change too." : ""} ` +
            "This cannot be undone in one step: to separate them again, every photo has to be corrected.";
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
