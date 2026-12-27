import { el } from "./dom.ts";
import { formatDate, localDay } from "./photo-dates.ts";
import type { Album, KnownPhoto, MediaLink, Photo } from "./store.ts";
import { listThumbnail } from "./thumbnails.ts";

/** The same SHA-256 the gallery stores with each photo, or empty when the file cannot be read. */
export async function fileDigest(file: Blob): Promise<string> {
  try {
    const hash = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
    return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  } catch {
    return "";
  }
}

/** What a chosen file is identical to: a photo of the album or its bin, or an earlier file. */
export type Match = { readonly photo: KnownPhoto } | { readonly file: string };

/** One entry per file; undefined for files to upload without asking. */
export function matchFiles(files: readonly { name: string; digest: string }[], known: readonly KnownPhoto[]): (Match | undefined)[] {
  const photos = new Map(known.map((photo) => [photo.digest, photo]));
  const seen = new Map<string, string>();
  return files.map(({ name, digest }) => {
    if (!digest) return undefined;
    const photo = photos.get(digest);
    if (photo) return { photo };
    const file = seen.get(digest);
    if (file !== undefined) return { file };
    seen.set(digest, name);
    return undefined;
  });
}

function matchText(name: string, match: Match): string {
  if ("file" in match) return match.file === name ? "Chosen twice" : `Same as "${match.file}", which you also chose`;
  const as = match.photo.name === name ? "" : ` as "${match.photo.name}"`;
  return match.photo.inBin ? `In the recycle bin${as}` : `Already in the album${as}`;
}

export type DuplicateChoice = "skip" | "restore" | "upload";

/** Points out identical files before they are uploaded. Closing it uploads nothing. */
export function duplicateFilesDialog({ albumTitle, files, matches, onChoice }: {
  albumTitle: string;
  files: readonly { readonly name: string }[];
  matches: readonly (Match | undefined)[];
  onChoice: (choice: DuplicateChoice) => void;
}): HTMLDialogElement {
  const duplicates = files.flatMap(({ name }, index) => {
    const match = matches[index];
    return match ? [{ name, match }] : [];
  });
  const binned = new Set(duplicates.flatMap(({ match }) => "photo" in match && match.photo.inBin ? [match.photo.id] : []));
  const restore = el("input", { type: "checkbox", checked: true });
  const heading = el("h2", { id: "duplicates-dialog-heading" }, duplicates.length === 1 ? "Skip the duplicate?" : "Skip the duplicates?");
  const message = el("p", { id: "duplicates-dialog-message" }, files.length === 1
    ? `This file is an exact copy of a photo you already have in "${albumTitle}".`
    : `${duplicates.length} of ${files.length} files for "${albumTitle}" ${duplicates.length === 1 ? "is an exact copy" : "are exact copies"}.`);
  const dialog = el("dialog", { className: "dialog", onclose: () => dialog.remove() },
    el("form", {
      onsubmit: (event) => {
        event.preventDefault();
        dialog.close();
        onChoice(binned.size && restore.checked ? "restore" : "skip");
      },
    },
    heading, message,
    el("ul", { className: "duplicate-files", tabIndex: duplicates.length > 4 ? 0 : -1 }, ...duplicates.map(({ name, match }) =>
      el("li", {}, el("strong", {}, name), el("span", { className: "muted" }, matchText(name, match))))),
    ...(binned.size ? [el("label", { className: "choice" }, restore,
      el("span", {}, binned.size === 1 ? "Restore the photo from the recycle bin" : `Restore ${binned.size} photos from the recycle bin`))] : []),
    el("div", { className: "form-actions" },
      el("button", { type: "button", className: "button quiet", onclick: () => dialog.close() }, "Cancel"),
      el("button", {
        type: "button", className: "button", onclick: () => { dialog.close(); onChoice("upload"); },
      }, "Upload anyway"),
      el("button", { type: "submit", className: "button primary", autofocus: true },
        duplicates.length === 1 ? "Skip duplicate" : "Skip duplicates"))));
  dialog.setAttribute("aria-labelledby", heading.id);
  dialog.setAttribute("aria-describedby", message.id);
  return dialog;
}

