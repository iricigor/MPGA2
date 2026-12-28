import assert from "node:assert/strict";
import test from "node:test";
import { albumDate, byPeriod, dateFormat, formatDate, formatMoment, localDay, parsePartialDate, photoDate } from "../src/photo-dates.ts";

const album = { date: "2020-02-03", createdAt: "2024-05-05T12:00:00.000Z" };

test("the best photo date prefers people and cameras, then falls back without giving up", () => {
  const all = {
    date: "1999", captured: "2001-02-03 04:05",
    fileDate: "2010-10-10T12:00:00.000Z", uploadedAt: "2023-03-03T12:00:00.000Z",
  };
  assert.deepEqual(photoDate(all, album), { value: "1999", source: "assigned" });
  assert.deepEqual(photoDate({ ...all, date: "" }, album), { value: "2001-02-03 04:05", source: "captured" });
  assert.deepEqual(photoDate({ fileDate: all.fileDate }, album), { value: "2020-02-03", source: "album" });
  const undated = { ...album, date: "" };
  assert.deepEqual(photoDate({ fileDate: all.fileDate, uploadedAt: all.uploadedAt }, undated), { value: "2010-10-10", source: "file" });
  assert.deepEqual(photoDate({ fileDate: "bad", uploadedAt: all.uploadedAt }, undated), { value: "2023-03-03", source: "uploaded" });
  assert.deepEqual(photoDate({}, undated), { value: "2024-05-05", source: "created" });
  assert.equal(photoDate({}, { date: "" }), undefined);
});

test("an undated album takes its cover photo's date", () => {
  assert.equal(albumDate(album)?.source, "album");
  assert.deepEqual(albumDate({ ...album, date: "", coverDates: { captured: "2018-01-02 03:04" } }),
    { value: "2018-01-02 03:04", source: "captured" });
  assert.equal(albumDate({ ...album, date: "" })?.source, "created");
});

test("periods follow the calendar, keep the given order for equal dates and put the undated last", () => {
  const items = [["a", ""], ["b", "2021-05-02"], ["c", "2021-05"], ["d", "2020"], ["e", "2021-05-02"]] as const;
  const dateOf = ([, value]: (typeof items)[number]) => value ? { value, source: "assigned" as const } : undefined;
  const names = (newest: boolean) => byPeriod(items, dateOf, newest).map(({ key, items: group }) => [key, group.map(([name]) => name).join("")]);
  assert.deepEqual(names(false), [["2020", "d"], ["2021-05", "cbe"], ["", "a"]]);
  assert.deepEqual(names(true), [["2021-05", "bec"], ["2020", "d"], ["", "a"]]);
  assert.equal(byPeriod(items, dateOf).at(-1)?.label, "No date yet");
});

test("dates are shown only as precisely as they are known", () => {
  assert.equal(formatDate("1999"), "1999");
  assert.ok(!/\b1\b/.test(formatDate("1999-07")), "a month shows no invented day");
  assert.match(formatDate("1999-07-14 23:59"), /14/);
  assert.equal(localDay("not a date"), "");
});

test("full dates follow the chosen format, less precise ones keep their names", () => {
  const month = formatDate("1999-07");
  assert.equal(formatDate("1999-07-04 23:59"), "04.07.1999");
  dateFormat.value = "iso";
  assert.equal(formatDate("1999-07-04"), "1999-07-04");
  assert.deepEqual([formatDate("1999"), formatDate("1999-07")], ["1999", month]);
  dateFormat.value = "browser";
  assert.match(formatDate("1999-07-04"), new RegExp(`4.*1999|1999.*4`));
  assert.notEqual(formatDate("1999-07-04"), "1999-07-04");
  dateFormat.value = "european";
  assert.match(formatMoment(new Date(1999, 6, 4, 13, 5)), /^04\.07\.1999, .*05/);
  assert.equal(formatMoment("not a date"), "");
});

test("partial dates accept a year, month or day and reject impossible or future ones", () => {
  const now = new Date(2024, 5, 15, 12);
  assert.equal(parsePartialDate("1999", "", "", now), "1999");
  assert.equal(parsePartialDate("1999", "7", "", now), "1999-07");
  assert.equal(parsePartialDate(" 2024 ", "06", "15", now), "2024-06-15");
  for (const parts of [["99", "", ""], ["1999", "", "3"], ["2023", "02", "30"], ["2024", "06", "16"], ["2025", "", ""], ["1700", "", ""]]) {
    assert.equal(parsePartialDate(parts[0], parts[1], parts[2], now), undefined, parts.join("-"));
  }
});