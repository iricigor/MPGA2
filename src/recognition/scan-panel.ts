import { photosText } from "../bulk";
import { el } from "../dom";
import { formatBytes } from "../photo-properties";
import type { Album, Photo } from "../store";
import { createTaskPanel } from "../task-panel";
import { checkDevice, createFaceReader, UnsuitableDevice } from "./reader";
import type { DeviceCheck, FaceReader } from "./reader";
import type { FaceRecognition } from "./recognition";
import { PictureUnavailable, scanPhotos, untilAborted } from "./scan";

export const facesText = (total: number): string => `${total} face${total === 1 ? "" : "s"}`;

const byHand = "You can still tag people by hand.";
/** Long enough for a slow connection. */
const pictureTimeout = 60_000;

/**
 * Loads the picture that gets scanned: a preview without edits, which is the same file for every device.
 * The stored areas refer to it, so a scan stays right when the photo is edited or reverted. This is the
 * only place that chooses the picture.
 */
async function pictureOf(photo: Photo, refresh: boolean): Promise<Blob> {
  const address = photo.media ? await photo.media("unedited", refresh) : photo.unedited?.url ?? photo.url;
  // The browser may have kept the picture without the permission to read it, so its copy is of no use here.
  const response = await fetch(address, { cache: "no-store", credentials: "omit", signal: AbortSignal.timeout(pictureTimeout) });
  if (!response.ok) throw new PictureUnavailable();
  return response.blob();
}

