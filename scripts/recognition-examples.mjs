/**
 * Writes recognition/tests/expected.json: what every device has to find in the pictures next to it, and
 * how it has to compare faces. Run this only together with a new version in src/recognition/models.ts.
 * The tests of the website and of the Android app then check that both give these results.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { roundArea } from "../src/face-areas.ts";
import { groupFaces, matchTags, suggestPeople } from "../src/recognition/match.ts";
import { recognitionVersion } from "../src/recognition/models.ts";
import { faceArea, findFaces, readFace } from "../src/recognition/pipeline.ts";
import { decodeFaceData, encodeFaceData } from "../src/recognition/recognition-api.ts";
import { openModels, readPng } from "../tests/recognition-runtime.ts";

const folder = new URL("../recognition/tests/", import.meta.url);
const { detector, recognizer } = await openModels();

const pictures = [];
for (const file of ["group.png", "single.png"]) {
  const picture = readPng(new URL(file, folder));
  const faces = [];
  for (const face of await findFaces(picture, detector)) {
    faces.push({ area: roundArea(faceArea(picture, face)), data: encodeFaceData(await readFace(picture, face, recognizer)) });
  }
  pictures.push({ file, faces });
}

const { photos } = JSON.parse(readFileSync(new URL("matching.json", folder), "utf8"));
const read = photos.map(({ photoId, faces, tags }) => {
  const owners = matchTags(faces, tags);
  return { photoId, faces: faces.map((face) => ({ ...face, data: decodeFaceData(face.data), personId: owners.get(face.id)?.personId ?? null })) };
});
const suggestions = suggestPeople(read);
const open = read.flatMap(({ photoId, faces }) => faces
  .filter(({ id, personId }) => !personId && !suggestions.has(id)).map((face) => ({ photoId, face })));
const matching = {
  names: Object.fromEntries(read.flatMap(({ faces }) => faces.flatMap(({ id, personId }) => personId ? [[id, personId]] : []))),
  suggestions: Object.fromEntries(suggestions),
  groups: (await groupFaces(open)).map((group) => group.map(({ face }) => face.id)),
};

writeFileSync(new URL("expected.json", folder), `${JSON.stringify({ version: recognitionVersion, pictures, matching }, null, 1)}\n`);