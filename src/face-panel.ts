import { el } from "./dom";
import { areaBetween, moveArea, resizeArea, roundArea, sameArea, shownRectangle } from "./face-areas";
import type { Corner, FaceArea, Point, Size } from "./face-areas";
import { samePerson, smallestSide, tidyName } from "./faces";
import type { FaceOptions, FaceTag, Offer, PhotoFaces, Resembled } from "./faces";
import { isEdited } from "./faces-api";
import { faceImage, fittingOffers, offerText } from "./faces-view";
import { field, submitForm } from "./forms";
import { icon } from "./icons";
import type { IconName } from "./icons";
import { loadMedia } from "./media";
import { ValidationError } from "./store";
import type { Photo } from "./store";
import { suggestTags } from "./tags";

/** A face that recognition found in a photo and nobody named. */
export interface OpenFace {
  readonly id: string;
  readonly area: FaceArea;
  /** Whom it resembles. */
  readonly person?: Resembled;
}

/** What recognition knows about the photos of the viewer. */
export interface FaceFinder {
  /** Resolves when the faces are known. Those of a photo that was edited since then are read again. */
  load(photo?: Photo): Promise<void>;
  /** Resolves when `open` also knows people of other albums, after `load`. Missing if they are not compared. */
  loadOthers?(): Promise<void>;
  /** Reports the tags that a photo has now. */
  tagged(photo: Photo, tags: readonly FaceTag[]): void;
  open(photo: Photo): readonly OpenFace[];
  /** Returns all tags of the photo. */
  confirm(photoId: string, face: OpenFace, person: Resembled): Promise<readonly FaceTag[]>;
  reject(photoId: string, face: OpenFace, person: Resembled): Promise<void>;
}

interface FacePanelOptions {
  options: FaceOptions;
  faces: PhotoFaces;
  /** Only for those who may use recognition in this album. */
  finder?: FaceFinder;
  albumId: string;
  /** Whether the viewer may tag people in every photo. Older services decide it for each photo. */
  mayTag: boolean;
  /** Leads to the photos of a person. */
  onOpenPerson: (personId: string) => void;
  /** Called when somebody was tagged, renamed or removed in a photo. */
  onChange: () => void;
}

/** A tag that is being added or changed. */
interface Draft {
  /** The saved tag, unless this is a new one. */
  tag?: FaceTag;
  /** The face that a new tag is for, if recognition found it. */
  found?: OpenFace;
  area: FaceArea | null;
}

/** Movements up to this many pixels are clicks. */
const clickDistance = 6;
/** The smallest side of a box in pixels, so that it can be taken hold of. */
const smallestBox = 12;
const corners: readonly Corner[] = [[-1, -1], [1, -1], [-1, 1], [1, 1]];
const arrows: Readonly<Record<string, readonly [across: number, down: number]>> = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
};
const keyboardHelp = "Arrow keys move the box, Shift and arrow keys change its size, Ctrl makes small steps. Enter goes to the name.";
const percent = (share: number) => `${Math.round(100 * share)}%`;

function placeBox(box: HTMLElement, area: FaceArea): void {
  for (const [side, share] of [["left", area.x], ["top", area.y], ["width", area.width], ["height", area.height]] as const) {
    box.style.setProperty(side, `${100 * share}%`);
  }
  // The name moves above a box that leaves no room under it.
  box.classList.toggle("is-low", area.y + area.height > 0.88);
}

/**
 * The people in the photo of the viewer: their names in the information panel, their boxes over the
 * photo when somebody asks for them, and the editor for those who may tag. Nothing is loaded before
 * the first call of `show`.
 */
