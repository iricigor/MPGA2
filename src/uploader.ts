import { el } from "./dom";
import { segmented } from "./forms";
import { icon } from "./icons";
import { preference } from "./preferences";
import type { Photo, Uploader } from "./store";

// Shared by the account page and the photos, so a choice applies even where the browser cannot keep it.
const shown = preference("uploader", ["hover", "always", "never"], "hover");
const othersOnly = preference("uploader-others-only", ["on", "off"], "on");

/** Up to two first letters. */
function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((word) => [...word][0]).join("").toUpperCase();
}

/** A picture of the person over their initials. The name belongs in the text next to it. */
export function avatar({ name, imageUrl }: Uploader): HTMLElement {
  const frame = el("span", { className: "uploader-avatar" }, initials(name) || icon("person"));
  frame.setAttribute("aria-hidden", "true");
  if (imageUrl) {
    // Covers the initials, which show again when the picture cannot be loaded.
    const image = el("img", {
      alt: "", referrerPolicy: "no-referrer", loading: "lazy", onerror: () => image.remove(), src: imageUrl,
    });
    frame.append(image);
  }
  return frame;
}

/** Somebody's picture and name. */
export const person = (uploader: Uploader): HTMLElement[] =>
  [avatar(uploader), el("span", { className: "uploader-name" }, uploader.isSelf ? "You" : uploader.name)];

/** The uploader on a photo in the grid, or nothing where the settings or missing records leave it out. */
export function uploaderBadge({ uploader }: Photo): HTMLElement[] {
  if (!uploader || shown.value === "never" || (uploader.isSelf && othersOnly.value === "on")) return [];
  return [el("span", { className: `photo-uploader${shown.value === "hover" ? " on-hover" : ""}` },
    el("span", { className: "visually-hidden" }, "Uploaded by"), ...person(uploader))];
}

/** Who added the photo and when, whatever the settings say. */
export function uploadDetails({ uploader, uploadedAt }: Photo): HTMLElement[] {
  const time = new Date(uploadedAt ?? "");
  return [
    el("dt", {}, "Uploaded by"),
    el("dd", { className: "uploader" }, ...(uploader ? person(uploader) : ["Unknown"])),
    el("dt", {}, "Uploaded"),
    el("dd", {}, Number.isNaN(time.getTime()) ? "Unknown"
      : time.toLocaleString(undefined, { dateStyle: "long", timeStyle: "short" })),
  ];
}

export function uploaderSettings(): HTMLElement {
  const title = "Show who uploaded a photo";
  const others = el("input", {
    type: "checkbox", checked: othersOnly.value === "on", disabled: shown.value === "never",
    onchange: () => { othersOnly.value = others.checked ? "on" : "off"; },
  });
  return el("section", { className: "account-section account-uploader" },
    el("h2", {}, title),
    segmented(title, [["hover", "On hover or focus"], ["always", "Always"], ["never", "Never"]], shown.value, (next) => {
      shown.value = next;
      others.disabled = next === "never";
    }),
    el("label", { className: "check-field" }, others, "Only for other people's photos"),
    el("p", { className: "muted" },
      "Saved in this browser only. Touch screens have no hover, so there the first choice shows the uploader only in the photo's information."));
}