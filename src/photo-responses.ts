import { el } from "./dom";
import { icon } from "./icons";
import type { PhotoComment, PhotoResponses, Reactions, ResponseOptions } from "./responses";
import type { Photo, Uploader } from "./store";
import { person } from "./uploader";

interface ResponsesOptions {
  options: ResponseOptions;
  responses: PhotoResponses;
  albumId: string;
  /** Unfinished text by photo for new comments and by comment for edits. Kept by the caller, so closing the viewer does not lose it. */
  drafts: Map<string, string>;
  /** Called when the counts of a photo may be different. */
  onChange: (photoId: string) => void;
  /** Asks before calling `remove`, and calls `onDeleted` once that succeeded and the question is gone. */
  confirmDeletion: (message: string, remove: () => Promise<void>, onDeleted: () => void) => void;
}

const reactionNames: Readonly<Record<string, string>> = {
  "❤️": "Like", "😂": "Funny", "😮": "Wow", "👏": "Well done", "🎉": "Celebrate", "😢": "Sad",
};
const nameOf = (reaction: string) => reactionNames[reaction] ?? reaction;

const people = (total: number) => `${total} ${total === 1 ? "person" : "people"}`;
const messageOf = (reason: unknown, fallback: string) => reason instanceof Error ? reason.message : fallback;
const whoIs = (somebody: Uploader | undefined) => somebody ? person(somebody) : [el("span", {}, "Former member")];

let formCount = 0;

/** How many reactions and comments a photo has, for the grid. Nothing where there are none. */
export function responsesBadge({ reactionCount = 0, commentCount = 0 }: Photo): HTMLElement[] {
  const counts = ([["smile", reactionCount, "reaction"], ["comment", commentCount, "comment"]] as const).filter(([, total]) => total);
  if (!counts.length) return [];
  const visible = el("span", {}, ...counts.flatMap(([glyph, total]) => [icon(glyph), String(total)]));
  visible.setAttribute("aria-hidden", "true");
  return [el("span", { className: "photo-counts" }, visible, el("span", { className: "visually-hidden" },
    counts.map(([, total, noun]) => `${total} ${noun}${total === 1 ? "" : "s"}`).join(", ")))];
}

