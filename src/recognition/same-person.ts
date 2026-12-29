import { el } from "../dom";
import type { HumanPerson, PhotoFaces } from "../faces";
import { samePerson } from "../faces";
import { faceImage } from "../faces-view";
import type { PhotoPlace } from "../overview";
import type { Album, Photo } from "../store";
import type { LoadThumbnail } from "../thumbnails";
import { mainPerson } from "./across";
import type { SamePerson } from "./across";
import type { AcrossState } from "./across-state";

/** How many questions appear at once. Every answer makes room for the next one. */
const questionsAtOnce = 6;

/** Asks whether people of other albums are the same as those of this one. Only a "yes" connects them. */
export function createSamePerson({ album, across, faces, openPhotos, load, announce, reload }: {
  album: Album;
  across: AcrossState;
  faces: PhotoFaces;
  /** Photos of any album. */
  openPhotos: (places: readonly PhotoPlace[]) => Promise<readonly Photo[]>;
  load: LoadThumbnail;
  announce: (message: string, isError?: boolean) => void;
  /** Reads who is in all albums again and shows the page anew. */
  reload: () => Promise<void>;
}) {
  const photos = new Map<string, Photo>(album.photos.map((photo) => [photo.id, photo]));
  /** Photos that were asked for, whether they came or not. */
  const asked = new Set(photos.keys());
  const arrived = new Set(photos.keys());
  const list = el("ul", { className: "same-people" });
  const rest = el("p", { className: "muted" });
  const heading = el("h2", { tabIndex: -1 }, "Same person?");
  const element = el("section", { className: "recognition-section", hidden: true }, heading,
    el("p", { className: "muted" }, "They may be in several of your albums. A yes shows their photos on one page. Each album keeps its own name, and everybody still sees only their own albums."),
    list, rest);
  let isAnswering = false;

  async function answer(card: HTMLElement, action: () => Promise<unknown>, message: string): Promise<void> {
    if (isAnswering) return;
    isAnswering = true;
    for (const button of card.querySelectorAll("button")) button.setAttribute("aria-disabled", "true");
    const row = [...list.children].indexOf(card);
    const hadFocus = card.contains(document.activeElement);
    let failure: unknown;
    try {
      await action();
    } catch (reason) {
      failure = reason;
    }
    // Somebody else may have changed these people, which can be why it failed.
    await reload();
    isAnswering = false;
    show();
    if (failure) announce(failure instanceof Error ? failure.message : "The answer could not be saved. Please retry.", true);
    else announce(message);
    if (!hadFocus || !element.isConnected) return;
    // Not on a button: pressing a key twice must not answer the next question.
    const next = list.children[Math.min(row, list.childElementCount - 1)]?.querySelector<HTMLElement>("h3");
    (next ?? document.querySelector<HTMLElement>(".gallery-content h1"))?.focus();
  }

  function card(question: SamePerson): HTMLElement {
    const { own, other, byName } = question;
    const here = own.people.find(({ albumId }) => albumId === album.id)!;
    const there = mainPerson(other);
    const isSameName = samePerson(here.name, there.name);
    const side = (person: HumanPerson, albums: number) => el("div", {},
      faceImage(photos.get(person.face?.photoId ?? ""), person.face?.area, load),
      el("span", { className: "same-person-name" }, person.name),
      el("span", { className: "muted" }, person.albumTitle + (albums > 1 ? ` and ${albums - 1} more` : "")));
    const button = (text: string, label: string, onclick: () => void) => {
      const result = el("button", { type: "button", className: "button", onclick }, text);
      result.setAttribute("aria-label", label);
      return result;
    };
    const both = isSameName ? `“${here.name}”` : `“${here.name}” and “${there.name}”`;
    const place = { albumId: there.albumId, personId: there.id };
    const item = el("li", { className: byName ? "is-weak" : "" },
      el("h3", { tabIndex: -1 }, isSameName ? `Is this the same ${here.name}?` : `Are ${here.name} and ${there.name} the same person?`),
      el("div", { className: "same-person-faces" }, side(here, 1), side(there, other.people.length)),
      el("p", { className: "muted" }, byName ? "Only the names are the same. Their faces could not be compared." : "Their faces look similar."),
      el("div", { className: "face-guess-answers" },
        button("Yes", `Yes, ${both} ${isSameName ? "is" : "are"} the same person`, () => void answer(item, () => faces.join(album.id, here.id, place),
          `“${here.name}” is now connected with “${there.name}” in ${there.albumTitle}.`)),
        button("No", `No, ${both} ${isSameName ? "is not" : "are not"} the same person`, () => void answer(item, () => faces.different(album.id, here.id, place),
          `“${here.name}” and “${there.name}” in ${there.albumTitle} are not the same person. You will not be asked again.`)),
        button("Later", `Ask later about ${both}`, () => void answer(item, async () => across.postpone(question), "You will be asked again another time."))));
    item.dataset.key = `${here.id} ${there.id}`;
    if (there.face && !arrived.has(there.face.photoId)) item.dataset.waiting = "true";
    return item;
  }

  function show(): void {
    if (isAnswering) return;
    const { questions } = across.compare(album.id);
    const shown = questions.slice(0, questionsAtOnce);
    element.hidden = !shown.length;
    rest.hidden = questions.length <= shown.length;
    rest.textContent = `${questions.length - shown.length} more after these.`;
    const cards = shown.map((question) => {
      const next = card(question);
      // Questions that are on the screen already stay, with their pictures.
      return ([...list.children] as HTMLElement[]).find((old) => old.dataset.key === next.dataset.key && old.textContent === next.textContent
        && !old.dataset.waiting && !old.querySelector("[aria-disabled]")) ?? next;
    });
    if (cards.length !== list.childElementCount || cards.some((next, index) => next !== list.children[index])) {
      const focused = document.activeElement as HTMLElement | null;
      const key = focused?.closest<HTMLElement>(".same-people > li")?.dataset.key;
      list.replaceChildren(...cards);
      if (key) {
        const again = cards.find(({ dataset }) => dataset.key === key);
        const target = [...again?.querySelectorAll<HTMLElement>("h3, button") ?? []].find(({ textContent }) => textContent === focused!.textContent);
        target?.focus({ preventScroll: true });
      }
    }
    void loadPhotos(shown);
  }

  /** The faces only help to answer, so a photo that is missing leaves an empty picture. */
  async function loadPhotos(shown: readonly SamePerson[]): Promise<void> {
    const places = shown.flatMap(({ other }) => {
      const { albumId, face } = mainPerson(other);
      return face && !asked.has(face.photoId) ? [{ albumId, photoId: face.photoId }] : [];
    });
    if (!places.length) return;
    for (const { photoId } of places) asked.add(photoId);
    for (const photo of await openPhotos(places).catch(() => [])) photos.set(photo.id, photo);
    for (const { photoId } of places) arrived.add(photoId);
    show();
  }

  return { element, show };
}

export type SamePersonSection = ReturnType<typeof createSamePerson>;