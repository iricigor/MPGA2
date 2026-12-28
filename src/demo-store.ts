import { fileDigest } from "./duplicates.ts";
import { createStore } from "./store.ts";
import type { User } from "./store.ts";

/** A drawn landscape, so that the demo needs neither real photos nor the network. */
function landscape(sky: string, sun: string, hills: string, ground: string, width: number, height: number): string {
  const w = width / 100;
  const h = height / 100;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
    `<rect width="100%" height="100%" fill="${sky}"/><circle cx="${70 * w}" cy="${28 * h}" r="${9 * Math.min(w, h)}" fill="${sun}"/>` +
    `<path d="M0 ${65 * h} L${28 * w} ${36 * h} L${50 * w} ${60 * h} L${74 * w} ${42 * h} L${width} ${66 * h} V${height} H0Z" fill="${hills}"/>` +
    `<path d="M0 ${74 * h} Q${50 * w} ${62 * h} ${width} ${78 * h} V${height} H0Z" fill="${ground}"/></svg>`;
}

/** The in-memory gallery of the demo, with one album shared by fictional people. */
export function createDemoStore(signedInUser: Omit<User, "id">) {
  const store = createStore(signedInUser);
  const album = store.createAlbum({
    title: "Sample weekend", description: "Drawn pictures from fictional people.", location: "Sampleton", date: "",
  });
  const [nora, luka] = ["Nora Sample", "Luka Sample"].map((name) => {
    const { id } = store.addUser(album.id, { name, email: `${name.split(" ")[0].toLowerCase()}@example.com`, role: "Contributor" });
    return { id, name, isSelf: false };
  });
  const photo = (name: string, date: string, uploadedAt: string, svg: string) => ({
    name, date, uploadedAt, url: `data:image/svg+xml,${encodeURIComponent(svg)}`,
    file: new File([svg], name, { type: "image/svg+xml", lastModified: Date.parse(uploadedAt) }),
  });
  store.addPhotos(album.id, [
    { ...photo("Morning hills.svg", "2026-08-14", "2026-08-16T09:12:00Z",
      landscape("#f7cfa8", "#fff4d6", "#8a6f8f", "#4d5b4a", 1200, 800)), uploader: nora },
    { ...photo("Pine ridge.svg", "2026-08-14", "2026-08-16T09:13:00Z",
      landscape("#a9d3ea", "#fff8dc", "#4f7f86", "#2f5d3a", 800, 1100)), uploader: nora },
    { ...photo("Evening walk.svg", "2026-08-15", "2026-08-17T18:40:00Z",
      landscape("#5a4a78", "#f6b26b", "#33304f", "#1d2433", 1200, 800)), uploader: luka },
    { ...photo("Lakeside.svg", "2026-08-15", "2026-08-17T18:41:00Z",
      landscape("#cfe8ef", "#ffe9a8", "#7fa08a", "#3f7ea6", 1000, 800)), uploader: luka },
    photo("Way home.svg", "2026-08-16", "2026-08-18T07:05:00Z",
      landscape("#e8d5e0", "#ffffff", "#a07a8c", "#6b8056", 1200, 700)),
    // As in galleries with photos from before uploaders were recorded.
    { ...photo("Old postcard.svg", "1998-07", "2026-08-18T07:06:00Z",
      landscape("#e6dcc3", "#f3ecd8", "#a8987a", "#7d6f55", 1100, 800)), uploader: undefined },
  ]);
  const [hills, , walk, lakeside, home] = store.album(album.id)!.photos;
  store.addSamples(album.id, hills.id, { reactions: [[luka, "❤️"], [nora, "🎉"]], comments: [
    [luka, "The colors were exactly like this. Was it really only six o'clock?", "2026-08-16T10:02:00Z"],
    [nora, "Ten past six. You were still asleep in the tent!", "2026-08-16T10:15:00Z"],
  ] });
  store.addSamples(album.id, walk.id, { reactions: [[nora, "😮"]] });
  store.addSamples(album.id, lakeside.id, { reactions: [[nora, "❤️"]], comments: [
    [nora, "Let's go back there next summer.", "2026-08-18T20:31:00Z"],
  ] });
  store.addSamples(album.id, home.id, { reactions: [[luka, "😢"]] });
  // Hashing is asynchronous, but takes less time than opening the album.
  for (const sample of store.album(album.id)?.photos ?? []) {
    if (sample.file) void fileDigest(sample.file).then((digest) => Object.assign(sample, { digest }));
  }
  return store;
}