export function createFacePanel({ options, faces, finder, albumId, mayTag, onOpenPerson, onChange }: FacePanelOptions) {
  let photo: Photo | undefined;
  let tags: readonly FaceTag[] = [];
  let open: readonly OpenFace[] = [];
  let loaded = false;
  let reads = 0;
  let image: HTMLImageElement | undefined;
  /** Stays on while moving between photos. */
  let boxesShown = false;
  /** Set while people are being tagged. It then always exists, and is empty at first. */
  let draft: Draft | undefined;
  let saving = false;
  let attempt = { key: "", requestId: "" };
  /** Names of the album, most used first. */
  let known: readonly string[] = [];
  /** People of other albums who can be connected with somebody tagged here. */
  let offers: readonly Offer[] = [];
  const isEditable = (candidate: Photo | undefined) => Boolean(candidate && (options.connect ? mayTag : candidate.canDescribe));
  let mayLeave = () => true;
  let move = (_step: number) => {};
  let refresh = () => {};
  /** The photo without its edit is shown, where the places of the faces do not fit. */
  let isOriginal = false;

  const status = el("p", { className: "visually-hidden", role: "status" });
  const announce = (message: string) => { status.textContent = message; };

  // The names, for everybody

  const problem = el("p", { className: "form-error" });
  problem.setAttribute("role", "alert");
  const guesses = el("ul", { className: "face-guesses" });
  guesses.setAttribute("aria-label", "Suggestions for this photo");
  const note = el("p", { className: "muted" });
  const names = el("ul", { className: "face-names" });
  names.setAttribute("aria-label", "People in this photo");
  const boxesButton = el("button", {
    type: "button", className: "button", onclick: () => { boxesShown = !boxesShown; render(); },
  }, "Show boxes");
  const tagButton = el("button", { type: "button", className: "button", onclick: () => { if (mayLeave()) start(); } }, "Tag people");
  const viewActions = el("div", { className: "description-actions" }, boxesButton, tagButton);
  const overviewHeading = el("h3", { tabIndex: -1 }, "People in this photo");
  const overview = el("div", { className: "face-overview" }, overviewHeading, names, guesses, note, viewActions);

  // The editor

  const heading = el("h3", { tabIndex: -1 }, "Tag people");
  const hint = el("p", { className: "muted" });
  const input = el("input", {
    type: "text", autocomplete: "off", enterKeyHint: "done", maxLength: options.nameLength,
    oninput: () => { suggest(); showActions(); },
  });
  const suggestions = el("div", { className: "tag-suggestions" });
  suggestions.setAttribute("role", "group");
  suggestions.setAttribute("aria-label", "People already tagged in this album");
  const error = el("p", { className: "form-error" });
  error.setAttribute("role", "alert");
  const saveButton = el("button", { type: "submit", className: "button primary" }, "Save");
  const addBoxButton = el("button", { type: "button", className: "button", onclick: () => addBox() }, "Add a box");
  const removeButton = el("button", { type: "button", className: "button danger", onclick: () => void remove() }, "Remove tag");
  const cancelButton = el("button", { type: "button", className: "button", onclick: () => cancel() }, "Cancel");
  const tagged = el("ul", { className: "face-names" });
  tagged.setAttribute("aria-label", "People in this photo");
  // The buttons at the sides of the photo would be in the way of a box.
  const steps = ([["Previous photo", "previous", -1], ["Next photo", "next", 1]] as [string, IconName, number][]).map(([label, glyph, step]) => {
    const button = el("button", { type: "button", className: "viewer-button", title: label, onclick: () => move(step) }, icon(glyph));
    button.setAttribute("aria-label", label);
    return button;
  });
  const editor = el("form", {
    className: "face-editor", noValidate: true, onsubmit: (event) => { event.preventDefault(); void save(); },
  }, el("div", { className: "face-editor-head" }, heading, ...steps,
    el("button", { type: "button", className: "button", onclick: () => { if (release()) stop(); } }, "Done")),
  hint, field("Name", input), suggestions, error,
  el("div", { className: "description-actions" }, saveButton, cancelButton, addBoxButton, removeButton), tagged);

  const element = el("section", {
    className: "viewer-faces",
    // Keeps the keyboard of a phone open, and the button under the finger.
    onmousedown: (event) => {
      if (draft && event.target instanceof Element && event.target.closest("button")) event.preventDefault();
    },
  }, overview, editor, problem, status);
  element.setAttribute("aria-label", "People in this photo");

  // The boxes. Their layer covers exactly the photo, so that shares of the photo are shares of the layer.

  const draftName = el("span", { className: "face-box-name" });
  const draftHelp = el("span", { className: "visually-hidden", id: "face-box-help" }, keyboardHelp);
  const draftBox = el("div", {
    className: "face-box is-draft", tabIndex: 0,
    onkeydown: (event) => onBoxKey(event),
    onfocus: () => showHint(),
    onblur: () => showHint(),
  }, ...corners.map((corner) => {
    const handle = el("span", { className: "face-handle" });
    handle.dataset.corner = corner.join();
    return handle;
  }), draftName, draftHelp);
  // Lets a screen reader pass on the arrow keys.
  draftBox.setAttribute("role", "application");
  draftBox.setAttribute("aria-roledescription", "movable box");
  draftBox.setAttribute("aria-describedby", draftHelp.id);
  const layer = el("div", {
    className: "face-layer", hidden: true,
    onpointerdown: (event) => onPointerDown(event),
    onpointermove: (event) => onPointerMove(event),
    onpointerup: (event) => onPointerUp(event),
    onpointercancel: () => dropGesture(),
  });
  const resized = new ResizeObserver(() => layOut());

  function layOut(): void {
    const stage = layer.parentElement;
    const visible = Boolean(photo && (draft || boxesShown) && !isOriginal && image?.complete && image.naturalWidth);
    layer.hidden = !visible;
    if (draft) showActions();
    if (!visible || !stage || !image) return;
    const place = shownRectangle({ width: stage.clientWidth, height: stage.clientHeight },
      { width: image.naturalWidth, height: image.naturalHeight }, false);
    for (const [side, length] of Object.entries(place)) layer.style.setProperty(side, `${length}px`);
  }

  function showBoxes(): void {
    layer.classList.toggle("is-editing", Boolean(draft));
    // Without the editor the names in the panel say the same.
    if (draft) layer.removeAttribute("aria-hidden");
    else layer.setAttribute("aria-hidden", "true");
    const hadFocus = document.activeElement === draftBox;
    const boxOf = (area: FaceArea, text: string, className: string, choose: () => void, label = text) => {
      const name = el("span", { className: "face-box-name" }, text);
      const box = draft
        ? el("button", { type: "button", className, onclick: () => { if (!dragged) choose(); } }, name)
        : el("span", { className }, name);
      if (draft) box.setAttribute("aria-label", label);
      placeBox(box, area);
      return box;
    };
    layer.replaceChildren(
      // Without the editor only the suggestions appear, because nobody can act on the other faces there.
      ...open.filter((face) => face.id !== draft?.found?.id && (draft || face.person)).map((face) => {
        const text = face.person ? `${face.person.name}?` : "?";
        return boxOf(face.area, text, "face-box is-open", () => selectFound(face), face.person ? text : "Face without a name");
      }),
      ...tags.filter((tag) => tag.area && tag.id !== draft?.tag?.id).map((tag) => boxOf(tag.area!, tag.person.name, "face-box", () => select(tag))),
      ...(draft?.area ? [draftBox] : []));
    if (hadFocus && draftBox.isConnected) draftBox.focus({ preventScroll: true });
    layOut();
    // Opening the editor can still change the space for the photo, back to what the observer saw last.
    requestAnimationFrame(layOut);
  }

  /** Who is connected with the new tag, as long as the suggested name of somebody of another album is not changed. */
  function suggestedJoin(): Resembled["from"] {
    const person = draft?.found?.person;
    return person && samePerson(input.value, person.name) ? person.from : undefined;
  }

  function setArea(area: FaceArea | null): void {
    if (!draft) return;
    draft.area = area;
    if (area) {
      placeBox(draftBox, area);
      if (!draftBox.isConnected) layer.append(draftBox);
    } else draftBox.remove();
    showActions();
  }

  /** The smallest box, as shares of the photo. */
  const smallest = (): Size => ({
    width: Math.max(smallestSide, smallestBox / layer.clientWidth), height: Math.max(smallestSide, smallestBox / layer.clientHeight),
  });

  // Drawing, moving and resizing

  let gesture: {
    pointerId: number; x: number; y: number; from: Point; kind: "draw" | "move" | "resize"; corner?: Corner; before: Draft; moving: boolean;
  } | undefined;
  /** A click that ends a movement does not choose the box under it. */
  let dragged = false;

  function pointAt({ clientX, clientY }: PointerEvent): Point {
    const { left, top, width, height } = layer.getBoundingClientRect();
    return { x: (clientX - left) / width, y: (clientY - top) / height };
  }

  function onPointerDown(event: PointerEvent): void {
    dragged = false;
    if (gesture) {
      // A second finger zooms the page.
      dropGesture();
      return;
    }
    if (!draft || saving || !event.isPrimary || event.button !== 0 || !(event.target instanceof Element)) return;
    const corner = event.target.closest<HTMLElement>("[data-corner]")?.dataset.corner;
    gesture = {
      pointerId: event.pointerId, x: event.clientX, y: event.clientY, from: pointAt(event), before: { ...draft }, moving: false,
      kind: corner ? "resize" : draftBox.contains(event.target) ? "move" : "draw",
      corner: corners.find((candidate) => candidate.join() === corner),
    };
  }

  function onPointerMove(event: PointerEvent): void {
    if (!gesture || !draft || event.pointerId !== gesture.pointerId) return;
    if (!gesture.moving) {
      if (Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) < clickDistance) return;
      if (gesture.kind === "draw" && (draft.tag?.area || draft.tag?.hidden || draft.found)) {
        // Another face, unless the chosen one has changes to lose.
        if (!release()) {
          error.textContent = "Save or cancel this change first.";
          gesture = undefined;
          return;
        }
        startDraft();
      }
      gesture.moving = dragged = true;
      layer.setPointerCapture(event.pointerId);
    }
    const { from, before, kind, corner } = gesture;
    const to = pointAt(event);
    if (kind === "draw") setArea(areaBetween(from, to));
    else if (kind === "move") setArea(moveArea(before.area!, to.x - from.x, to.y - from.y));
    else setArea(resizeArea(before.area!, corner!, to.x - from.x, to.y - from.y, smallest()));
  }

  function onPointerUp(event: PointerEvent): void {
    if (!gesture || !draft || event.pointerId !== gesture.pointerId) return;
    const { moving, kind } = gesture;
    if (!moving) {
      gesture = undefined;
      if (event.target === layer && (draft.tag || draft.found) && !changed()) startDraft();
      return;
    }
    const { area } = draft;
    const least = smallest();
    if (kind === "draw" && area && (area.width < least.width || area.height < least.height)) {
      dropGesture();
      return;
    }
    gesture = undefined;
    // A keyboard on the screen would cover the photo, so there the suggestions come first.
    if (kind === "draw" && event.pointerType !== "touch") input.focus();
    else draftBox.focus({ preventScroll: true });
    if (kind === "draw") input.scrollIntoView({ block: "nearest" });
  }

  /** Takes back a movement that did not end. */
  function dropGesture(): void {
    const last = gesture;
    gesture = undefined;
    if (!last?.moving || !draft) return;
    if (layer.hasPointerCapture(last.pointerId)) layer.releasePointerCapture(last.pointerId);
    if (draft.tag?.id === last.before.tag?.id && draft.found?.id === last.before.found?.id) setArea(last.before.area);
    else setArea(null);
  }

  let placeTimer = 0;
  function onBoxKey(event: KeyboardEvent): void {
    const area = draft?.area;
    if (!area || saving || event.altKey) return;
    const direction = arrows[event.key];
    if (direction) {
      const step = event.ctrlKey || event.metaKey ? 0.002 : 0.01;
      const [across, down] = direction.map((side) => side * step);
      setArea(event.shiftKey ? resizeArea(area, [1, 1], across, down, smallest()) : moveArea(area, across, down));
      window.clearTimeout(placeTimer);
      placeTimer = window.setTimeout(() => {
        const place = draft?.area;
        if (place) {
          announce(`${percent(place.x)} from the left, ${percent(place.y)} from the top, ` +
            `${percent(place.width)} wide, ${percent(place.height)} high.`);
        }
      }, 500);
    } else if (event.key === "Enter") input.focus();
    else if (event.key === "Delete" || event.key === "Backspace") {
      if (draft?.tag) void remove();
      else cancel();
    } else return;
    event.preventDefault();
    // The viewer would move on to another photo.
    event.stopPropagation();
  }

  function addBox(): void {
    if (saving || layer.hidden) return;
    // As large as a face in a group photo, and square on the screen.
    const side = 0.25 * Math.min(layer.clientWidth, layer.clientHeight);
    const [width, height] = [side / layer.clientWidth, side / layer.clientHeight];
    setArea({ x: (1 - width) / 2, y: (1 - height) / 2, width, height });
    draftBox.focus({ preventScroll: true });
  }

  // The editor

  function changed(): boolean {
    if (!draft) return false;
    const { tag, area, found } = draft;
    if (found) return tidyName(input.value) !== (found.person?.name ?? "") || !sameArea(area, found.area);
    return tag ? tidyName(input.value) !== tag.person.name || !sameArea(area && roundArea(area), tag.area)
      : Boolean(area || input.value.trim());
  }

  function showHint(): void {
    const byKeyboard = draftBox.isConnected && draftBox.matches(":focus-visible");
    hint.textContent = byKeyboard ? keyboardHelp
      : isOriginal ? "Show the edited version to mark faces."
      : draft?.tag?.hidden ? "The face is outside the edited picture. You can change the name or remove the tag."
      : draft?.tag ? draft.area ? "Change the name or the box, or remove the tag." : "Draw a box around the face, or change the name."
      : suggestedJoin() ? `Adding this name also connects ${draft!.found!.person!.name} with the album “${suggestedJoin()!.albumTitle}”.`
      : draft?.area ? "Who is this? Drag the box or its corners to adjust it."
      : "Draw a box around a face, or enter a name without a box.";
  }

  function showActions(): void {
    const busy = changed() || Boolean(draft?.tag || draft?.found);
    cancelButton.hidden = !busy;
    removeButton.hidden = !draft?.tag;
    addBoxButton.hidden = Boolean(draft?.area || draft?.tag?.hidden) || isOriginal || !image?.naturalWidth;
    saveButton.textContent = draft?.tag ? "Save" : "Add";
    if (saving) saveButton.setAttribute("aria-disabled", "true");
    else saveButton.removeAttribute("aria-disabled");
    input.readOnly = saving;
    const name = tidyName(input.value);
    draftName.textContent = name;
    draftBox.setAttribute("aria-label", name ? `Box of ${name}` : "New box");
    showHint();
  }

  function suggest(): void {
    const own = draft?.tag?.person.name;
    // Drawing a box around somebody who is only mentioned completes that tag.
    const present = tags.filter(({ area }) => area || !draft?.area).map(({ person }) => person.name);
    const typed = input.value === own ? "" : input.value;
    suggestions.replaceChildren(...suggestTags(known, own ? [...present, own] : present, typed)
      .map((name) => el("button", {
        type: "button", className: "tag-suggestion", onclick: () => { if (!saving) { input.value = name; void save(); } },
      }, name)), ...fittingOffers(offers, typed).map((offer) => el("button", {
      type: "button", className: "tag-suggestion", onclick: () => { if (!saving) { input.value = offer.name; void save(offer); } },
    }, offerText(offer))));
    suggestions.hidden = !suggestions.childElementCount;
    // The names take room from the photo.
    layOut();
  }

  /** Makes room for the next person, or opens the tag of somebody or a face without a name. */
  function startDraft(tag?: FaceTag, found?: OpenFace): void {
    draft = { tag, found, area: (tag ?? found)?.area ?? null };
    input.value = (tag ?? found)?.person?.name ?? "";
    input.removeAttribute("aria-invalid");
    error.textContent = "";
    if (draft.area) placeBox(draftBox, draft.area);
    render();
  }

  function select(tag: FaceTag): void {
    if (saving || draft?.tag?.id === tag.id) return;
    if (!release()) {
      error.textContent = "Save or cancel this change first.";
      return;
    }
    startDraft(tag);
    if (tag.area) draftBox.focus({ preventScroll: true });
  }

  function selectFound(face: OpenFace): void {
    if (saving || draft?.found?.id === face.id) return;
    if (!release()) {
      error.textContent = "Save or cancel this change first.";
      return;
    }
    startDraft(undefined, face);
    draftBox.focus({ preventScroll: true });
  }

  function start(found?: OpenFace): void {
    if (!isEditable(photo)) return;
    startDraft(undefined, found);
    if (found) {
      input.focus();
      input.select();
    } else heading.focus();
    void loadKnown();
  }

  function stop(): void {
    draft = undefined;
    render();
    tagButton.focus();
  }

  function cancel(): void {
    if (saving) return;
    startDraft();
    keepFocus();
  }

  /** The control with the focus may be gone. A keyboard on the screen should not open for that. */
  function keepFocus(): void {
    const { activeElement } = document;
    const isShown = activeElement instanceof HTMLElement && activeElement.closest(".viewer-frame") && activeElement.offsetParent !== null;
    if (!isShown) heading.focus();
  }

  function release(): boolean {
    if (!saving && !changed()) return true;
    saveButton.focus();
    return false;
  }

  async function loadOffers(): Promise<void> {
    if (!options.connect) return;
    // Without an answer, names can still be typed.
    offers = await faces.offers(albumId).catch(() => []);
    if (draft) suggest();
  }

  async function loadKnown(): Promise<void> {
    void loadOffers();
    try {
      const people = await faces.people(albumId);
      known = people.map(({ name }) => name);
    } catch {
      // Names can still be typed.
      return;
    }
    if (draft) suggest();
  }

  /** Runs a change of this photo's tags. Returns whether it succeeded while the photo was still there. */
  async function change(action: (photoId: string) => Promise<readonly FaceTag[]>): Promise<boolean> {
    if (saving || !photo) return false;
    const changed = photo;
    const target = changed.id;
    let result: readonly FaceTag[] | undefined;
    let edited = false;
    saving = true;
    showActions();
    await submitForm(error, { name: input }, async () => {
      try {
        result = await action(target);
      } catch (reason) {
        // The tag may be gone, or somebody else tagged the same person.
        edited = isEdited(reason);
        if (!edited && !(reason instanceof ValidationError)) result = await recheck(target);
        throw reason;
      }
    });
    saving = false;
    const succeeded = !error.textContent;
    if (succeeded) onChange();
    if (result) take(changed, result);
    if (edited && photo?.id === target) {
      const name = draft?.tag ? "" : input.value;
      refresh();
      if (draft) input.value = name;
      error.textContent = "Someone else edited this photo. Mark the face again.";
      showActions();
      return false;
    }
    if (!result || photo?.id !== target) {
      showActions();
      return false;
    }
    problem.replaceChildren();
    known = [...known, ...tags.map(({ person }) => person.name).filter((name) => !known.some((other) => samePerson(other, name)))];
    if (!succeeded) {
      // Saving again then adds the tag anew.
      if (draft?.tag && !tags.some(({ id }) => id === draft?.tag?.id)) draft.tag = undefined;
      render();
      return false;
    }
    if (draft) startDraft();
    else render();
    keepFocus();
    return true;
  }

  const recheck = (photoId: string) => faces.tags(albumId, photoId).catch(() => undefined);

  function take(of: Photo, next: readonly FaceTag[]): void {
    finder?.tagged(of, next);
    if (photo?.id !== of.id) return;
    ++reads;
    tags = next;
    loaded = true;
  }

  let deciding = false;
  /** Answers a suggestion. */
  async function decide(face: OpenFace, person: Resembled, isRight: boolean): Promise<void> {
    if (!finder || deciding || !photo) return;
    const decided = photo;
    const target = decided.id;
    deciding = true;
    problem.replaceChildren();
    let failure = "";
    let result: readonly FaceTag[] | void;
    try {
      result = isRight ? await finder.confirm(target, face, person) : await finder.reject(target, face, person);
    } catch (reason) {
      failure = reason instanceof Error ? reason.message : "The answer could not be saved.";
      result = await recheck(target);
    }
    deciding = false;
    // Even without success, because the face can have its name while the albums are not connected.
    if (isRight) onChange();
    if (result) take(decided, result);
    if (photo?.id !== target) return;
    problem.replaceChildren(failure);
    const row = [...guesses.children].findIndex((item) => item.contains(document.activeElement));
    render();
    if (row >= 0) (guesses.children[Math.min(row, guesses.childElementCount - 1)]?.querySelector("button") ?? overviewHeading).focus();
    if (!failure) announce(isRight ? `${person.name} added${person.from ? ` and connected with “${person.from.albumTitle}”` : ""}.` : `This is not ${person.name}.`);
    findOthers();
  }

  function guessRow(face: OpenFace, person: Resembled): HTMLElement {
    const from = person.from ? ` from ${person.from.albumTitle}` : "";
    const answer = (text: string, label: string, run: () => void) => {
      const button = el("button", { type: "button", className: "button", onclick: run }, text);
      button.setAttribute("aria-label", label);
      return button;
    };
    return el("li", {},
      faceImage(photo, face.area, (picture, link, failed) => void loadMedia(picture, link, "thumbnail", failed)),
      el("span", { className: "face-guess-name" }, `${person.name}?`, ...(from ? [el("span", { className: "muted" }, from)] : [])),
      el("div", { className: "face-guess-answers" },
        answer("Yes", `Yes, this is ${person.name}${from}`, () => void decide(face, person, true)),
        answer("No", `No, this is not ${person.name}${from}`, () => void decide(face, person, false)),
        answer("Change", `Change ${person.name} to another name`, () => { if (mayLeave()) start(face); })));
  }

  /** With an offer, the person here is also connected with that one of another album. */
  async function save(offer?: Offer): Promise<void> {
    if (!draft) return;
    const { tag } = draft;
    const name = tidyName(input.value);
    const area = draft.area && roundArea(draft.area);
    const editVersion = photo?.editVersion;
    const other = offer ?? suggestedJoin();
    const join = other && { albumId: other.albumId, personId: other.personId };
    const saved = await change((photoId) => {
      if (!name) throw new ValidationError("name", "Enter a name.");
      if (tag) {
        return join || changed() ? faces.changeTag(albumId, photoId, tag.id, {
          ...((join || name !== tag.person.name) && { name }), ...(join && { join }), ...(area && !sameArea(area, tag.area) && { area, editVersion }),
        }) : Promise.resolve(tags);
      }
      // Trying again after a lost answer does not tag the person twice.
      const key = JSON.stringify([photoId, name, area, join]);
      if (attempt.key !== key) attempt = { key, requestId: crypto.randomUUID() };
      return faces.addTag(albumId, photoId, name, area, attempt.requestId, editVersion, join);
    });
    if (join) void loadOffers();
    if (!saved) return;
    attempt = { key: "", requestId: "" };
    announce(tag ? `${name} saved.` : `${name} added.`);
  }

  async function remove(): Promise<void> {
    const tag = draft?.tag;
    if (tag && await change((photoId) => faces.removeTag(albumId, photoId, tag.id))) announce(`${tag.person.name} removed from this photo.`);
  }

  // Everything

  function render(): void {
    const editable = isEditable(photo) && loaded;
    open = editable && finder && photo ? finder.open(photo) : [];
    const suggested = open.flatMap((face) => face.person ? [{ face, person: face.person }] : []);
    guesses.hidden = !suggested.length;
    overview.hidden = Boolean(draft);
    editor.hidden = !draft;
    names.hidden = !tags.length;
    note.hidden = Boolean(tags.length || suggested.length || problem.childNodes.length);
    note.textContent = loaded ? "Nobody is tagged yet." : "Loading people…";
    boxesButton.hidden = !suggested.length && !tags.some(({ area }) => area);
    boxesButton.setAttribute("aria-pressed", String(boxesShown));
    tagButton.hidden = !editable;
    viewActions.hidden = boxesButton.hidden && tagButton.hidden;
    tagged.hidden = !tags.length;
    if (draft) {
      tagged.replaceChildren(...tags.map((tag) => {
        const button = el("button", { type: "button", onclick: () => select(tag) },
          tag.area ? tag.person.name : `${tag.person.name} (${tag.hidden ? "outside the picture" : "no box"})`);
        button.setAttribute("aria-pressed", String(tag.id === draft?.tag?.id));
        return el("li", {}, button);
      }));
      suggest();
      showActions();
    } else {
      const people = new Map(tags.map(({ person }) => [person.id, person.name]));
      names.replaceChildren(...[...people].map(([id, name]) => el("li", {}, el("button", {
        type: "button", title: `Show the photos of ${name}`, onclick: () => { if (mayLeave()) onOpenPerson(id); },
      }, name))));
      const key = suggested.map(({ face, person }) => `${face.id} ${person.name} ${person.from?.personId ?? ""}`).join();
      if (guesses.dataset.key !== key) {
        guesses.dataset.key = key;
        guesses.replaceChildren(...suggested.map(({ face, person }) => guessRow(face, person)));
      }
    }
    element.closest(".viewer-frame")?.classList.toggle("is-tagging", Boolean(draft));
    showBoxes();
  }

  async function load(): Promise<void> {
    const shown = photo;
    if (!shown) return;
    const read = ++reads;
    problem.replaceChildren();
    try {
      const found = await faces.tags(albumId, shown.id);
      if (read !== reads) return;
      take(shown, found);
    } catch (reason) {
      if (read !== reads) return;
      problem.replaceChildren(reason instanceof Error ? reason.message : "The people could not be loaded.", " ",
        el("button", { type: "button", className: "button", onclick: () => void load() }, "Try again"));
    }
    render();
  }

  /** Suggestions are an extra: without them, people can still be tagged by hand. */
  function findFaces(): void {
    finder?.load(photo).then(() => {
      if (photo && loaded) finder.tagged(photo, tags);
      render();
      findOthers();
    }, () => {});
  }

  /** Only when they are needed, because it takes the faces of other albums. */
  function findOthers(): void {
    if (!finder?.loadOthers || !photo || !finder.open(photo).some(({ person }) => !person)) return;
    void finder.loadOthers().then(render);
  }

  render();

  return {
    element,
    /** Goes over the photo in the viewer. */
    layer,
    /** Connects the panel with its viewer, which tells whether nothing unsaved would be lost. */
    attach(viewer: { stage: HTMLElement; mayLeave: () => boolean; move: (step: number) => void; refresh: () => void }): void {
      ({ mayLeave, move, refresh } = viewer);
      resized.observe(viewer.stage);
    },
    /** The image that shows the photo now, which may be the only one. */
    placeOver(shown: HTMLImageElement, isOnly: boolean, isUnedited = false): void {
      image = shown;
      isOriginal = isUnedited;
      for (const button of steps) button.hidden = isOnly;
      shown.addEventListener("load", () => { if (image === shown) layOut(); });
      layOut();
    },
    show(next: Photo | undefined): void {
      if (next && next.id === photo?.id && next.editVersion === photo.editVersion) return;
      dropGesture();
      photo = next;
      tags = [];
      loaded = false;
      ++reads;
      problem.replaceChildren();
      if (draft && isEditable(next)) startDraft();
      else {
        const hadFocus = editor.contains(document.activeElement);
        draft = undefined;
        render();
        if (next && hadFocus) overviewHeading.focus();
      }
      if (!next) return;
      void load();
      findFaces();
    },
    get editing() { return Boolean(draft); },
    /** Whether the viewer may move on. A tag that is not saved stays open. */
    release,
    /** Leaves the tag, and then the editor. Returns whether there was anything to leave. */
    escape(): boolean {
      if (!draft) return false;
      if (saving) return true;
      if (draft.tag || draft.found || changed()) cancel();
      else stop();
      return true;
    },
  };
}

export type FacePanel = ReturnType<typeof createFacePanel>;