/** What members say about the photo in the viewer. Nothing is loaded before the first call of `show`. */
export function createResponsesPanel({ options, responses, albumId, drafts, onChange, confirmDeletion }: ResponsesOptions) {
  let photoId = "";

  const status = el("p", { className: "visually-hidden", role: "status" });
  const announce = (message: string) => { status.textContent = message; };

  function errorLine(): HTMLElement {
    const line = el("p", { className: "form-error" });
    line.setAttribute("role", "alert");
    return line;
  }

  /** Says what could not be loaded, with a button to try again. */
  function showProblem(line: HTMLElement, reason: unknown, retry: () => void): void {
    line.replaceChildren(messageOf(reason, "This could not be loaded."), " ", el("button", {
      type: "button", className: "button", onclick: retry,
    }, "Try again"));
  }

  // Reactions

  let reactions: Reactions | undefined;
  let reactionReads = 0;
  let savingFor = "";
  const reactionError = errorLine();
  const reactionButtons = options.reactions.map((reaction) => {
    const total = el("span", {});
    const button = el("button", {
      type: "button", className: "reaction", title: nameOf(reaction), onclick: () => void choose(reaction),
    }, el("span", {}, reaction), total);
    return { reaction, button, total };
  });
  const reactionBar = el("div", { className: "reactions" }, ...reactionButtons.map(({ button }) => button));
  reactionBar.setAttribute("role", "group");
  reactionBar.setAttribute("aria-label", "Your reaction");
  const reactors = el("ul", {});
  const reactorsView = el("details", { className: "reactors", hidden: true }, el("summary", {}, "Who reacted"), reactors);

  function showReactionButtons(): void {
    for (const { reaction, button, total } of reactionButtons) {
      const count = reactions?.items.filter((item) => item.reaction === reaction).length ?? 0;
      total.textContent = count ? String(count) : "";
      button.setAttribute("aria-label", nameOf(reaction) + (count ? `, ${people(count)}` : ""));
      button.setAttribute("aria-pressed", String(reactions?.mine === reaction));
      // Not disabled, because that would drop the focus and stop the arrow keys of the viewer.
      button.setAttribute("aria-disabled", String(!reactions));
    }
  }

  function showReactions(): void {
    showReactionButtons();
    const items = reactions?.items ?? [];
    reactorsView.hidden = !items.length;
    reactors.replaceChildren(...items.map(({ reaction, person: somebody }) => {
      const emoji = el("span", { title: nameOf(reaction) }, reaction);
      emoji.setAttribute("role", "img");
      emoji.setAttribute("aria-label", nameOf(reaction));
      return el("li", {}, ...whoIs(somebody), emoji);
    }));
  }

  async function loadReactions(): Promise<void> {
    const target = photoId;
    const read = ++reactionReads;
    reactionError.replaceChildren();
    try {
      const loaded = await responses.reactions(albumId, target);
      onChange(target);
      if (read !== reactionReads) return;
      reactions = loaded;
      showReactions();
    } catch (reason) {
      if (read === reactionReads) showProblem(reactionError, reason, () => void loadReactions());
    }
  }

  async function choose(reaction: string): Promise<void> {
    if (!reactions || savingFor === photoId) return;
    const target = photoId;
    const before = reactions;
    const chosen = before.mine === reaction ? null : reaction;
    const read = ++reactionReads;
    savingFor = target;
    reactionError.replaceChildren();
    // Shown at once; the names follow with the answer.
    reactions = {
      mine: chosen,
      items: [...before.items.filter(({ person: somebody }) => !somebody?.isSelf),
        ...(chosen ? [{ reaction: chosen, person: { id: "", name: "", isSelf: true } }] : [])],
    };
    showReactionButtons();
    try {
      const saved = await responses.react(albumId, target, chosen);
      onChange(target);
      if (read !== reactionReads) return;
      reactions = saved;
      announce(chosen ? `Your reaction: ${nameOf(chosen)}.` : "Reaction removed.");
    } catch (reason) {
      if (read !== reactionReads) return;
      reactions = before;
      reactionError.textContent = `Your reaction was not saved. ${messageOf(reason, "Please try again.")}`;
    } finally {
      if (savingFor === target) savingFor = "";
    }
    showReactions();
  }

  // Comments

  const shown = new Map<string, HTMLLIElement>();
  /** Undefined until the first page is there, null when there are no more. */
  let cursor: string | null | undefined;
  let commentReads = 0;
  let loadingComments = false;
  const commentsHeading = el("h3", { tabIndex: -1 }, "Comments");
  const commentError = errorLine();
  const commentNote = el("p", { className: "muted" });
  const list = el("ol", { className: "comments" });
  // Comments written here belong after those that are not loaded yet.
  const ownList = el("ol", { className: "comments" });
  const more = el("button", { type: "button", className: "button", hidden: true, onclick: () => void loadComments() }, "Show more comments");
  list.setAttribute("aria-label", "Comments");
  ownList.setAttribute("aria-label", "Your new comments");

  function showCommentNote(): void {
    commentNote.textContent = cursor === undefined ? (loadingComments ? "Loading comments…" : "") : shown.size ? "" : "No comments yet.";
    commentNote.hidden = !commentNote.textContent;
    more.hidden = !cursor;
    list.hidden = !list.childElementCount;
    ownList.hidden = !ownList.childElementCount;
  }

  function place(comment: PhotoComment, target: HTMLOListElement): HTMLLIElement {
    const item = commentItem(comment);
    shown.get(comment.id)?.remove();
    shown.set(comment.id, item);
    const after = [...shown].filter(([id, other]) => id > comment.id && other.parentElement === target).map(([id]) => id).sort()[0];
    target.insertBefore(item, after ? shown.get(after)! : null);
    return item;
  }

  async function loadComments(): Promise<void> {
    if (loadingComments) return;
    const target = photoId;
    const read = commentReads;
    const first = cursor === undefined;
    loadingComments = true;
    commentError.replaceChildren();
    more.setAttribute("aria-disabled", "true");
    showCommentNote();
    try {
      const page = await responses.comments(albumId, target, cursor ?? undefined);
      if (first && page.cursor === null) onChange(target);
      if (read !== commentReads) return;
      cursor = page.cursor;
      const items = page.items.map((comment) => place(comment, list));
      if (cursor === null) list.append(...ownList.children);
      if (!first) {
        // The button may be gone now, and the new comments are what comes next anyway.
        const [next] = items;
        if (next && document.activeElement === more) {
          next.tabIndex = -1;
          next.focus();
        }
        announce(cursor === null ? "All comments are shown." : "More comments are shown.");
      }
    } catch (reason) {
      if (read === commentReads) showProblem(commentError, reason, () => void loadComments());
    } finally {
      if (read === commentReads) {
        loadingComments = false;
        more.removeAttribute("aria-disabled");
        showCommentNote();
      }
    }
  }

  /** A text field with its buttons. `save` ends with the text saved or throws. */
  function commentForm({ label, value, action, onText, save, onCancel }: {
    label: string;
    value: string;
    action: string;
    onText: (value: string) => void;
    save: (text: string) => Promise<void>;
    onCancel?: () => void;
  }) {
    const limit = options.commentLength;
    const counter = el("p", { className: "muted comment-length" });
    counter.id = `comment-length-${++formCount}`;
    const error = errorLine();
    const input = el("textarea", { rows: 2, value, dir: "auto", oninput: changed });
    input.setAttribute("aria-label", label);
    input.setAttribute("aria-describedby", counter.id);
    input.placeholder = label;
    const submit = el("button", { type: "submit", className: "button primary" }, action);
    let saving = false;

    function changed(): void {
      onText(input.value);
      showLength();
      form.scrollIntoView({ block: "nearest" });
    }

    function fail(message: string): void {
      error.textContent = message;
      form.scrollIntoView({ block: "nearest" });
    }

    function showLength(): void {
      const { length } = input.value.trim();
      counter.textContent = length > limit * 0.8 ? `${length.toLocaleString()} of ${limit.toLocaleString()} characters` : "";
      input.toggleAttribute("aria-invalid", false);
      if (length > limit) input.setAttribute("aria-invalid", "true");
      // Grows with the text; browsers without this keep a scrolling field.
      input.style.height = "auto";
      if (input.scrollHeight) input.style.height = `${input.scrollHeight + 2}px`;
    }

    const form = el("form", {
      className: "comment-form",
      onkeydown: (event) => {
        if (event.key !== "Escape" || event.isComposing) return;
        // Otherwise the viewer closes in the middle of a sentence.
        event.preventDefault();
        if (onCancel) onCancel();
        else commentsHeading.focus();
      },
      onsubmit: async (event) => {
        event.preventDefault();
        if (saving) return;
        const text = input.value.trim();
        error.textContent = "";
        if (!text || text.length > limit) {
          input.focus();
          fail(text ? `Shorten the comment to ${limit.toLocaleString()} characters.` : "Write a comment first.");
          return;
        }
        saving = true;
        submit.setAttribute("aria-disabled", "true");
        try {
          await save(text);
        } catch (reason) {
          fail(messageOf(reason, "The comment was not saved. Please try again."));
        }
        saving = false;
        submit.removeAttribute("aria-disabled");
      },
    }, input, counter, error, el("div", { className: "form-actions" },
      ...(onCancel ? [el("button", { type: "button", className: "button", onclick: onCancel }, "Cancel")] : []), submit));
    showLength();
    return {
      form, input,
      setText(text: string): void {
        input.value = text;
        error.textContent = "";
        showLength();
      },
    };
  }

  function commentItem(comment: PhotoComment): HTMLLIElement {
    const { id, text, author } = comment;
    const by = author?.isSelf ? "your comment" : `the comment by ${author?.name ?? "a former member"}`;
    const created = new Date(comment.createdAt);
    const time = el("time", { dateTime: comment.createdAt },
      Number.isNaN(created.getTime()) ? "" : created.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }));
    const item = el("li", {},
      el("div", { className: "comment-author" }, ...whoIs(author)),
      el("p", { className: "muted" }, time, ...(comment.editedAt ? [" · Edited"] : [])));

    const target = photoId;
    const draft = drafts.get(id);
    if (comment.canEdit && draft !== undefined) {
      const { form } = commentForm({
        label: "Edit comment", value: draft, action: "Save",
        onText: (value) => drafts.set(id, value),
        save: async (changed) => {
          const saved = await responses.editComment(albumId, target, id, changed);
          drafts.delete(id);
          if (item.isConnected) redraw(saved, ".comment-actions button");
          announce("Comment saved.");
        },
        onCancel: () => {
          drafts.delete(id);
          redraw(comment, ".comment-actions button");
        },
      });
      item.append(form);
      return item;
    }

    const words = el("p", { className: "comment-text", dir: "auto" }, text);
    const actions = el("div", { className: "comment-actions" });
    if (comment.canEdit) {
      const edit = el("button", {
        type: "button", className: "button quiet",
        onclick: () => {
          drafts.set(id, text);
          redraw(comment, "textarea");
        },
      }, "Edit");
      edit.setAttribute("aria-label", `Edit ${by}`);
      actions.append(edit);
    }
    if (comment.canDelete) {
      const remove = el("button", {
        type: "button", className: "button quiet",
        onclick: () => confirmDeletion(
          `${by[0].toUpperCase()}${by.slice(1)} will be deleted for everyone in this album. This cannot be undone.`,
          async () => {
            await responses.deleteComment(albumId, target, id);
            drafts.delete(id);
            onChange(target);
          },
          () => {
            if (photoId !== target) return;
            shown.get(id)?.remove();
            shown.delete(id);
            showCommentNote();
            commentsHeading.focus();
            announce("Comment deleted.");
          },
        ),
      }, "Delete");
      remove.setAttribute("aria-label", `Delete ${by}`);
      actions.append(remove);
    }
    item.append(words, ...(actions.childElementCount ? [actions] : []));
    return item;
  }

  /** Replaces a comment where it is and focuses one of its controls. */
  function redraw(comment: PhotoComment, focus: string): void {
    const before = shown.get(comment.id);
    if (!before?.isConnected) return;
    const item = commentItem(comment);
    before.replaceWith(item);
    shown.set(comment.id, item);
    const control = item.querySelector<HTMLElement>(focus);
    control?.focus();
    if (control instanceof HTMLTextAreaElement) {
      control.setSelectionRange(control.value.length, control.value.length);
      control.dispatchEvent(new Event("input"));
    }
  }

  /** Kept while the same text is sent again after a lost answer, so that it is not posted twice. */
  let attempt = { photoId: "", text: "", requestId: "" };
  const { form, input, setText } = commentForm({
    label: "Add a comment", value: "", action: "Post",
    onText: (value) => {
      if (value) drafts.set(photoId, value);
      else drafts.delete(photoId);
    },
    save: async (text) => {
      const target = photoId;
      if (attempt.photoId !== target || attempt.text !== text) attempt = { photoId: target, text, requestId: crypto.randomUUID() };
      let comment: PhotoComment;
      try {
        comment = await responses.addComment(albumId, target, text, attempt.requestId);
      } catch (reason) {
        // The answer is about a photo that is out of sight; its text is still there.
        if (photoId === target) throw reason;
        return;
      }
      attempt = { photoId: "", text: "", requestId: "" };
      onChange(target);
      if (drafts.get(target)?.trim() === text) drafts.delete(target);
      if (photoId !== target) return;
      setText(drafts.get(target) ?? "");
      place(comment, cursor === null ? list : ownList);
      showCommentNote();
      input.focus();
      form.scrollIntoView({ block: "nearest" });
      announce("Comment posted.");
    },
  });

  const isTyping = () => document.activeElement instanceof HTMLTextAreaElement && element.contains(document.activeElement);
  // Together with its buttons, which would otherwise stay under the keyboard of a phone.
  const keepFieldInView = () => {
    if (isTyping()) document.activeElement?.closest("form")?.scrollIntoView({ block: "nearest" });
  };
  const element = el("section", {
    className: "photo-responses",
    // Keeps the keyboard of a phone open, and the button under the finger: without it the layout changes before the click.
    onmousedown: (event) => {
      if (isTyping() && event.target instanceof Element && event.target.closest("button, summary")) event.preventDefault();
    },
  },
    el("h3", {}, "Reactions"), reactionBar, reactionError, reactorsView,
    commentsHeading, commentNote, list, commentError, more, ownList, form, status);
  element.setAttribute("aria-label", "Reactions and comments");

  return {
    element,
    /** Loads what belongs to the photo unless it is already there. Without a photo, the next call loads again. */
    show(photo: Photo | undefined): void {
      if (photo?.id === photoId) return;
      const focused = document.activeElement;
      const losesFocus = element.contains(focused) && !reactionBar.contains(focused) && !form.contains(focused);
      photoId = photo?.id ?? "";
      reactionReads++;
      commentReads++;
      reactions = undefined;
      cursor = undefined;
      loadingComments = false;
      shown.clear();
      list.replaceChildren();
      ownList.replaceChildren();
      reactionError.replaceChildren();
      commentError.replaceChildren();
      announce("");
      showReactions();
      showCommentNote();
      setText(drafts.get(photoId) ?? "");
      if (!photo) {
        window.visualViewport?.removeEventListener("resize", keepFieldInView);
        return;
      }
      window.visualViewport?.addEventListener("resize", keepFieldInView);
      // Without the focus, the arrow keys would stop working.
      if (losesFocus) commentsHeading.focus({ preventScroll: true });
      void loadReactions();
      void loadComments();
    },
  };
}
