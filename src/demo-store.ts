import { drawPerson, faceOf } from "./demo-people.ts";
import type { Figure } from "./demo-people.ts";
import { fileDigest } from "./duplicates.ts";
import { createStore } from "./store.ts";
import type { Uploader, User } from "./store.ts";

/** A drawn landscape with people in it, so that the demo needs neither real photos nor the network. */
function landscape(sky: string, sun: string, hills: string, ground: string, width: number, height: number,
  people: readonly Figure[] = []): string {
  const w = width / 100;
  const h = height / 100;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
    `<rect width="100%" height="100%" fill="${sky}"/><circle cx="${70 * w}" cy="${28 * h}" r="${9 * Math.min(w, h)}" fill="${sun}"/>` +
    `<path d="M0 ${65 * h} L${28 * w} ${36 * h} L${50 * w} ${60 * h} L${74 * w} ${42 * h} L${width} ${66 * h} V${height} H0Z" fill="${hills}"/>` +
    `<path d="M0 ${74 * h} Q${50 * w} ${62 * h} ${width} ${78 * h} V${height} H0Z" fill="${ground}"/>` +
    `${people.map((person) => drawPerson(person, width, height)).join("")}</svg>`;
}

/** A time of day some days ago. Activity is kept for a limited time, so fixed dates would grow too old. */
function ago(days: number, hours: number, minutes: number): string {
  const time = new Date();
  time.setDate(time.getDate() - days);
  time.setHours(hours, minutes, 0, 0);
  return time.toISOString();
}

