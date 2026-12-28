import { el } from "./dom";

interface DropOptions {
  /** Where files may be dropped. */
  target: HTMLElement;
  /** The title of the album that would get the photos, or nothing where none can be added. */
  albumTitle: () => string | undefined;
  onDrop: (files: File[], hasFolder: boolean) => void;
}

/**
 * Accepts photos dragged from the device. A file that is dropped anywhere else is ignored, because the
 * browser would otherwise open it and leave the gallery.
 */
export function createDropUpload({ target, albumTitle, onDrop }: DropOptions): { dispose: () => void } {
  const text = el("p");
  const hint = el("div", { className: "drop-hint", hidden: true }, text);
  hint.setAttribute("aria-hidden", "true");
  target.append(hint);
  /** Browsers report a picture that is dragged from the page itself as a file, too. */
  let isInternal = false;

  function mark(title: string | undefined): void {
    hint.hidden = title === undefined;
    if (title !== undefined) text.textContent = `Drop photos to add them to "${title}"`;
  }

  function titleAt(event: DragEvent): string | undefined {
    return event.target instanceof Node && target.contains(event.target) ? albumTitle() : undefined;
  }

  const hasFiles = (event: DragEvent) => !isInternal && Boolean(event.dataTransfer?.types.includes("Files"));

  function over(event: DragEvent): void {
    if (!hasFiles(event) || !event.dataTransfer) return;
    event.preventDefault();
    const title = titleAt(event);
    event.dataTransfer.dropEffect = title === undefined ? "none" : "copy";
    mark(title);
  }

  function drop(event: DragEvent): void {
    if (!hasFiles(event) || !event.dataTransfer) return;
    event.preventDefault();
    mark(undefined);
    if (titleAt(event) === undefined) return;
    const items = [...event.dataTransfer.items].filter(({ kind }) => kind === "file");
    const isFolder = (item: DataTransferItem) => Boolean(item.webkitGetAsEntry()?.isDirectory);
    onDrop(items.flatMap((item) => isFolder(item) ? [] : item.getAsFile() ?? []), items.some(isFolder));
  }

  const listeners = new AbortController();
  const { signal } = listeners;
  window.addEventListener("dragstart", () => { isInternal = true; }, { signal });
  window.addEventListener("dragend", () => { isInternal = false; }, { signal });
  // There is no dragend when the dragged element has left the page, but the pointer only moves after a drag.
  window.addEventListener("pointermove", () => { isInternal = false; }, { signal });
  window.addEventListener("dragenter", over, { signal });
  window.addEventListener("dragover", over, { signal });
  window.addEventListener("dragleave", (event) => { if (!event.relatedTarget) mark(undefined); }, { signal });
  window.addEventListener("drop", drop, { signal });

  return { dispose: () => listeners.abort() };
}
