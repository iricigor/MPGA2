import { GalleryApiError, isMissing } from "./gallery-api.ts";
import { fold } from "./search.ts";
import { nameOf } from "./store.ts";
import type { Album, Role, User } from "./store.ts";

/** The people of one album whose viewer may add photos to it or manage it. */
export interface AlbumPeople {
  readonly id: string;
  readonly title: string;
  readonly users: readonly User[];
}

/** What one person may do in one album. */
export interface Access {
  readonly albumId: string;
  readonly albumTitle: string;
  readonly role: Role;
  readonly pending: boolean;
}

export interface PersonAccess {
  readonly email: string;
  /** Empty when only the email address is known. */
  readonly name: string;
  /** All names of the person, which can differ between albums. */
  readonly names: readonly string[];
  readonly isSelf: boolean;
  readonly albums: readonly Access[];
}

export interface AccessFilter {
  readonly text: string;
  readonly albumId: string;
  readonly role: Role | "";
  readonly invitedOnly: boolean;
}

export const noFilter: AccessFilter = { text: "", albumId: "", role: "", invitedOnly: false };

export interface FailedAlbum {
  readonly id: string;
  readonly title: string;
  readonly message: string;
}

export interface LoadedPeople {
  readonly albums: readonly AlbumPeople[];
  readonly failed: readonly FailedAlbum[];
}

/** Whether somebody with this role sees the people of the album on the page about all albums. */
export const seesAccess = (role: Role | null | undefined): boolean => role === "Admin" || role === "Contributor";

/**
 * Loads the people of each album, a few albums at a time. An album that turns out to be closed to the viewer, or open
 * only for reading, is left out as if it was never asked for. Every other failure is reported with its album.
 */
export async function loadPeople(
  albums: readonly Pick<Album, "id" | "title">[],
  load: (albumId: string) => Promise<readonly User[]>,
): Promise<LoadedPeople> {
  const waiting = [...albums];
  const loaded: AlbumPeople[] = [];
  const failed: FailedAlbum[] = [];
  async function worker(): Promise<void> {
    for (let album = waiting.shift(); album; album = waiting.shift()) {
      const { id, title } = album;
      try {
        const users = await load(id);
        // The role may have changed since the list of albums was loaded.
        if (seesAccess(users.find(({ isSelf }) => isSelf)?.role)) loaded.push({ id, title, users });
      } catch (reason) {
        if (isMissing(reason) || (reason instanceof GalleryApiError && reason.status === 403)) continue;
        failed.push({ id, title, message: reason instanceof Error ? reason.message : "Please retry." });
      }
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker));
  return { albums: loaded, failed: failed.sort((a, b) => a.title.localeCompare(b.title)) };
}

/** Lists each email address once, by name, with the albums by title. */
export function groupPeople(albums: readonly AlbumPeople[]): PersonAccess[] {
  const found = new Map<string, { user: User; album: AlbumPeople }[]>();
  for (const album of [...albums].sort((a, b) => a.title.localeCompare(b.title))) {
    for (const user of album.users) {
      const key = user.email.trim().toLowerCase();
      found.set(key, [...(found.get(key) ?? []), { user, album }]);
    }
  }
  return [...found.values()].map((entries): PersonAccess => {
    const users = entries.map(({ user }) => user);
    // Whoever has signed in may have brought the name of their account, so it goes before a name on an invitation.
    const names = [...users.filter(({ pending }) => !pending), ...users.filter(({ pending }) => pending)].map(nameOf).filter(Boolean);
    return {
      email: users[0]!.email, name: names[0] ?? "", names: [...new Set(names)], isSelf: users.some(({ isSelf }) => isSelf),
      albums: entries.map(({ user, album }) => ({
        albumId: album.id, albumTitle: album.title, role: user.role, pending: user.pending === true,
      })),
    };
  }).sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email) || a.email.localeCompare(b.email));
}

export const isFiltered = ({ text, albumId, role, invitedOnly }: AccessFilter): boolean =>
  text.trim() !== "" || albumId !== "" || role !== "" || invitedOnly;

/** The people who match, each with only the albums that match. One album has to meet all conditions about albums. */
export function filterPeople(people: readonly PersonAccess[], { text, albumId, role, invitedOnly }: AccessFilter): PersonAccess[] {
  const wanted = fold(text.trim());
  return people
    .filter(({ email, names }) => [email, ...names].some((value) => fold(value).includes(wanted)))
    .map((person) => ({
      ...person,
      albums: person.albums.filter((access) =>
        (!albumId || access.albumId === albumId) && (!role || access.role === role) && (!invitedOnly || access.pending)),
    }))
    .filter(({ albums }) => albums.length > 0);
}

export const peopleText = (count: number) => count === 1 ? "1 person" : `${count} people`;

/** Says how many people are shown, and never passes off an incomplete list as complete. */
export function describePeople(total: number, shown: number, filtered: boolean, isComplete: boolean): string {
  const where = isComplete ? "" : " in the albums that could be loaded";
  if (!filtered) return `${peopleText(total)}${where}.`;
  return shown ? `${shown} of ${peopleText(total)} ${shown === 1 ? "matches" : "match"}${where}.` : `Nobody matches${where}.`;
}
