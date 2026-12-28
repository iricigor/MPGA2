import { el } from "./dom";
import { createEditPreview, measureColors, openUnedited } from "./edit-canvas";
import type { UneditedPhoto } from "./edit-canvas";
import { moveArea, resizeArea, shownRectangle } from "./face-areas";
import type { Corner } from "./face-areas";
import { field, segmented } from "./forms";
import { icon } from "./icons";
import type { IconName } from "./icons";
import {
  createEditHistory, cropTo, maxAngle, noEdit, resizeCrop, sameEdit, shapeRatio, smallestCrop, turnRight,
} from "./photo-edit";
import type { Area, CropShape, PhotoEdit } from "./photo-edit";
import { EditConflict } from "./store";
import type { Photo } from "./store";

interface PhotoEditorOptions {
  photo: Photo;
  /** Saves the steps, or none for the photo as it was added, and returns the photo as everybody sees it then. */
  save: (photo: Photo, edit: PhotoEdit | null) => Promise<Photo>;
  /** Tells whether the photo has another version now, which can also be that of somebody else. */
  onClose: (changed: boolean) => void;
}

type Tool = "crop" | "color";

/** Space around the picture, so that the corners of the crop can be taken hold of at its edges. */
const margin = 28;
/** Enough for a sharp picture on most screens, and little enough to follow a slider. */
const longestPreview = 1400;
const corners: readonly Corner[] = [[-1, -1], [1, -1], [-1, 1], [1, 1]];
const arrows: Readonly<Record<string, readonly [across: number, down: number]>> = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
};
const cropShapes: readonly (readonly [CropShape, string])[] = [
  ["free", "Free"], ["original", "Original"], ["square", "Square"], ["4:3", "4:3"], ["16:9", "16:9"],
];
const percent = (share: number) => `${Math.round(100 * share)}%`;
const signed = (value: number) => `${value > 0 ? "+" : value < 0 ? "\u2212" : ""}${Math.abs(value)}`;

