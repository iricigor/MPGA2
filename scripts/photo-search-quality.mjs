import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

/**
 * Measures how well photo search does on a folder of labelled photos, with the model in api/models and the code of the
 * server. It only prints totals, and writes and sends nothing, so it is safe for private photos:
 *
 *   node scripts/photo-search-quality.mjs <folder>
 *
 * The folder has scores.json with `names` of photos, view/<name>.jpg, labels-all200.json with `tags` of the photo at
 * each place ("1" is the first), queries.json with the places of the photos expected for some plain searches, and
 * boolean2.py, whose `P` has what people type for each tag and `T` the tags to combine.
 */
// Takes the model from this computer.
process.env.GALLERY_ENVIRONMENT = "local";
const require = createRequire(new URL("../api/index.js", import.meta.url));
const { packFingerprint, scoreAt } = require("./photo-search");
const { describePhoto, describeText, model } = require("./photo-search-model");
const { fingerprintsOf, rankPhotos, rate, readSearch, weakLast } = require("./photo-search-query");

const shown = 12;
const folder = process.argv[2];
if (!folder) throw new Error("Give the folder with the labelled photos.");
const read = async (name) => JSON.parse(await readFile(path.join(folder, name), "utf8"));
const script = await readFile(path.join(folder, "boolean2.py"), "utf8");
const words = JSON.parse(/^P=(\{.*\})/m.exec(script)[1]);
const labels = JSON.parse(`[${/^T=.*? in \(([^)]*)\)/m.exec(script)[1]}]`);
const [{ names }, { tags }, queries] = await Promise.all([read("scores.json"), read("labels-all200.json"), read("queries.json")]);

const photos = [];
for (const [index, name] of names.entries()) {
  const data = packFingerprint(await describePhoto(await readFile(path.join(folder, "view", `${name}.jpg`))));
  photos.push({ rowKey: String(index).padStart(6, "0"), place: index + 1, data, labels: new Set(tags[String(index + 1)]) });
}

const known = new Map();
let texts = 0;
let textTime = 0;
async function describeOnce(text) {
  if (!known.has(text)) {
    const start = performance.now();
    known.set(text, await describeText(text));
    if (texts++) textTime += performance.now() - start; // The first one loads the model.
  }
  return known.get(text);
}

async function search(q) {
  const { fingerprints, sides } = await fingerprintsOf(readSearch(q).sides, describeOnce);
  return weakLast(rankPhotos(photos.map((photo) => ({
    ...photo, ...rate(fingerprints.map((fingerprint) => scoreAt(photo.data, 0, fingerprint)), sides),
  })), shown));
}

const count = (test) => photos.filter((photo) => test(photo.labels)).length;
const percent = (part, all) => `${(100 * part / all).toFixed(1)}% (${part}/${all})`;
const pairs = labels.flatMap((a, index) => labels.slice(index + 1).map((b) => [a, b]));

/** Counts right and unwanted photos among the first results of several searches. */
async function measure(cases) {
  const total = { searches: cases.length, right: 0, unwanted: 0, places: 0, missing: 0, matches: { right: {}, wrong: {} } };
  for (const { q, right, unwanted = () => false, sides = [], places = shown } of cases) {
    const ranking = await search(q);
    for (const { labels, match } of ranking) {
      const matches = total.matches[right(labels) ? "right" : "wrong"];
      matches[match] = (matches[match] ?? 0) + 1;
    }
    const first = ranking.slice(0, places);
    total.places += first.length;
    total.right += first.filter((photo) => right(photo.labels)).length;
    total.unwanted += first.filter((photo) => unwanted(photo.labels)).length;
    total.missing += sides.filter((side) => !first.some((photo) => photo.labels.has(side))).length;
  }
  return total;
}

const without = await measure(labels.flatMap((a) => labels.filter((b) => a !== b
  && count((has) => has.has(a) && !has.has(b)) >= 5 && count((has) => has.has(a) && has.has(b)) >= 3).map((b) => ({
  q: `${words[a]} AND NOT ${words[b]}`, right: (has) => has.has(a) && !has.has(b), unwanted: (has) => has.has(b),
}))));
const both = await measure(pairs.filter(([a, b]) => count((has) => has.has(a) && has.has(b)) >= 3).map(([a, b]) => ({
  // Few photos have both, so only as many places count as there are right photos.
  places: Math.min(shown, count((has) => has.has(a) && has.has(b))),
  q: `${words[a]} AND ${words[b]}`, right: (has) => has.has(a) && has.has(b),
})));
const eitherCases = (groups) => groups.map((group) => ({
  q: group.map((label) => words[label]).join(" OR "), right: (has) => group.some((label) => has.has(label)), sides: group,
}));
const either = await measure(eitherCases(pairs));
const three = await measure(eitherCases(pairs.flatMap(([a, b]) => labels.slice(labels.indexOf(b) + 1).map((c) => [a, b, c]))));

let sameOrder = 0;
let expected = 0;
let found = 0;
for (const [q, places] of Object.entries(queries)) {
  const ranking = await search(q);
  const fingerprint = await describeOnce(q);
  const before = photos.map((photo) => ({ ...photo, score: scoreAt(photo.data, 0, fingerprint) }))
    .sort((a, b) => b.score - a.score || (a.rowKey < b.rowKey ? -1 : 1));
  if (ranking.every(({ place }, index) => place === before[index].place)) sameOrder++;
  expected += places.length;
  found += ranking.slice(0, shown).filter(({ place }) => places.includes(place)).length;
}

const plain = await measure(labels.map((a) => ({ q: words[a], right: (has) => has.has(a) })));

const plural = Object.keys(queries).length;
console.log(`Model ${model.name}, ${photos.length} photos, first ${shown} results`);
console.log(`Plain searches: ${sameOrder} of ${plural} in the order of the model, ${found} of ${expected} expected photos found`);
console.log(`A without B, ${without.searches} searches: right ${percent(without.right, without.places)}, unwanted ${percent(without.unwanted, without.places)}`);
console.log(`A and B, ${both.searches} searches: right ${percent(both.right, both.places)}`);
console.log(`A or B, ${either.searches} searches: right ${percent(either.right, either.places)}, sides missing ${either.missing}`);
console.log(`A or B or C, ${three.searches} searches: right ${percent(three.right, three.places)}, sides missing ${three.missing}`);
for (const [name, { matches }] of Object.entries({ "one thing": plain, "A without B": without, "A and B": both, "A or B": either })) {
  for (const [kind, counts] of Object.entries(matches)) {
    const all = Object.values(counts).reduce((sum, value) => sum + value, 0);
    console.log(`Matches for ${name}, ${kind} photos: ${["strong", "possible", "weak"].map((match) =>
      `${match} ${percent(counts[match] ?? 0, all)}`).join(", ")}`);
  }
}
console.log(`Reading one word or phrase took ${(textTime / (texts - 1)).toFixed(0)} ms on average`);
