import { photosText } from "./bulk";
import { el } from "./dom";
import { formatBytes } from "./photo-properties";
import { createPacker, sizeOf, zipName, zipNames, zipParts, ZipWriteError } from "./photo-zip";
import type { Album, Photo } from "./store";
import { createTaskPanel } from "./task-panel";

/** Not yet in the DOM types of TypeScript. */
type SavePicker = (options: {
  suggestedName: string;
  startIn: "downloads";
  types: readonly { description: string; accept: Record<string, readonly string[]> }[];
}) => Promise<FileSystemFileHandle & { remove?: () => Promise<void> }>;

interface Target {
  readonly name: string;
  readonly write: (data: Uint8Array<ArrayBuffer>) => Promise<void>;
  readonly close: () => Promise<void>;
  readonly discard: () => Promise<void>;
}

const megabyte = 1024 * 1024;
/** What browsers without direct access to files can collect before they save it. */
const largestInMemory = () => (matchMedia("(pointer: coarse)").matches ? 250 : 500) * megabyte;

async function fileTarget(file: Awaited<ReturnType<SavePicker>>): Promise<Target> {
  const isNew = (await file.getFile()).size === 0;
  const output = await file.createWritable();
  return {
    name: file.name,
    write: (data) => output.write(data),
    close: () => output.close(),
    async discard() {
      await output.abort();
      // A file that the ZIP would have replaced keeps its content.
      if (isNew) await file.remove?.();
    },
  };
}

function memoryTarget(name: string): Target {
  let parts: Blob[] = [];
  return {
    name,
    // Browsers can move the content of a blob to the disk.
    async write(data) { parts.push(new Blob([data])); },
    async close() {
      const url = URL.createObjectURL(new Blob(parts, { type: "application/zip" }));
      parts = [];
      el("a", { href: url, download: name }).click();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    },
    async discard() { parts = []; },
  };
}

