import { el } from "./dom";
import { formatDate, formatMoment, localDay } from "./photo-dates";
import type { MediaUsage, StorageCurrency, StorageUsage } from "./store";
import { blobMonthlyCost, currencySymbol, formatStorageCost, tableMonthlyCost } from "./storage-cost";

type Column = "title" | keyof MediaUsage;
type Sort = `${Column}:${"ascending" | "descending"}`;

const columns: readonly [Column, string][] = [
  ["title", "Album"],
  ["original", "Originals"],
  ["preview", "Previews"],
  ["thumbnail", "Thumbnails"],
  ["total", "Blob total"],
];

const sorts: readonly [Sort, string][] = [
  ["total:descending", "Largest first"],
  ["total:ascending", "Smallest first"],
  ["title:ascending", "Name, A to Z"],
  ["title:descending", "Name, Z to A"],
  ["original:descending", "Largest originals"],
  ["original:ascending", "Smallest originals"],
  ["preview:descending", "Largest previews"],
  ["preview:ascending", "Smallest previews"],
  ["thumbnail:descending", "Largest thumbnails"],
  ["thumbnail:ascending", "Smallest thumbnails"],
];

/** Binary units, so 1 GiB is 1,073,741,824 bytes. */
function formatSize(bytes: number): string {
  const units = ["B", "KiB", "MiB", "GiB"];
  const unit = bytes < 1024 ? 0 : Math.min(Math.floor(Math.log2(bytes) / 10), units.length - 1);
  const value = (bytes / 1024 ** unit).toLocaleString(undefined, { maximumFractionDigits: 2 });
  return `${value} ${units[unit]}`;
}

