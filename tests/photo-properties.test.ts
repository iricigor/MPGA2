import assert from "node:assert/strict";
import { test } from "node:test";
import { describeMetadata, formatBytes, formatBytesOf } from "../src/photo-properties.ts";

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

test("shows sizes in a unit that fits, and a part in the unit of its total", () => {
  assert.deepEqual([0, 1023, 1024, 1536 * 1024, 999.9 * 1024 ** 2, 1000 * 1024 ** 2].map(formatBytes),
    ["0 B", "1023 B", "1 KB", "1.5 MB", "999.9 MB", "1.0 GB"]);
  assert.equal(formatBytesOf(4.2 * 1024 ** 3, 10 * 1024 ** 3), "4.2 of 10.0 GB");
  assert.equal(formatBytesOf(300 * 1024, 2 * 1024 ** 2), "0.3 of 2.0 MB");
});
