import { el } from "./dom";
import type { Album, UploadProgress, UploadState } from "./store";

interface Entry {
  readonly albumId: string;
  readonly album: HTMLElement;
  readonly row: HTMLElement;
  state: UploadState;
}

const labels: readonly (readonly [UploadState, string])[] = [
  ["failed", "failed"],
  ["succeeded", "succeeded"],
  ["active", "in progress"],
];

/** One entry per selected file, kept in memory for as long as the gallery stays open. */
export function createUploadHistory() {
  const entries = new Set<Entry>();
  const summary = el("summary");
  const list = el("ul", { className: "upload-list" });
  const details = el("details", {}, summary, list);
  const footer = el("footer", { className: "upload-history", hidden: true }, details);
  footer.setAttribute("aria-label", "Photo uploads");
  // Separate from the footer: a live region inside a hidden element is not announced reliably.
  const announcer = el("p", { className: "visually-hidden" });
  announcer.setAttribute("role", "status");

  function update(): void {
    const text = labels.flatMap(([state, label]) => {
      const total = [...entries].filter((entry) => entry.state === state).length;
      return total ? [`${total} ${label}`] : [];
    }).join(" · ");
    if (summary.textContent !== text) {
      summary.textContent = text;
      announcer.textContent = text && `Photo uploads: ${text}`;
    }
    footer.hidden = entries.size === 0;
    if (footer.hidden) details.open = false;
  }

  function remove(unwanted: (entry: Entry) => boolean): void {
    for (const entry of entries) {
      if (!unwanted(entry)) continue;
      entries.delete(entry);
      entry.row.remove();
    }
    update();
  }

  return {
    elements: [footer, announcer],

    /** Adds the selected files; onRetried runs after each manual retry finishes. */
    add(album: Album, files: readonly File[], onRetried: () => Promise<void>): UploadProgress {
      const added = files.map((file) => {
        const title = el("span", { className: "muted" }, album.title);
        const message = el("span", {}, "Queued");
        const row = el("li", { tabIndex: -1 },
          el("div", { className: "upload-details" }, title, el("strong", {}, file.name), message));
        const entry: Entry = { albumId: album.id, album: title, row, state: "active" };
        entries.add(entry);
        list.append(row);
        return { entry, message, name: file.name };
      });
      update();

      return (index, text, state, retry) => {
        const { entry, message, name } = added[index];
        entry.state = state;
        message.textContent = text;
        message.classList.toggle("upload-error", state === "failed");
        const previous = entry.row.querySelector("button");
        // Keep keyboard users in place when the button they pressed goes away.
        if (previous === document.activeElement) entry.row.focus();
        previous?.remove();
        if (retry) {
          const button = el("button", {
            className: "button", type: "button",
            onclick: async () => { await retry(); await onRetried(); },
          }, "Retry");
          button.setAttribute("aria-label", `Retry ${name}`);
          entry.row.append(button);
        }
        update();
      };
    },

    /** Follows renamed albums and drops those the user can no longer open. */
    sync(albums: readonly Album[]): void {
      const titles = new Map(albums.filter((album) => album.role !== null).map((album) => [album.id, album.title]));
      remove((entry) => !titles.has(entry.albumId));
      for (const entry of entries) entry.album.textContent = titles.get(entry.albumId)!;
    },

    removeAlbum: (id: string) => remove((entry) => entry.albumId === id),
    clear: () => remove(() => true),
  };
}