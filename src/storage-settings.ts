import { el } from "./dom";
import { preference } from "./preferences";
import type { StorageCurrency } from "./store";

export const storageCurrency = preference<StorageCurrency | "none">("storage-currency", ["none", "USD", "EUR", "CZK"], "none");

export function storageSettings(): HTMLElement {
  const currency = el("select", { id: "storage-currency", onchange: () => {
    const selected = currency.value;
    if (selected === "none" || selected === "USD" || selected === "EUR" || selected === "CZK") {
      storageCurrency.value = selected;
    }
  } }, ...[["none", "None"], ["USD", "USD ($)"], ["EUR", "EUR (\u20ac)"], ["CZK", "CZK (K\u010d)"]]
    .map(([value, label]) => el("option", { value }, label)));
  currency.value = storageCurrency.value;
  return el("section", { className: "account-section" },
    el("h2", {}, "Storage costs"),
    el("div", { className: "field" }, el("label", { htmlFor: currency.id }, "Currency"), currency),
    el("p", { className: "muted" }, "None hides storage costs. Saved in this browser only."));
}
