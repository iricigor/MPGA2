import { albumFacts, coverKey } from "./albums-view";
import { el } from "./dom";
import { icon } from "./icons";
import type { Album } from "./store";

/** The album the signed-in person chose for the top of the start page. It takes no space while there is none. */
export function createFeaturedAlbum({ featured, cover, onOpen, onRemove, onRetry }: {
  /** Undefined when the choice could not be read. */
  featured: () => Album | null | undefined;
  cover: (album: Album) => HTMLElement;
  onOpen: (id: string) => void;
  onRemove: (button: HTMLElement) => void;
  /** Reads the choice again, and tells whether that worked. */
  onRetry: () => Promise<boolean>;
}) {
  let shown: Album | null | undefined;
  let shownCover = "";
  const frame = el("div", { className: "featured-cover" });
  const title = el("h2", { id: "featured-title" });
  const facts = el("p", { className: "featured-facts" });
  const open = el("button", {
    type: "button", className: "button primary featured-open", onclick: () => { if (shown) onOpen(shown.id); },
  }, "Open album", icon("arrow"));
  const remove = el("button", {
    type: "button", className: "button featured-remove", onclick: () => onRemove(remove),
    ariaLabel: "Remove from featured", title: "Remove from featured",
  }, icon("pin"));
  for (const button of [open, remove]) button.setAttribute("aria-describedby", "featured-title");
  const banner = el("div", { className: "featured-banner" },
    frame,
    el("div", { className: "featured-body" },
      el("div", { className: "featured-text" },
        el("p", { className: "featured-label" }, icon("pin"), "Featured album"), title, facts),
      el("div", { className: "featured-actions" }, open)), remove);

  const retry = el("button", { type: "button", className: "button", onclick: () => void tryAgain() }, "Try again");
  const problem = el("div", { className: "featured-problem" },
    el("p", {}, "Your featured album could not be loaded. The albums below are not affected."), retry);
  const element = el("section", { className: "featured-album" }, banner, problem);
  element.setAttribute("aria-label", "Featured album");

  async function tryAgain(): Promise<void> {
    if (retry.hasAttribute("aria-busy")) return;
    retry.setAttribute("aria-busy", "true");
    retry.textContent = "Loading…";
    const isRead = await onRetry();
    retry.removeAttribute("aria-busy");
    retry.textContent = "Try again";
    if (!isRead || !element.isConnected) return;
    const hadFocus = element.contains(document.activeElement);
    refresh();
    if (hadFocus) (shown ? open : document.querySelector<HTMLElement>("#gallery h1"))?.focus({ preventScroll: true });
  }

  /** Keeps the elements, so the focus and a loaded cover stay. */
  function refresh(): void {
    shown = featured();
    element.hidden = shown === null;
    banner.hidden = !shown;
    problem.hidden = shown !== undefined;
    title.textContent = shown?.title ?? "";
    facts.textContent = shown ? albumFacts(shown) : "";
    const key = shown ? [shown.id, coverKey(shown)].join() : "";
    if (key === shownCover) return;
    shownCover = key;
    frame.replaceChildren(...(shown ? [cover(shown)] : []));
  }

  refresh();
  return { element, refresh };
}