/** Creates the dialog in which one photo is edited. Nothing is stored before it is saved. */
export function createPhotoEditor(options: PhotoEditorOptions): HTMLDialogElement {
  let { photo } = options;
  let unedited: UneditedPhoto | undefined;
  let preview: ReturnType<typeof createEditPreview> | undefined;
  const history = createEditHistory(photo.edit ?? null);
  let tool: Tool = "crop";
  let shape: CropShape = "free";
  let comparing = false;
  let saving = false;

  const spoken = el("p", { className: "visually-hidden", role: "status" });
  const notice = el("p", { className: "editor-notice", role: "status" });
  const say = (message: string) => { spoken.textContent = message; };

  // The picture and the crop over it

  const canvas = el("canvas", { className: "editor-picture" });
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", photo.name);
  const cropHelp = el("span", { className: "visually-hidden", id: "crop-box-help" },
    "Arrow keys move the crop, Shift and arrow keys change its size, Ctrl makes small steps.");
  const cropBox = el("div", { className: "crop-box", tabIndex: 0, onkeydown: (event) => onCropKey(event) },
    ...corners.map((corner) => {
      const handle = el("span", { className: "face-handle" });
      handle.dataset.corner = corner.join();
      return handle;
    }), cropHelp);
  // Lets a screen reader pass on the arrow keys.
  cropBox.setAttribute("role", "application");
  cropBox.setAttribute("aria-roledescription", "movable box");
  cropBox.setAttribute("aria-label", "Crop");
  cropBox.setAttribute("aria-describedby", cropHelp.id);
  const cropLayer = el("div", {
    className: "crop-layer", hidden: true,
    onpointerdown: (event) => onPointerDown(event),
    onpointermove: (event) => onPointerMove(event),
    onpointerup: (event) => endGesture(event, true),
    onpointercancel: (event) => endGesture(event, false),
  }, cropBox);
  const stageMessage = el("p", { role: "status" }, "Loading the photo…");
  const retryButton = el("button", { type: "button", className: "button", hidden: true, onclick: () => void load() }, "Try again");
  const loading = el("div", { className: "editor-loading" }, stageMessage, retryButton);
  const stage = el("div", { className: "editor-stage" }, canvas, cropLayer, loading);
  const resized = new ResizeObserver(() => draw());

  let frameRequest = 0;
  function draw(): void {
    frameRequest ||= requestAnimationFrame(() => {
      frameRequest = 0;
      paint();
    });
  }

  function paint(): void {
    const frame = { width: stage.clientWidth - 2 * margin, height: stage.clientHeight - 2 * margin };
    if (!preview || frame.width <= 0 || frame.height <= 0) return;
    const showsCrop = tool === "crop" && !comparing;
    const { current } = history;
    preview(comparing ? noEdit : showsCrop ? { ...current, crop: noEdit.crop } : current,
      Math.min(longestPreview, Math.ceil(Math.max(frame.width, frame.height) * window.devicePixelRatio)));
    const { left, top, width, height } = shownRectangle(frame, canvas, true);
    for (const element of [canvas, cropLayer]) {
      Object.assign(element.style, { left: `${left + margin}px`, top: `${top + margin}px`, width: `${width}px`, height: `${height}px` });
    }
    cropLayer.hidden = !showsCrop;
    const { crop } = current;
    for (const [name, share] of Object.entries({
      left: crop.x, top: crop.y, right: crop.x + crop.width, bottom: crop.y + crop.height,
    })) cropLayer.style.setProperty(`--crop-${name}`, `${100 * share}%`);
  }

  // Cropping with a mouse, a finger or the keyboard

  const ratio = () => unedited && shapeRatio(shape, unedited.size, history.current);
  const smallest = () => smallestCrop({ width: cropLayer.clientWidth, height: cropLayer.clientHeight }, 24);

  function resize(area: Area, corner: Corner, across: number, down: number): Area {
    const fixed = ratio();
    return fixed ? resizeCrop(area, corner, across, down, fixed, smallest()) : resizeArea(area, corner, across, down, smallest());
  }

  let gesture: { pointerId: number; x: number; y: number; area: Area; corner?: Corner } | undefined;

  function onPointerDown(event: PointerEvent): void {
    if (gesture) {
      // A second finger is no part of the movement.
      dropGesture();
      return;
    }
    if (saving || !event.isPrimary || event.button !== 0 || !(event.target instanceof Element)) return;
    const corner = event.target.closest<HTMLElement>("[data-corner]")?.dataset.corner;
    gesture = {
      pointerId: event.pointerId, x: event.clientX, y: event.clientY, area: history.current.crop,
      corner: corners.find((candidate) => candidate.join() === corner),
    };
    cropLayer.setPointerCapture(event.pointerId);
  }

  function onPointerMove(event: PointerEvent): void {
    if (event.pointerId !== gesture?.pointerId) return;
    const { width, height } = cropLayer.getBoundingClientRect();
    const [across, down] = [(event.clientX - gesture.x) / width, (event.clientY - gesture.y) / height];
    const { area, corner } = gesture;
    history.show({ crop: corner ? resize(area, corner, across, down) : moveArea(area, across, down) });
    draw();
  }

  function endGesture(event: PointerEvent, isDone: boolean): void {
    if (event.pointerId !== gesture?.pointerId) return;
    if (!isDone) {
      dropGesture();
      return;
    }
    gesture = undefined;
    keep();
  }

  /** Takes back a movement that did not end. */
  function dropGesture(): void {
    if (!gesture) return;
    if (cropLayer.hasPointerCapture(gesture.pointerId)) cropLayer.releasePointerCapture(gesture.pointerId);
    gesture = undefined;
    history.drop();
    refresh();
  }

  let placeTimer = 0;
  function onCropKey(event: KeyboardEvent): void {
    const direction = arrows[event.key];
    if (!direction || saving || event.altKey) return;
    const step = event.ctrlKey || event.metaKey ? 0.002 : 0.01;
    const [across, down] = direction.map((side) => side * step);
    const { crop } = history.current;
    history.show({ crop: event.shiftKey ? resize(crop, [1, 1], across, down) : moveArea(crop, across, down) });
    keep();
    window.clearTimeout(placeTimer);
    placeTimer = window.setTimeout(() => {
      const { x, y, width, height } = history.current.crop;
      say(`${percent(x)} from the left, ${percent(y)} from the top, ${percent(width)} wide, ${percent(height)} high.`);
    }, 500);
    event.preventDefault();
  }

  // The tools

  function toolButton(label: string, glyph: IconName, onclick: () => void, text = "") {
    const button = el("button", { type: "button", className: "viewer-button", title: label, onclick },
      icon(glyph), ...(text ? [el("span", {}, text)] : []));
    button.setAttribute("aria-label", label);
    return button;
  }

  function slider(label: string, limit: number, read: () => number, write: (value: number) => Partial<PhotoEdit>, unit = "") {
    const value = el("span", { className: "editor-value" });
    value.setAttribute("aria-hidden", "true");
    const input = el("input", {
      type: "range", min: String(-limit), max: String(limit), step: "1",
      oninput: () => { history.show(write(input.valueAsNumber)); refresh(); },
      onchange: () => keep(),
    });
    const element = field(label, input);
    element.classList.add("editor-slider");
    element.querySelector("label")!.append(value);
    const show = () => {
      input.valueAsNumber = read();
      value.textContent = signed(read()) + unit;
      if (unit) input.setAttribute("aria-valuetext", `${read()} ${Math.abs(read()) === 1 ? "degree" : "degrees"}`);
    };
    return { element, input, show };
  }

  function rotate(times: 1 | 3): void {
    if (saving) return;
    let next = history.current;
    for (let turn = 0; turn < times; turn++) next = turnRight(next);
    history.show(next);
    keep();
    const { turns } = history.current;
    say(turns ? `Rotated, now ${turns * 90} degrees to the right.` : "Rotated, now upright.");
  }

  const angle = slider("Straighten", maxAngle, () => history.current.angle, (value) => ({ angle: value }), "°");
  function straighten(by: number): void {
    if (saving) return;
    const next = Math.min(maxAngle, Math.max(-maxAngle, history.current.angle + by));
    history.show({ angle: next });
    keep();
    say(`${next} ${Math.abs(next) === 1 ? "degree" : "degrees"}`);
  }
  const shapes = segmented<CropShape>("Crop shape", cropShapes, shape, (chosen) => {
    shape = chosen;
    const fixed = ratio();
    if (!fixed) return;
    history.show({ crop: cropTo(fixed, history.current.crop) });
    keep();
  });

  /** Undoing can bring back a crop that does not have the chosen shape. */
  function checkShape(): void {
    const fixed = ratio();
    const { width, height } = history.current.crop;
    if (!fixed || Math.abs(width / height / fixed - 1) < 0.02) return;
    shape = "free";
    shapes.querySelector<HTMLInputElement>('input[value="free"]')!.checked = true;
  }

  const colors = ([["Brightness", "brightness"], ["Contrast", "contrast"], ["Color strength", "saturation"]] as const)
    .map(([label, name]) => slider(label, 100, () => history.current[name], (value) => ({ [name]: value })));

  function enhance(): void {
    if (saving || !unedited) return;
    const chosen = measureColors(unedited);
    if (!chosen.brightness && !chosen.contrast && !chosen.saturation) {
      notice.textContent = "The light and colors already look balanced.";
      return;
    }
    history.show(chosen);
    keep();
    notice.textContent = "Light and colors enhanced. You can still adjust them.";
  }

  const panels: Readonly<Record<Tool, HTMLElement>> = {
    crop: el("div", { className: "editor-group" },
      el("div", { className: "editor-row" },
        el("button", { type: "button", className: "button", onclick: () => rotate(3) }, icon("rotate-left"), "Rotate left"),
        el("button", { type: "button", className: "button", onclick: () => rotate(1) }, icon("rotate-right"), "Rotate right")),
      el("div", { className: "editor-row editor-angle" },
        toolButton("Straighten 1 degree to the left", "minus", () => straighten(-1)), angle.element,
        toolButton("Straighten 1 degree to the right", "plus", () => straighten(1))),
      el("div", { className: "editor-shapes" }, el("p", { className: "editor-label" }, "Crop shape"), shapes)),
    color: el("div", { className: "editor-group", hidden: true },
      el("button", { type: "button", className: "button", onclick: enhance }, icon("enhance"), "Auto enhance"),
      ...colors.map(({ element }) => element)),
  };
  const groups = segmented<Tool>("Tools", [["crop", "Crop and rotate"], ["color", "Light and color"]], tool, (chosen) => {
    tool = chosen;
    for (const [name, panel] of Object.entries(panels)) panel.hidden = name !== chosen;
    dropGesture();
    draw();
  });

  // Undo, redo, compare and reset

  function step(direction: "undo" | "redo"): void {
    if (saving || !unedited || !history[direction === "undo" ? "canUndo" : "canRedo"]) return;
    dropGesture();
    history[direction]();
    checkShape();
    notice.textContent = "";
    refresh();
    say(direction === "undo" ? "Undone." : "Done again.");
  }
  const undoButton = toolButton("Undo", "undo", () => step("undo"));
  const redoButton = toolButton("Redo", "redo", () => step("redo"));
  const resetButton = toolButton("Reset all changes", "repeat", () => {
    if (saving || sameEdit(history.current, null)) return;
    dropGesture();
    history.show(noEdit);
    keep();
    checkShape();
    say("Back to the original. Save to keep it.");
  }, "Reset");

  const compareButton = toolButton("Hold to compare with the original", "compare", () => {}, "Compare");
  function compare(shows: boolean): void {
    if (comparing === shows || !unedited) return;
    dropGesture();
    comparing = shows;
    compareButton.setAttribute("aria-pressed", String(shows));
    draw();
  }
  compareButton.setAttribute("aria-pressed", "false");
  compareButton.classList.add("editor-compare");
  Object.assign(compareButton, {
    onpointerdown: (event: PointerEvent) => {
      if (event.button !== 0) return;
      compareButton.setPointerCapture(event.pointerId);
      compare(true);
    },
    onpointerup: () => compare(false),
    onpointercancel: () => compare(false),
    onblur: () => compare(false),
    onkeydown: (event: KeyboardEvent) => {
      if (event.key !== " " && event.key !== "Enter") return;
      event.preventDefault();
      compare(true);
    },
    onkeyup: (event: KeyboardEvent) => {
      if (event.key !== " " && event.key !== "Enter") return;
      event.preventDefault();
      compare(false);
    },
    // A screen reader cannot hold a button, so there it switches.
    onclick: (event: MouseEvent) => { if (event.detail === 0) compare(!comparing); },
    oncontextmenu: (event: Event) => event.preventDefault(),
  });

  /** Everything that follows the steps. */
  function refresh(): void {
    for (const { show } of [angle, ...colors]) show();
    const { current } = history;
    for (const [button, isActive] of [
      [undoButton, history.canUndo], [redoButton, history.canRedo], [resetButton, !sameEdit(current, null)],
      [saveButton, Boolean(unedited)], [cancelButton, true],
    ] as const) {
      if (isActive && !saving) button.removeAttribute("aria-disabled");
      else button.setAttribute("aria-disabled", "true");
    }
    for (const { input } of [angle, ...colors]) input.disabled = saving;
    saveButton.textContent = saving ? "Saving…" : "Save";
    draw();
  }

  /** Makes the last change one that can be undone. */
  function keep(): void {
    history.keep();
    notice.textContent = "";
    refresh();
  }

  // Saving

  const error = el("p", { className: "form-error" });
  error.setAttribute("role", "alert");
  const theirsButton = el("button", { type: "button", className: "button", hidden: true, onclick: () => { if (!saving) dialog.close(); } }, "Keep theirs");
  const cancelButton = el("button", { type: "button", className: "button", onclick: () => { if (!saving) dialog.close(); } }, "Cancel");
  const saveButton = el("button", { type: "button", className: "button primary", onclick: () => void save() }, "Save");

  const changed = () => !sameEdit(history.current, photo.edit ?? null);

  async function save(): Promise<void> {
    if (saving || !unedited) return;
    dropGesture();
    if (!changed()) {
      dialog.close();
      return;
    }
    saving = true;
    error.textContent = notice.textContent = "";
    theirsButton.hidden = true;
    refresh();
    say("Saving the photo.");
    try {
      const { current } = history;
      photo = await options.save(photo, sameEdit(current, null) ? null : current);
      dialog.close();
      return;
    } catch (reason) {
      if (reason instanceof EditConflict) {
        photo = reason.latest;
        theirsButton.hidden = false;
        error.textContent = "Someone else changed this photo in the meantime. Keep their version, or save again to replace it with yours.";
      } else {
        const isLate = reason instanceof DOMException && reason.name === "TimeoutError";
        error.textContent = isLate ? "Saving took too long. Try again."
          : reason instanceof Error ? reason.message : "The photo was not saved. Try again.";
      }
      error.scrollIntoView({ block: "nearest" });
    } finally {
      saving = false;
      say("");
      refresh();
    }
  }

  /** Escape should not throw away what somebody just did. */
  function escape(): void {
    if (saving) return;
    if (!unedited || !changed()) dialog.close();
    else {
      notice.textContent = "Save or cancel the changes first.";
      notice.scrollIntoView({ block: "nearest" });
    }
  }

  const heading = el("h2", { id: "photo-editor-heading", tabIndex: -1, autofocus: true }, "Edit photo");
  const tools = el("div", { className: "editor-tools", hidden: true },
    el("div", { className: "editor-history" }, undoButton, redoButton, compareButton, resetButton),
    groups, panels.crop, panels.color,
    notice, error, theirsButton,
    el("p", { className: "muted" }, "Everyone in this album sees the saved change. The original is kept, so you can go back to it at any time."),
    spoken);

  async function load(): Promise<void> {
    retryButton.hidden = true;
    stageMessage.textContent = "Loading the photo…";
    try {
      const opened = await openUnedited(photo);
      if (!dialog.open) {
        opened.release();
        return;
      }
      unedited = opened;
      preview = createEditPreview(canvas, opened);
      loading.hidden = true;
      tools.hidden = false;
      refresh();
    } catch (reason) {
      if (!dialog.open) return;
      stageMessage.textContent = reason instanceof Error && reason.name !== "TimeoutError"
        ? reason.message : "Loading the photo took too long.";
      retryButton.hidden = false;
    }
  }

  const dialog = el("dialog", {
    className: "viewer photo-editor",
    oncancel: (event) => { event.preventDefault(); escape(); },
    onkeydown: (event) => {
      const key = event.key.toLowerCase();
      if (event.key === "Escape") escape();
      else if ((event.ctrlKey || event.metaKey) && !event.altKey && (key === "z" || key === "y")) {
        step(key === "y" || event.shiftKey ? "redo" : "undo");
      } else return;
      event.preventDefault();
    },
    onclose: () => {
      dialog.remove();
      options.onClose(photo !== options.photo);
    },
  }, el("div", { className: "viewer-frame" },
    el("div", { className: "viewer-bar editor-bar" },
      el("div", { className: "viewer-caption" }, heading, el("span", {}, photo.name)), cancelButton, saveButton),
    el("div", { className: "viewer-body" }, stage, tools)));
  dialog.setAttribute("aria-labelledby", heading.id);
  // Also when the page takes the dialog away, which drops `onclose`.
  dialog.addEventListener("close", () => {
    resized.disconnect();
    cancelAnimationFrame(frameRequest);
    window.clearTimeout(placeTimer);
    unedited?.release();
  });
  refresh();
  resized.observe(stage);
  // The dialog is opened by the page right after this.
  queueMicrotask(() => void load());
  return dialog;
}
