import { AlreadyMember, nameOf, ValidationError } from "./store.ts";
import type { AddedUser, Album, Role, User } from "./store.ts";

/** What each role may do in an album. */
export const roleHelp: Readonly<Record<Role, string>> = {
  Reader: "Sees the photos, including originals and GPS details.",
  Contributor: "Also adds photos, edits details and dates, and deletes or restores photos they added.",
  Admin: "Also manages people, deletes or restores any photo, and deletes the album.",
};

type Person = Pick<User, "name" | "email">;

export interface AlbumInvitation {
  readonly album: Pick<Album, "id" | "title">;
  /** `known` means that the person already had this role. */
  readonly state: "waiting" | "added" | "changed" | "known" | "failed";
  /** What a `changed` role was before. */
  readonly previousRole?: Role;
  /** Why it failed. */
  readonly message?: string;
}

export const isOpen = ({ state }: AlbumInvitation): boolean => state === "waiting" || state === "failed";

export const albumsText = (count: number): string => `${count} ${count === 1 ? "album" : "albums"}`;

/**
 * Gives one person a role in each album that is not done yet, one after another. A failure does not stop the others.
 * Throws a ValidationError when the person is refused before anything changed, as every album would refuse them.
 */
export async function inviteToAlbums(
  invitations: readonly AlbumInvitation[],
  add: (albumId: string) => AddedUser | Promise<AddedUser>,
  { signal, onProgress }: { signal?: AbortSignal; onProgress?: (finished: number) => void } = {},
): Promise<AlbumInvitation[]> {
  const result = invitations.map((invitation): AlbumInvitation =>
    isOpen(invitation) ? { album: invitation.album, state: "waiting" } : invitation);
  let finished = 0;
  for (const [index, { album, state }] of result.entries()) {
    if (state !== "waiting") continue;
    if (signal?.aborted) break;
    try {
      const { role, previousRole } = await add(album.id);
      result[index] = !previousRole ? { album, state: "added" }
        : previousRole === role ? { album, state: "known" } : { album, state: "changed", previousRole };
    } catch (reason) {
      if (reason instanceof AlreadyMember) {
        result[index] = { album, state: "known" };
      } else if (reason instanceof ValidationError && !result.some((other) => other.state === "added" || other.state === "changed")) {
        throw reason;
      } else {
        result[index] = { album, state: "failed", message: reason instanceof Error ? reason.message : "Please retry." };
      }
    }
    onProgress?.(++finished);
  }
  return result;
}

/** The member with this email address, which is what the gallery knows people by. */
export const memberWith = (users: readonly User[], email: string): User | undefined =>
  users.find((user) => user.email.toLowerCase() === email.trim().toLowerCase());

/**
 * Finds what a person is in each album now, a few albums at a time: a member, `null` for nobody yet, or `undefined`
 * when the people of the album could not be loaded.
 */
export async function currentMembers(
  albumIds: readonly string[],
  email: string,
  load: (albumId: string) => Promise<readonly User[]>,
): Promise<Map<string, User | null | undefined>> {
  const waiting = [...albumIds];
  const found = new Map<string, User | null | undefined>();
  async function worker(): Promise<void> {
    for (let id = waiting.shift(); id !== undefined; id = waiting.shift()) {
      try {
        found.set(id, memberWith(await load(id), email) ?? null);
      } catch {
        found.set(id, undefined);
      }
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker));
  return found;
}

/** Sums up all albums, with one sentence for each kind of result. */
export function describeInvitations(invitations: readonly AlbumInvitation[], person: Person): string {
  const count = (state: AlbumInvitation["state"]) => invitations.filter((invitation) => invitation.state === state).length;
  const [added, changed, known] = [count("added"), count("changed"), count("known")];
  const [failed, waiting] = [count("failed"), count("waiting")];
  return [
    ...(added ? [`${nameOf(person) || person.email} added to ${albumsText(added)}.`] : []),
    ...(changed ? [`Role changed in ${albumsText(changed)}.`] : []),
    ...(known ? [`Already had this role in ${albumsText(known)}.`] : []),
    ...(failed ? [`Not done in ${albumsText(failed)}.`] : []),
    ...(waiting ? [`${albumsText(waiting)} not tried.`] : []),
  ].join(" ");
}

/** The message that an Admin sends personally, because the gallery sends none itself. */
export function invitationText(albums: readonly { readonly title: string; readonly link: string }[], person: Person): string {
  const name = nameOf(person);
  const greeting = `Hi${name && ` ${name}`},\n\n`;
  const [first] = albums;
  if (first && albums.length === 1) {
    return `${greeting}I added you to the album “${first.title}” on Galleb. ` +
      `To see it, open this link and sign in as ${person.email}:\n${first.link}\n`;
  }
  return `${greeting}I added you to ${albumsText(albums.length)} on Galleb. ` +
    `To see them, open these links and sign in as ${person.email}:\n\n` +
    albums.map(({ title, link }) => `“${title}”:\n${link}\n`).join("\n");
}
