import { el } from "../dom";
import type { NewName, Offer, Resembled } from "../faces";
import { faceImage, formDialog, nameInput } from "../faces-view";
import type { Album, Photo } from "../store";
import type { LoadThumbnail } from "../thumbnails";
import type { FoundFace } from "./match";
import type { NamingResult } from "./recognition";
import { facesText } from "./scan-panel";

const point = (term: string, text: string): readonly HTMLElement[] => [el("dt", {}, term), el("dd", {}, text)];

/** Explains recognition before an Admin turns it on. `turnOn` closes the dialog. */
export function consentDialog(album: Album, turnOn: () => Promise<void>): HTMLDialogElement {
  const dialog = formDialog({
    title: `Turn on face recognition for “${album.title}”?`, label: "Turn on", inputs: {}, action: turnOn,
    content: [
      el("p", {}, "Galleb can find the faces in this album and suggest which of them show the same person. It never names anybody by itself."),
      el("dl", { className: "recognition-facts" },
        ...point("Where it happens", "Only on the device of the person who starts a scan. Photos are never sent to a recognition service."),
        ...point("What is stored", "For every face, its place in the photo and 128 numbers calculated from it. They stay in this album and are never linked to accounts."),
        ...point("Who can use it", "Admins and Contributors of this album. Their devices receive the numbers to compare faces, but never show them. Everybody else sees only the names that somebody confirmed."),
        ...point("Other albums", "The device of an Admin or Contributor also compares these faces with their other albums that use face recognition, and asks whether two people are the same. Members of the other albums get nothing from this album."),
        ...point("How to remove it", "Turn it off in the album details. That deletes all face data and suggestions, and keeps the confirmed names. Deleting a photo, a person or the album deletes the face data that belongs to it.")),
      el("p", { className: "muted" }, "Face data is personal. Make sure that the people in the photos agree."),
    ],
  });
  // Starts at the top of the explanation, not at the buttons under it.
  const heading = dialog.querySelector("h2")!;
  heading.tabIndex = -1;
  heading.autofocus = true;
  return dialog;
}

export function turnOffDialog(album: Album, turnOff: () => Promise<void>): HTMLDialogElement {
  return formDialog({
    title: "Turn off face recognition?", label: "Turn off and delete", danger: true, inputs: {}, action: turnOff,
    content: [el("p", {}, `All face data and suggestions of “${album.title}” will be deleted. Names that somebody gave or confirmed stay. ` +
      "To use recognition again, the photos have to be scanned again.")],
  });
}

/** Asks who the faces show. The actions close the dialog. */
export function reviewDialog({ faces, suggested, known, offers, nameLength, photos, load, loadPhotos, name, reject }: {
  faces: readonly FoundFace[];
  /** Whom the faces resemble. */
  suggested?: Resembled;
  /** Names of the album, most used first. */
  known: readonly string[];
  /** People of other albums who can be connected with somebody here. */
  offers?: Promise<readonly Offer[]>;
  nameLength: number;
  photos: ReadonlyMap<string, Photo>;
  load: LoadThumbnail;
  loadPhotos: (photoIds: readonly string[]) => Promise<readonly Photo[]>;
  name: (to: NewName, faces: readonly FoundFace[]) => Promise<void>;
  reject: (faces: readonly FoundFace[]) => Promise<void>;
}): HTMLDialogElement {
  const chosen = new Set(faces);
  const single = faces.length === 1;

  /** Only screen readers use the names of the photos, so the dialog does not wait for them. */
  const names = loadPhotos([...new Set(faces.map(({ photoId }) => photoId))])
    .then((complete) => new Map(complete.map(({ id, name }) => [id, name])), () => new Map<string, string>());
  const boxes = faces.map((found) => {
    const photo = photos.get(found.photoId);
    const image = faceImage(photo, found.face.area, load);
    const text = el("span", { className: "visually-hidden" });
    const describe = (name = photo?.name) => { text.textContent = `Face in ${name || "a photo"}`; };
    describe();
    void names.then((known) => describe(known.get(found.photoId)));
    if (single) return { item: el("div", { className: "face-choice" }, image, text) };
    const box = el("input", {
      type: "checkbox", checked: true,
      onchange: () => {
        if (box.checked) chosen.add(found);
        else chosen.delete(found);
        count();
      },
    });
    return { item: el("label", { className: "face-choice" }, box, image, text), box };
  });
  const total = el("span", {});
  total.setAttribute("aria-live", "polite");
  const all = el("button", {
    type: "button", className: "button", onclick: () => {
      const select = chosen.size < faces.length;
      for (const [index, found] of faces.entries()) {
        boxes[index].box!.checked = select;
        if (select) chosen.add(found);
        else chosen.delete(found);
      }
      count();
    },
  });
  function count(): void {
    total.textContent = `${chosen.size} of ${facesText(faces.length)} selected`;
    all.textContent = chosen.size < faces.length ? "Select all" : "Select none";
  }
  count();
  const choice = single ? boxes[0].item : el("fieldset", { className: "face-choices" },
    el("legend", {}, "Take out the faces of other people"),
    el("div", { className: "face-choices-head" }, total, all),
    el("div", { className: "face-choice-grid" }, ...boxes.map(({ item }) => item)));

  const { input, nodes, read } = nameInput({ known, offers, nameLength, suggested: suggested?.name, from: suggested?.from });

  const selected = (): readonly FoundFace[] => {
    if (!chosen.size) throw new Error("Select at least one face.");
    return faces.filter((found) => chosen.has(found));
  };
  return formDialog({
    title: suggested ? `Is this ${suggested.name}?` : "Who is this?",
    label: suggested ? "Confirm" : "Save", inputs: { name: input },
    content: [
      ...(suggested ? [el("p", {}, suggested.from
        ? `This is only a guess from similar faces in “${suggested.from.albumTitle}”. If you confirm, ${suggested.name} is connected with that album. Change the name if it is somebody else.`
        : "This is only a guess from similar faces. Change the name if it is somebody else.")] : []),
      choice, ...nodes,
    ],
    action: async () => {
      const to = read();
      await name(to, selected());
    },
    ...(suggested && { other: [`Not ${suggested.name}`, async () => reject(selected())] as const }),
  });
}

/** Says what became of the chosen faces. */
export function describeNaming({ done, skipped }: NamingResult, success: (faces: string) => string): string {
  const reasons: Readonly<Record<string, string>> = {
    taken: "somebody else gave another name meanwhile",
    forbidden: "you can tag only photos that you added",
    full: "the photo has too many tags",
    gone: "no longer in the album",
  };
  return [
    ...(done.length ? [success(facesText(done.length))] : []),
    ...[...new Set(skipped.map(({ reason }) => reason))].map((reason) =>
      `${facesText(skipped.filter((face) => face.reason === reason).length)} skipped: ${reasons[reason] ?? "not possible"}.`),
  ].join(" ");
}