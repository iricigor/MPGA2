import { el } from "./dom";
import { icon } from "./icons";
import type { UploadState } from "./store";

interface Item {
  readonly state: UploadState;
}

interface PanelOptions {
  /** What happens to the photos; the demo keeps them in the browser. */
  verb: "Uploading" | "Adding";
  announce: (message: string) => void;
  /** All files of this visit, for the message at the end. */
  summary: () => string;
  onShowFiles: () => void;
}

/** How long a success stays. A failure stays until it is dismissed. */
const successDelay = 8000;

const photos = (total: number) => `${total} photo${total === 1 ? "" : "s"}`;

/** Shows how far the current files are, on every page of the gallery. */
export function createUploadPanel({ verb, announce, summary, onShowFiles }: PanelOptions) {
  const batch = new Set<Item>();
  const preparing = new Set<{ readonly total: number }>();
  let listed = false;
  let phase: "hidden" | "preparing" | "active" | "finished" = "hidden";
  let toldFailure = false;
  let toldQuarters = 0;
  let timer = 0;

  const title = el("strong");
  const detail = el("span", { className: "download-detail" });
  const done = el("div", { className: "upload-bar-done" });
  const failed = el("div", { className: "upload-bar-failed" });
  const bar = el("div", { className: "upload-bar" }, done, failed);
  bar.setAttribute("role", "progressbar");
  bar.setAttribute("aria-label", "Photo upload progress");
  const showFiles = el("button", { type: "button", className: "button", onclick: onShowFiles }, "Show files");
  const dismiss = el("button", { type: "button", className: "button", onclick: () => hide() }, "Dismiss");
  const element = el("section", { className: "download-panel upload-panel", hidden: true },
    icon("upload"),
    el("div", { className: "download-text" }, title, detail, bar),
    el("div", { className: "download-buttons" }, showFiles, dismiss));
  element.setAttribute("aria-label", "Upload progress");

  const count = (state: UploadState) => [...batch].filter((item) => item.state === state).length;

  function hide(): void {
    const hadFocus = element.contains(document.activeElement);
    window.clearTimeout(timer);
    batch.clear();
    phase = "hidden";
    element.hidden = true;
    announce("");
    if (hadFocus) document.querySelector<HTMLElement>("main h1")?.focus();
  }

  function hideLater(): void {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (element.contains(document.activeElement)) hideLater();
      else hide();
    }, successDelay);
  }

  function show(next: "preparing" | "active" | "finished", heading: string, message: string): void {
    phase = next;
    for (const name of ["preparing", "active", "finished"]) element.classList.toggle(`is-${name}`, name === next);
    title.textContent = heading;
    detail.textContent = message;
    detail.hidden = !message;
    showFiles.hidden = !listed || !batch.size;
    if (next !== "finished" && dismiss === document.activeElement) showFiles.focus();
    dismiss.hidden = next !== "finished";
    element.hidden = false;
  }

  function showPreparing(): void {
    const total = photos([...preparing].reduce((sum, item) => sum + item.total, 0));
    window.clearTimeout(timer);
    // Without a value the bar is indeterminate.
    for (const name of ["aria-valuemin", "aria-valuemax", "aria-valuenow"]) bar.removeAttribute(name);
    bar.setAttribute("aria-valuetext", "Checking for duplicates");
    done.style.width = failed.style.width = "0";
    element.classList.remove("is-error");
    const started = phase !== "preparing";
    show("preparing", `Preparing ${total}…`, "Checking for duplicates");
    if (started) announce(`Preparing ${total}.`);
  }

  function update(): void {
    const total = batch.size;
    const active = count("active");
    if (!active && preparing.size) {
      showPreparing();
      return;
    }
    if (!total) {
      if (phase !== "hidden") hide();
      return;
    }
    const problems = count("failed");
    const finished = total - active;
    const problemText = problems ? `${problems} failed` : "";
    element.classList.toggle("is-error", problems > 0);
    done.style.width = `${100 * (finished - problems) / total}%`;
    failed.style.width = `${100 * problems / total}%`;
    bar.setAttribute("aria-valuemin", "0");
    bar.setAttribute("aria-valuemax", String(total));
    bar.setAttribute("aria-valuenow", String(finished));
    bar.setAttribute("aria-valuetext", `${finished} of ${photos(total)}${problems ? `, ${problemText}` : ""}`);
    const wasActive = phase === "active";
    if (!active) {
      show("finished", problems ? `${finished - problems} of ${photos(total)} uploaded` : `${photos(total)} uploaded`, problemText);
      if (!wasActive) return;
      announce(`Photo uploads: ${summary()}`);
      if (!problems) hideLater();
      return;
    }
    window.clearTimeout(timer);
    const heading = `${verb} ${finished} of ${photos(total)}`;
    show("active", heading, problemText);
    const quarters = Math.floor(4 * finished / total);
    // The rest is only shown: a message for every file would be too much to listen to.
    if (!wasActive) {
      toldFailure = false;
      toldQuarters = quarters;
      announce(`${verb} ${photos(total)}.`);
    } else if (problems && !toldFailure) {
      toldFailure = true;
      announce("A photo could not be uploaded.");
    } else if (total >= 10 && quarters > toldQuarters) {
      toldQuarters = quarters;
      announce(`${heading}.`);
    }
  }

  return {
    element,
    update,

    /** Counts these files with those still under way, or starts over when there are none. */
    add(items: readonly Item[], hasList = false): void {
      if (!count("active")) batch.clear();
      for (const item of items) batch.add(item);
      listed = hasList;
    },

    remove(items: readonly Item[]): void {
      for (const item of items) batch.delete(item);
    },

    /** Shows that files are being checked, until the returned function is called. */
    prepare(total: number): () => void {
      const item = { total };
      if (!count("active")) batch.clear();
      preparing.add(item);
      update();
      return () => {
        preparing.delete(item);
        update();
      };
    },
  };
}
