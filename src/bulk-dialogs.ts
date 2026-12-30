import { combine, deleting, describeBulk, moving, photosText, runBulk, tagging } from "./bulk";
import type { BulkResult, Outcome, SkipReason } from "./bulk";
import { el } from "./dom";
import type { Child } from "./dom";
import { field, submitForm } from "./forms";
import { ValidationError } from "./store";
import type { Album, Field, GalleryStore, Photo } from "./store";
import { addTags, hasTag, suggestTags, tagLength, tagLimit, tagsOf } from "./tags";

interface Plan {
  readonly ids: readonly string[];
  /** Photos per request. */
  readonly size?: number;
  readonly work: (ids: readonly string[]) => Promise<readonly Outcome[]>;
  /** Left out from the start. */
  readonly skipped: BulkResult["skipped"];
  readonly describe: (result: BulkResult) => readonly string[];
}

const skippedFor = (photos: readonly Photo[], reason: SkipReason) => photos.map(({ id }) => ({ id, reason }));

/** Dialogs that delete, move or tag many photos, show the progress and offer failed photos again. */
export function createBulkActions({ store, load, openDialog, announce, onFinished, deletionEffect, focusPage }: {
  store: GalleryStore;
  /** Completes the photos of an album and leaves out those that are gone. Undefined if there is nothing to ask any more. */
  load: (albumId: string, photoIds: readonly string[]) => Promise<readonly Photo[] | undefined>;
  openDialog: (dialog: HTMLDialogElement) => void;
  announce: (message: string, isError?: boolean) => void;
  /** The album changed. Photos that are left stay selected. */
  onFinished: (albumId: string, left: readonly string[], outdated: boolean) => Promise<void> | void;
  deletionEffect: (album: Album) => string;
  /** The button that opened the dialog is gone. */
  focusPage: () => void;
}) {
  /** One dialog from the question to the result. Closing it early stops after the current request. */
  function open({ albumId, heading, body, label, danger = false, inputs = {}, plan }: {
    albumId: string;
    heading: string;
    body: readonly Child[];
    label: string;
    danger?: boolean;
    /** Where a ValidationError belongs. */
    inputs?: Partial<Record<Field, HTMLElement>>;
    /** Reads the form; throws a ValidationError when something is missing. */
    plan: () => Plan;
  }) {
    const title = el("h2", { id: "bulk-dialog-heading" }, heading);
    const error = el("p", { className: "form-error" });
    error.setAttribute("role", "alert");
    const main = el("div", { className: "bulk-body" }, ...body);
    const submit = el("button", { type: "submit", className: `button ${danger ? "danger" : "primary"}` }, label);
    const close = el("button", { type: "button", className: "button", onclick: () => dialog.close() }, "Cancel");
    const actions = el("div", { className: "form-actions" }, close, submit);
    let current: Plan | undefined;
    let result: BulkResult | undefined;
    let running: AbortController | undefined;

    async function run(): Promise<void> {
      if (!current) return;
      const { size, work, describe } = current;
      const ids = result?.left ?? current.ids;
      const { signal } = running = new AbortController();
      const bar = el("progress", { max: ids.length, value: 0 });
      bar.setAttribute("aria-label", "Progress");
      const text = el("p", {}, `0 of ${photosText(ids.length)}`);
      const stop = el("button", {
        type: "button", className: "button",
        onclick: () => {
          running?.abort();
          stop.disabled = true;
          stop.textContent = "Stopping…";
        },
      }, "Stop");
      main.replaceChildren(text, bar);
      actions.replaceChildren(stop);
      stop.focus();
      const latest = await runBulk({
        ids, size, work, signal,
        onProgress(finished) {
          text.textContent = `${finished} of ${photosText(ids.length)}`;
          bar.value = finished;
          // Going back in the browser closes the dialog.
          if (!dialog.isConnected) running?.abort();
        },
      });
      running = undefined;
      result = combine(result ?? { done: [], skipped: current.skipped, left: [], stopped: false, message: "" }, latest);
      const sentences = describe(result);
      const outdated = latest.skipped.some(({ reason }) => reason === "gone");
      const isOpen = dialog.isConnected;
      if (!result.left.length) dialog.close();
      await onFinished(albumId, result.left, outdated);
      if (!result.left.length || !isOpen) {
        announce(sentences.join(" "), result.left.length > 0);
        return;
      }
      title.textContent = result.stopped ? "Stopped" : "Not everything is done";
      const outcome = el("div", { className: "bulk-result" }, ...sentences.map((sentence) => el("p", {}, sentence)));
      outcome.setAttribute("role", "alert");
      main.replaceChildren(outcome);
      close.textContent = "Close";
      submit.textContent = `${result.stopped ? "Continue with" : "Retry"} ${photosText(result.left.length)}`;
      submit.className = "button primary";
      actions.replaceChildren(close, submit);
      submit.focus();
    }

    const dialog = el("dialog", {
      className: "dialog",
      oncancel: (event) => { if (running) event.preventDefault(); },
      onclose: () => {
        dialog.remove();
        if (result) focusPage();
      },
    }, el("form", {
      noValidate: true,
      onsubmit: async (event) => {
        event.preventDefault();
        if (running || submit.disabled) return;
        await submitForm(error, inputs, () => {
          current ??= plan();
        });
        if (!error.textContent) await run();
      },
    }, title, main, error, actions));
    dialog.setAttribute("aria-labelledby", title.id);
    openDialog(dialog);
    return { submit, error };
  }

  /** Says that nothing can be done, instead of offering it. */
  function refuse(heading: string, text: string): void {
    const title = el("h2", { id: "bulk-dialog-heading" }, heading);
    const dialog = el("dialog", { className: "dialog", onclose: () => dialog.remove() }, el("form", { method: "dialog" },
      title, el("p", {}, text),
      el("div", { className: "form-actions" }, el("button", { type: "submit", className: "button" }, "Close"))));
    dialog.setAttribute("aria-labelledby", title.id);
    openDialog(dialog);
  }

  /** The selected photos that this person may change, and the others. */
  async function choose(albumId: string, ids: readonly string[], allowed: (photo: Photo) => boolean | undefined) {
    const wanted = new Set(ids);
    const known = store.album(albumId)?.photos.filter(({ id }) => wanted.has(id)) ?? [];
    const photos = await load(albumId, known.map(({ id }) => id));
    const album = store.album(albumId);
    return album && photos?.length
      ? { album, photos: photos.filter(allowed), others: photos.filter((photo) => !allowed(photo)) } : undefined;
  }

  const othersNote = (others: readonly Photo[], verb: string) => others.length
    ? [el("p", { className: "muted" }, `${photosText(others.length)} will be skipped, because you can ${verb} only photos that you added.`)] : [];

  return {
    async delete(albumId: string, ids: readonly string[]): Promise<void> {
      const chosen = await choose(albumId, ids, ({ canDelete }) => canDelete);
      if (!chosen) return;
      const { album, photos, others } = chosen;
      if (!photos.length) {
        refuse("Delete photos", "You can delete only photos that you added.");
        return;
      }
      open({
        albumId, label: `Delete ${photosText(photos.length)}`, danger: true, heading: `Delete ${photosText(photos.length)}?`,
        body: [
          el("p", {}, `${photos.length === 1 ? `"${photos[0].name}"` : photosText(photos.length)} ${deletionEffect(album)}`),
          ...othersNote(others, "delete"),
        ],
        plan: () => ({
          ids: photos.map(({ id }) => id), work: deleting(store, albumId), skipped: skippedFor(others, "forbidden"),
          describe: (result) => describeBulk(result, {
            done: (total) => `${total} ${album.binDays ? "moved to the recycle bin" : "deleted"}`, verb: "delete", source: album,
          }),
        }),
      });
    },

    async move(albumId: string, ids: readonly string[]): Promise<void> {
      const chosen = await choose(albumId, ids, ({ canDelete }) => canDelete);
      if (!chosen) return;
      const { album, photos, others } = chosen;
      if (!photos.length) {
        refuse("Move photos", "You can move only photos that you added.");
        return;
      }
      const targets = store.albums().filter(({ id, role }) => id !== albumId && role !== null && role !== "Reader");
      if (!targets.length) {
        refuse("Move photos", "There is no other album that you can add photos to. Create one, or ask its Admin to make you a Contributor.");
        return;
      }
      const target = () => targets.find(({ id }) => id === select.value);
      const select = el("select", {}, el("option", { value: "" }, "Choose an album"),
        ...targets.map(({ id, title }) => el("option", { value: id }, title)));
      const visible = el("p");
      const leaveOut = el("input", { type: "checkbox", checked: true });
      const leaveOutText = el("span");
      const duplicates = el("label", { className: "choice", hidden: true }, leaveOut, leaveOutText);
      let copies: readonly Photo[] = [];
      const relabel = () => {
        const total = photos.length - (leaveOut.checked ? copies.length : 0);
        submit.textContent = total ? `Move ${photosText(total)}` : "Move";
        submit.disabled = !total;
      };
      const describeTarget = () => {
        const chosenAlbum = target();
        visible.textContent = `Everyone in ${chosenAlbum ? `"${chosenAlbum.title}"` : "the other album"} will see the photos, ` +
          `including originals and GPS details. They will no longer be in "${album.title}".`;
      };
      let checking = 0;
      /** The same photo may already be there. */
      async function check(): Promise<void> {
        const current = ++checking;
        const chosenAlbum = target();
        copies = [];
        duplicates.hidden = true;
        error.textContent = "";
        describeTarget();
        relabel();
        const digests = [...new Set(photos.flatMap(({ digest }) => digest ? [digest] : []))];
        if (!chosenAlbum || !digests.length) return;
        submit.disabled = true;
        try {
          const there = new Set((await store.findPhotos(chosenAlbum.id, digests)).filter(({ inBin }) => !inBin).map(({ digest }) => digest));
          if (current !== checking) return;
          copies = photos.filter(({ digest }) => digest && there.has(digest));
        } catch {
          // The check only prevents copies; the move itself does not depend on it.
        }
        if (current !== checking) return;
        duplicates.hidden = !copies.length;
        leaveOut.checked = true;
        leaveOutText.textContent = `Leave out ${photosText(copies.length)} already in "${chosenAlbum.title}"`;
        relabel();
      }
      select.onchange = () => void check();
      leaveOut.onchange = relabel;
      const { submit, error } = open({
        albumId, label: `Move ${photosText(photos.length)}`, heading: `Move ${photosText(photos.length)}`,
        body: [
          field("Move to", select), duplicates, visible,
          el("p", {}, "Dates, captions, tags and who added the photos move with them. " +
            "Reactions, comments, favorites and the names of people in the photos do not, and are removed."),
          ...othersNote(others, "move"),
        ],
        plan() {
          const chosenAlbum = target();
          if (!chosenAlbum) {
            select.focus();
            throw new Error("Choose an album.");
          }
          const left = leaveOut.checked ? new Set(copies) : new Set<Photo>();
          return {
            // Small steps show progress, and a stop takes effect soon.
            ids: photos.filter((photo) => !left.has(photo)).map(({ id }) => id), size: Math.min(10, album.movePhotos ?? 1),
            work: moving(store, albumId, chosenAlbum.id),
            skipped: [...skippedFor(others, "forbidden"), ...skippedFor([...left], "duplicate")],
            describe: (result) => describeBulk(result, {
              done: (total) => `${total} moved to "${chosenAlbum.title}"`, verb: "move", source: album, target: chosenAlbum,
            }),
          };
        },
      });
      describeTarget();
    },

    async tag(albumId: string, ids: readonly string[]): Promise<void> {
      const chosen = await choose(albumId, ids, ({ canDescribe }) => canDescribe);
      if (!chosen) return;
      const { album, photos, others } = chosen;
      if (!photos.length) {
        refuse("Edit tags", "You can tag only photos that you added.");
        return;
      }
      const known = tagsOf(album.photos);
      const everywhere = known.filter((tag) => photos.every((photo) => hasTag(photo, tag)));
      let added: readonly string[] = [];
      const removed = new Set<string>();
      const typed = el("input", { type: "text", autocomplete: "off", enterKeyHint: "done" });
      const suggestions = el("div", { className: "tag-suggestions" });
      suggestions.setAttribute("role", "group");
      suggestions.setAttribute("aria-label", "Tags already used in this album");
      const chips = el("ul", { className: "tag-list" });
      chips.setAttribute("aria-label", "Tags to add");

      function show(): void {
        chips.hidden = !added.length;
        chips.replaceChildren(...added.map((tag) => {
          const remove = el("button", {
            type: "button", title: `Do not add ${tag}`,
            onclick: () => { added = added.filter((other) => other !== tag); show(); typed.focus(); },
          }, "×");
          remove.setAttribute("aria-label", `Do not add ${tag}`);
          return el("li", {}, el("span", {}, tag), remove);
        }));
        suggestions.replaceChildren(...suggestTags(known, [...added, ...everywhere], typed.value).map((tag) =>
          el("button", { type: "button", className: "tag-suggestion", onclick: () => take(tag) }, tag)));
        suggestions.hidden = !suggestions.childElementCount;
      }
      function add(text: string): void {
        const next = addTags(added, text, known);
        if (next.some((tag) => tag.length > tagLength)) throw new ValidationError("tags", `Enter tags of up to ${tagLength} characters.`);
        if (next.length > tagLimit) throw new ValidationError("tags", `Use at most ${tagLimit} tags.`);
        added = next;
      }
      function take(text: string, rest = ""): void {
        void submitForm(error, { tags: typed }, () => {
          add(text);
          typed.value = rest;
          show();
          typed.focus();
        });
      }
      typed.oninput = () => {
        const last = typed.value.lastIndexOf(",");
        if (last < 0) show();
        else take(typed.value.slice(0, last), typed.value.slice(last + 1).trimStart());
      };
      typed.onkeydown = (event) => {
        if (event.key !== "Enter" || event.isComposing || !typed.value.trim()) return;
        event.preventDefault();
        take(typed.value);
      };

      const present = tagsOf(photos).map((tag) => {
        const total = photos.filter((photo) => hasTag(photo, tag)).length;
        const button = el("button", {
          type: "button", className: "tag-toggle",
          onclick: () => {
            if (!removed.delete(tag)) removed.add(tag);
            button.setAttribute("aria-pressed", String(removed.has(tag)));
          },
        }, tag, el("span", { className: "muted" }, ` ${total}`));
        button.setAttribute("aria-pressed", "false");
        button.setAttribute("aria-label", `Remove ${tag} from ${photosText(total)}`);
        return button;
      });
      const removal = el("div", { className: "tag-suggestions" }, ...present);
      removal.setAttribute("role", "group");
      removal.setAttribute("aria-labelledby", "tags-to-remove");

      const { error } = open({
        albumId, label: "Save", inputs: { tags: typed }, heading: `Edit tags of ${photosText(photos.length)}`,
        body: [
          field("Add tags", typed, el("p", {}, `To all of these photos. Separate tags with a comma or Enter. A photo can have ${tagLimit}.`)),
          suggestions, chips,
          ...(present.length ? [el("p", { id: "tags-to-remove" }, "Choose tags to remove"), removal] : []),
          ...othersNote(others, "tag"),
        ],
        plan() {
          add(typed.value);
          typed.value = "";
          show();
          if (!added.length && !removed.size) {
            typed.focus();
            throw new Error(present.length ? "Add a tag, or choose one to remove." : "Add a tag.");
          }
          return {
            ids: photos.map(({ id }) => id), work: tagging(store, albumId, { add: added, remove: [...removed] }),
            skipped: skippedFor(others, "forbidden"),
            describe: (result) => describeBulk(result, { done: (total) => `Tags of ${total} saved`, verb: "tag", source: album }),
          };
        },
      });
      show();
      typed.focus();
    },
  };
}
