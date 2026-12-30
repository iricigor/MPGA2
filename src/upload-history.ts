import { el } from "./dom";
import { matchText } from "./duplicates";
import type { Album } from "./store";
import { createUploadPanel } from "./upload-panel";
import { countActive, createUploadQueue } from "./upload-queue";
import type { UploadCounts, UploadItem, UploadQueueOptions, UploadSelection, UploadStage } from "./upload-queue";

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

/** How often the files that are being sent show how far they are, in milliseconds. */
const refreshDelay = 500;

const stageTexts: Readonly<Record<UploadStage, string>> = {
  queued: "Queued",
  preparing: "Preparing…",
  checking: "Checking for duplicates…",
  waiting: "Waiting for an identical photo to be uploaded",
  ready: "Ready to upload",
  uploading: "Uploading…",
  processing: "Processing…",
  uploaded: "Uploaded",
  duplicate: "Duplicate",
  skipped: "Skipped",
  failed: "Upload failed.",
};

function describe({ name, stage, match, note, size, sent }: UploadItem): string {
  if (stage === "uploading" && sent) return `${note ? `${note} ·` : stageTexts.uploading} ${Math.floor(100 * sent / size)}%`;
  if (note) return note;
  return match && (stage === "duplicate" || stage === "skipped") ? `${stageTexts[stage]} · ${matchText(name, match)}` : stageTexts[stage];
}

function summarize(selections: readonly UploadSelection[]): string {
  const sum = (count: (counts: UploadCounts) => number) => selections.reduce((total, { counts }) => total + count(counts), 0);
  const duplicates = sum(({ duplicate, skipped }) => duplicate + skipped);
  return ([
    [sum(({ failed }) => failed), "failed"],
    [sum(({ uploaded }) => uploaded), "succeeded"],
    [duplicates, duplicates === 1 ? "duplicate" : "duplicates"],
    [sum(countActive), "in progress"],
  ] as const).flatMap(([total, label]) => total ? [`${total.toLocaleString()} ${label}`] : []).join(" · ");
}

/**
 * Every file selected since the gallery was opened, and what became of it. The panel follows only the files
 * that were added or retried together.
 */
export function createUploadHistory({ verb, listed, onReview, ...options }: HistoryOptions) {
  const selections = new Set<UploadSelection>();
  const rows = new Map<UploadItem, Row>();
  /** Files with progress that is not shown yet. */
  const moving = new Set<UploadItem>();
  let updating = false;
  let refreshing = 0;

  const summary = el("summary");
  const list = el("ul", { className: "upload-list" });
  const details = el("details", {}, summary, list);
  const footer = el("footer", { className: "upload-history", hidden: true }, details);
  footer.setAttribute("aria-label", "Photo uploads");
  // Separate from the footer: a live region inside a hidden element is not announced reliably.
  const announcer = el("p", { className: "visually-hidden" });
  announcer.setAttribute("role", "status");

  /** Selections that are done, except for duplicates that wait for a decision. */
  const reviews = () => [...selections].filter(({ counts }) => counts.duplicate && !countActive(counts));

  const queue = createUploadQueue({
    ...options,
    onChange(item, previous) {
      panel.count(item);
      if (item.stage === "uploading" && previous === "uploading") {
        // This is too often to show each time.
        moving.add(item);
        return;
      }
      moving.delete(item);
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
      // The panel and other notices stay at the top of the window, so a long list has to start below them.
      footer.style.scrollMarginTop = `${panel.element.parentElement!.getBoundingClientRect().bottom + 12}px`;
      footer.scrollIntoView({ block: "nearest" });
      summary.focus();
    } : undefined,
    hasReview: () => reviews().length > 0,
    onReview,
  });

  function update(): void {
    const all = [...selections];
    const text = summarize(all);
    if (summary.textContent !== text) summary.textContent = text;
    if (!text) announcer.textContent = "";
    footer.hidden = !listed || !text;
    if (footer.hidden) details.open = false;
    refresh();
    const isMoving = all.some(({ counts }) => counts.uploading || counts.processing);
    if (isMoving && !refreshing) refreshing = window.setInterval(refresh, refreshDelay);
    if (isMoving) return;
    window.clearInterval(refreshing);
    refreshing = 0;
  }

  /** Shows how far the uploads are. The other files are left alone, so this is quick with any number of them. */
  function refresh(): void {
    for (const item of moving) showRow(item);
    moving.clear();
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
