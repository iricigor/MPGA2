import { el } from "./dom";
import { matchText } from "./duplicates";
import type { Album } from "./store";
import { createUploadPanel } from "./upload-panel";
import { createUploadQueue, isActive } from "./upload-queue";
import type { UploadItem, UploadQueueOptions, UploadSelection, UploadStage } from "./upload-queue";

interface HistoryOptions extends Omit<UploadQueueOptions, "onChange"> {
  verb: "Uploading" | "Adding";
  /** Whether each file gets an entry of its own. */
  listed: boolean;
  onReview: () => void;
}

interface Row {
  readonly element: HTMLElement;
  readonly album: HTMLElement;
  readonly message: HTMLElement;
}

const stageTexts: Readonly<Record<UploadStage, string>> = {
  queued: "Queued",
  preparing: "Preparing…",
  checking: "Checking for duplicates…",
  waiting: "Waiting for an identical photo to be uploaded",
  ready: "Ready to upload",
  uploading: "Uploading…",
  uploaded: "Uploaded",
  duplicate: "Duplicate",
  skipped: "Skipped",
  failed: "Upload failed.",
};

function describe({ name, stage, match, note }: UploadItem): string {
  if (note) return note;
  return match && (stage === "duplicate" || stage === "skipped") ? `${stageTexts[stage]} · ${matchText(name, match)}` : stageTexts[stage];
}

function summarize(items: readonly UploadItem[]): string {
  const count = (wanted: (stage: UploadStage) => boolean) => items.filter(({ stage }) => wanted(stage)).length;
  const duplicates = count((stage) => stage === "duplicate" || stage === "skipped");
  return ([
    [count((stage) => stage === "failed"), "failed"],
    [count((stage) => stage === "uploaded"), "succeeded"],
    [duplicates, duplicates === 1 ? "duplicate" : "duplicates"],
    [count(isActive), "in progress"],
  ] as const).flatMap(([total, label]) => total ? [`${total} ${label}`] : []).join(" · ");
}

/**
 * Every file selected since the gallery was opened, and what became of it. The panel follows only the files
 * that were added or retried together.
 */
export function createUploadHistory({ verb, listed, onReview, ...options }: HistoryOptions) {
  const selections = new Set<UploadSelection>();
  const rows = new Map<UploadItem, Row>();
  let updating = false;

  const summary = el("summary");
  const list = el("ul", { className: "upload-list" });
  const details = el("details", {}, summary, list);
  const footer = el("footer", { className: "upload-history", hidden: true }, details);
  footer.setAttribute("aria-label", "Photo uploads");
  // Separate from the footer: a live region inside a hidden element is not announced reliably.
  const announcer = el("p", { className: "visually-hidden" });
  announcer.setAttribute("role", "status");

  /** Selections that are done, except for duplicates that wait for a decision. */
  const reviews = () => [...selections].filter(({ items }) =>
    items.some(({ stage }) => stage === "duplicate") && !items.some(({ stage }) => isActive(stage)));

  const queue = createUploadQueue({
    ...options,
    onChange(item, previous) {
      showRow(item);
      if (item.stage === previous || updating) return;
      // Files often change together, for instance after a duplicate check. They are counted once.
      updating = true;
      queueMicrotask(() => {
        updating = false;
        update();
      });
    },
  });

  const panel = createUploadPanel({
    verb,
    announce: (message) => { announcer.textContent = message; },
    summary: () => summary.textContent ?? "",
    onShowFiles: listed ? () => {
      details.open = true;
      footer.scrollIntoView({ block: "nearest" });
      summary.focus();
    } : undefined,
    hasReview: () => reviews().length > 0,
    onReview,
  });

  function update(): void {
    const text = summarize([...selections].flatMap(({ items }) => items));
    summary.textContent = text;
    if (!text) announcer.textContent = "";
    footer.hidden = !listed || !text;
    if (footer.hidden) details.open = false;
    panel.update();
  }

  function addRow(item: UploadItem, albumTitle: string): HTMLElement {
    const album = el("span", { className: "muted" }, albumTitle);
    const message = el("span");
    const element = el("li", { tabIndex: -1 },
      el("div", { className: "upload-details" }, album, el("strong", {}, item.name), message));
    rows.set(item, { element, album, message });
    showRow(item);
    return element;
  }

  function showRow(item: UploadItem): void {
    const row = rows.get(item);
    if (!row) return;
    const hasFailed = item.stage === "failed";
    row.message.textContent = describe(item);
    row.message.classList.toggle("upload-error", hasFailed);
    const previous = row.element.querySelector("button");
    // Keep keyboard users in place when the button they pressed goes away.
    if (previous && previous === document.activeElement) row.element.focus();
    previous?.remove();
    // A file that is too large was let go, because another attempt cannot help.
    if (!hasFailed || !item.file) return;
    const button = el("button", {
      className: "button", type: "button",
      onclick: () => {
        panel.add([item]);
        queue.retry(item);
      },
    }, "Retry");
    button.setAttribute("aria-label", `Retry ${item.name}`);
    row.element.append(button);
  }

  function remove(unwanted: (albumId: string) => boolean): void {
    const removed = [...selections].filter(({ albumId }) => unwanted(albumId));
    if (!removed.length) return;
    queue.drop(({ albumId }) => unwanted(albumId));
    for (const selection of removed) {
      selections.delete(selection);
      panel.remove(selection.items);
      for (const item of selection.items) {
        rows.get(item)?.element.remove();
        rows.delete(item);
      }
    }
    update();
  }

  return {
    elements: [footer, announcer],
    panel: panel.element,
    reviews,

    add({ id, title }: Album, files: readonly File[]): void {
      const selection = queue.add(id, files);
      selections.add(selection);
      if (listed) list.append(...selection.items.map((item) => addRow(item, title)));
      panel.add(selection.items);
      update();
    },

    /** Uploads duplicates after all. */
    uploadAnyway(duplicates: readonly UploadItem[]): void {
      panel.add(duplicates);
      queue.uploadAnyway(duplicates);
    },

    /** Leaves duplicates out. The note tells what else became of them. */
    skip: queue.skip,

    /** Follows renamed albums and drops those the user can no longer open. */
    sync(albums: readonly Album[]): void {
      const titles = new Map(albums.filter((album) => album.role !== null).map((album) => [album.id, album.title]));
      remove((albumId) => !titles.has(albumId));
      for (const [{ albumId }, { album }] of rows) album.textContent = titles.get(albumId)!;
    },

    removeAlbum: (id: string) => remove((albumId) => albumId === id),
    clear: () => remove(() => true),
  };
}