/** Photos of one album with identical files, in album order. */
export function duplicateGroups(photos: readonly Photo[]): Photo[][] {
  const groups = new Map<string, Photo[]>();
  for (const photo of photos) {
    if (!photo.digest) continue;
    const group = groups.get(photo.digest);
    if (group) group.push(photo);
    else groups.set(photo.digest, [photo]);
  }
  return [...groups.values()].filter((group) => group.length > 1);
}

/** The copy most likely wanted: the chosen one, the cover, one with a corrected date, somebody else's, or the first. */
export function copyToKeep(group: readonly Photo[], kept: ReadonlySet<string>, coverId?: string): Photo {
  return group.find(({ id }) => kept.has(id)) ?? group.find(({ id }) => id === coverId) ??
    group.find(({ date }) => date) ?? group.find(({ canDelete }) => !canDelete) ?? group[0];
}

/** Groups identical photos, and offers to remove all but one of each. */
export function duplicatesView({ album, coverId, kept, load, onDelete }: {
  album: Album;
  coverId?: string;
  /** Chosen copies, held by the caller so that a refresh does not lose them. */
  kept: Set<string>;
  load: (image: HTMLImageElement, link: MediaLink, failed: (message: string) => void) => void;
  onDelete: (extras: readonly Photo[]) => void;
}): Node[] {
  const groups = duplicateGroups(album.photos);
  const unknown = album.photos.filter(({ digest }) => !digest).length;
  const extrasOf = (group: readonly Photo[]) => {
    const keep = copyToKeep(group, kept, coverId);
    return group.filter((photo) => photo !== keep && photo.canDelete);
  };
  const buttonText = (extras: number) => extras === 1 ? "Delete the other copy" : `Delete ${extras} other copies`;

  const all = el("button", {
    type: "button", className: "button danger", onclick: () => onDelete(groups.flatMap(extrasOf)),
  });
  const showTotal = () => {
    const total = groups.flatMap(extrasOf).length;
    all.hidden = groups.length < 2 || !total;
    all.textContent = `Delete all ${total} extra copies`;
  };

  const sections = groups.map((group, index) => {
    const remove = el("button", { type: "button", className: "button danger", onclick: () => onDelete(extrasOf(group)) });
    const note = el("p", { className: "muted" }, "You can delete only photos that you added.");
    const update = () => {
      const extras = extrasOf(group).length;
      remove.hidden = !extras;
      note.hidden = extras === group.length - 1;
      remove.textContent = buttonText(extras);
      showTotal();
    };
    const keep = copyToKeep(group, kept, coverId);
    const section = el("fieldset", { className: "duplicate-group" },
      el("legend", {}, `${group.length} identical photos`),
      el("ul", { className: "photo-list" }, ...group.map((photo) => {
        const radio = el("input", {
          type: "radio", name: `keep-${index}`, checked: photo === keep,
          onchange: () => {
            for (const { id } of group) kept.delete(id);
            kept.add(photo.id);
            update();
          },
        });
        const added = localDay(photo.uploadedAt);
        return el("li", {}, el("label", { className: "choice" }, radio, listThumbnail(photo, load),
          el("span", { className: "user-details" }, el("strong", {}, photo.name),
            el("span", { className: "muted" }, [
              added && `Added ${formatDate(added)}`, photo.id === coverId && "Album cover",
            ].filter(Boolean).join(" · ")))));
      })),
      note, remove);
    update();
    return section;
  });
  showTotal();

  return [
    el("p", { className: "muted" }, groups.length
      ? "Each group holds exact copies of one file. Choose the copy to keep; nothing is deleted until you confirm."
      : "No two photos in this album are exact copies of each other."),
    ...(unknown ? [el("p", { className: "muted" }, `${unknown} older ${unknown === 1 ? "photo" : "photos"} could not be compared, ` +
      "because no fingerprint was stored when they were added.")] : []),
    all,
    ...sections,
  ];
}
