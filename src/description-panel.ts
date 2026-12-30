import { el } from "./dom";
import { field, submitForm } from "./forms";
import { icon } from "./icons";
import { DescriptionConflict, ValidationError } from "./store";
import type { Description, Photo } from "./store";
import { addTags, captionLimit, suggestTags, tagLength, tagLimit } from "./tags";

interface DescriptionPanelOptions {
  current: () => Photo | undefined;
  /** Tags of the album, most used first. */
  knownTags: () => readonly string[];
  /** Omitted where captions and tags are only shown. */
  save?: (photo: Photo, description: Description, version: number) => Promise<Photo>;
}

const tagList = (tags: readonly string[], onRemove?: (tag: string) => void): HTMLElement => {
  const list = el("ul", { className: "tag-list", hidden: tags.length === 0 }, ...tags.map((tag) => {
    const item = el("li", {}, el("span", {}, tag));
    if (onRemove) {
      const remove = el("button", { type: "button", title: `Remove tag ${tag}`, onclick: () => onRemove(tag) }, icon("close"));
      remove.setAttribute("aria-label", `Remove tag ${tag}`);
      item.append(remove);
    }
    return item;
  }));
  list.setAttribute("aria-label", "Tags");
  return list;
};

const captionText = (caption: string): HTMLElement =>
  el("p", { className: "description-caption", hidden: !caption }, caption);

/** The caption and tags of the photo in the viewer, with an editor for those who may change them. */
export function createDescriptionPanel({ current, knownTags, save }: DescriptionPanelOptions) {
  const element = el("section", {
    className: "viewer-description",
    // Keeps the keyboard of a phone open, and the button under the finger: without it the layout changes before the click.
    onmousedown: (event) => {
      if (editor && event.target instanceof Element && event.target.closest("button")) event.preventDefault();
    },
  });
  element.setAttribute("aria-label", "Caption and tags");
  /** The open editor. It stays with its photo until it is saved or cancelled. */
  let editor: { readonly changed: () => boolean; readonly focus: () => void } | undefined;
  let editButton: HTMLButtonElement | undefined;

  function showText(): void {
    editor = undefined;
    const { caption, tags = [], canDescribe } = current() ?? {};
    const editable = Boolean(save && canDescribe);
    const empty = !caption && !tags.length;
    element.hidden = caption === undefined || (empty && !editable);
    editButton = el("button", { type: "button", className: "button", hidden: !editable, onclick: edit },
      empty ? "Add caption and tags" : "Edit caption and tags");
    element.replaceChildren(captionText(caption ?? ""), tagList(tags), editButton);
  }

  function edit(): void {
    const photo = current();
    if (!photo || !save) return;
    const saveTo = save;
    const original = { caption: photo.caption ?? "", tags: photo.tags ?? [] };
    let version = photo.descriptionVersion ?? 0;
    let chosen = original.tags;
    let saving = false;
    const known = knownTags();

    const caption = el("textarea", { rows: 4, maxLength: captionLimit, value: original.caption });
    const typed = el("input", { type: "text", autocomplete: "off", enterKeyHint: "done" });
    const chips = el("div");
    const suggestions = el("div", { className: "tag-suggestions" });
    suggestions.setAttribute("role", "group");
    suggestions.setAttribute("aria-label", "Tags already used in this album");
    const theirs = el("div", { className: "description-theirs", hidden: true });
    const error = el("p", { className: "form-error", role: "alert" });

    function choose(tags: readonly string[]): void {
      const long = tags.find((tag) => tag.length > tagLength);
      if (long) throw new ValidationError("tags", `Enter tags of up to ${tagLength} characters.`);
      if (tags.length > tagLimit) throw new ValidationError("tags", `Use at most ${tagLimit} tags.`);
      chosen = tags;
      chips.replaceChildren(tagList(chosen, (tag) => {
        choose(chosen.filter((other) => other !== tag));
        suggest();
        typed.focus();
      }));
    }

    function suggest(): void {
      suggestions.replaceChildren(...suggestTags(known, chosen, typed.value).map((tag) =>
        el("button", { type: "button", className: "tag-suggestion", onclick: () => take(tag) }, tag)));
      suggestions.hidden = !suggestions.childElementCount;
    }

    /** Turns text into tags, and leaves in the field what is still being typed. */
    function take(text: string, rest = ""): void {
      void submitForm(error, { tags: typed }, () => {
        choose(addTags(chosen, text, known));
        typed.value = rest;
        suggest();
        typed.focus();
      });
    }

    typed.oninput = () => {
      const last = typed.value.lastIndexOf(",");
      if (last < 0) suggest();
      else take(typed.value.slice(0, last), typed.value.slice(last + 1).trimStart());
    };
    typed.onkeydown = (event) => {
      if (event.key !== "Enter" || event.isComposing || !typed.value.trim()) return;
      event.preventDefault();
      take(typed.value);
    };

    async function submit(): Promise<void> {
      if (saving || !photo) return;
      saving = true;
      saveButton.setAttribute("aria-disabled", "true");
      let done = false;
      await submitForm(error, { caption, tags: typed }, async () => {
        choose(addTags(chosen, typed.value, known));
        typed.value = "";
        suggest();
        try {
          await saveTo(photo, { caption: caption.value, tags: chosen }, version);
          done = true;
        } catch (reason) {
          if (!(reason instanceof DescriptionConflict)) throw reason;
          version = reason.latest.descriptionVersion ?? 0;
          showTheirs(reason.latest);
          throw new Error("Someone else changed this photo in the meantime, so yours is not saved yet. " +
            "Save again to replace their version.");
        }
      });
      saving = false;
      saveButton.removeAttribute("aria-disabled");
      if (done && element.isConnected) close();
    }

    function showTheirs(latest: Photo): void {
      const empty = !latest.caption && !latest.tags?.length;
      theirs.hidden = false;
      theirs.replaceChildren(el("p", { className: "muted" }, empty ? "They removed the caption and tags." : "Their version"),
        captionText(latest.caption ?? ""), tagList(latest.tags ?? []),
        el("button", { type: "button", className: "button", onclick: close }, "Keep theirs"));
    }

    const saveButton = el("button", { type: "submit", className: "button primary" }, "Save");
    const form = el("form", { noValidate: true, onsubmit: (event) => { event.preventDefault(); void submit(); } },
      field("Caption", caption, el("p", {}, `Everyone in the album can read it. Up to ${captionLimit} characters.`)),
      field("Tags", typed, el("p", {}, `Separate tags with a comma or Enter. Up to ${tagLimit}.`)),
      suggestions, chips, theirs, error,
      el("div", { className: "description-actions" }, saveButton,
        el("button", { type: "button", className: "button", onclick: close }, "Cancel")));

    choose(chosen);
    suggest();
    element.replaceChildren(form);
    editor = {
      changed: () => caption.value.trim() !== original.caption || Boolean(typed.value.trim())
        || chosen.join() !== original.tags.join(),
      focus: () => caption.focus(),
    };
    caption.focus();
  }

  function close(): void {
    showText();
    editButton?.focus();
  }

  return {
    element,
    showText,
    /** Shows what is new about the photo, except to somebody who is editing it. */
    refresh(): void {
      if (editor) return;
      const hadFocus = editButton !== undefined && document.activeElement === editButton;
      showText();
      if (hadFocus) editButton?.focus();
    },
    close,
    get editing() { return Boolean(editor); },
    /** Whether the viewer may move on. An editor with unsaved text stays open. */
    release(): boolean {
      if (!editor?.changed()) return true;
      editor.focus();
      return false;
    },
  };
}
