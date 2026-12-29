import { el } from "./dom";
import { icon } from "./icons";
import type { IconName } from "./icons";

const variants = ["empty-frames", "empty-book", "empty-picture", "empty-camera", "empty-film", "people"] as const satisfies readonly IconName[];
const key = "galleb.empty-album-icons";

/** Like the layout preference, assignments belong to this browser, not to an album's contents. */
export function createEmptyAlbumCover() {
  let ids: string[] = [];
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (Array.isArray(saved) && saved.every((id) => typeof id === "string")) ids = [...new Set<string>(saved)];
  } catch {
    // Blocked storage or an invalid preference must not prevent opening the gallery.
  }
  const assigned = new Map(ids.map((id, index) => [id, variants[index % variants.length]]));

  return (id: string, albums: readonly { id: string }[]): HTMLElement => {
    // Reserve known empty albums before choosing a cover, independently of the visible sort/filter.
    const added = [...new Set([...albums.map((album) => album.id), id])].filter((id) => !assigned.has(id)).sort();
    for (const id of added) {
      assigned.set(id, variants[ids.length % variants.length]);
      ids.push(id);
    }
    if (added.length) {
      try {
        localStorage.setItem(key, JSON.stringify(ids));
      } catch {
        // As with other display preferences, blocked storage keeps the choice for this session.
      }
    }
    const name = assigned.get(id)!;
    const cover = el("span", { className: "album-cover is-empty" }, icon(name));
    cover.setAttribute("aria-hidden", "true");
    cover.dataset.emptyIcon = name;
    return cover;
  };
}
