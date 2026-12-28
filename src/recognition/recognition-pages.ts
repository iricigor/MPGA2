import { el } from "../dom";
import type { FaceTag, Person, PersonName } from "../faces";
import type { FaceFinder } from "../face-panel";
import type { Album, GalleryStore } from "../store";
import type { LoadThumbnail } from "../thumbnails";
import { createFacesPage } from "./faces-page";
import { recognitionVersion } from "./models";
import { consentDialog, turnOffDialog } from "./recognition-dialogs";
import { createRecognitionState } from "./recognition-state";
import { createFaceScan } from "./scan-panel";
import "./recognition.css";

/** Everything that people see of face recognition. Albums whose service does not know it look as before. */
export function createRecognitionPages({ store, isAdmin, mayTag, openDialog, announce, load, onOpen, onSwitched }: {
  store: GalleryStore;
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
  const state = createRecognitionState(recognition);
  let page: ReturnType<typeof createFacesPage> | undefined;
  const scan = createFaceScan({
    openDialog, recognition, open: onOpen,
    isShown: (albumId) => page?.albumId === albumId && page.isShown,
    onStarted(albumId) { if (page?.albumId === albumId) void page.recount(); },
    onFinished(albumId) {
      if (page?.albumId === albumId && page.isShown) void page.refresh();
      else state.forget();
    },
  });

  const isUsable = ({ recognition: options }: Album) => Boolean(options?.on && options.version === recognitionVersion);

  function turnOn(album: Album): void {
    const dialog = consentDialog(album, async () => {
      await recognition.switch(album.id, true);
      dialog.close();
      state.forget();
      onSwitched(album.id);
      announce("Face recognition is on. Scan the photos to find the faces in them.");
    });
    openDialog(dialog);
  }

  function turnOff(album: Album): void {
    const dialog = turnOffDialog(album, async () => {
      const { cleanupPending } = await recognition.switch(album.id, false);
      dialog.close();
      state.forget();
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

  return {
    /** The progress of a scan, which stays on every page. */
    elements: scan.elements,

    /** The content of the Faces page below its heading. */
    facesPage(album: Album, people: readonly Person[], showPeople: (people: readonly Person[]) => readonly Node[]): readonly Node[] {
      page?.close();
      page = undefined;
      const { recognition: options } = album;
      if (!options || !mayTag(album)) return showPeople(people);
      if (options.version !== recognitionVersion) return options.on || isAdmin(album) ? [reload(), ...showPeople(people)] : showPeople(people);
      if (!options.on) {
        return isAdmin(album) && album.photos.length ? [el("div", { className: "recognition-bar" },
          el("p", { className: "muted" }, "Face recognition can find the faces for you and suggest who they are."),
          el("button", { type: "button", className: "button", onclick: () => turnOn(album) }, "Set up face recognition")),
        ...showPeople(people)] : showPeople(people);
      }
      page = createFacesPage({
        album, people, showPeople, faces, recognition, state, openDialog, announce, load,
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
        tagged: state.tagged,
        open(photo) {
          if (state.isOutdated(photo)) return [];
          const suggestions = state.suggestions();
          return state.facesIn(albumId, photo.id).flatMap(({ id, area, personId }) => {
            if (personId || !area) return [];
            const person = suggestions.get(id);
            return [{ id, area, person: person === undefined ? undefined : state.person(person) }];
          });
        },
        async confirm(photoId, { id }, { name }: PersonName): Promise<readonly FaceTag[]> {
          const { done } = await recognition.name(albumId, name, [{ photoId, id }]);
          if (!done.length) throw new Error("This face could not be tagged. Somebody else may have changed the photo.");
          return faces.tags(albumId, photoId);
        },
        async reject(photoId, { id }, person: PersonName): Promise<void> {
          const { done } = await recognition.reject(albumId, person.id, [{ photoId, id }]);
          state.rejected(done, person.id);
        },
      };
    },

    /** People were renamed, merged or deleted, or photos left the album. */
    forget: state.forget,
    /** Ends a scan and forgets all faces, for example when the person signs out. */
    clear(): void {
      scan.cancel();
      page?.close();
      page = undefined;
      state.forget();
    },
  };
}