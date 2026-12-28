import assert from "node:assert/strict";
import { test } from "node:test";
import { createApiStore } from "../src/gallery-api.ts";
import { describeInvitations, invitationText, inviteToAlbums } from "../src/invitations.ts";
import type { AlbumInvitation } from "../src/invitations.ts";
import { AlreadyMember, createStore, ValidationError } from "../src/store.ts";

const waiting = (...ids: string[]): AlbumInvitation[] =>
  ids.map((id) => ({ album: { id, title: `Album ${id}` }, state: "waiting" }));
const states = (invitations: readonly AlbumInvitation[]) => invitations.map(({ state }) => state);
const bob = { name: "", email: "bob@example.com" };

test("a failure does not stop other albums, a member stays unchanged, and a retry covers only what failed", async () => {
  const calls: string[] = [];
  const progress: number[] = [];
  let isDown = true;
  const add = (id: string) => {
    calls.push(id);
    if (id === "b") throw new AlreadyMember();
    if (id === "c" && isDown) throw new Error("The gallery is busy.");
  };
  const first = await inviteToAlbums(waiting("a", "b", "c", "d"), add, { onProgress: (finished) => progress.push(finished) });
  assert.deepEqual(states(first), ["added", "known", "failed", "added"]);
  assert.equal(first[2]?.message, "The gallery is busy.");
  assert.deepEqual(progress, [1, 2, 3, 4]);
  assert.equal(describeInvitations(first, bob),
    "bob@example.com added to 2 albums. Already had access to 1 album; nothing changed there. Not added to 1 album.");

  isDown = false;
  const second = await inviteToAlbums(first, add);
  assert.deepEqual(states(second), ["added", "known", "added", "added"]);
  assert.deepEqual(calls, ["a", "b", "c", "d", "c"]);
});

test("a stop leaves the other albums untried", async () => {
  const controller = new AbortController();
  const result = await inviteToAlbums(waiting("a", "b"), () => controller.abort(), controller);
  assert.deepEqual(states(result), ["added", "waiting"]);
});

test("a refused person ends the run before anything was added, but not after", async () => {
  const refuse = () => { throw new ValidationError("email", "Not you."); };
  await assert.rejects(inviteToAlbums(waiting("a", "b"), refuse), ValidationError);
  const result = await inviteToAlbums([{ ...waiting("a")[0]!, state: "added" }, ...waiting("b")], refuse);
  assert.deepEqual(states(result), ["added", "failed"]);
});

test("the message has a link for each album, and greets by name only when it is known", () => {
  const trip = { title: "Trip", link: "https://example.com/albums/1" };
  const home = { title: "Home", link: "https://example.com/albums/2" };
  assert.match(invitationText([trip], { name: "Bob@example.com", email: "bob@example.com" }), /^Hi,\n\nI added you to the album “Trip”/);
  const text = invitationText([trip, home], { name: "Bob", email: "bob@example.com" });
  assert.match(text, /^Hi Bob,\n\nI added you to 2 albums .* sign in as bob@example\.com:/);
  assert.ok(text.includes(trip.link) && text.includes(home.link));
});

test("in the demo, a second invitation keeps the role", () => {
  const store = createStore({ name: "Ada", email: "ada@example.com", role: "Admin" });
  const { id } = store.createAlbum({ title: "Trip", description: "", location: "", date: "" });
  store.addUser(id, { ...bob, role: "Reader" });
  assert.throws(() => store.addUser(id, { ...bob, email: "BOB@example.com", role: "Admin" }), AlreadyMember);
  assert.equal(store.album(id)?.users[1]?.role, "Reader");
});

test("only the server's own code means that somebody is already a member", async (t) => {
  const album = { id: "one", title: "Album", description: "", location: "", date: "", role: "Admin", photoCount: 0, coverPhotoId: null, etag: "v1" };
  const mock = t.mock.method(globalThis, "fetch", async () => Response.json({ items: [album], cursor: null, canCreate: true }));
  const store = createApiStore({ id: "user_ada", name: "Ada", email: "ada@example.com", role: "Reader" }, async () => "token");
  await store.load!();
  const add = () => store.addUser("one", { ...bob, role: "Reader" }) as Promise<unknown>;
  mock.mock.mockImplementation(async () => Response.json({ error: "Known.", field: "email", code: "already_member" }, { status: 409 }));
  await assert.rejects(add(), AlreadyMember);
  mock.mock.mockImplementation(async () => Response.json({ error: "Not you.", field: "email" }, { status: 400 }));
  await assert.rejects(add(), (error: unknown) => error instanceof ValidationError && !(error instanceof AlreadyMember));
});
