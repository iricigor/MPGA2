import assert from "node:assert/strict";
import { test } from "node:test";
import { createApiStore } from "../src/gallery-api.ts";
import { currentMembers, describeInvitations, invitationText, inviteToAlbums } from "../src/invitations.ts";
import type { AlbumInvitation } from "../src/invitations.ts";
import { AlreadyMember, createStore, ValidationError } from "../src/store.ts";

const waiting = (...ids: string[]): AlbumInvitation[] =>
  ids.map((id) => ({ album: { id, title: `Album ${id}` }, state: "waiting" }));
const states = (invitations: readonly AlbumInvitation[]) => invitations.map(({ state }) => state);
const bob = { name: "", email: "bob@example.com" };
const reader = { ...bob, id: "bob", role: "Reader" } as const;

test("a failure does not stop other albums, members are told apart, and a retry covers only what failed", async () => {
  const calls: string[] = [];
  const progress: number[] = [];
  let isDown = true;
  const add = (id: string) => {
    calls.push(id);
    if (id === "b") throw new AlreadyMember();
    if (id === "c" && isDown) throw new Error("The gallery is busy.");
    if (id === "e") return { ...reader, previousRole: "Admin" as const };
    // Only the name was new.
    return id === "f" ? { ...reader, previousRole: "Reader" as const } : reader;
  };
  const first = await inviteToAlbums(waiting("a", "b", "c", "d", "e", "f"), add, { onProgress: (finished) => progress.push(finished) });
  assert.deepEqual(states(first), ["added", "known", "failed", "added", "changed", "known"]);
  assert.equal(first[4]?.previousRole, "Admin");
  assert.equal(first[2]?.message, "The gallery is busy.");
  assert.deepEqual(progress, [1, 2, 3, 4, 5, 6]);
  assert.equal(describeInvitations(first, bob),
    "bob@example.com added to 2 albums. Role changed in 1 album. Already had this role in 2 albums. Not done in 1 album.");

  isDown = false;
  const second = await inviteToAlbums(first, add);
  assert.deepEqual(states(second), ["added", "known", "added", "added", "changed", "known"]);
  assert.deepEqual(calls, ["a", "b", "c", "d", "e", "f", "c"]);
});

test("the confirmation knows members, people who are new, and albums that could not be checked", async () => {
  const found = await currentMembers(["a", "b", "c"], " BOB@example.com ", async (id) => {
    if (id === "c") throw new Error("The gallery is busy.");
    return id === "a" ? [reader] : [];
  });
  assert.deepEqual(["a", "b", "c"].map((id) => found.get(id)), [reader, null, undefined]);
});

test("a stop leaves the other albums untried", async () => {
  const controller = new AbortController();
  const result = await inviteToAlbums(waiting("a", "b"), () => { controller.abort(); return reader; }, controller);
  assert.deepEqual(states(result), ["added", "waiting"]);
});

test("a refused person ends the run before anything changed, but not after", async () => {
  const refuse = () => { throw new ValidationError("email", "Not you."); };
  await assert.rejects(inviteToAlbums(waiting("a", "b"), refuse), ValidationError);
  for (const state of ["added", "changed"] as const) {
    const result = await inviteToAlbums([{ ...waiting("a")[0]!, state }, ...waiting("b")], refuse);
    assert.deepEqual(states(result), [state, "failed"]);
  }
});

test("a single-album invitation doesn't greet the recipient by email", () => {
  const trip = { title: "Trip", link: "https://example.com/albums/1" };
  assert.match(invitationText([trip], { name: "Bob@example.com", email: "bob@example.com" }), /^Hi,\n\nI added you to the album “Trip”/);
});

test("a multi-album invitation gives sign-in instructions once and lists each title and supplied link on one line", () => {
  const trip = { title: "Trip", link: "https://example.com/a/k7m4" };
  const home = { title: "Home", link: "https://example.com/albums/2" };
  const text = invitationText([trip, home], { name: "Bob", email: "bob@example.com" });
  assert.equal(text, [
    "Hi Bob,",
    "",
    "I shared these albums with you on Galleb. Open any link below and sign in with bob@example.com.",
    "",
    `- Trip: ${trip.link}`,
    `- Home: ${home.link}`,
  ].join("\n"));
});

test("in the demo, a second invitation changes the role, and keeps the person and a typed name", () => {
  const store = createStore({ name: "Ada", email: "ada@example.com", role: "Admin" });
  const { id } = store.createAlbum({ title: "Trip", description: "", location: "", date: "" });
  const added = store.addUser(id, { ...bob, name: "Bob", role: "Admin" });
  const lowered = store.addUser(id, { ...bob, email: "BOB@example.com", role: "Reader" });
  assert.equal(lowered.previousRole, "Admin");
  assert.deepEqual(store.album(id)?.users.slice(1), [{ ...added, role: "Reader" }]);
  assert.deepEqual(store.activity(id).entries.map(({ type, role, previousRole }) => [type, role, previousRole]),
    [["member-role", "Reader", "Admin"], ["member-added", "Admin", undefined]]);
  assert.throws(() => store.addUser(id, { ...bob, role: "Reader" }), AlreadyMember);
});

test("the server's answer for a member replaces them in the list, and tells their previous role", async (t) => {
  const album = { id: "one", title: "Album", description: "", location: "", date: "", role: "Admin", photoCount: 0, coverPhotoId: null, etag: "v1" };
  const mock = t.mock.method(globalThis, "fetch", async () => Response.json({ items: [album], cursor: null, canCreate: true }));
  const store = createApiStore({ id: "user_ada", name: "Ada", email: "ada@example.com", role: "Reader" }, async () => "token");
  await store.load!();
  const answer = { ...reader, name: "Bob", isSelf: false, etag: "v1" };
  mock.mock.mockImplementation(async () => Response.json(answer, { status: 201 }));
  assert.equal((await store.addUser("one", { ...bob, role: "Reader" })).previousRole, undefined);
  mock.mock.mockImplementation(async () => Response.json({ ...answer, role: "Admin", previousRole: "Reader" }, { status: 201 }));
  assert.equal((await store.addUser("one", { ...bob, role: "Admin" })).previousRole, "Reader");
  assert.deepEqual(store.album("one")?.users.map(({ role }) => role), ["Admin"]);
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