/** The in-memory gallery of the demo, with one album shared by fictional people. */
export function createDemoStore(signedInUser: Omit<User, "id">) {
  const store = createStore(signedInUser);
  const album = store.createAlbum({
    title: "Sample weekend", description: "Drawn pictures from fictional people.", location: "Sampleton", date: "",
  });
  const added = ago(8, 17, 20);
  const [nora, luka, mira] = ["Nora Sample", "Luka Sample", "Mira Sample"].map((name) => {
    const pending = name === "Mira Sample";
    const { id } = store.addUser(album.id, {
      name, email: `${name.split(" ")[0].toLowerCase()}@example.com`, role: pending ? "Reader" : "Contributor",
      pending, addedAt: pending ? ago(1, 20, 15) : added,
    });
    return { id, name, isSelf: false };
  });
  const uploads = { nora: ago(6, 9, 12), luka: ago(4, 18, 40), self: ago(3, 7, 5) };
  const photo = (name: string, date: string, uploadedAt: string, svg: string) => ({
    name, date, uploadedAt, url: `data:image/svg+xml,${encodeURIComponent(svg)}`,
    file: new File([svg], name, { type: "image/svg+xml", lastModified: Date.parse(uploadedAt) }),
  });
  const hillsPeople: readonly Figure[] = [["Nora", 0.3, 0.55, 0.08], ["Luka", 0.47, 0.5, 0.085]];
  const walkPeople: readonly Figure[] = [["Nora", 0.27, 0.58, 0.075], ["Luka", 0.44, 0.52, 0.08], ["Grandma Ida", 0.6, 0.6, 0.07]];
  const lakePeople: readonly Figure[] = [["Luka", 0.4, 0.62, 0.1]];
  store.addPhotos(album.id, [
    { ...photo("Morning hills.svg", "2026-08-14", uploads.nora,
      landscape("#f7cfa8", "#fff4d6", "#8a6f8f", "#4d5b4a", 1200, 800, hillsPeople)), uploader: nora,
      caption: "First light over the hills. Worth getting up at five.", tags: ["Hills", "Sunrise"] },
    { ...photo("Pine ridge.svg", "2026-08-14", uploads.nora,
      landscape("#a9d3ea", "#fff8dc", "#4f7f86", "#2f5d3a", 800, 1100)), uploader: nora, tags: ["Hills", "Pines"] },
    { ...photo("Evening walk.svg", "2026-08-15", uploads.luka,
      landscape("#5a4a78", "#f6b26b", "#33304f", "#1d2433", 1200, 800, walkPeople)), uploader: luka },
    { ...photo("Lakeside.svg", "2026-08-15", uploads.luka,
      landscape("#cfe8ef", "#ffe9a8", "#7fa08a", "#3f7ea6", 1000, 800, lakePeople)), uploader: luka,
      caption: "The water was colder than it looks.", tags: ["Lake", "Swimming"], favorite: true },
    photo("Way home.svg", "2026-08-16", uploads.self,
      landscape("#e8d5e0", "#ffffff", "#a07a8c", "#6b8056", 1200, 700,
        [["Luka", 0.36, 0.52, 0.085], ["Nora", 0.55, 0.56, 0.08]])),
    // As in galleries with photos from before uploaders were recorded.
    { ...photo("Old postcard.svg", "1998-07", "2026-08-18T07:06:00Z",
      landscape("#e6dcc3", "#f3ecd8", "#a8987a", "#7d6f55", 1100, 800, [["Grandma Ida", 0.42, 0.5, 0.09]])), uploader: undefined },
  ]);
  const [hills, pines, walk, lakeside, home] = store.album(album.id)!.photos;
  store.addSamples(album.id, hills.id, { reactions: [[luka, "❤️"], [nora, "🎉"]], comments: [
    [luka, "The colors were exactly like this. Was it really only six o'clock?", ago(5, 10, 2)],
    [nora, "Ten past six. You were still asleep in the tent!", ago(5, 10, 15)],
  ] });
  store.addSamples(album.id, walk.id, { reactions: [[nora, "😮"]] });
  store.addSamples(album.id, lakeside.id, { reactions: [[nora, "❤️"]], comments: [
    [nora, "Let's go back there next summer.", ago(4, 20, 31)],
  ] });
  store.addSamples(album.id, home.id, { reactions: [[luka, "😢"]] });
  // The people in the last two photos are left for whoever tries the demo.
  const marked = (people: readonly Figure[], width: number, height: number) =>
    people.map((person) => [person[0], faceOf(person, width, height)] as const);
  store.addFaceSamples(album.id, hills.id, marked(hillsPeople, 1200, 800));
  store.addFaceSamples(album.id, pines.id, [["Nora", null]]);
  store.addFaceSamples(album.id, walk.id, marked(walkPeople, 1200, 800));
  store.addFaceSamples(album.id, lakeside.id, marked(lakePeople, 1000, 800));
  const self = { id: store.currentUser.id, name: store.currentUser.name, isSelf: true };
  const photosOf = (uploader: Uploader) => (store.album(album.id)?.photos ?? [])
    .filter((candidate) => candidate.uploader?.id === uploader.id).map(({ id }) => id);
  store.setActivity(album.id, [
    { type: "member-added", at: added, actor: self, person: nora, role: "Contributor" },
    { type: "member-added", at: added, actor: self, person: luka, role: "Reader" },
    { type: "member-joined", at: ago(7, 19, 48), actor: nora, person: nora },
    { type: "photos-added", at: uploads.nora, actor: nora, photoIds: photosOf(nora) },
    { type: "member-joined", at: ago(5, 8, 30), actor: luka, person: luka },
    { type: "member-role", at: ago(5, 12, 2), actor: self, person: luka, role: "Contributor", previousRole: "Reader" },
    { type: "photos-added", at: uploads.luka, actor: luka, photoIds: photosOf(luka) },
    { type: "photos-added", at: uploads.self, actor: self, photoIds: photosOf(self) },
    { type: "album-renamed", at: ago(2, 21, 10), actor: nora, title: album.title, previousTitle: "Weekend" },
    { type: "member-added", at: ago(1, 20, 15), actor: self, person: mira, role: "Reader" },
  ]);
  // Hashing is asynchronous, but takes less time than opening the album.
  for (const sample of store.album(album.id)?.photos ?? []) {
    if (sample.file) void fileDigest(sample.file).then((digest) => Object.assign(sample, { digest }));
  }
  return store;
}