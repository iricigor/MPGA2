import type { AlbumSearch, AlbumSearchProgress } from "./album-search";
import { el } from "./dom";
import { formDialog } from "./faces-view";
import type { Album } from "./store";

const refreshAfter = 5_000;
const retryAfter = 30_000;
const photos = (count: number) => `${count} ${count === 1 ? "photo" : "photos"}`;
const point = (term: string, text: string): readonly HTMLElement[] => [el("dt", {}, term), el("dd", {}, text)];

function turnOnDialog(album: Album, turnOn: () => Promise<void>): HTMLDialogElement {
  const dialog = formDialog({
    title: `Turn on photo search for “${album.title}”?`, label: "Turn on", inputs: {}, action: turnOn,
    content: [
      el("p", {}, "Galleb can find photos by what they show, for example “dog on a beach”. For that, it has to process every photo of this album once."),
      el("dl", { className: "recognition-facts" },
        ...point("Where it happens", "On Galleb's own server. Photos are not sent to any other service."),
        ...point("What is stored", "For every photo, 768 numbers that describe what it shows as a whole. They stay on the server, and nobody can see them."),
        ...point("Who can search", "Everybody who can open this album. Nobody else finds its photos."),
        ...point("How to remove it", "Turn it off in the album details. That deletes the numbers of all photos. Deleting a photo for good deletes its numbers too.")),
    ],
  });
  // Starts at the top of the explanation, not at the buttons under it.
  const heading = dialog.querySelector("h2")!;
  heading.tabIndex = -1;
  heading.autofocus = true;
  return dialog;
}

const turnOffDialog = (album: Album, turnOff: () => Promise<void>) => formDialog({
  title: "Turn off photo search?", label: "Turn off and delete", danger: true, inputs: {}, action: turnOff,
  content: [el("p", {}, `The photos of “${album.title}” can no longer be found by what they show, and the search data made from them is deleted. ` +
    "The photos stay. To use photo search again, all of them have to be processed again.")],
});

function progressText({ total, done, failed }: AlbumSearchProgress): string {
  const waiting = total - done - failed;
  if (!total) return "New photos are processed after they are added.";
  const problem = failed ? ` ${photos(failed)} could not be processed.` : "";
  return waiting > 0
    ? `${done} of ${photos(total)} processed. This continues when you leave the page.${problem}`
    : failed ? `${done} of ${photos(total)} processed.${problem}` : `All photos are processed (${total}).`;
}

/** The section of the album details that turns the search by what photos show on or off, and how far it is. */
export function createAlbumSearchSetting({ search, isAdmin, openDialog, announce, onSwitched }: {
  search?: AlbumSearch;
  isAdmin: (album: Album) => boolean;
  openDialog: (dialog: HTMLDialogElement) => void;
  announce: (message: string) => void;
  /** Called after the setting of an album changed, to show its page again. */
  onSwitched: (albumId: string) => void;
}) {
  function change(album: Album, on: boolean, service: AlbumSearch): void {
    const dialog = (on ? turnOnDialog : turnOffDialog)(album, async () => {
      const { cleanupPending } = await service.switch(album.id, on);
      dialog.close();
      onSwitched(album.id);
      announce(on ? "Photo search is on. The photos are processed in the background."
        : cleanupPending ? "Photo search is off. The rest of its data is deleted within the next hours."
        : "Photo search is off and its data is deleted.");
    });
    openDialog(dialog);
  }

  /** Shows the progress for as long as its page is open. */
  function progress(albumId: string, service: AlbumSearch): readonly HTMLElement[] {
    const bar = el("progress", { hidden: true });
    bar.setAttribute("aria-label", "Processed photos");
    const text = el("p", { className: "muted" }, "Loading the progress…");
    async function refresh(): Promise<void> {
      let next = refreshAfter;
      try {
        const state = await service.progress(albumId);
        const waiting = state.total - state.done - state.failed;
        text.textContent = progressText(state);
        bar.hidden = waiting <= 0;
        bar.max = Math.max(1, state.total);
        bar.value = state.done + state.failed;
        if (waiting <= 0) return;
      } catch {
        text.textContent = "The progress could not be loaded. Trying again soon.";
        bar.hidden = true;
        next = retryAfter;
      }
      if (text.isConnected) window.setTimeout(() => { if (text.isConnected) void refresh(); }, next);
    }
    void refresh();
    return [bar, text];
  }

  return {
    details(album: Album): readonly Node[] {
      const { photoSearch: setting } = album;
      if (!search || !setting || (!setting.on && !isAdmin(album))) return [];
      return [el("section", { className: "link-section" },
        el("h2", {}, "Photo search"),
        el("p", { className: "muted" }, setting.on
          ? `On for this album. Its photos can be found by what they show. ${isAdmin(album) ? "Turning it off" : "An Admin can turn it off, which"} deletes the search data.`
          : "Off for this album. It finds photos by what they show, without tags or descriptions."),
        ...(setting.on ? progress(album.id, search) : []),
        ...(isAdmin(album) ? [el("button", {
          type: "button", className: "button", onclick: () => change(album, !setting.on, search),
        }, setting.on ? "Turn off photo search" : "Turn on photo search")] : []))];
    },
  };
}
