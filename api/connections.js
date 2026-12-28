const { randomUUID } = require("node:crypto");
const { ApiError, partitionKey, personPrefix } = require("./gallery");
const { allowed, listRows, withPrefix, retryConflict } = require("./photos");
const { collect, conflict, describePeople, isUuid, missingPerson, nameKey, readPeople } = require("./faces");
const { candidates, inGroups } = require("./search");

/**
 * The same human in several albums. People who are connected have the same `sharedId` in their rows,
 * and nothing else changes: IDs, names and tags stay per album, so separating them restores what was there.
 *
 * A connection counts for everybody, but nobody may learn about it from an album they cannot open.
 * Answers therefore leave out people of other albums silently, and refusals never say which album is the reason.
 */

/** Joining changes the album and the person of every connected album in one transaction of at most 100 changes. */
const maxAlbums = 45;

const mayChange = ({ member }) => Boolean(member) && allowed.includes(member.role);
const refused = () => new ApiError(403,
  "You can't connect these people. You need to be a Contributor or an Admin in every album involved.", undefined, "connect_refused");

function connections(identity, { table, liveAlbum, memberFor, guard }) {
  /** Reads the album before the membership, so that its guard notices a role that changes meanwhile. */
  async function entryOf(person) {
    const album = await liveAlbum(person.albumId);
    return album && { person, album, member: await memberFor(album, identity) };
  }

  /** Everybody who is the same human as this person, also in albums that the caller cannot open. */
  async function groupOf(person) {
    const rows = person.sharedId && isUuid(person.sharedId)
      ? await collect(listRows(table, `${withPrefix("n!")} and sharedId eq '${person.sharedId}'`)) : [person];
    const entries = (await inGroups(rows, 10, entryOf)).filter(Boolean);
    if (!entries.some((entry) => entry.person.rowKey === person.rowKey)) throw conflict();
    return entries;
  }

  /** The person of another album that the caller chose. An album they cannot change is as good as none. */
  async function chosen({ albumId, personId }) {
    const album = await liveAlbum(albumId);
    const member = album && await memberFor(album, identity);
    if (!mayChange({ member })) throw refused();
    const person = (await readPeople(table, albumId)).live(personId);
    if (!person) throw missingPerson();
    return person;
  }

  /** Every row is written, even if it stays the same, so that simultaneous changes of the group cannot mix. */
  const write = ({ person, album, isNew }, sharedId) => {
    const { sharedId: _, ...rest } = person;
    const row = sharedId ? { ...rest, sharedId } : rest;
    return [guard(album), isNew ? ["create", row] : ["update", row, "Replace", { etag: person.etag }]];
  };

  /** The changes that make two groups one, or none if they already are. */
  function joinGroups(group, other, refusal = refused) {
    const entries = [...group, ...other];
    if (!entries.every(mayChange)) throw refusal();
    const shared = group[0].person.sharedId;
    if (shared && shared === other[0].person.sharedId) return [];
    const albums = new Map();
    for (const { person, album } of entries) {
      const twin = albums.get(album.id);
      if (twin) {
        const people = twin.name === person.name ? `two people called “${person.name}”` : `“${twin.name}” and “${person.name}”`;
        throw new ApiError(409, `This would connect ${people} in the album “${album.title}”. If they are the same person, merge them there first.`,
          undefined, "connect_conflict");
      }
      albums.set(album.id, person);
    }
    if (entries.length > maxAlbums) throw new ApiError(400, `A person can be connected across up to ${maxAlbums} albums.`);
    const sharedId = shared || other[0].person.sharedId || randomUUID();
    return entries.flatMap((entry) => write(entry, sharedId));
  }

  /** Fails like a change that somebody else was faster with if one of the people was removed since they were read. */
  const submit = (changes) => table.submitTransaction(changes)
    .catch((error) => { throw error.statusCode === 404 ? conflict() : error; });

  /**
   * Whom a name stands for in this album. With `join`, it is the person who is connected to the chosen one of
   * another album: whoever already is, or else the one with this name. `changes` must go into the same transaction
   * as the first tag; without them the person exists and stays as they are.
   */
  async function resolve(album, member, people, name, join) {
    const other = join && await groupOf(await chosen(join));
    const connected = other?.find((entry) => entry.album.id === album.id);
    const person = connected ? people.live(connected.person.id) : people.named(name);
    if (connected && !person) throw conflict();
    if (person && (!other || connected)) return { id: person.id, person, changes: [] };
    const id = person?.id ?? randomUUID();
    const created = { partitionKey, rowKey: personPrefix(album.id) + id, kind: "person", albumId: album.id, id, name, createdAt: new Date().toISOString() };
    if (!other) return { id, changes: [guard(album), ["create", created]] };
    const group = person ? await groupOf(person) : [{ person: created, album, member, isNew: true }];
    return { id, person, changes: joinGroups(group, other) };
  }

  /** Connects a person of this album to one of another album, and everybody who is connected to either. */
  const join = (albumId, personId, target) => retryConflict(async () => {
    const other = await chosen(target);
    const person = (await readPeople(table, albumId)).live(personId);
    if (!person) throw missingPerson();
    const changes = joinGroups(await groupOf(person), await groupOf(other));
    if (changes.length) await submit(changes);
  });

  /** Separates a person from the same human in other albums. The others stay connected to each other. */
  const separate = (albumId, personId) => retryConflict(async () => {
    const person = (await readPeople(table, albumId)).live(personId);
    if (!person) throw missingPerson();
    const group = await groupOf(person);
    // Never connected, or repeated after a lost response.
    if (group.length < 2) return;
    if (!group.every(mayChange)) {
      // Someone who sees no connection must not learn about one from the refusal.
      if ((await visible(person, group)).length < 2) return;
      throw new ApiError(403, "You can't separate this person. You need to be a Contributor or an Admin in every connected album.",
        undefined, "connect_refused");
    }
    const left = group.length - 1;
    await submit(group.flatMap((entry) =>
      write(entry, entry.person.id === person.id || left < 2 ? undefined : person.sharedId)));
  });

  /** What the caller can see of a human: their person in each album they can open, with the photos on show. */
  async function visible(person, group) {
    const items = await inGroups(group.filter(({ member }) => member), 5, async (entry) => {
      const [details] = await describePeople(table, entry.album.id, entry.member, entry.person.id);
      return details && { ...details, album: entry.album, mayChange: mayChange(entry) };
    });
    const isOwn = (item) => item.album.id === person.albumId;
    return items.filter((item) => item && (item.photoCount || isOwn(item)))
      .sort((a, b) => isOwn(b) - isOwn(a) || a.album.title.localeCompare(b.album.title));
  }

  /** The page of a human. It looks the same for somebody who is not connected, and for a connection the caller cannot see. */
  async function describe(person) {
    const people = await visible(person, await groupOf(person));
    const names = new Map();
    for (const { name, photoCount } of people) {
      const known = names.get(nameKey(name));
      if (known) known.count += photoCount;
      else names.set(nameKey(name), { name, count: photoCount });
    }
    const [title] = [...names.values()].sort((a, b) => b.count - a.count);
    const size = ({ face }) => face?.area ? face.area.width * face.area.height : face ? 0 : -1;
    const best = [...people].sort((a, b) => size(b) - size(a))[0];
    return {
      name: title?.name ?? person.name,
      photoCount: people.reduce((total, { photoCount }) => total + photoCount, 0),
      face: best?.face ? { albumId: best.album.id, ...best.face } : null,
      people: people.map(({ album, ...item }) => ({ albumId: album.id, albumTitle: album.title, ...item })),
    };
  }

  /**
   * People of other albums whom the caller may connect with somebody in this one: with `personId`, or with whoever
   * gets tagged. Only those with photos on show are listed, since others are of no interest to Contributors.
   */
  async function offers(albumId, personId) {
    const rows = await collect(listRows(table, withPrefix("n!")));
    const local = (await readPeople(table, albumId));
    if (personId && !local.live(personId)) throw missingPerson();
    const populated = new Set(rows.filter(({ name }) => name).map((row) => row.albumId));
    const entries = new Map();
    await inGroups((await candidates(identity, undefined, { table, liveAlbum })).filter(({ album }) => populated.has(album.id)), 20,
      async ({ album }) => { entries.set(album.id, { album, member: await memberFor(album, identity) }); });
    const others = [...new Set(rows.map((row) => row.albumId))].filter((id) => !entries.has(id));
    const gone = new Set((await inGroups(others, 20, async (id) => await liveAlbum(id) ? undefined : id)).filter(Boolean));
    const isLive = ({ name, state, albumId: id }) => name && !state && !gone.has(id);
    const groups = Map.groupBy(rows.filter(isLive), ({ id, sharedId }) => sharedId || id);
    const groupFor = (person) => groups.get(person.sharedId || person.id) ?? [person];
    const isOpen = (group) => group.every((person) => mayChange(entries.get(person.albumId) ?? {}));
    const own = personId && groupFor(local.live(personId));
    if (own && !isOpen(own)) return [];
    const wanted = [...groups.values()].filter((group) => isOpen(group) && (own ? group !== own : !group.some((person) => person.albumId === albumId)));
    const sources = new Set(wanted.flat().map((person) => person.albumId).filter((id) => id !== albumId));
    const described = new Map((await inGroups([...sources], 5, async (id) =>
      (await describePeople(table, id, entries.get(id).member)).map((person) => [person.id, person]))).flat());
    return wanted.flatMap((group) => {
      const names = new Map();
      for (const person of group) {
        const details = described.get(person.id);
        if (person.albumId === albumId || !details?.photoCount) continue;
        const { title } = entries.get(person.albumId).album;
        const known = names.get(nameKey(person.name));
        if (known) known.albums.push(title);
        else names.set(nameKey(person.name), { albumId: person.albumId, personId: person.id, name: person.name, albums: [title], face: details.face });
      }
      const items = [...names.values()];
      if (own) return items;
      const albums = new Set(group.map((person) => person.albumId));
      // Somebody here with this name would be connected too, which must be possible.
      return items.filter(({ name }) => {
        const namesake = local.named(name);
        const twins = namesake && groupFor(namesake);
        return !twins || (isOpen(twins) && !twins.some((person) => albums.has(person.albumId)));
      });
    }).sort((a, b) => a.name.localeCompare(b.name) || a.albums[0].localeCompare(b.albums[0]));
  }

  return { describe, groupOf, join, joinGroups, offers, resolve, separate, submit };
}

/** A person of another album, as clients name them. */
function joinInput(input, albumId) {
  if (input === undefined || input === null) return undefined;
  const valid = typeof input === "object" && isUuid(input.personId) && typeof input.albumId === "string" &&
    /^[a-zA-Z0-9_-]{1,100}$/.test(input.albumId) && input.albumId !== albumId && Object.keys(input).length === 2;
  if (!valid) throw new ApiError(400, "Supply the albumId and personId of a person in another album.", "join");
  return { albumId: input.albumId, personId: input.personId };
}

/** Lists the people of other albums that the caller may connect with somebody in this album. */
async function peopleRoute(request, identity, { access, ...services }) {
  const { albumId } = request.params;
  if (request.method !== "GET") throw new ApiError(405, "This method or route is not supported.");
  await access(albumId, identity, allowed);
  const person = new URL(request.url).searchParams.get("person") || undefined;
  if (person && !isUuid(person)) throw new ApiError(400, "Invalid record ID.");
  return { items: await connections(identity, services).offers(albumId, person) };
}

module.exports = { connections, joinInput, peopleRoute };