/** The approved album ledger. The caller supplies the page heading and the first measurement. */
export function storageView(
  initial: StorageUsage,
  { currency, onAlbum, measure, announce }: {
    currency: StorageCurrency | "none";
    onAlbum: (id: string) => void;
    measure: () => Promise<StorageUsage>;
    announce: (message: string, isError?: boolean) => void;
  },
): Node[] {
  let usage = initial;
  let sort: Sort = "total:descending";
  const showCosts = currency !== "none";
  const prices = () => usage.pricing?.currency === currency ? usage.pricing : undefined;
  const formatCost = (amount: number) => currency === "none" ? "" : formatStorageCost(amount, currency);

  const summary = el("dl", { className: "storage-panel storage-summary" });
  const measuredAt = el("span");
  const tableLine = el("p");
  const pricingLine = el("p");
  const pricingMethod = el("p");
  const empty = el("p", { className: "empty-state" }, "No photo files are stored.");

  const search = el("input", { type: "search", id: "storage-search", oninput: () => renderRows() });
  const order = el("select", {
    id: "storage-sort",
    onchange: () => { sort = order.value as Sort; renderRows(); },
  }, ...sorts.map(([value, label]) => el("option", { value }, label)));

  const headings = columns.map(([column, label]) => {
    const heading = el("th", { scope: "col" }, el("button", {
      type: "button",
      className: "back-link",
      onclick: () => {
        const first = column === "title" ? "ascending" : "descending";
        const second = column === "title" ? "descending" : "ascending";
        sort = `${column}:${sort === `${column}:${first}` ? second : first}`;
        order.value = sort;
        renderRows();
      },
    }, label));
    return { column, heading };
  });
  const rows = el("tbody");
  const totals = el("tfoot");
  const scroll = el("div", { className: "storage-scroll", tabIndex: 0 },
    el("table", { className: "storage-table" },
      el("thead", {}, el("tr", {}, ...headings.map(({ heading }) => heading),
        ...(showCosts ? [el("th", { scope: "col" }, "Costs per month/year")] : []))), rows, totals));
  scroll.setAttribute("role", "region");
  scroll.setAttribute("aria-label", "Storage by album");
  const ledger = el("div", {},
    el("div", { className: "storage-controls" },
      el("div", { className: "field" }, el("label", { htmlFor: search.id }, "Find an album"), search),
      el("div", { className: "field" }, el("label", { htmlFor: order.id }, "Sort by"), order)),
    scroll);

  function row(name: Node | string, item: MediaUsage): HTMLElement {
    const pricing = prices();
    const fill = el("span");
    fill.style.width = `${usage.blobs.total ? item.total / usage.blobs.total * 100 : 0}%`;
    const bar = el("span", { className: "storage-bar" }, fill);
    bar.setAttribute("aria-hidden", "true");
    return el("tr", {},
      el("th", { scope: "row" }, name),
      el("td", {}, formatSize(item.original)),
      el("td", {}, formatSize(item.preview)),
      el("td", {}, formatSize(item.thumbnail)),
      el("td", {}, el("div", { className: "storage-total" }, el("span", {}, formatSize(item.total)), bar)),
      ...(showCosts ? [el("td", {}, pricing
        ? formatCost(usage.blobs.total ? blobMonthlyCost(usage.blobs.total, pricing) * item.total / usage.blobs.total : 0)
        : "Unavailable")] : []));
  }

  function renderRows(): void {
    const [column, direction] = sort.split(":") as [Column, "ascending" | "descending"];
    for (const { column: name, heading } of headings) {
      heading.setAttribute("aria-sort", name === column ? direction : "none");
    }
    const query = search.value.trim().toLocaleLowerCase();
    const albums = usage.albums
      .filter(({ title }) => title.toLocaleLowerCase().includes(query))
      .sort((a, b) => (direction === "ascending" ? 1 : -1) *
          (column === "title" ? a.title.localeCompare(b.title) : a[column] - b[column]) ||
        a.title.localeCompare(b.title));
    rows.replaceChildren(...albums.map((album) => row(
      el("div", { className: "storage-album" },
        el("button", { type: "button", className: "back-link", onclick: () => onAlbum(album.id) }, album.title),
        el("span", { className: "muted" }, album.photoCount === undefined ? "Photo count unavailable" :
          `${album.photoCount.toLocaleString()} ${album.photoCount === 1 ? "photo" : "photos"}`)), album)));
    if (query && !albums.length) {
      rows.append(el("tr", {}, el("td", { colSpan: columns.length + Number(showCosts) }, "No albums match your search.")));
    }
    if (!query && usage.unassigned.total) rows.append(row("Files outside current albums", usage.unassigned));
  }

  function renderUsage(): void {
    const pricing = prices();
    const table = `~${formatSize(usage.tableEstimate)}`;
    summary.replaceChildren(...[
      ["Approximate total", `~${formatSize(usage.blobs.total + usage.tableEstimate)}`],
      ["Blob Storage", formatSize(usage.blobs.total)],
      ["Table records", `${table} estimated`],
      ...(showCosts ? [["Costs per month/year", pricing
        ? formatCost(blobMonthlyCost(usage.blobs.total, pricing) + tableMonthlyCost(usage.tableEstimate, pricing))
        : "Unavailable"]] : []),
    ].map(([term, value]) => el("div", {}, el("dt", {}, term), el("dd", {}, value))));
    tableLine.textContent = "Counts exclude recycle bins; sizes include them and unfinished uploads. " +
      `Table: ${table} estimated, app-wide` +
      (pricing ? ` (${formatCost(tableMonthlyCost(usage.tableEstimate, pricing))} per month/year; not in album costs)` : "") + ".";
    pricingLine.hidden = !showCosts;
    pricingMethod.hidden = !showCosts;
    pricingLine.textContent = pricing
      ? `${pricing.source === "live" ? "Online retail rates" : "Saved price estimate"}: ${pricing.region}, ` +
        `Hot/Standard LRS. Checked ${formatDate(localDay(pricing.checkedAt))}. Estimates, not a bill. ` +
        (pricing.warning ?? "")
      : "Storage prices in the selected currency are unavailable from this version of the service.";
    pricingMethod.textContent = pricing
      ? `Blob rates (${currencySymbol[pricing.currency]} / GiB-month): ${pricing.blobTiers.map((tier) =>
        `${tier.perGiBMonth} from ${tier.fromGiB.toLocaleString()} GiB`).join("; ")}. ` +
        `Table rate: ${pricing.tablePerGiBMonth} ${currencySymbol[pricing.currency]} / GiB-month. ` +
        "Blob volume discounts are calculated across all files and shared proportionally by album. " +
        "The total also includes the estimated Table cost; album rows and the file total exclude it."
      : "Cost estimates require storage rates from the service.";
    measuredAt.textContent = `Measured at: ${formatMoment(usage.measuredAt, "long")}`;
    totals.replaceChildren(row("Total, all files", usage.blobs));
    empty.hidden = usage.blobs.total > 0;
    ledger.hidden = usage.blobs.total === 0;
    renderRows();
  }

  const refresh = el("button", {
    type: "button",
    className: "button",
    onclick: async () => {
      if (refresh.getAttribute("aria-disabled") === "true") return;
      refresh.setAttribute("aria-disabled", "true");
      announce("Measuring storage…");
      try {
        const measured = await measure();
        if (!refresh.isConnected) return;
        usage = measured;
        renderUsage();
        announce("Storage measurement refreshed.");
      } catch (reason) {
        if (!refresh.isConnected) return;
        const detail = reason instanceof Error ? reason.message : "Please retry.";
        announce(`Storage could not be measured again; the earlier measurement is still shown. ${detail}`, true);
      } finally {
        refresh.removeAttribute("aria-disabled");
      }
    },
  }, "Refresh measurement");

  renderUsage();
  return [
    summary,
    el("section", { className: "storage-panel" },
      ledger,
      empty,
      tableLine,
      pricingLine,
      el("div", { className: "storage-measured" }, measuredAt, refresh),
      el("details", { className: "storage-method muted" }, el("summary", {}, "How this is measured"), el("p", {},
        "Included: originals, previews, thumbnails and estimated gallery Table records. " +
        "Photos in recycle bins count until they are removed for good. " +
        "Files outside current albums belong to deleted albums and are awaiting cleanup. " +
        "Excluded: storage service overhead." +
        (showCosts ? " Rates assume Hot LRS blobs and Standard LRS Tables. " +
          "Month/year costs assume unchanged sizes and rates; yearly estimates are 12 months. " +
          "Transactions, data transfer, taxes, negotiated discounts and other Azure services are excluded. " +
          "Estimates are not an Azure bill." : "")),
      pricingMethod,
      el("p", {}, "Account capacity is not measured. ",
        el("a", { href: "https://learn.microsoft.com/azure/storage/common/scalability-targets-standard-account" }, "Azure capacity guidance")),
      el("p", {},
        "1 GiB = 1,073,741,824 bytes. The Table estimate is application data, not physical Azure allocation. " +
        "Each measurement reads storage when requested; changes made while it runs may be missed."))),
  ];
}
