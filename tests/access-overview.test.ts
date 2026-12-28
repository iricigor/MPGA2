import assert from "node:assert/strict";
import { test } from "node:test";
import { describePeople, filterPeople, groupPeople, loadPeople, noFilter } from "../src/access.ts";
import type { AlbumPeople, PersonAccess } from "../src/access.ts";
import { GalleryApiError } from "../src/gallery-api.ts";
import type { Role, User } from "../src/store.ts";

const user = (email: string, role: Role, more: Partial<User> = {}): User => ({ id: `${email}-${role}`, name: email, email, role, ...more });
const self = (role: Role) => user("ada@example.com", role, { name: "Ada", isSelf: true });
const albums: AlbumPeople[] = [
  { id: "trip", title: "Trip", users: [self("Admin"), user("Bob@example.com", "Reader", { name: "Bobby", pending: true }), user("eve@example.com", "Reader")] },
  { id: "home", title: "Home", users: [self("Contributor"), user("bob@example.com", "Contributor", { name: "Šime Bob" })] },
];
const people = groupPeople(albums);
const listed = (list: readonly PersonAccess[]) =>
  Object.fromEntries(list.map(({ email, albums: used }) => [email.toLowerCase(), used.map(({ albumTitle }) => albumTitle)]));

test("a person is listed once by email address, under the name of the account", () => {
  assert.deepEqual(people.map(({ name, isSelf }) => [name, isSelf]), [["Ada", true], ["", false], ["Šime Bob", false]]);
  assert.deepEqual(people[2]!.albums.map(({ albumTitle, role, pending }) => [albumTitle, role, pending]),
    [["Home", "Contributor", false], ["Trip", "Reader", true]]);
});

test("filters combine, and one album has to meet all of them", () => {
  const filter = (changes: object) => listed(filterPeople(people, { ...noFilter, ...changes }));
  assert.deepEqual(filter({ text: " sime " }), { "bob@example.com": ["Home", "Trip"] });
  assert.deepEqual(filter({ text: "bobby" }), { "bob@example.com": ["Home", "Trip"] });
  assert.deepEqual(filter({ text: "EVE@" }), { "eve@example.com": ["Trip"] });
  assert.deepEqual(filter({ role: "Reader", albumId: "trip" }), { "bob@example.com": ["Trip"], "eve@example.com": ["Trip"] });
  assert.deepEqual(filter({ invitedOnly: true }), { "bob@example.com": ["Trip"] });
  assert.deepEqual(filter({ invitedOnly: true, role: "Contributor" }), {});
});

test("closed albums are left out without a trace, and other failures are named", async () => {
  const answers: Record<string, () => readonly User[]> = {
    trip: () => albums[0]!.users,
    demoted: () => [self("Reader"), user("secret@example.com", "Admin")],
    removed: () => { throw new GalleryApiError(403, "No."); },
    deleted: () => { throw new GalleryApiError(404, "Album not found."); },
    busy: () => { throw new GalleryApiError(503, "The gallery is busy."); },
    outage: () => { throw new GalleryApiError(404, "Gallery request failed (404)."); },
  };
  const asked: string[] = [];
  const { albums: loaded, failed } = await loadPeople(Object.keys(answers).map((id) => ({ id, title: `Album ${id}` })), async (id) => {
    asked.push(id);
    return answers[id]!();
  });
  assert.deepEqual(asked, Object.keys(answers));
  assert.deepEqual(loaded.map(({ id }) => id), ["trip"]);
  assert.deepEqual(failed.map(({ title, message }) => [title, message]),
    [["Album busy", "The gallery is busy."], ["Album outage", "Gallery request failed (404)."]]);
});

test("the count never passes off an incomplete list as complete", () => {
  assert.equal(describePeople(1, 1, false, true), "1 person.");
  assert.equal(describePeople(3, 1, true, true), "1 of 3 people matches.");
  assert.equal(describePeople(3, 0, true, true), "Nobody matches.");
  assert.equal(describePeople(3, 3, false, false), "3 people in the albums that could be loaded.");
  assert.equal(describePeople(3, 0, true, false), "Nobody matches in the albums that could be loaded.");
});
