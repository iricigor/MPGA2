import { photosText } from "../bulk";
import { el } from "../dom";
import type { Human, NewName, Person, PhotoFaces, Resembled } from "../faces";
import { faceImage } from "../faces-view";
import type { Album, Photo } from "../store";
import type { LoadThumbnail } from "../thumbnails";
import { mainPerson } from "./across";
import type { AcrossState } from "./across-state";
import { groupFaces } from "./match";
import type { FoundFace } from "./match";
import { describeNaming, reviewDialog } from "./recognition-dialogs";
import type { RecognitionState } from "./recognition-state";
import type { FaceRecognition, NamingResult } from "./recognition";
import type { SamePersonSection } from "./same-person";

/** How many cards appear at once. A crowd can have hundreds of strangers. */
const cardsAtOnce = 60;
/** How long calculations may keep the page from reacting, in milliseconds. */
const longestStep = 12;

const size = ({ face: { area } }: FoundFace): number => area ? area.width * area.height : 0;
const photosOf = (faces: readonly FoundFace[]): number => new Set(faces.map(({ photoId }) => photoId)).size;

export function resembled(human: Human): Resembled {
  const { id, name, albumId, albumTitle } = mainPerson(human);
  return { id, name, from: { albumId, personId: id, albumTitle } };
}

/** Faces that may show the same person, for one card. */
interface Bundle {
  readonly key: string;
  readonly faces: readonly FoundFace[];
  readonly person?: Resembled;
}

interface FacesPageOptions {
  album: Album;
  people: readonly Person[];
  /** Shows the people who have a name. */
  showPeople: (people: readonly Person[]) => readonly Node[];
  faces: PhotoFaces;
  recognition: FaceRecognition;
  state: RecognitionState;
  across: AcrossState;
  /** Missing with a service that does not compare albums. */
  askSame?: (reload: () => Promise<void>) => SamePersonSection;
  isScanning: () => boolean;
  onScan: () => Promise<void>;
  openDialog: (dialog: HTMLDialogElement) => void;
  announce: (message: string, isError?: boolean) => void;
  load: LoadThumbnail;
  /** Completes photos of the album, for example with their names. */
  loadPhotos: (photoIds: readonly string[]) => Promise<readonly Photo[]>;
}

