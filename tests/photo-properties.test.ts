import assert from "node:assert/strict";
import { test } from "node:test";
import { describeMetadata } from "../src/photo-properties.ts";

const tags = (exif: Record<string, string>, gps = {}) =>
  ({
    exif: Object.fromEntries(
      Object.entries(exif).map(([name, description]) => [
        name,
        { description },
      ]),
    ),
    gps,
  }) as Parameters<typeof describeMetadata>[0];

test("describes camera, exposure and location details", () => {
  assert.deepEqual(
    describeMetadata(
      tags(
        {
          DateTimeOriginal: "2026:07:01 18:30:00",
          Make: "Canon",
          Model: "Canon EOS R6",
          ExposureTime: "1/125",
          FNumber: "f/2.8",
        },
        { Latitude: 43.508132, Longitude: -16.440193, Altitude: 12.4 },
      ),
    ),
    [
      ["Date taken", "2026-07-01 18:30"],
      ["Camera", "Canon EOS R6"],
      ["Exposure", "1/125 s"],
      ["Aperture", "f/2.8"],
      ["Location", "43.50813, -16.44019"],
      ["Altitude", "12 m"],
    ],
  );
});

test("adds the make when the model omits it", () => {
  assert.deepEqual(describeMetadata(tags({ Make: "Apple", Model: "iPhone 17" })), [
    ["Camera", "Apple iPhone 17"],
  ]);
});

test("skips missing, blank and unusable values", () => {
  assert.deepEqual(describeMetadata({}), []);
  assert.deepEqual(
    describeMetadata(
      tags(
        { DateTimeOriginal: "0000:00:00 00:00:00", LensModel: "  " },
        { Latitude: NaN, Longitude: NaN },
      ),
    ),
    [],
  );
});

test("keeps coordinates and altitude of zero", () => {
  assert.deepEqual(
    describeMetadata(tags({}, { Latitude: 0, Longitude: 0, Altitude: 0 })),
    [
      ["Location", "0.00000, 0.00000"],
      ["Altitude", "0 m"],
    ],
  );
});
