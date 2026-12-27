/** An album or photo that has an address of its own. */
export interface Place {
  albumId: string;
  photoId?: string;
}

const placePath = /^\/albums\/([\w-]{1,100})(?:\/photos\/([\w-]{1,100}))?\/?$/;

/** The place at a path of this site, or nothing for every other text. */
export function placeAt(path: string): Place | undefined {
  const [, albumId, photoId] = placePath.exec(path) ?? [];
  return albumId ? { albumId, photoId } : undefined;
}

export const addressOf = ({ albumId, photoId }: Place): string =>
  `/albums/${albumId}${photoId ? `/photos/${photoId}` : ""}`;

/** Recognisable, and never used again, so an old demo address cannot open newer demo content. */
export const createDemoId = (): string => `demo-${crypto.randomUUID()}`;
export const isDemoPlace = ({ albumId }: Place): boolean => /^demo-[\da-f-]{36}$/.test(albumId);

export const demoIsTemporary = "This link leads to demo content, which is temporary. It exists only in the " +
  "browser tab where it was added, and is gone once that tab is refreshed or the demo is closed.";

/** Copies the full address of a place. The message says how that went. */
export async function copyLink(place: Place): Promise<{ copied: boolean; message: string }> {
  try {
    await navigator.clipboard.writeText(window.location.origin + addressOf(place));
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

const destinationKey = "galleb.destination";

/** Remembers where to go after a sign-in that leaves this page. Anything but a place is forgotten. */
export function keepDestination(path: string): void {
  const place = placeAt(path);
  try {
    if (place) sessionStorage.setItem(destinationKey, addressOf(place));
    else sessionStorage.removeItem(destinationKey);
  } catch {
    // Without sessionStorage, sign-in leads to the album list.
  }
}

/** Returns the remembered address once, or the start page. */
export function takeDestination(): string {
  try {
    const place = placeAt(sessionStorage.getItem(destinationKey) ?? "");
    sessionStorage.removeItem(destinationKey);
    if (place) return addressOf(place);
  } catch {
    // Nothing was remembered.
  }
  return "/";
}
