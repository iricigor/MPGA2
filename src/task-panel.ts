import { el } from "./dom";
import { icon } from "./icons";
import type { IconName } from "./icons";

export type PanelButton = readonly [label: string, run: () => void, primary?: boolean];

/** Shows one long task, such as a download, which continues on every page. */
export function createTaskPanel({ label, symbol }: { label: string; symbol: IconName }) {
  const title = el("strong");
  const detail = el("span", { className: "download-detail" });
  const bar = el("progress");
  bar.setAttribute("aria-label", `${label} progress`);
  const buttons = el("div", { className: "download-buttons" });
  const text = el("div", { className: "download-text", tabIndex: -1 }, title, detail, bar);
  const panel = el("section", { className: "download-panel", hidden: true }, icon(symbol), text, buttons);
  panel.setAttribute("aria-label", label);
  // Separate from the panel: a live region inside a hidden element is not announced reliably.
  const announcer = el("p", { className: "visually-hidden" });
  announcer.setAttribute("role", "status");
  const announce = (message: string): void => { announcer.textContent = message; };

  function show(heading: string, message: string, options: readonly PanelButton[]): void {
    const hadFocus = buttons.contains(document.activeElement);
    panel.hidden = false;
    title.textContent = heading;
    detail.textContent = message;
    buttons.replaceChildren(...options.map(([name, onclick, primary]) =>
      el("button", { type: "button", className: `button${primary ? " primary" : ""}`, onclick }, name)));
    if (hadFocus) buttons.querySelector("button")?.focus();
  }

  function hide(): void {
    const hadFocus = panel.contains(document.activeElement);
    panel.hidden = true;
    announce("");
    if (hadFocus) document.querySelector<HTMLElement>("main h1")?.focus();
  }

  return {
    elements: [panel, announcer],
    bar,
    announce,
    show,
    hide,
    /** Replaces the text while the task goes on, without announcing it. */
    update(message: string): void { detail.textContent = message; },

    start(): void { panel.classList.remove("is-error"); },

    finish(heading: string, message = "", isError = false, options: readonly PanelButton[] = []): void {
      bar.hidden = true;
      panel.classList.toggle("is-error", isError);
      show(heading, message, [...options, ["Close", hide]]);
      announce(`${heading} ${message}`);
    },

    /** Waits for a decision. Rejects when the task is cancelled. */
    ask<T extends string>(
      signal: AbortSignal, heading: string, message: string, options: readonly (readonly [T, label: string])[], cancel: PanelButton,
    ): Promise<T> {
      return new Promise((resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        bar.hidden = true;
        show(heading, message, [...options.map(([value, name], index) => [name, () => resolve(value), index === 0] as const), cancel]);
        announce(`${heading} ${message}`);
      });
    },

    /** Points to the task that is still running. */
    point(message: string): void {
      text.focus();
      announce(message);
    },
  };
}