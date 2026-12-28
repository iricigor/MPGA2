import { filesFrom } from "./drop-upload.ts";

interface PasteOptions {
  /** Whether pasted photos can be added to what is on screen. */
  isOpen: () => boolean;
  /** The types and extensions the file picker offers. */
  accept: string;
  onPaste: (files: File[], hasFolder: boolean) => void;
  /** The clipboard has files, but no photo that can be added. */
  onUnsupported: () => void;
}

/** Whether a file picker with this `accept` value would offer the file. */
export function isAccepted({ name, type }: Pick<File, "name" | "type">, accept: string): boolean {
  return accept.split(",").some((part) => part.startsWith(".") ? name.toLowerCase().endsWith(part)
    : part.endsWith("/*") ? type.startsWith(part.slice(0, -1)) : type === part);
}

/** Browsers call every copied picture "image.png". The time tells such photos apart. */
export function pastedName({ name, type }: Pick<File, "name" | "type">, now: Date): string {
  const generic = /^(?:image|blob)?(\.\w+)?$/i.exec(name);
  if (!generic) return name;
  const extension = generic[1] ?? `.${/^image\/(\w+)/.exec(type)?.[1] ?? "png"}`;
  const two = (value: number) => String(value).padStart(2, "0");
  const day = [now.getFullYear(), two(now.getMonth() + 1), two(now.getDate())].join("-");
  const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map(two).join(".");
  return `Pasted photo ${day} ${time}${extension}`;
}

/** Checkboxes and buttons keep the focus after a click, but nothing can be pasted into them. */
const fields = 'textarea, select, input:not([type="checkbox"], [type="radio"], [type="button"], [type="file"])';

const isField = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || Boolean(target.closest(fields)));

/** Accepts photos from the clipboard, unless the person is pasting into a field. */
export function createPasteUpload({ isOpen, accept, onPaste, onUnsupported }: PasteOptions): { dispose: () => void } {
  /** Holding the keys down pastes again and again, faster than the check for duplicates. */
  let isHeld = false;

  function paste(event: ClipboardEvent): void {
    if (isHeld || !event.clipboardData || isField(event.target) || !isOpen()) return;
    const { files, hasFolder } = filesFrom(event.clipboardData);
    if (!files.length && !hasFolder) return;
    event.preventDefault();
    const hasPhoto = files.some((file) => isAccepted(file, accept));
    if (!hasPhoto && !hasFolder) return onUnsupported();
    const now = new Date();
    // Other files next to a photo are refused by name, like dropped ones.
    onPaste(!hasPhoto ? [] : files.map((file) => {
      const name = pastedName(file, now);
      return name === file.name ? file : new File([file], name, { type: file.type, lastModified: file.lastModified });
    }), hasFolder);
  }

  const listeners = new AbortController();
  const { signal } = listeners;
  window.addEventListener("keydown", (event) => { isHeld = event.repeat; }, { signal, capture: true });
  window.addEventListener("keyup", () => { isHeld = false; }, { signal, capture: true });
  window.addEventListener("paste", paste, { signal });

  return { dispose: () => listeners.abort() };
}