/** Saves photos as ZIP files built in this browser. One download at a time, which continues on every page. */
export function createAlbumDownload({ load, openDialog }: {
  /** Completes photos of an album and leaves out those that are gone. */
  load: (albumId: string, photoIds: readonly string[]) => Promise<readonly Photo[]>;
  openDialog: (dialog: HTMLDialogElement) => void;
}) {
  const panel = createTaskPanel({ label: "Photo download", symbol: "download" });
  let running: AbortController | undefined;

  const stop = () => running?.abort();
  const ask = <T extends string>(
    signal: AbortSignal, heading: string, text: string, options: readonly (readonly [T, label: string])[], cancel: string,
  ) => panel.ask(signal, heading, text, options, [cancel, stop]);

  /** Reads the names and sizes that are not known yet. Undefined if this fails or somebody cancels it. */
  async function prepare({ id, title }: Album, photos: readonly Photo[]): Promise<readonly Photo[] | undefined> {
    if (photos.every(({ details }) => !details)) return photos;
    const { signal } = running = new AbortController();
    const heading = `Preparing the download of ${title}`;
    panel.start();
    panel.bar.hidden = false;
    panel.bar.removeAttribute("value");
    panel.show(heading, "", [["Cancel", stop]]);
    panel.announce(`${heading}.`);
    try {
      return await new Promise((resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        load(id, photos.map((photo) => photo.id)).then(resolve, reject);
      });
    } catch (error) {
      if (signal.aborted) {
        panel.hide();
        panel.announce("Download cancelled.");
      } else panel.finish("Download stopped.", error instanceof Error ? error.message : "Please try again.", true);
      return undefined;
    } finally {
      running = undefined;
    }
  }

  /** Saves the photos. `gone` is the number of those that left the album before their part was known. */
  async function run(name: string, about: string, parts: readonly (readonly Photo[])[], gone: number, file?: Target): Promise<void> {
    const { signal } = running = new AbortController();
    const photos = parts.flat();
    const names = zipNames(photos);
    const total = photos.every(({ size, file: own }) => size !== undefined || own) ? sizeOf(photos) : undefined;
    const saved: string[] = [];
    let savedPhotos = 0;
    let savedBytes = 0;
    let finished = 0;
    let missed = 0;
    let shown = 0;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    panel.start();

    const progress = (bytes: number, done: number) => {
      const all = savedBytes + bytes;
      panel.update(`${finished + done} of ${photosText(photos.length)} · ${formatBytes(all)}${total ? ` of ${formatBytes(total)}` : ""}`);
      panel.bar.max = total || photos.length;
      panel.bar.value = total ? all : finished + done;
    };
    const summary = () => [
      ...(savedPhotos ? [`${photosText(savedPhotos)} saved in ${saved.length === 1 ? `"${saved[0]}"` : `${saved.length} ZIP files`}.`] : []),
      ...(gone ? [`${photosText(gone)} ${gone === 1 ? "is" : "are"} no longer in the album.`] : []),
      ...(missed ? [`${photosText(missed)} could not be downloaded.`] : []),
    ].join(" ");

    let target: Target | undefined;
    try {
      for (const [index, part] of parts.entries()) {
        const partText = parts.length > 1 ? `, part ${index + 1} of ${parts.length}` : "";
        if (index) {
          await ask(signal, `Part ${index} of ${parts.length} is saved.`, "Check that your browser saved it before you continue.",
            [["next", `Download part ${index + 1} of ${parts.length}`]], "Stop here");
        }
        target = file ?? memoryTarget(zipName(name, about, index + 1, parts.length));
        const packer = createPacker({
          names, signal, write: target.write,
          onProgress({ photos: done, bytes }) {
            // Often enough to follow, and rarely enough not to slow down the download.
            if (performance.now() - shown < 100) return;
            shown = performance.now();
            progress(bytes, done);
          },
        });
        const downloading = () => {
          panel.bar.hidden = false;
          panel.show(`Downloading ${name}${partText}`, "", [["Cancel", stop]]);
          progress(0, packer.photos);
        };
        downloading();
        panel.announce(`Downloading ${photosText(photos.length)}.`);
        let rest = part;
        for (;;) {
          const result = await packer.add(rest);
          gone += result.gone.length;
          rest = result.failed;
          if (!rest.length) break;
          const choice = await ask(signal, `${photosText(rest.length)} could not be downloaded.`, result.message, [
            ["retry", `Retry ${photosText(rest.length)}`],
            ...(packer.photos ? [["save", `Save without ${rest.length === 1 ? "it" : "them"}`] as const] : []),
          ], "Cancel");
          if (choice === "save") {
            missed += rest.length;
            break;
          }
          downloading();
        }
        if (packer.photos) {
          panel.show(`Saving ${target.name}`, "", []);
          await packer.finish();
          await target.close();
          saved.push(target.name);
        } else await target.discard();
        target = undefined;
        savedPhotos += packer.photos;
        finished += part.length;
        savedBytes += sizeOf(part);
      }
      panel.finish(savedPhotos ? "Download complete." : "Nothing was downloaded.", summary(), missed > 0);
    } catch (error) {
      await target?.discard().catch(() => {});
      const problem = signal.aborted ? "" : error instanceof ZipWriteError || error instanceof DOMException
        ? `The ZIP file could not be saved. Check the free space, then try again. ${error.message}`
        : error instanceof Error ? error.message : "Please try again.";
      if (problem || savedPhotos) panel.finish("Download stopped.", [problem, summary()].filter(Boolean).join(" "), Boolean(problem));
      else {
        panel.hide();
        panel.announce("Download cancelled.");
      }
    } finally {
      window.removeEventListener("beforeunload", warn);
      running = undefined;
    }
  }

  /** Explains smaller parts before anything is downloaded. */
  function partsDialog(name: string, size: number, parts: number, onConfirm: () => void): HTMLDialogElement {
    const heading = el("h2", { id: "download-dialog-heading" }, `Download in ${parts} parts?`);
    const dialog = el("dialog", { className: "dialog", onclose: () => dialog.remove() }, el("form", {
      onsubmit: (event) => {
        event.preventDefault();
        dialog.close();
        onConfirm();
      },
    },
    heading,
    el("p", {}, `"${name}" has about ${formatBytes(size)} of photos. This browser can save up to ${formatBytes(largestInMemory())} at once, ` +
      `so you get ${parts} smaller ZIP files, one after another. Each opens on its own.`),
    el("p", { className: "muted" }, "Chrome and Edge on a computer can save everything in one file."),
    el("div", { className: "form-actions" },
      el("button", { type: "button", className: "button", onclick: () => dialog.close() }, "Cancel"),
      el("button", { type: "submit", className: "button primary" }, `Download part 1 of ${parts}`))));
    dialog.setAttribute("aria-labelledby", heading.id);
    return dialog;
  }

  return {
    elements: panel.elements,

    /** Asks where to save, where the browser can; onStarted gets the photos of the download once it begins. */
    async start(album: Album, about: string, photos: readonly Photo[], onStarted?: (photos: readonly Photo[]) => void): Promise<void> {
      if (running) {
        panel.point("Another download is still running. Wait for it or cancel it first.");
        return;
      }
      const name = album.title;
      const pick = (window as { showSaveFilePicker?: SavePicker }).showSaveFilePicker;
      let target: Target | undefined;
      if (pick) {
        try {
          // First of all, because a browser allows it only for a moment after the click.
          target = await fileTarget(await pick.call(window, {
            suggestedName: zipName(name, about, 1, 1), startIn: "downloads",
            types: [{ description: "ZIP file", accept: { "application/zip": [".zip"] } }],
          }));
          if (running) {
            await target.discard();
            return;
          }
        } catch (error) {
          if (error instanceof DOMException && error.name === "AbortError") return;
          // The browser does not allow it here, so save as other browsers do.
        }
      }
      const known = await prepare(album, photos);
      if (!known) {
        await target?.discard().catch(() => {});
        return;
      }
      const begin = (parts: readonly (readonly Photo[])[]) => {
        void run(name, about, parts, photos.length - known.length, target);
        onStarted?.(known);
      };
      const parts = target || !known.length ? [known] : zipParts(known, largestInMemory());
      if (parts.length === 1) begin(parts);
      else {
        if (known !== photos) panel.hide();
        openDialog(partsDialog(name, sizeOf(known), parts.length, () => begin(parts)));
      }
    },

    cancel(): void {
      stop();
      panel.hide();
    },
  };
}
