import { el } from "./dom";
import { field, submitForm } from "./forms";
import { formatMonth, parsePartialDate } from "./photo-dates";
import { ValidationError } from "./store";

const two = (value: number) => String(value).padStart(2, "0");

/** Asks when photos were taken. A year alone is enough; the month and day are optional. */
export function dateDialog({ title, initial, clearable, save }: {
  title: string;
  /** The date already in use, or empty when it would only be a guess. */
  initial: string;
  /** Offers to go back to the automatic date. */
  clearable: boolean;
  save: (date: string) => Promise<void>;
}): HTMLDialogElement {
  const [startYear = "", startMonth = "", startDay = ""] = initial.slice(0, 10).split("-");
  const year = el("input", {
    type: "text", inputMode: "numeric", autocomplete: "off", maxLength: 4, value: startYear, autofocus: true,
  });
  const month = el("select", { onchange: () => limitDay() },
    el("option", { value: "" }, "Not sure"),
    ...Array.from({ length: 12 }, (_, index) => el("option", { value: two(index + 1) }, formatMonth(`2000-${two(index + 1)}`))));
  const day = el("select", {},
    el("option", { value: "" }, "Not sure"),
    ...Array.from({ length: 31 }, (_, index) => el("option", { value: two(index + 1) }, String(index + 1))));
  month.value = startMonth;
  day.value = startDay;
  function limitDay(): void {
    day.disabled = !month.value;
    if (day.disabled) day.value = "";
  }
  limitDay();

  const error = el("p", { className: "form-error" });
  error.setAttribute("role", "alert");
  const heading = el("h2", { id: "date-dialog-heading" }, title);

  async function submit(date: () => string): Promise<void> {
    if (form.getAttribute("aria-busy") === "true") return;
    form.setAttribute("aria-busy", "true");
    await submitForm(error, { date: year }, () => save(date()));
    form.removeAttribute("aria-busy");
  }

  const form = el("form", {
    noValidate: true,
    onsubmit: (event) => {
      event.preventDefault();
      void submit(() => {
        const date = parsePartialDate(year.value, month.value, day.value);
        if (!date) throw new ValidationError("date", "Enter a four-digit year, and a date that has already happened.");
        return date;
      });
    },
  },
    heading,
    el("p", { className: "muted" }, "Fill in only what you know. The original files are not changed."),
    el("div", { className: "date-fields" }, field("Year", year), field("Month", month), field("Day", day)),
    error,
    el("div", { className: "form-actions" },
      ...(clearable ? [el("button", {
        type: "button", className: "button quiet", onclick: () => void submit(() => ""),
      }, "Use automatic date")] : []),
      el("button", { type: "button", className: "button", onclick: () => dialog.close() }, "Cancel"),
      el("button", { type: "submit", className: "button primary" }, "Save date")));
  const dialog = el("dialog", { className: "dialog", onclose: () => dialog.remove() }, form);
  dialog.setAttribute("aria-labelledby", heading.id);
  return dialog;
}