import { el } from "./dom";
import { icon } from "./icons";
import { formatBytesOf } from "./photo-properties";
import { createUploadProgress } from "./upload-progress";
import type { UploadPace } from "./upload-progress";
import type { UploadItem } from "./upload-queue";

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

/** Parts of a text, such as "3 uploading" and "563 queued". Empty ones are left out. */
type Parts = readonly (string | HTMLElement)[];

/** How long a success stays. A failure stays until it is dismissed. */
const successDelay = 8000;

const photos = (total: number) => `${total.toLocaleString()} photo${total === 1 ? "" : "s"}`;

function timeLeft(minutes: number, unitDisplay: "short" | "long"): string {
  if (!minutes) return "less than a minute remaining";
  const parts = ([[Math.floor(minutes / 60), "hour"], [minutes % 60, "minute"]] as const).filter(([amount]) => amount);
  return `about ${parts.map(([amount, unit]) =>
    amount.toLocaleString("en", { style: "unit", unit, unitDisplay })).join(" ")} remaining`;
}

function describePace({ bytesPerSecond, photosPerMinute, minutesLeft }: UploadPace): Parts {
  const megabytes = bytesPerSecond / 1024 ** 2;
  const rate = photosPerMinute < 1 ? photosPerMinute.toFixed(1) : Math.round(photosPerMinute).toLocaleString();
  return [
    `${megabytes.toFixed(megabytes < 1 ? 2 : 1)} MB/s`,
    `${rate} photo${rate === "1" ? "" : "s"}/min`,
    timeLeft(minutesLeft, "short"),
  ];
}

/** Leaves a text alone that is still right, so that it can be selected and read out in peace. */
function write(element: HTMLElement, parts: Parts): void {
  const shown = parts.filter(Boolean);
  const next = el("span", {}, ...shown.flatMap((part, index) => index < shown.length - 1
    ? [el("span", { className: "upload-part" }, part, " ·"), " "]
    : [el("span", { className: "upload-part" }, part)]));
  if (element.innerHTML !== next.innerHTML) element.replaceChildren(...next.childNodes);
  element.hidden = !shown.length;
}

/** Shows how far the current files are, on every page of the gallery. */
export function createUploadPanel({ verb, announce, summary, onShowFiles, hasReview, onReview }: PanelOptions) {
  const did = verb === "Adding" ? "added" : "uploaded";
  const failure = `A photo could not be ${did}.`;
  const progress = createUploadProgress();
  let phase: "hidden" | "preparing" | "active" | "finished" = "hidden";
  let toldFailure = false;
  let toldQuarters = 0;
  let timer = 0;

  const title = el("strong");
  const pace = el("span", { className: "download-detail" });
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
    el("div", { className: "download-text" }, title, pace, detail, bar),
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
    progress.clear();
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

  /** Without a value the bar is indeterminate. */
  function describeBar(text: string, value?: number, max?: number): void {
    const attributes = { valuemin: value === undefined ? undefined : 0, valuemax: max, valuenow: value, valuetext: text };
    for (const [key, next] of Object.entries(attributes)) {
      const name = `aria-${key}`;
      if (next === undefined) bar.removeAttribute(name);
      else if (bar.getAttribute(name) !== String(next)) bar.setAttribute(name, String(next));
    }
  }

  function show(next: "preparing" | "active" | "finished", heading: Parts, speed: Parts, details: Parts, unreviewed: boolean): void {
    phase = next;
    for (const name of ["preparing", "active", "finished"]) element.classList.toggle(`is-${name}`, name === next);
    write(title, heading);
    write(pace, speed);
    write(detail, details);
    const focused = buttons.find((button) => button === document.activeElement);
    review.hidden = !unreviewed;
    dismiss.hidden = next !== "finished" || unreviewed;
    element.hidden = false;
    // Keep keyboard users in place when the button they pressed goes away.
    if (focused?.hidden) (buttons.find((button) => !button.hidden) ?? pageHeading())?.focus();
  }

  function update(): void {
    const now = progress.read();
    const { total, finished, failed: problems, duplicates, active, bytes } = now;
    const unreviewed = hasReview();
    if (!active && !unreviewed && (!(total || duplicates) || !onShowFiles)) {
      if (!element.hidden) hide();
      return;
    }
    const previous = phase;
    if (active || problems || unreviewed) keepOpen();
    element.classList.toggle("is-error", problems > 0);
    // Photos without any bytes can only be counted.
    const share = (size: number, count: number) => `${100 * (bytes.total ? size / bytes.total : count / (total || 1))}%`;
    done.style.width = share(bytes.sent, finished - problems);
    failed.style.width = share(bytes.failed, problems);
    bar.hidden = !total;

    const speed = !now.isLarge || !active ? [] : now.pace ? describePace(now.pace) : ["Estimating the time remaining…"];
    if (now.isPreparing) {
      describeBar("Checking for duplicates");
      show("preparing", [`Preparing ${photos(active)}…`], speed,
        ["Checking for duplicates", duplicates ? `${duplicates.toLocaleString()} found` : ""], unreviewed);
      if (previous !== "preparing") announce(`Preparing ${photos(active)}.`);
      return;
    }

    const failedText = problems ? `${problems.toLocaleString()} failed` : "";
    const asideText = duplicates ? `${duplicates.toLocaleString()} duplicate${duplicates === 1 ? "" : "s"}` : "";
    const details = [failedText && el("span", { className: "upload-error" }, failedText), asideText];
    describeBar([`${finished.toLocaleString()} of ${photos(total)}`, failedText, asideText].filter(Boolean).join(", "), finished, total);
    if (!active) {
      const heading = `${problems ? `${(finished - problems).toLocaleString()} of ` : ""}${photos(total)} ${did}`;
      show("finished", [total ? heading : "No new photos"], [], details, unreviewed);
      if (previous !== "finished") announce(`Photo uploads: ${summary()}`);
      if (!problems && !unreviewed && !timer) hideLater();
      return;
    }
    const heading = `${verb} ${finished.toLocaleString()} of ${photos(total)}`;
    const size = formatBytesOf(bytes.sent, bytes.total);
    if (now.isLarge) {
      const queued = active - now.uploading - now.processing;
      show("active", [heading, size], speed, [
        `${now.uploading} ${verb.toLowerCase()}`,
        verb === "Uploading" ? `${now.processing} processing` : "",
        queued ? `${queued.toLocaleString()} queued` : "",
        ...details,
      ], unreviewed);
    } else {
      show("active", [heading, size, now.processing === active ? "processing…" : ""], [], details, unreviewed);
    }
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
      announce(`${[heading, size, ...now.pace ? [timeLeft(now.pace.minutesLeft, "long")] : []].join(", ")}.`);
    }
  }

  return {
    element,
    update,
    /** Follows a change of one file. It shows with the next update. */
    count: progress.count,
    remove: progress.remove,

    /** Counts these files with those still under way, or starts over when there are none. */
    add(items: readonly UploadItem[]): void {
      if (progress.add(items)) phase = "hidden";
    },
  };
}
