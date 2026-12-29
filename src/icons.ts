const paths = {
  menu: "M4 7h16M4 12h16M4 17h16",
  list: "M4 5h5v5H4zM4 14h5v5H4zM13 7.5h7M13 16.5h7",
  grid: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
  albums: "M4 9h16v11H4zM6.5 6h11M9 3h6",
  storage: "M5 6.5c0-1.7 3.1-3 7-3s7 1.3 7 3-3.1 3-7 3-7-1.3-7-3v11c0 1.7 3.1 3 7 3s7-1.3 7-3v-11M5 12c0 1.7 3.1 3 7 3s7-1.3 7-3",
  timeline: "M6 3v2m0 4v6m0 4v2M4 7a2 2 0 1 0 4 0 2 2 0 1 0-4 0M4 17a2 2 0 1 0 4 0 2 2 0 1 0-4 0M12 7h8M12 17h8",
  previous: "m15 5-7 7 7 7",
  next: "m9 5 7 7-7 7",
  arrow: "M5 12h14m-6-6 6 6-6 6",
  info: "M12 11v6M12 7.5v.01M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0",
  expand: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5",
  shrink: "M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5",
  check: "m5 12 5 5 9-10",
  person: "M8 8a4 4 0 1 0 8 0 4 4 0 1 0-8 0M4.5 20a7.5 7.5 0 0 1 15 0",
  people: "M5.5 8a3.5 3.5 0 1 0 7 0 3.5 3.5 0 1 0-7 0M2.5 19.5a6.5 6.5 0 0 1 13 0M15.5 4.7a3.5 3.5 0 0 1 0 6.6M17.5 13.6a6.5 6.5 0 0 1 4 5.9",
  search: "M4 10.5a6.5 6.5 0 1 0 13 0 6.5 6.5 0 1 0-13 0M15.5 15.5 20 20",
  original: "M4 10.5a6.5 6.5 0 1 0 13 0 6.5 6.5 0 1 0-13 0M15.5 15.5 20 20M10.5 8v5M8 10.5h5",
  download: "M12 4v11m0 0 4-4m-4 4-4-4M5 20h14",
  upload: "M12 15V4m0 0 4 4m-4-4-4 4M5 20h14",
  close: "M6 6l12 12M18 6 6 18",
  link: "M10 14a4 4 0 0 0 5.7 0l3.1-3.1a4 4 0 0 0-5.7-5.7l-1.3 1.3M14 10a4 4 0 0 0-5.7 0l-3.1 3.1a4 4 0 0 0 5.7 5.7l1.3-1.3",
  picture: "M4 5h16v14H4zM4 16.5l4.5-4.5 4 4 2.5-2.5 5 4M14.5 9v.01",
  "empty-frames": "M3 8h14v12H3zM3 17l4-4 3 3 2-2 5 4M12 11h.01M5 5h15v13M7 2h16v14",
  "empty-book": "M12 6 7 4 2 5v14l5-1 5 2 5-2 5 1V5l-5-1-5 2v14M4.5 8h4v5h-4zM15.5 10h4v5h-4z",
  "empty-picture": "M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM4 17l5-6 5 6 3-4 3 4M14.5 9a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0",
  "empty-camera": "M2 8h5l2-3h6l2 3h5v12H2zM8 14a4 4 0 1 0 8 0 4 4 0 1 0-8 0M18 10h2",
  "empty-film": "M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM6 4v16M18 4v16M6 12h12M3.5 7h1M3.5 11h1M3.5 15h1M3.5 18h1M19.5 7h1M19.5 11h1M19.5 15h1M19.5 18h1",
  star: "m12 3.5 2.6 5.4 5.9.8-4.3 4.1 1 5.9-5.2-2.8-5.2 2.8 1-5.9-4.3-4.1 5.9-.8z",
  pin: "M9.5 4v6.5L6.5 14v1.5h11V14l-3-3.5V4M8.5 4h7M12 15.5V21",
  slideshow: "M4 5h16v12H4zM10 8.5v5l4-2.5zM8.5 20.5h7",
  play: "M8 5v14l11-7z",
  pause: "M8.5 5v14M15.5 5v14",
  shuffle: "M4 7h3.5l8 10H20m-3-3 3 3-3 3M4 17h3.5l2-2.5m4-5 2-2.5H20m-3-3 3 3-3 3",
  repeat: "M5 11V9a3 3 0 0 1 3-3h11m-3-3 3 3-3 3M19 13v2a3 3 0 0 1-3 3H5m3 3-3-3 3-3",
  captions: "M4 5h16v14H4zM7.5 11h5M7.5 15h9",
  calendar: "M4 6h16v14H4zM4 10.5h16M8.5 3.5V8M15.5 3.5V8",
  map: "M12 20.5s6.5-5.6 6.5-10.5a6.5 6.5 0 1 0-13 0c0 4.9 6.5 10.5 6.5 10.5zM9.7 10a2.3 2.3 0 1 0 4.6 0 2.3 2.3 0 1 0-4.6 0",
  settings: "M4 7h9m4 0h3M4 17h3m4 0h9M13 7a2 2 0 1 0 4 0 2 2 0 1 0-4 0M7 17a2 2 0 1 0 4 0 2 2 0 1 0-4 0",
  tag: "M4 4h8l8.5 8.5-8 8L4 12zM8.5 8.5v.01",
  move: "M3 6h6l2 2.5h10V19H3zM8.5 13.5h7m-2.5-2.5 2.5 2.5-2.5 2.5",
  trash: "M4.5 7h15M9.5 7V4h5v3M6.5 7l1 13h9l1-13M10 11v5.5M14 11v5.5",
  smile: "M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0M8.5 14.5a4.5 4.5 0 0 0 7 0M9 9.5v.01M15 9.5v.01",
  comment: "M4 5h16v11H11l-5 4v-4H4z",
  edit: "M4 20h4L19 9l-4-4L4 16v4M13 7l4 4",
  "rotate-left": "M4 4v5h5M4.5 9A8 8 0 1 1 4 13",
  "rotate-right": "M20 4v5h-5M19.5 9A8 8 0 1 0 20 13",
  undo: "M9 4 4 9l5 5M4 9h10a5.5 5.5 0 0 1 0 11h-3",
  redo: "m15 4 5 5-5 5M20 9H10a5.5 5.5 0 0 0 0 11h3",
  enhance: "M12 3l2 6.5L20.5 12 14 14.5 12 21l-2-6.5L3.5 12 10 9.5z",
  compare: "M4 5h16v14H4zM12 3v18",
  minus: "M6 12h12",
  plus: "M6 12h12M12 6v12",
} as const;

export type IconName = keyof typeof paths;

/** A decorative icon; the control around it carries the accessible name. */
export function icon(name: IconName): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  path.setAttribute("d", paths[name]);
  svg.append(path);
  return svg;
}