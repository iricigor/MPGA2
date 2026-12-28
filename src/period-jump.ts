import { el } from "./dom";
import { field } from "./forms";
import type { Period } from "./photo-dates";

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Brings a month or year into view and moves focus to its heading, so Tab continues from there. */
export function showPeriod(root: HTMLElement, key: string): void {
  const section = root.querySelector<HTMLElement>(`[data-period="${CSS.escape(key)}"]`);
  if (!section) return;
  section.scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth", block: "start" });
  section.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
}

/** Stands in for the sidebar timeline while the sidebar is hidden; the stylesheet decides when. */
export function periodJump(root: HTMLElement, periods: readonly Period<unknown>[], unit = "month"): HTMLElement[] {
  if (periods.length < 2) return [];
  const select = el("select", {
    onchange: () => {
      if (select.value !== "none") showPeriod(root, select.value);
      select.value = "none";
    },
  }, el("option", { value: "none" }, `Choose a ${unit}`),
  ...periods.map(({ key, label }) => el("option", { value: key }, label)));
  const control = field("Jump to date", select);
  control.classList.add("jump-field");
  return [control];
}