/** The Faces page of an album with recognition: named people, suggestions, and similar faces without a name. */
export function createFacesPage({ album, people, showPeople, faces, recognition, state, across, askSame, isScanning, onScan, openDialog, announce, load, loadPhotos }: FacesPageOptions) {
  const photos: ReadonlyMap<string, Photo> = new Map(album.photos.map((photo) => [photo.id, photo]));
  /** Everybody who can open this page may name faces. Older services allow it only in their own photos. */
  const mayTag = (photoId: string) => Boolean(album.faces?.connect || photos.get(photoId)?.canDescribe);
  let known = people;
  let turns = 0;
  let closed = false;
  let groups: readonly Bundle[] = [];

  const progress = el("p", { className: "muted" }, "Looking for new photos…");
  progress.setAttribute("aria-live", "polite");
  const scanButton = el("button", {
    type: "button", className: "button primary", hidden: true,
    onclick: async () => {
      if (scanButton.getAttribute("aria-disabled")) return;
      scanButton.setAttribute("aria-disabled", "true");
      await onScan();
      scanButton.removeAttribute("aria-disabled");
    },
  }, "Scan photos");
  const bar = el("div", { className: "recognition-bar" }, progress, scanButton);
  const named = el("div", {}, ...showPeople(known));
  const problem = el("div", { className: "recognition-problem", hidden: true });
  problem.setAttribute("role", "alert");
  const suggested = section("Suggestions", "They look similar to somebody with a name. Check them before you confirm.");
  const unnamed = section("Unnamed people", "Faces that look like the same person. Choose one to say who it is.");
  const once = el("details", { className: "seen-once", hidden: true, ontoggle: () => { if (once.open) singles.draw(); } });
  const onceLabel = el("summary", {});
  const singles = cardList(() => once.open);
  once.append(onceLabel, singles.list, singles.more);

  function section(title: string, text: string) {
    const heading = el("h2", { tabIndex: -1 }, title);
    const cards = cardList(() => true);
    const element = el("section", { className: "recognition-section", hidden: true }, heading,
      el("p", { className: "muted" }, text), cards.list, cards.more);
    return { element, heading, ...cards };
  }

  function card({ key, faces: found, person }: Bundle, number: number): HTMLElement {
    const best = found.reduce((largest, face) => size(face) > size(largest) ? face : largest);
    const total = photosText(photosOf(found));
    const button = el("button", {
      type: "button", className: `face-card ${person ? "is-suggestion" : "is-unnamed"}`, onclick: () => review(found, person),
    },
    faceImage(photos.get(best.photoId), best.face.area, load),
    el("span", { className: "face-card-name" }, person ? `${person.name}?` : "Add a name"),
    ...(person?.from ? [el("span", { className: "muted" }, `from ${person.from.albumTitle}`)] : []),
    el("span", { className: "muted" }, total));
    button.dataset.key = key;
    button.setAttribute("aria-label", person ? `${person.name}? ${person.from ? `From ${person.from.albumTitle}, ` : ""}${total}`
      : `Add a name to person ${number}, ${total}`);
    return el("li", {}, button);
  }

  /** Cards that come in portions. Drawing them again keeps the focus, or moves it to the next card. */
  function cardList(isShown: () => boolean) {
    const list = el("ul", { className: "face-grid" });
    let bundles: readonly Bundle[] = [];
    let shown = cardsAtOnce;
    const more = el("button", {
      type: "button", className: "button", hidden: true, onclick: () => {
        const first = shown;
        shown += cardsAtOnce;
        draw();
        list.querySelectorAll("button")[first]?.focus();
      },
    }, "Show more");
    function draw(): void {
      if (!isShown()) {
        list.replaceChildren();
        return;
      }
      const focused = [...list.querySelectorAll("button")].findIndex((button) => button === document.activeElement);
      const key = (document.activeElement as HTMLElement | null)?.dataset.key;
      list.replaceChildren(...bundles.slice(0, shown).map((bundle, index) => card(bundle, index + 1)));
      more.hidden = bundles.length <= shown;
      if (focused < 0) return;
      const cards = [...list.querySelectorAll("button")];
      const next = cards.find((button) => button.dataset.key === key) ?? cards[Math.min(focused, cards.length - 1)];
      (next ?? document.querySelector<HTMLElement>("main h1"))?.focus({ preventScroll: Boolean(next) });
    }
    return {
      list, more, draw,
      set(next: readonly Bundle[]): void {
        bundles = next;
        draw();
      },
    };
  }

  function show(): void {
    same?.show();
    const elsewhere = same ? across.compare(album.id).suggestions : new Map<string, Human>();
    const suggestions = new Map([...state.suggestions()].flatMap(([face, id]) => {
      const person = state.person(id);
      return person ? [[face, person] as [string, Resembled]] : [];
    }));
    for (const [face, human] of elsewhere) suggestions.set(face, resembled(human));
    const open = (state.photos(album.id) ?? []).flatMap(({ photoId, faces: found }) =>
      photos.has(photoId) ? found.filter(({ area, personId }) => area && !personId).map((face) => ({ photoId, face })) : []);
    const bySuggestion = new Map<string, { person: Resembled; faces: FoundFace[] }>();
    for (const found of open) {
      const person = suggestions.get(found.face.id);
      if (!person || !mayTag(found.photoId)) continue;
      const bundle = bySuggestion.get(person.id);
      if (bundle) bundle.faces.push(found);
      else bySuggestion.set(person.id, { person, faces: [found] });
    }
    const guesses = [...bySuggestion].map(([key, bundle]) => ({ key, ...bundle }))
      .sort((a, b) => b.faces.length - a.faces.length || a.person.name.localeCompare(b.person.name));
    suggested.set(guesses);
    suggested.element.hidden = !guesses.length;

    // What is known already stays while the rest is calculated.
    const rest = new Set(open.filter(({ face }) => !suggestions.has(face.id)).map(({ face }) => face.id));
    showGroups(groups.map((group) => ({ ...group, faces: group.faces.filter(({ face }) => rest.has(face.id)) })));
    void group(open.filter(({ face }) => rest.has(face.id)));
  }

  function showGroups(next: readonly Bundle[]): void {
    groups = next.filter(({ faces: found }) => found.length);
    const several = groups.filter(({ faces: found }) => found.length > 1);
    const single = groups.filter(({ faces: found }) => found.length === 1);
    unnamed.set(several);
    unnamed.element.hidden = !several.length;
    onceLabel.textContent = `Seen in one photo (${single.length})`;
    singles.set(single);
    once.hidden = !single.length;
  }

  async function group(open: readonly FoundFace[]): Promise<void> {
    const turn = ++turns;
    let last = performance.now();
    const result = await groupFaces(open, () => {
      if (performance.now() - last < longestStep) return undefined;
      return new Promise((resolve, reject) => {
        setTimeout(() => {
          last = performance.now();
          if (turn === turns && !closed) resolve();
          else reject(new Error("No longer needed"));
        });
      });
    }).catch(() => undefined);
    if (!result || turn !== turns || closed) return;
    // Faces that cannot be named still help to find who belongs together.
    showGroups(result.map((found) => found.filter(({ photoId }) => mayTag(photoId)))
      .flatMap((found) => found.length ? [{ key: found[0].face.id, faces: found }] : [])
      .sort((a, b) => b.faces.length - a.faces.length));
  }

  /** Names faces, and connects the person if somebody of another album was chosen. */
  async function give({ name, join }: NewName, chosen: Parameters<FaceRecognition["name"]>[2]): Promise<NamingResult> {
    const result = await recognition.name(album.id, name, chosen);
    if (join && result.person) {
      await faces.join(album.id, result.person.id, join).catch((reason: unknown) => {
        throw new Error(`The faces are tagged as “${name}”, but not connected. ${reason instanceof Error ? reason.message : "Please retry."}`);
      });
    }
    return result;
  }

  function review(found: readonly FoundFace[], person?: Resembled): void {
    const opener = document.activeElement;
    const keys = (chosen: readonly FoundFace[]) => chosen.map(({ photoId, face }) => ({ photoId, id: face.id }));
    const finish = async (action: () => Promise<NamingResult>, success: (faces: string) => string, apply: (result: NamingResult) => void) => {
      let result: NamingResult;
      try {
        result = await action();
      } catch (error) {
        // Some of the faces may be done already.
        void refresh();
        throw error;
      }
      dialog.close();
      if (opener instanceof HTMLElement) opener.focus({ preventScroll: true });
      apply(result);
      show();
      announce(describeNaming(result, success), !result.done.length);
      if (result.skipped.length) await refresh();
      else await Promise.all([showNames(), compareAgain()]);
    };
    const dialog = reviewDialog({
      faces: found, suggested: person, known: known.map(({ name }) => name), nameLength: album.faces!.nameLength, photos, load, loadPhotos,
      offers: album.faces!.connect ? faces.offers(album.id) : undefined,
      name: (to, chosen) => finish(() => give(to, keys(chosen)),
        (total) => `${total} tagged as “${to.name}”.`,
        (result) => { if (result.person) state.named(result.done, result.person); }),
      reject: (chosen) => finish(() => recognition.reject(album.id, person!.id, keys(chosen), person!.from?.albumId),
        (total) => `${total} will not be suggested as “${person!.name}” again.`,
        (result) => state.rejected(result.done, person!.id)),
    });
    openDialog(dialog);
  }

  /** Reads who is in the other albums. Every new name can lead to another question. */
  async function compareAgain(): Promise<void> {
    if (!same) return;
    await across.load(album.id, true);
    if (!closed) show();
  }

  async function showNames(): Promise<void> {
    const next = await faces.people(album.id).catch(() => undefined);
    if (!next || closed) return;
    known = next;
    named.replaceChildren(...showPeople(known));
  }

  async function countPending(): Promise<void> {
    try {
      const { photoIds, canScan } = await recognition.pending(album.id);
      const pending = photoIds.filter((id) => photos.has(id)).length;
      // Older services load an album with the rights for each of its photos.
      const all = album.photos.length && (canScan ?? album.photos.some(({ canDescribe }) => canDescribe));
      progress.textContent = isScanning() ? "New faces appear here when the scan is done."
        : pending ? `${photosText(pending)} ${pending === 1 ? "is" : "are"} not scanned for faces yet.`
        : all ? "All photos are scanned for faces." : "Add photos to find the faces in them.";
      scanButton.hidden = !pending || isScanning();
    } catch {
      // The faces show the same problem, with a way to try again.
      progress.textContent = "";
    }
  }

  async function showFaces(fresh: boolean): Promise<void> {
    if (state.photos(album.id)) show();
    try {
      await state.load(album.id, fresh);
      if (closed) return;
      problem.hidden = true;
      problem.replaceChildren();
      show();
      void compareAgain();
    } catch (error) {
      if (closed) return;
      problem.hidden = false;
      problem.replaceChildren(el("p", {}, error instanceof Error ? error.message : "The faces could not be loaded."),
        el("button", { type: "button", className: "button", onclick: () => void refresh() }, "Try again"));
    }
  }

  async function refresh(): Promise<void> {
    await Promise.all([countPending(), showFaces(true), showNames()]);
  }

  const same = askSame?.(async () => {
    await compareAgain();
    await showNames();
  });
  void Promise.all([countPending(), showFaces(true)]);

  return {
    albumId: album.id,
    elements: [bar, problem, named, ...(same ? [same.element] : []), suggested.element, unnamed.element, once] as readonly Node[],
    /** Whether the page is still on the screen. */
    get isShown() { return bar.isConnected; },
    refresh,
    recount: countPending,
    close(): void { closed = true; },
  };
}