/** Finds the faces in an album's photos on this device. One scan at a time, which continues on every page. */
export function createFaceScan({ openDialog, recognition, isShown, open, onStarted, onFinished }: {
  openDialog: (dialog: HTMLDialogElement) => void;
  recognition: FaceRecognition;
  /** Whether the faces of this album are on the screen. */
  isShown: (albumId: string) => boolean;
  /** Shows the faces of the album. */
  open: (albumId: string) => void;
  onStarted: (albumId: string) => void;
  /** Called when a scan ends, also when it was cancelled. */
  onFinished: (albumId: string) => void;
}) {
  const panel = createTaskPanel({ label: "Face scan", symbol: "person" });
  let running: AbortController | undefined;
  /** The album that is being scanned. */
  let scanned: string | undefined;
  const stop = () => running?.abort();

  async function scan(album: Album, photos: readonly Photo[], device: DeviceCheck, signal: AbortSignal, reader: FaceReader): Promise<void> {
    const heading = `Scanning ${album.title}`;
    let progress = { photos: 0, faces: 0 };
    let paused: { readonly over: Promise<void>; readonly end: () => void } | undefined;

    const show = () => {
      const text = `${progress.photos} of ${photosText(photos.length)} · ${facesText(progress.faces)} found`;
      panel.bar.hidden = false;
      panel.bar.max = photos.length;
      panel.bar.value = progress.photos;
      panel.show(paused ? "Face scan paused" : heading, text, [
        paused ? ["Continue", () => { paused?.end(); paused = undefined; show(); }, true] : ["Pause", pause],
        ["Cancel", stop],
      ]);
    };
    function pause(): void {
      let end = () => {};
      const over = new Promise<void>((resolve) => { end = resolve; });
      paused = { over, end };
      show();
      panel.announce("Face scan paused.");
    }

    panel.bar.hidden = false;
    panel.bar.removeAttribute("value");
    panel.show(heading, "Preparing face recognition…", [["Cancel", stop]]);
    panel.announce(`Scanning ${photosText(photos.length)} for faces.`);
    await untilAborted(signal, reader.prepare((bytes) => {
      if (signal.aborted || !device.download) return;
      panel.bar.max = device.download;
      panel.bar.value = Math.min(bytes, device.download);
      panel.update(bytes < device.download
        ? `Downloading ${formatBytes(bytes)} of ${formatBytes(device.download)}`
        : "Preparing face recognition…");
    }));
    show();

    const result = await scanPhotos({
      photos, signal,
      steps: {
        picture: pictureOf,
        read: (picture) => reader.read(picture),
        save: (photoId, faces) => recognition.save(album.id, photoId, faces),
        turn: async () => { while (paused) await paused.over; },
        async interrupted(message) {
          await panel.ask(signal, "Face scan interrupted", `${message} Check the connection, then continue.`.trim(),
            [["continue", "Continue"]], ["Cancel", stop]);
          show();
        },
        onProgress(now) {
          progress = { ...now };
          // Rebuilding the buttons now would take them away from under the pointer.
          panel.bar.value = now.photos;
          panel.update(`${now.photos} of ${photosText(photos.length)} · ${facesText(now.faces)} found`);
        },
      },
    });

    const { unreadable, failed, gone } = result;
    const done = result.photos - unreadable - failed - gone;
    panel.finish(done ? "Face scan complete." : "No photo was scanned.", [
      ...(done ? [`${facesText(result.faces)} found in ${photosText(done)}.`] : []),
      ...(gone ? [`${photosText(gone)} ${gone === 1 ? "is" : "are"} no longer in the album.`] : []),
      ...(unreadable ? [`${photosText(unreadable)} cannot be read on this device.`] : []),
      ...(failed ? [`${photosText(failed)} could not be loaded or saved. Scan again later.`] : []),
    ].join(" "), unreadable + failed > 0, result.faces && !isShown(album.id) ? [["Show faces", () => {
      panel.hide();
      open(album.id);
    }, true]] : []);
  }

  async function run(album: Album, photos: readonly Photo[], device: DeviceCheck, session: AbortController): Promise<void> {
    const { signal } = session;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    let reader: FaceReader | undefined;
    scanned = album.id;
    onStarted(album.id);
    try {
      reader = createFaceReader(device);
      await scan(album, photos, device, signal, reader);
    } catch (error) {
      if (signal.aborted) {
        panel.hide();
        panel.announce("Face scan cancelled. Photos that were already scanned stay scanned.");
      } else {
        const problem = error instanceof Error && error.message ? error.message : "Please try again.";
        panel.finish("Face scan stopped.", error instanceof UnsuitableDevice ? `${problem} ${byHand}` : problem, true);
      }
    } finally {
      reader?.close();
      window.removeEventListener("beforeunload", warn);
      if (running === session) running = undefined;
      if (!running) scanned = undefined;
      onFinished(album.id);
    }
  }

  /** Says what gets downloaded before anything is. */
  function downloadDialog(photos: number, bytes: number, onConfirm: () => void): HTMLDialogElement {
    const size = formatBytes(bytes);
    const heading = el("h2", { id: "scan-dialog-heading" }, `Scan ${photosText(photos)} for faces?`);
    const dialog = el("dialog", { className: "dialog", onclose: () => dialog.remove() }, el("form", {
      onsubmit: (event) => {
        event.preventDefault();
        dialog.close();
        onConfirm();
      },
    },
    heading,
    el("p", {}, `This device does the work, so it first downloads about ${size} of recognition files. This browser keeps them for later scans.`),
    el("p", {}, "The photos are not sent to a recognition service. The results are stored in this album."),
    el("p", { className: "muted" }, "Keep this page open until the scan is done. You can pause or cancel it at any time."),
    el("div", { className: "form-actions" },
      el("button", { type: "button", className: "button", onclick: () => dialog.close() }, "Cancel"),
      el("button", { type: "submit", className: "button primary" }, `Download ${size} and scan`))));
    dialog.setAttribute("aria-labelledby", heading.id);
    return dialog;
  }

  return {
    elements: panel.elements,
    isScanning: (albumId: string): boolean => scanned === albumId,

    /** Scans the photos that nobody has scanned yet and this person may scan. */
    async start(album: Album): Promise<void> {
      if (running) {
        panel.point("Another face scan is still running. Wait for it or cancel it first.");
        return;
      }
      const session = running = new AbortController();
      const { signal } = session;
      const end = () => { if (running === session) running = undefined; };
      panel.start();
      panel.bar.hidden = true;
      panel.show(`Scanning ${album.title}`, "Looking for new photos…", [["Cancel", () => { stop(); end(); panel.hide(); }]]);
      try {
        const device = await checkDevice();
        if (!device) {
          end();
          panel.finish("This browser cannot recognize faces.",
            `Use a current version of Chrome, Edge, Firefox or Safari. ${byHand}`, true);
          return;
        }
        const pending = new Set((await recognition.pending(album.id)).photoIds);
        if (signal.aborted) return;
        const photos = album.photos.filter(({ id }) => pending.has(id));
        if (!photos.length) {
          end();
          panel.finish("All photos are scanned.", "New photos can be scanned after they are uploaded.");
          return;
        }
        if (!device.download) {
          void run(album, photos, device, session);
          return;
        }
        // Nothing runs while the question is open, so it can go away without an answer.
        end();
        panel.hide();
        openDialog(downloadDialog(photos.length, device.download, () => {
          running = session;
          void run(album, photos, device, session);
        }));
      } catch (error) {
        if (signal.aborted) return;
        end();
        panel.finish("Face scan stopped.", error instanceof Error ? error.message : "Please try again.", true);
      }
    },

    /** Ends the scan, for example because the person signs out. */
    cancel: stop,
  };
}