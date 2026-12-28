import { el } from "./dom";
import { segmented } from "./forms";
import { icon } from "./icons";
import type { IconName } from "./icons";
import { preference } from "./preferences";
import { SlideshowOrder } from "./slideshow-order";

/** A photo that has not appeared after this long is skipped. */
const patience = 15_000;

interface SlideshowOptions {
  ids: () => readonly string[];
  currentId: () => string;
  go: (id: string) => void;
  /** The last photo has been shown and the slideshow does not repeat. */
  onEnd: () => void;
  onChange: () => void;
}

/** Moves the viewer on by itself. The viewer owns the photo; this owns the time, the order and the choices. */
export function createSlideshow({ ids, currentId, go, onEnd, onChange }: SlideshowOptions) {
  const seconds = preference("slideshow-seconds", ["3", "5", "10"], "5");
  const shuffle = preference("slideshow-shuffle", ["off", "on"], "off");
  const repeat = preference("slideshow-repeat", ["off", "on"], "off");
  const captions = preference("slideshow-captions", ["on", "off"], "on");
  const order = new SlideshowOrder();
  let active = false;
  let playing = false;
  let timer = 0;
  let image: HTMLImageElement | undefined;
  let awake: Promise<WakeLockSentinel | undefined> | undefined;

  const playButton = el("button", { type: "button", className: "viewer-button", onclick: () => toggle() });

  function choice(label: string, glyph: IconName, saved: { value: "on" | "off" }, onclick = () => {}) {
    const button = el("button", {
      type: "button", className: "viewer-button", title: label,
      onclick: () => {
        saved.value = saved.value === "on" ? "off" : "on";
        button.setAttribute("aria-pressed", String(saved.value === "on"));
        onclick();
        onChange();
      },
    }, icon(glyph), el("span", {}, label));
    button.setAttribute("aria-pressed", String(saved.value === "on"));
    return button;
  }
  const restart = () => order.reset(ids(), currentId(), shuffle.value === "on");
  const captionButton = choice("Captions", "captions", captions);
  const controls = el("div", { className: "slideshow-controls" },
    playButton,
    segmented("Seconds per photo", [["3", "3 s"], ["5", "5 s"], ["10", "10 s"]], seconds.value, (value) => {
      seconds.value = value;
      wait();
    }),
    choice("Shuffle", "shuffle", shuffle, restart),
    choice("Repeat", "repeat", repeat),
    captionButton);
  controls.setAttribute("role", "group");
  controls.setAttribute("aria-label", "Slideshow");

  /** Gives the photo on screen its time, counted from when it can be seen. */
  function wait(): void {
    window.clearTimeout(timer);
    if (!playing || document.hidden || !image) return;
    const loaded = image.complete && image.naturalWidth > 0;
    timer = window.setTimeout(advance, loaded ? Number(seconds.value) * 1000 : patience);
  }

  function advance(): void {
    const next = order.neighbour(ids(), currentId(), 1, repeat.value === "on");
    if (next) {
      go(next);
      return;
    }
    setPlaying(false);
    onEnd();
  }

  /** Browsers release the screen by themselves when the tab is hidden, so it is asked for again afterwards. */
  function keepAwake(): void {
    if (playing && !document.hidden) awake ??= navigator.wakeLock?.request("screen").catch(() => undefined);
    else {
      void awake?.then((lock) => lock?.release());
      awake = undefined;
    }
  }

  function setPlaying(value: boolean): void {
    playing = value;
    const label = playing ? "Pause" : "Play";
    playButton.replaceChildren(icon(playing ? "pause" : "play"), el("span", {}, label));
    playButton.title = label;
    keepAwake();
    wait();
    onChange();
  }

  function toggle(): void {
    const first = !playing && !order.neighbour(ids(), currentId(), 1, repeat.value === "on")
      && order.neighbour(ids(), currentId(), 1, true);
    setPlaying(!playing);
    if (first) go(first);
  }

  const onVisibilityChange = () => {
    keepAwake();
    wait();
  };

  return {
    controls,
    playButton,
    captionButton,
    toggle,
    get active() { return active; },
    get playing() { return playing; },
    get showsCaptions() { return captions.value === "on"; },
    start(): void {
      active = true;
      document.addEventListener("visibilitychange", onVisibilityChange);
      restart();
      setPlaying(true);
    },
    stop(): void {
      if (!active) return;
      active = false;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      setPlaying(false);
    },
    /** The photo some steps away in the order of the slideshow. */
    neighbour: (step: number) => order.neighbour(ids(), currentId(), step, true),
    photoShown(shown: HTMLImageElement): void {
      image = shown;
      if (shown.complete && shown.naturalWidth > 0) {
        // It was loaded ahead. Reading the style first lets it fade in all the same.
        void getComputedStyle(shown).opacity;
        shown.classList.add("is-loaded");
      } else {
        shown.addEventListener("load", () => {
          if (image !== shown) return;
          shown.classList.add("is-loaded");
          wait();
        }, { once: true });
      }
      wait();
    },
  };
}
