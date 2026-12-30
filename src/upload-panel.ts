import { el } from "./dom";
import { icon } from "./icons";
import { isActive } from "./upload-queue";
import type { UploadItem, UploadStage } from "./upload-queue";

interface PanelOptions {
  /** What happens to the photos; the demo keeps them in the browser. */
  verb: "Uploading" | "Adding";
  announce: (message: string) => void;
  /** All files of this visit, for the message at the end. */
  summary: () => string;
  /** Missing without a list of files. The panel then goes away as soon as there is nothing left to do. */
  onShowFiles?: () => void;
  /** Whether duplicates wait for a decision, which keeps the panel open. */
  hasReview: () => boolean;
  onReview: () => void;
}

/** How long a success stays. A failure stays until it is dismissed. */
const successDelay = 8000;

const photos = (total: number) => `${total} photo${total === 1 ? "" : "s"}`;

/** Shows how far the current files are, on every page of the gallery. */
export function createUploadPanel({ verb, announce, summary, onShowFiles, hasReview, onReview }: PanelOptions) {
  const did = verb === "Adding" ? "added" : "uploaded";
  const failure = `A photo could not be ${did}.`;
  const batch = new Set<UploadItem>();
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
  const review = el("button", { type: "button", className: "button primary", onclick: onReview }, "Review duplicates");
  const showFiles = el("button", { type: "button", className: "button", hidden: !onShowFiles, onclick: onShowFiles }, "Show files");
  const dismiss = el("button", { type: "button", className: "button", onclick: () => hide() }, "Dismiss");
  const buttons = [review, showFiles, dismiss];
  const element = el("section", { className: "download-panel upload-panel", hidden: true },
    icon("upload"),
    el("div", { className: "download-text" }, title, detail, bar),
    el("div", { className: "download-buttons" }, ...buttons));
  element.setAttribute("aria-label", "Upload progress");

  const pageHeading = () => document.querySelector<HTMLElement>("main h1");

  function keepOpen(): void {
    window.clearTimeout(timer);
    timer = 0;
  }

  function hide(): void {
    const hadFocus = element.contains(document.activeElement);
    keepOpen();
    batch.clear();
    phase = "hidden";
    element.hidden = true;
    announce("");
    if (hadFocus) pageHeading()?.focus();
  }

  function hideLater(): void {
    timer = window.setTimeout(() => {
      if (element.contains(document.activeElement)) hideLater();
      else hide();
    }, successDelay);
  }

  function show(next: "preparing" | "active" | "finished", heading: string, details: readonly string[], unreviewed: boolean): void {
    phase = next;
    for (const name of ["preparing", "active", "finished"]) element.classList.toggle(`is-${name}`, name === next);
    title.textContent = heading;
    detail.textContent = details.join(" · ");
    detail.hidden = !details.length;
    const focused = buttons.find((button) => button === document.activeElement);
    review.hidden = !unreviewed;
    dismiss.hidden = next !== "finished" || unreviewed;
    element.hidden = false;
    // Keep keyboard users in place when the button they pressed goes away.
    if (focused?.hidden) (buttons.find((button) => !button.hidden) ?? pageHeading())?.focus();
  }

  function update(): void {
    const items = [...batch];
    const count = (...stages: UploadStage[]) => items.filter(({ stage }) => stages.includes(stage)).length;
    const active = items.filter(({ stage }) => isActive(stage)).length;
    const unreviewed = hasReview();
    if (!active && !unreviewed && (!items.length || !onShowFiles)) {
      if (!element.hidden) hide();
      return;
    }
    const problems = count("failed");
    const duplicates = count("duplicate", "skipped");
    // Duplicates are set aside, so they are none of the photos to upload.
    const total = items.length - duplicates;
    const finished = total - active;
    const previous = phase;
    if (active || problems || unreviewed) keepOpen();
    element.classList.toggle("is-error", problems > 0);
    done.style.width = total ? `${100 * (finished - problems) / total}%` : "0";
    failed.style.width = total ? `${100 * problems / total}%` : "0";
    bar.hidden = !total;

    if (active && !finished && !items.some(({ stage, attempted }) => stage === "ready" || attempted && isActive(stage))) {
      // Without a value the bar is indeterminate.
      for (const name of ["aria-valuemin", "aria-valuemax", "aria-valuenow"]) bar.removeAttribute(name);
      bar.setAttribute("aria-valuetext", "Checking for duplicates");
      show("preparing", `Preparing ${photos(active)}…`,
        ["Checking for duplicates", ...duplicates ? [`${duplicates} found`] : []], unreviewed);
      if (previous !== "preparing") announce(`Preparing ${photos(active)}.`);
      return;
    }

    const details = [
      ...problems ? [`${problems} failed`] : [],
      ...duplicates ? [`${duplicates} duplicate${duplicates === 1 ? "" : "s"}`] : [],
    ];
    bar.setAttribute("aria-valuemin", "0");
    bar.setAttribute("aria-valuemax", String(total));
    bar.setAttribute("aria-valuenow", String(finished));
    bar.setAttribute("aria-valuetext", [`${finished} of ${photos(total)}`, ...details].join(", "));
    if (!active) {
      const heading = `${problems ? `${finished - problems} of ` : ""}${photos(total)} ${did}`;
      show("finished", total ? heading : "No new photos", details, unreviewed);
      if (previous !== "finished") announce(`Photo uploads: ${summary()}`);
      if (!problems && !unreviewed && !timer) hideLater();
      return;
    }
    const heading = `${verb} ${finished} of ${photos(total)}`;
    show("active", heading, details, unreviewed);
    const quarters = Math.floor(4 * finished / total);
    // The rest is only shown: a message for every file would be too much to listen to.
    if (previous !== "active") {
      toldFailure = problems > 0;
      toldQuarters = quarters;
      announce([`${verb} ${photos(total)}.`, ...problems ? [failure] : []].join(" "));
    } else if (problems && !toldFailure) {
      toldFailure = true;
      announce(failure);
    } else if (total >= 10 && quarters > toldQuarters) {
      toldQuarters = quarters;
      announce(`${heading}.`);
    }
  }

  return {
    element,
    update,

    /** Counts these files with those still under way, or starts over when there are none. */
    add(items: readonly UploadItem[]): void {
      if (![...batch].some(({ stage }) => isActive(stage))) {
        // Duplicates still wait for their review.
        for (const item of batch) if (item.stage !== "duplicate") batch.delete(item);
        phase = "hidden";
      }
      for (const item of items) batch.add(item);
    },

    remove(items: readonly UploadItem[]): void {
      for (const item of items) batch.delete(item);
    },
  };
}
