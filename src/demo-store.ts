import { drawPerson, faceOf } from "./demo-people.ts";
import type { Figure } from "./demo-people.ts";
import { fileDigest } from "./duplicates.ts";
import { renderInBrowser } from "./edit-canvas.ts";
import { coordinatesFrom, localToday } from "./overview.ts";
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

/** Today's date in earlier years, latest first. 29 February is only in some of them. */
function todayInEarlierYears(count: number): string[] {
  const [year, day] = [Number(localToday().slice(0, 4)), localToday().slice(4)];
  return Array.from({ length: count * 8 }, (_, before) => `${year - 1 - before}${day}`)
    .filter((date) => new Date(`${date}T12:00:00Z`).toISOString().startsWith(date)).slice(0, count);
}

/** The in-memory gallery of the demo, with three albums shared by fictional people and one of film characters. */
export function createDemoStore(signedInUser: Omit<User, "id">, renderEdit = renderInBrowser) {
  const store = createStore(signedInUser, renderEdit);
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

  // A second album, so that there is something to search for across albums, and a place to move photos to.
  const autumn = store.createAlbum({
    title: "Autumn in Šarac", description: "More drawn pictures, from a fictional town.", location: "Šarac", date: "",
  });
  for (const { name } of [nora, luka]) {
    store.addUser(autumn.id, {
      name, email: `${name.split(" ")[0].toLowerCase()}@example.com`, role: "Contributor", pending: false, addedAt: ago(20, 18, 0),
    });
  }
  const autumnUploads = { nora: ago(19, 20, 25), luka: ago(18, 9, 40) };
  /** Photos with the details that a real file would have, some of them from a fictional camera. */
  const taken = (name: string, captured: string, camera: string, place: string, uploadedAt: string, svg: string) => {
    const { date: _, ...added } = photo(name, "", uploadedAt, svg);
    const details: [string, string][] = [
      ["File name", name], ["Type", added.file.type], ["Size", `${(added.file.size / 1024).toFixed(1)} KB`],
      ...[["Date taken", captured], ["Camera", camera], ["Location", place]].filter(([, value]) => value) as [string, string][],
    ];
    return { ...added, ...(captured && { captured }), ...(camera && { camera }), location: coordinatesFrom(place), loadProperties: async () => details };
  };
  store.addPhotos(autumn.id, [
    { ...taken("Road to Šarac.svg", "2025-10-11 09:24", "Samplecam One", "10.00000, -30.00000", autumnUploads.nora,
      landscape("#d9e4ec", "#fff3c9", "#b07a4a", "#7a5a3a", 1200, 800)), uploader: nora, tags: ["Hills", "Road"] },
    { ...taken("Chestnut woods.svg", "2025-10-11 15:05", "Samplecam One", "10.00000, -30.00000", autumnUploads.nora,
      landscape("#f3d9a4", "#fff6dd", "#a3562f", "#5e3a24", 800, 1100)), uploader: nora,
      caption: "We came home with full pockets.", tags: ["Woods"] },
    { ...taken("Lake in the fog.svg", "2025-10-12 07:40", "Samplecam Pocket", "", autumnUploads.luka,
      landscape("#cdd3d6", "#eef0ee", "#94a3a6", "#6f8790", 1200, 700)), uploader: luka,
      caption: "Somewhere behind this is the other shore.", tags: ["Lake", "Fog"] },
    { ...photo("Vineyards.svg", "2025-10-12", ago(18, 21, 15),
      landscape("#f0c9a0", "#ffe2ad", "#8c5a4a", "#6d7a3c", 1200, 800)), tags: ["Hills"] },
  ]);
  const autumnPhotos = store.album(autumn.id)!.photos.map(({ id }) => id);
  // The same name does not connect people of two albums. Somebody has to do that.
  store.addFaceSamples(autumn.id, autumnPhotos[1], [["Nora", null]]);
  store.setActivity(autumn.id, [
    { type: "photos-added", at: autumnUploads.nora, actor: nora, photoIds: autumnPhotos.slice(0, 2) },
    { type: "photos-added", at: autumnUploads.luka, actor: luka, photoIds: autumnPhotos.slice(2, 3) },
    { type: "photos-added", at: ago(18, 21, 15), actor: self, photoIds: autumnPhotos.slice(3) },
  ]);
  store.markActivitySeen(autumn.id);

  // Face recognition needs more of a face than the drawings have. These are characters of an animated film.
  const film = store.createAlbum({
    title: "Sprite Fright", location: "", date: "2021-10",
    description: "Pictures from the animated film by Blender Studio, studio.blender.org, licensed under CC BY 4.0. Turn on face recognition in the details to try it here.",
  });
  store.addPhotos(film.id, [
    "Victoria and Rex", "Phil and Jay", "Rex and Jay", "Ellie", "All five", "All five again", "Looking up", "Ellie at the back",
  ].map((title, index) => ({
    name: `${title}.webp`, date: "2021-10", uploadedAt: ago(30, 19, index),
    url: `/demo/sprite-fright/${title.toLowerCase().replace(/ /g, "-")}.webp`,
  })));
  const filmPhotos = store.album(film.id)!.photos.map(({ id }) => id);
  store.addFaceSamples(film.id, filmPhotos[0], [["Victoria", { x: 0.09, y: 0.47, width: 0.085, height: 0.23 }]]);
  store.setActivity(film.id, [{ type: "photos-added", at: ago(30, 19, 8), actor: self, photoIds: filmPhotos }]);
  store.markActivitySeen(film.id);

  // A third album for the map, the calendar and "On this day", whatever day the demo is opened on.
  const trips = store.createAlbum({
    title: "Trips over the years", description: "Drawn pictures from places that do exist.", location: "", date: "",
  });
  store.addUser(trips.id, { name: nora.name, email: "nora@example.com", role: "Reader", pending: false, addedAt: ago(12, 18, 0) });
  const tripsAdded = ago(12, 17, 35);
  const sameDay = todayInEarlierYears(8);
  store.addPhotos(trips.id, [
    { ...taken("Bridge at noon.svg", `${sameDay[2]} 12:03`, "", "50.08650, 14.41140", tripsAdded,
      landscape("#bfe0f0", "#fff6cf", "#8fa3a8", "#5f8fa8", 1200, 800, [["Nora", 0.45, 0.6, 0.09]])), tags: ["City"] },
    { ...taken("River bend.svg", `${sameDay[2]} 16:40`, "", "50.08300, 14.41300", tripsAdded,
      landscape("#f6d7a7", "#fff1c4", "#90806a", "#4f7d92", 1200, 800)), tags: ["City"] },
    { ...taken("Sandstone towers.svg", `${sameDay[4]} 10:15`, "", "50.88400, 14.28200", tripsAdded,
      landscape("#cfe3ea", "#fffbe6", "#c49a62", "#48663f", 800, 1100)), caption: "Three hundred steps to the top." },
    { ...taken("Harbor lights.svg", `${sameDay[7]} 21:30`, "", "45.65000, 13.76600", tripsAdded,
      landscape("#2c3358", "#f3e3a2", "#23284a", "#1a3a56", 1200, 700)) },
    { ...taken("White cliffs.svg", "2019-06-21 11:20", "", "37.08700, -8.66900", tripsAdded,
      landscape("#9fd4ef", "#fff9dd", "#e6d9bd", "#2f8fae", 1200, 800)), tags: ["Coast"] },
    { ...taken("Midnight sun.svg", "2019-07-02 23:58", "", "68.20900, 13.57800", tripsAdded,
      landscape("#f2b9a0", "#ffdf8a", "#5b6684", "#34566b", 1200, 800)), tags: ["Coast"] },
    // Not everybody knows the exact day of an old photo.
    { ...taken("First snow.svg", "", "", "49.17900, 20.08800", tripsAdded,
      landscape("#e3ebf2", "#ffffff", "#b9c6d3", "#f4f7fa", 1000, 800)), date: "2019-12" },
    photo("Found in a box.svg", "2004", tripsAdded,
      landscape("#e9dfc8", "#f6efdc", "#b3a27f", "#8a7b5c", 1100, 800)),
  ]);
  store.setActivity(trips.id, [
    { type: "photos-added", at: tripsAdded, actor: self, photoIds: store.album(trips.id)!.photos.map(({ id }) => id) },
  ]);
  store.markActivitySeen(trips.id);

  // Hashing is asynchronous, but takes less time than opening an album.
  for (const sample of store.albums().flatMap(({ photos }) => photos)) {
    if (sample.file) void fileDigest(sample.file).then((digest) => Object.assign(sample, { digest }));
  }
  return store;
}
