import { photosText } from "./bulk";
import { el } from "./dom";
import { icon } from "./icons";
import { formatBytes } from "./photo-properties";
import { createPacker, sizeOf, zipName, zipNames, zipParts, ZipWriteError } from "./photo-zip";
import type { Photo } from "./store";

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
export function createAlbumDownload({ openDialog }: { openDialog: (dialog: HTMLDialogElement) => void }) {
  const title = el("strong");
  const detail = el("span", { className: "download-detail" });
  const bar = el("progress");
  bar.setAttribute("aria-label", "Download progress");
  const buttons = el("div", { className: "download-buttons" });
  const panel = el("section", { className: "download-panel", hidden: true },
    icon("download"), el("div", { className: "download-text", tabIndex: -1 }, title, detail, bar), buttons);
  panel.setAttribute("aria-label", "Photo download");
  // Separate from the panel: a live region inside a hidden element is not announced reliably.
  const announcer = el("p", { className: "visually-hidden" });
  announcer.setAttribute("role", "status");
  let running: AbortController | undefined;

  function show(heading: string, text: string, options: readonly (readonly [label: string, run: () => void, primary?: boolean])[]): void {
    const hadFocus = buttons.contains(document.activeElement);
    panel.hidden = false;
    title.textContent = heading;
    detail.textContent = text;
    buttons.replaceChildren(...options.map(([label, onclick, primary]) =>
      el("button", { type: "button", className: `button${primary ? " primary" : ""}`, onclick }, label)));
    if (hadFocus) buttons.querySelector("button")?.focus();
  }

  function hide(): void {
    const hadFocus = panel.contains(document.activeElement);
    panel.hidden = true;
    announcer.textContent = "";
    if (hadFocus) document.querySelector<HTMLElement>("main h1")?.focus();
  }

  function finish(heading: string, text = "", isError = false): void {
    bar.hidden = true;
    panel.classList.toggle("is-error", isError);
    show(heading, text, [["Close", hide]]);
    announcer.textContent = `${heading} ${text}`;
  }

  /** Waits for a decision. Cancelling rejects. */
  function ask<T extends string>(
    signal: AbortSignal, heading: string, text: string, options: readonly (readonly [T, label: string])[], cancel: string,
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      bar.hidden = true;
      show(heading, text, [
        ...options.map(([value, label], index) => [label, () => resolve(value), index === 0] as const),
        [cancel, () => running?.abort()],
      ]);
      announcer.textContent = `${heading} ${text}`;
    });
  }

  async function run(name: string, about: string, parts: readonly (readonly Photo[])[], file?: Target): Promise<void> {
    const { signal } = running = new AbortController();
    const photos = parts.flat();
    const names = zipNames(photos);
    const total = photos.every(({ size, file: own }) => size !== undefined || own) ? sizeOf(photos) : undefined;
    const saved: string[] = [];
    let savedPhotos = 0;
    let savedBytes = 0;
    let finished = 0;
    let gone = 0;
    let missed = 0;
    let shown = 0;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    panel.classList.remove("is-error");

    const progress = (bytes: number, done: number) => {
      const all = savedBytes + bytes;
      detail.textContent = `${finished + done} of ${photosText(photos.length)} · ${formatBytes(all)}${total ? ` of ${formatBytes(total)}` : ""}`;
      bar.max = total || photos.length;
      bar.value = total ? all : finished + done;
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
          bar.hidden = false;
          show(`Downloading ${name}${partText}`, "", [["Cancel", () => running?.abort()]]);
          progress(0, packer.photos);
        };
        downloading();
        announcer.textContent = `Downloading ${photosText(photos.length)}.`;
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
          show(`Saving ${target.name}`, "", []);
          await packer.finish();
          await target.close();
          saved.push(target.name);
        } else await target.discard();
        target = undefined;
        savedPhotos += packer.photos;
        finished += part.length;
        savedBytes += sizeOf(part);
      }
      finish(savedPhotos ? "Download complete." : "Nothing was downloaded.", summary(), missed > 0);
    } catch (error) {
      await target?.discard().catch(() => {});
      const problem = signal.aborted ? "" : error instanceof ZipWriteError || error instanceof DOMException
        ? `The ZIP file could not be saved. Check the free space, then try again. ${error.message}`
        : error instanceof Error ? error.message : "Please try again.";
      if (problem || savedPhotos) finish("Download stopped.", [problem, summary()].filter(Boolean).join(" "), Boolean(problem));
      else {
        hide();
        announcer.textContent = "Download cancelled.";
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
    elements: [panel, announcer],

    /** Asks where to save, where the browser can; onStarted runs once the download begins. */
    async start(name: string, about: string, photos: readonly Photo[], onStarted?: () => void): Promise<void> {
      if (running) {
        title.parentElement!.focus();
        announcer.textContent = "Another download is still running. Wait for it or cancel it first.";
        return;
      }
      const begin = (parts: readonly (readonly Photo[])[], target?: Target) => {
        void run(name, about, parts, target);
        onStarted?.();
      };
      const pick = (window as { showSaveFilePicker?: SavePicker }).showSaveFilePicker;
      if (pick) {
        try {
          const target = await fileTarget(await pick.call(window, {
            suggestedName: zipName(name, about, 1, 1), startIn: "downloads",
            types: [{ description: "ZIP file", accept: { "application/zip": [".zip"] } }],
          }));
          if (running) await target.discard();
          else begin([photos], target);
          return;
        } catch (error) {
          if (error instanceof DOMException && error.name === "AbortError") return;
          // The browser does not allow it here, so save as other browsers do.
        }
      }
      const parts = zipParts(photos, largestInMemory());
      if (parts.length === 1) begin(parts);
      else openDialog(partsDialog(name, sizeOf(photos), parts.length, () => begin(parts)));
    },

    cancel(): void {
      running?.abort();
      hide();
    },
  };
}
