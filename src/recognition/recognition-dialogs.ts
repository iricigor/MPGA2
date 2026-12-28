import { el } from "../dom";
import { samePerson, tidyName } from "../faces";
import type { PersonName } from "../faces";
import { faceImage, formDialog } from "../faces-view";
import { field } from "../forms";
import type { Album, Photo } from "../store";
import { ValidationError } from "../store";
import { suggestTags } from "../tags";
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
        ...point("What is stored", "For every face, its place in the photo and 128 numbers calculated from it. They stay in this album and are never compared with other albums or linked to accounts."),
        ...point("Who can use it", "Admins and Contributors of this album. Their devices receive the numbers to compare faces, but never show them. Everybody else sees only the names that somebody confirmed."),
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
export function reviewDialog({ faces, suggested, known, nameLength, photos, load, name, reject }: {
  faces: readonly FoundFace[];
  /** Whom the faces resemble. */
  suggested?: PersonName;
  /** Names of the album, most used first. */
  known: readonly string[];
  nameLength: number;
  photos: ReadonlyMap<string, Photo>;
  load: LoadThumbnail;
  name: (name: string, faces: readonly FoundFace[]) => Promise<void>;
  reject: (faces: readonly FoundFace[]) => Promise<void>;
}): HTMLDialogElement {
  const chosen = new Set(faces);
  const single = faces.length === 1;

  const boxes = faces.map((found) => {
    const photo = photos.get(found.photoId);
    const image = faceImage(photo, found.face.area, load);
    const text = el("span", { className: "visually-hidden" }, `Face in ${photo?.name ?? "a photo"}`);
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

  const input = el("input", {
    type: "text", autocomplete: "off", enterKeyHint: "done", maxLength: nameLength, value: suggested?.name ?? "",
    autofocus: !suggested, oninput: () => suggest(),
  });
  const suggestions = el("div", { className: "tag-suggestions" });
  suggestions.setAttribute("role", "group");
  suggestions.setAttribute("aria-label", "People already tagged in this album");
  function suggest(): void {
    const typed = input.value;
    const names = suggestTags(known, known.filter((other) => samePerson(other, typed)), samePerson(typed, suggested?.name ?? "") ? "" : typed);
    suggestions.replaceChildren(...names.map((other) => el("button", {
      type: "button", className: "tag-suggestion", onclick: () => { input.value = other; suggest(); input.focus(); },
    }, other)));
    suggestions.hidden = !names.length;
  }
  suggest();

  const selected = (): readonly FoundFace[] => {
    if (!chosen.size) throw new Error("Select at least one face.");
    return faces.filter((found) => chosen.has(found));
  };
  return formDialog({
    title: suggested ? `Is this ${suggested.name}?` : "Who is this?",
    label: suggested ? "Confirm" : "Save", inputs: { name: input },
    content: [
      ...(suggested ? [el("p", {}, "This is only a guess from similar faces. Change the name if it is somebody else.")] : []),
      choice, field("Name", input), suggestions,
    ],
    action: async () => {
      const text = tidyName(input.value);
      if (!text) throw new ValidationError("name", "Enter a name.");
      await name(text, selected());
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