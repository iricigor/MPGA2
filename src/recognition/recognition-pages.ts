import { el } from "../dom";
import type { FaceTag, Person } from "../faces";
import type { FaceFinder } from "../face-panel";
import type { Album, GalleryStore } from "../store";
import type { LoadThumbnail } from "../thumbnails";
import { createAcrossState } from "./across-state";
import { createFacesPage, resembled } from "./faces-page";
import { recognitionVersion } from "./models";
import { consentDialog, turnOffDialog } from "./recognition-dialogs";
import { createRecognitionState } from "./recognition-state";
import { createSamePerson } from "./same-person";
import { createFaceScan } from "./scan-panel";
import "./recognition.css";

/** Everything that people see of face recognition. Albums whose service does not know it look as before. */
export function createRecognitionPages({ store, albums, isAdmin, mayTag, openDialog, announce, load, onOpen, onSwitched }: {
  store: GalleryStore;
  /** The albums of this person. */
  albums: () => readonly Album[];
  isAdmin: (album: Album) => boolean;
  mayTag: (album: Album) => boolean;
  openDialog: (dialog: HTMLDialogElement) => void;
  announce: (message: string, isError?: boolean) => void;
  load: LoadThumbnail;
  /** Shows the faces of an album. */
  onOpen: (albumId: string) => void;
  /** Called after recognition was turned on or off in an album, to show its page again. */
  onSwitched: (albumId: string) => void;
}) {
  const { recognition, faces } = store;
  const isUsable = ({ recognition: options }: Album) => Boolean(options?.on && options.version === recognitionVersion);
  const state = createRecognitionState(recognition);
  const across = createAcrossState({
    faces, recognition, state,
    usable: () => albums().filter((album) => isUsable(album) && mayTag(album)).map(({ id }) => id),
  });
  const forget = () => {
    state.forget();
    across.forget();
  };
  let page: ReturnType<typeof createFacesPage> | undefined;
  const scan = createFaceScan({
    openDialog, recognition, open: onOpen,
    isShown: (albumId) => page?.albumId === albumId && page.isShown,
    onStarted(albumId) { if (page?.albumId === albumId) void page.recount(); },
    onFinished(albumId) {
      if (page?.albumId === albumId && page.isShown) void page.refresh();
      else forget();
    },
  });

  function turnOn(album: Album): void {
    const dialog = consentDialog(album, async () => {
      await recognition.switch(album.id, true);
      dialog.close();
      forget();
      onSwitched(album.id);
      announce("Face recognition is on. Scan the photos to find the faces in them.");
    });
    openDialog(dialog);
  }

  function turnOff(album: Album): void {
    const dialog = turnOffDialog(album, async () => {
      const { cleanupPending } = await recognition.switch(album.id, false);
      dialog.close();
      forget();
      onSwitched(album.id);
      announce(cleanupPending
        ? "Face recognition is off. The rest of the face data is deleted within the next hours."
        : "Face recognition is off and its face data is deleted.");
    });
    openDialog(dialog);
  }

  const reload = () => el("div", { className: "recognition-bar" },
    el("p", { className: "muted" }, "This page is older than the gallery. Reload it to use face recognition."),
    el("button", { type: "button", className: "button", onclick: () => location.reload() }, "Reload"));

  const askSame = (album: Album) => (again: () => Promise<void>) =>
    createSamePerson({ album, across, faces, openPhotos: store.openPhotos, load, announce, reload: again });

  /** People without face recognition. Those of other albums with the same name can still be the same. */
  function peopleOnly(album: Album, people: readonly Person[], showPeople: (people: readonly Person[]) => readonly Node[]): readonly Node[] {
    if (!album.faces?.compare || !mayTag(album) || !people.length) return showPeople(people);
    const section = askSame(album)(async () => {
      await across.load(album.id, true);
    });
    void across.load(album.id, true).then(section.show);
    return [...showPeople(people), section.element];
  }

  return {
    /** The progress of a scan, which stays on every page. */
    elements: scan.elements,

    /** The content of the Faces page below its heading. */
    facesPage(album: Album, people: readonly Person[], showPeople: (people: readonly Person[]) => readonly Node[]): readonly Node[] {
      page?.close();
      page = undefined;
      const { recognition: options } = album;
      const named = () => peopleOnly(album, people, showPeople);
      if (!options || !mayTag(album)) return named();
      if (options.version !== recognitionVersion) return options.on || isAdmin(album) ? [reload(), ...named()] : named();
      if (!options.on) {
        return isAdmin(album) && album.photos.length ? [el("div", { className: "recognition-bar" },
          el("p", { className: "muted" }, "Face recognition can find the faces for you and suggest who they are."),
          el("button", { type: "button", className: "button", onclick: () => turnOn(album) }, "Set up face recognition")),
        ...named()] : named();
      }
      page = createFacesPage({
        album, people, showPeople, faces, recognition, state, across, openDialog, announce, load,
        loadPhotos: (photoIds) => store.loadPhotos(album.id, photoIds),
        askSame: album.faces?.compare ? askSame(album) : undefined,
        isScanning: () => scan.isScanning(album.id), onScan: () => scan.start(album),
      });
      return page.elements;
    },

    /** The section of the album details. */
    details(album: Album): readonly Node[] {
      const { recognition: options } = album;
      if (!options || (!options.on && !isAdmin(album))) return [];
      const usable = options.version === recognitionVersion;
      return [el("section", { className: "link-section" },
        el("h2", {}, "Face recognition"),
        el("p", { className: "muted" }, options.on
          ? "On for this album. Admins and Contributors can scan photos for faces on their own devices and use face data to suggest names. " +
            (isAdmin(album) ? "Turning it off deletes the face data." : "An Admin can turn it off, which deletes the face data.")
          : "Off for this album. It finds faces on your device and suggests which of them show the same person."),
        ...(!usable ? [reload()] : []),
        ...(isAdmin(album) && options.on ? [el("button", { type: "button", className: "button", onclick: () => turnOff(album) }, "Turn off face recognition")]
          : isAdmin(album) && usable ? [el("button", { type: "button", className: "button", onclick: () => turnOn(album) }, "Turn on face recognition")] : []))];
    },

    /** What the viewer needs to suggest names; undefined for those who cannot use it. */
    finder(album: Album | undefined): FaceFinder | undefined {
      if (!album || !isUsable(album) || !mayTag(album)) return undefined;
      const { id: albumId } = album;
      return {
        load: (photo) => state.load(albumId, Boolean(photo && state.isOutdated(photo))),
        ...(album.faces?.compare && { loadOthers: () => across.load(albumId) }),
        tagged: state.tagged,
        open(photo) {
          if (state.isOutdated(photo)) return [];
          const suggestions = state.suggestions();
          const elsewhere = album.faces?.compare ? across.compare(albumId).suggestions : undefined;
          return state.facesIn(albumId, photo.id).flatMap(({ id, area, personId }) => {
            if (personId || !area) return [];
            const person = suggestions.get(id);
            const human = elsewhere?.get(id);
            return [{ id, area, person: person !== undefined ? state.person(person) : human && resembled(human) }];
          });
        },
        async confirm(photoId, { id }, { name, from }): Promise<readonly FaceTag[]> {
          const { done, person } = await recognition.name(albumId, name, [{ photoId, id }]);
          if (!done.length) throw new Error("This face could not be tagged. Somebody else may have changed the photo.");
          if (from && person) {
            await faces.join(albumId, person.id, from).catch((reason: unknown) => {
              throw new Error(`${name} is added, but not connected with “${from.albumTitle}”. ${reason instanceof Error ? reason.message : "Please retry."}`);
            });
            void across.load(albumId, true);
          }
          return faces.tags(albumId, photoId);
        },
        async reject(photoId, { id }, person): Promise<void> {
          const { done } = await recognition.reject(albumId, person.id, [{ photoId, id }], person.from?.albumId);
          state.rejected(done, person.id);
        },
      };
    },

    /** People were renamed, merged or deleted, or photos left the album. */
    forget,
    /** Ends a scan and forgets all faces, for example when the person signs out. */
    clear(): void {
      scan.cancel();
      page?.close();
      page = undefined;
      state.forget();
      across.clear();
    },
  };
}