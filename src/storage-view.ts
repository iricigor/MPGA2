import { el } from "./dom";
import type { MediaUsage, StorageUsage } from "./store";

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
  { onAlbum, measure, announce }: {
    onAlbum: (id: string) => void;
    measure: () => Promise<StorageUsage>;
    announce: (message: string, isError?: boolean) => void;
  },
): Node[] {
  let usage = initial;
  let sort: Sort = "total:descending";

  const summary = el("dl", { className: "storage-panel storage-summary" });
  const measuredAt = el("span");
  const tableLine = el("p");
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
      el("thead", {}, el("tr", {}, ...headings.map(({ heading }) => heading))), rows, totals));
  scroll.setAttribute("role", "region");
  scroll.setAttribute("aria-label", "Storage by album");
  const ledger = el("div", {},
    el("div", { className: "storage-controls" },
      el("div", { className: "field" }, el("label", { htmlFor: search.id }, "Find an album"), search),
      el("div", { className: "field" }, el("label", { htmlFor: order.id }, "Sort by"), order)),
    scroll);

  function row(name: Node | string, item: MediaUsage): HTMLElement {
    const fill = el("span");
    fill.style.width = `${usage.blobs.total ? item.total / usage.blobs.total * 100 : 0}%`;
    const bar = el("span", { className: "storage-bar" }, fill);
    bar.setAttribute("aria-hidden", "true");
    return el("tr", {},
      el("th", { scope: "row" }, name),
      el("td", {}, formatSize(item.original)),
      el("td", {}, formatSize(item.preview)),
      el("td", {}, formatSize(item.thumbnail)),
      el("td", {}, el("div", { className: "storage-total" }, el("span", {}, formatSize(item.total)), bar)));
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
      el("button", { type: "button", className: "back-link", onclick: () => onAlbum(album.id) }, album.title), album)));
    if (query && !albums.length) {
      rows.append(el("tr", {}, el("td", { colSpan: columns.length }, "No albums match your search.")));
    }
    if (!query && usage.unassigned.total) rows.append(row("Files outside current albums", usage.unassigned));
  }

  function renderUsage(): void {
    const table = `~${formatSize(usage.tableEstimate)}`;
    summary.replaceChildren(...[
      ["Approximate total", `~${formatSize(usage.blobs.total + usage.tableEstimate)}`],
      ["Blob Storage", formatSize(usage.blobs.total)],
      ["Table records", `${table} estimated`],
    ].map(([term, value]) => el("div", {}, el("dt", {}, term), el("dd", {}, value))));
    tableLine.textContent = `Gallery Table records: ${table} estimated, application-wide; not assigned to individual albums.`;
    measuredAt.textContent = `Measured at: ${usage.measuredAt.toLocaleString(undefined, {
      dateStyle: "medium", timeStyle: "long",
    })}`;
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
      el("p", {}, "Album sizes include photos in their recycle bins."),
      el("div", { className: "storage-measured" }, measuredAt, refresh),
      el("details", { className: "storage-method muted" }, el("summary", {}, "How this is measured"), el("p", {},
        "Included: originals, previews, thumbnails and estimated gallery Table records. " +
        "Photos in recycle bins count until they are removed for good. " +
        "Files outside current albums belong to deleted albums and are awaiting cleanup. " +
        "Excluded: storage service overhead and billing."),
      el("p", {},
        "1 GiB = 1,073,741,824 bytes. The Table estimate is application data, not physical Azure allocation. " +
        "Each measurement reads storage when requested; changes made while it runs may be missed."))),
  ];
}
