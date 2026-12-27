import { el } from "./dom";
import { icon } from "./icons";
import type { IconName } from "./icons";
import { ValidationError } from "./store";
import type { Field } from "./store";

let fieldCount = 0;

export function field(
  label: string,
  control: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
  hint?: HTMLElement,
): HTMLElement {
  control.id = `field-${++fieldCount}`;
  if (hint) {
    hint.id = `${control.id}-hint`;
    hint.classList.add("field-hint");
    control.setAttribute("aria-describedby", hint.id);
  }
  return el("div", { className: "field" }, el("label", { htmlFor: control.id }, label), control, ...(hint ? [hint] : []));
}

/** One choice from a few, always visible, with native radio keyboard behavior. */
export function segmented<T extends string>(
  label: string,
  options: readonly (readonly [value: T, label: string, icon?: IconName])[],
  selected: T,
  onChange: (value: T) => void,
): HTMLElement {
  const name = `choice-${++fieldCount}`;
  const group = el("div", { className: "segmented" }, ...options.map(([value, text, glyph]) => el("label", {},
    el("input", { type: "radio", name, value, checked: value === selected, onchange: () => onChange(value) }),
    ...(glyph ? [icon(glyph)] : []),
    el("span", {}, text))));
  group.setAttribute("role", "radiogroup");
  group.setAttribute("aria-label", label);
  return group;
}

/** Runs a form action, showing any validation error next to the form fields. */
export async function submitForm(
  error: HTMLElement,
  inputs: Partial<Record<Field, HTMLElement>>,
  action: () => void | Promise<void>,
): Promise<void> {
  error.textContent = "";
  for (const input of Object.values(inputs)) {
    input.removeAttribute("aria-invalid");
  }
  try {
    await action();
  } catch (reason) {
    if (!(reason instanceof ValidationError)) {
      error.textContent = reason instanceof Error ? reason.message : "The gallery action failed. Please retry.";
      return;
    }
    error.textContent = reason.message;
    inputs[reason.field]?.setAttribute("aria-invalid", "true");
    inputs[reason.field]?.focus();
  }
}