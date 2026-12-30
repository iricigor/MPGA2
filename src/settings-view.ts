import type { BuildIdentity } from "./build-identity";
import { el } from "./dom";
import type { Child } from "./dom";
import { segmented } from "./forms";
import { mapSettings } from "./map-settings";
import { onThisDaySettings } from "./on-this-day";
import { dateFormat, formatDate, formatMoment, localDay } from "./photo-dates";
import { preference } from "./preferences";
import { storageSettings } from "./storage-settings";
import { uploaderSettings } from "./uploader";

declare const __GALLEB_BUILD__: BuildIdentity;

const accents = [["blue", "Blue"], ["teal", "Teal"], ["green", "Green"], ["amber", "Amber"], ["rose", "Rose"], ["violet", "Violet"]] as const;
// public/appearance.js applies the saved color before the first paint.
const accent = preference("accent", accents.map(([value]) => value), "blue");

function accentSettings(): HTMLElement {
  const choices = segmented("Accent color", accents, accent.value, (next) => {
    accent.value = next;
    document.documentElement.dataset.accent = next;
  });
  choices.classList.add("accent-choices");
  choices.querySelectorAll("label").forEach((label, index) => {
    const swatch = el("span", { className: "accent-swatch" });
    swatch.dataset.accent = accents[index][0];
    swatch.setAttribute("aria-hidden", "true");
    label.querySelector("input")!.after(swatch);
  });
  return el("section", { className: "account-section" }, el("h3", {}, "Accent color"), choices);
}

// public/appearance.js turns the effects off before the first paint, and src/look.css has what they are.
const backgroundEffects = preference("background-effects", ["on", "off"], "on");

function backgroundSettings(): HTMLElement {
  const isOn = el("input", {
    type: "checkbox", checked: backgroundEffects.value === "on",
    onchange: () => {
      backgroundEffects.value = isOn.checked ? "on" : "off";
      document.documentElement.dataset.backgroundEffects = backgroundEffects.value;
    },
  });
  return el("section", { className: "account-section" },
    el("h3", {}, "Background effects"),
    el("label", { className: "check-field" }, isOn, "Show soft lights behind the gallery"),
    el("p", { className: "muted" }, "Turning this off also removes the blurred cover behind an open album. Your colors stay the same."));
}

const albumShadows = preference("album-shadows", ["default", "stronger"], "default");

function albumShadowSettings(): HTMLElement {
  const stronger = el("input", {
    type: "checkbox", role: "switch", checked: albumShadows.value === "stronger",
    onchange: () => {
      albumShadows.value = stronger.checked ? "stronger" : "default";
      document.documentElement.dataset.albumShadows = albumShadows.value;
    },
  });
  stronger.setAttribute("aria-describedby", "album-shadows-description");
  return el("section", { className: "account-section" },
    el("h3", {}, "Album shadows"),
    el("label", { className: "check-field" }, stronger, "Stronger album shadows"),
    el("p", { id: "album-shadows-description", className: "muted" },
      "Add more depth to Grid and Timeline cards and the featured album. Off keeps the standard shadows; List rows stay flat."));
}

function dateSettings(): HTMLElement {
  const example = el("p", { className: "muted" });
  example.setAttribute("aria-live", "polite");
  const describe = () => {
    example.textContent = `Today is ${formatDate(localDay(new Date().toISOString()))}. Dates known only by month or year stay that way.`;
  };
  describe();
  return el("section", { className: "account-section" },
    el("h3", {}, "Date format"),
    segmented("Date format", [["european", "dd.mm.yyyy"], ["iso", "yyyy-mm-dd"], ["browser", "Browser language"]], dateFormat.value, (next) => {
      dateFormat.value = next;
      describe();
    }),
    example);
}

const buildNames = { production: "Production", preview: "Preview", development: "Local development" };

export function versionDetails(build: BuildIdentity): HTMLElement {
  const link = (href: string, text: string) => el("a", { href, target: "_blank", rel: "noopener" }, text);
  const facts: [string, Child][] = [
    ["Version", build.version],
    ["Build", buildNames[build.environment] + (build.environment === "preview" && build.pullRequest ? ` of pull request #${build.pullRequest}` : "")],
  ];
  if (build.commit && build.runUrl) {
    const repositoryUrl = build.runUrl.replace(/\/actions\/runs\/\d+$/, "");
    const commit: Child[] = [link(`${repositoryUrl}/commit/${build.commit}`, build.commit.slice(0, 7))];
    if (build.pullRequest) commit.push(" (", link(`${repositoryUrl}/pull/${build.pullRequest}`, `#${build.pullRequest}`), ")");
    facts.push(
      ["Commit", el("span", {}, ...commit)],
      ["Workflow run", link(build.runUrl, `#${build.run}`)]);
  }
  facts.push(["Built", formatMoment(build.builtAt)]);
  return el("section", { className: "account-section account-version" },
    el("dl", {}, ...facts.flatMap(([term, value]) => [el("dt", {}, term), el("dd", {}, value)])),
    el("p", { className: "muted" }, build.environment === "development"
      ? "This copy was not built by the deployment workflow."
      : "This is the copy running in this tab. Reload the page to get a newer one, if there is one."));
}

/** Settings that apply to the whole gallery. Choices about one page stay on that page. */
export function settingsView({ appearance, hasOverview, onStorage }: {
  /** The theme button, borrowed from the page around the gallery. */
  appearance: Element | null;
  hasOverview: boolean;
  /** Only for people who may see how much is stored. */
  onStorage?: () => void;
}): Node[] {
  const group = (title: string, ...sections: Node[]) =>
    el("section", { className: "settings-group" },
      el("h2", {}, title), el("div", { className: "settings-sections" }, ...sections));
  const appearanceGroup = group("Appearance",
    ...(appearance ? [el("section", { className: "account-section account-appearance" }, el("h3", {}, "Light or dark theme"), appearance)] : []),
    accentSettings(),
    backgroundSettings(),
    albumShadowSettings(),
    ...(hasOverview ? [mapSettings()] : []));
  appearanceGroup.classList.add("settings-appearance");
  const build: BuildIdentity = typeof __GALLEB_BUILD__ === "undefined"
    ? { version: "unknown", environment: "development", builtAt: "" } : __GALLEB_BUILD__;
  return [
    el("p", { className: "muted settings-scope" }, "Every choice here is saved in this browser only."),
    el("div", { className: "settings-groups" },
      appearanceGroup,
      group("Dates", dateSettings()),
      group("Photos", ...(hasOverview ? [onThisDaySettings()] : []), uploaderSettings()),
      ...(onStorage ? [group("Storage", storageSettings(), el("section", { className: "account-section" },
        el("p", {}, "See how much space each album uses."),
        el("button", { type: "button", className: "button", onclick: onStorage }, "Open storage overview")))] : []),
      group("About Galleb", versionDetails(build))),
  ];
}
