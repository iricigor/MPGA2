import { calendarAddress, calendarPath, mapAddress, mapPath, parseCalendar, parseMap } from "./overview.ts";
import { invitationText } from "./invitations.ts";
import { parseSearch, searchAddress, searchPath } from "./search.ts";

export { searchPath };

/** An album or photo that has an address of its own. */
export interface Place {
  albumId: string;
  photoId?: string;
}

const placePath = /^\/albums\/([\w-]{1,100})(?:\/photos\/([\w-]{1,100}))?\/?$/;
const aliasPath = /^\/a\/([23456789abcdefghjkmnpqrstuvwxyz]{4,100})\/?$/;
export const albumAliasAt = (path: string): string | undefined => aliasPath.exec(path)?.[1];

/** The place at a path of this site, or nothing for every other text. */
export function placeAt(path: string): Place | undefined {
  const [, albumId, photoId] = placePath.exec(path) ?? [];
  return albumId ? { albumId, photoId } : undefined;
}

export const addressOf = ({ albumId, photoId }: Place, alias?: string): string =>
  !photoId && alias ? `/a/${alias}` : `/albums/${albumId}${photoId ? `/photos/${photoId}` : ""}`;

/** The page with the signed-in person's favorites. It has no photo addresses; those belong to the albums. */
export const favoritesAddress = "/favorites";

const knownAddress = (address: string): string | undefined => {
  const [path, search = ""] = address.split("?", 2);
  if (path === favoritesAddress) return path;
  if (path === searchPath) return searchAddress(parseSearch(search));
  if (path === mapPath) return mapAddress(parseMap(search));
  if (path === calendarPath) return calendarAddress(parseCalendar(search));
  const alias = albumAliasAt(path);
  if (alias) return `/a/${alias}`;
  const place = placeAt(path);
  return place && addressOf(place);
};

/** Recognisable, and never used again, so an old demo address cannot open newer demo content. */
export const createDemoId = (): string => `demo-${crypto.randomUUID()}`;
export const isDemoPlace = ({ albumId }: Place): boolean => /^demo-[\da-f-]{36}$/.test(albumId);

export const demoIsTemporary = "This link leads to demo content, which is temporary. It exists only in the " +
  "browser tab where it was added, and is gone once that tab is refreshed or the demo is closed.";

/** Copies the full address of a place. The message says how that went. */
export async function copyLink(place: Place, alias?: string): Promise<{ copied: boolean; message: string }> {
  try {
    await navigator.clipboard.writeText(window.location.origin + addressOf(place, alias));
  } catch {
    return { copied: false, message: "The link was not copied. Copy it from the address bar of the browser instead." };
  }
  return {
    copied: true,
    message: isDemoPlace(place)
      ? "Link copied. Demo content is temporary, so the link will not open it in another tab."
      : "Link copied. Only members of the album can open it.",
  };
}

/** Copies a message for somebody who was added to albums, because the gallery sends none itself. */
export async function copyInvitation(albums: readonly { id: string; title: string; alias?: string }[], person: { name: string; email: string }):
Promise<{ copied: boolean; message: string }> {
  const links = albums.map(({ id, title, alias }) => ({ title, link: window.location.origin + addressOf({ albumId: id }, alias) }));
  const who = person.name || person.email;
  const isOne = links.length === 1;
  try {
    await navigator.clipboard.writeText(invitationText(links, person));
  } catch {
    return {
      copied: false,
      message: `The message was not copied. Send ${who} ${isOne ? "this link" : "these links"} yourself: ${links.map(({ link }) => link).join(" ")}`,
    };
  }
  const demo = albums.some(({ id }) => isDemoPlace({ albumId: id }));
  return {
    copied: true,
    message: `Message copied. Send it to ${who} yourself.` +
      (demo ? ` Its ${isOne ? "link leads" : "links lead"} to temporary demo content.` : ""),
  };
}

const destinationKey = "galleb.destination";

/** Remembers where to go after a sign-in that leaves this page. Anything but a known address is forgotten. */
export function keepDestination(path: string): void {
  const address = knownAddress(path);
  try {
    if (address) sessionStorage.setItem(destinationKey, address);
    else sessionStorage.removeItem(destinationKey);
  } catch {
    // Without sessionStorage, sign-in leads to the album list.
  }
}

/** Returns the remembered address once, or the start page. */
export function takeDestination(): string {
  try {
    const address = knownAddress(sessionStorage.getItem(destinationKey) ?? "");
    sessionStorage.removeItem(destinationKey);
    if (address) return address;
  } catch {
    // Nothing was remembered.
  }
  return "/";
}
