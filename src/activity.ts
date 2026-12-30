import { formatDate } from "./photo-dates.ts";
import type { Photo, Role, Uploader } from "./store.ts";

/** One thing that happened in an album. People may be nameless, for example after leaving. */
export interface ActivityEntry {
  readonly id: string;
  readonly type: string;
  /** ISO timestamp. */
  readonly at: string;
  readonly actor: Uploader;
  /** The member an entry is about. */
  readonly person?: Uploader;
  readonly count?: number;
  /** A few of the photos, all of them currently in the album. */
  readonly photoIds?: readonly string[];
  readonly role?: Role;
  readonly previousRole?: Role;
  /** The removed member had not signed in yet. */
  readonly invited?: boolean;
  readonly title?: string;
  readonly previousTitle?: string;
  /** The new album date, or empty when it was removed. */
  readonly date?: string;
  /** Where moved photos came from or went to. Null when this person is not a member of that album. */
  readonly album?: { readonly id: string; readonly title: string } | null;
}

export interface AlbumActivity {
  /** Latest first, as far as loaded. */
  readonly entries: readonly ActivityEntry[];
  readonly hasOlder: boolean;
}

export const activityDays = 90;
const togetherMs = 10 * 60_000;

/** What an entry says, or nothing for a kind that only newer versions of this site know. */
export function describeActivity(entry: ActivityEntry): string {
  const { type, actor, person, count = 0, role, previousRole, invited, title = "", previousTitle = "", date = "", album } = entry;
  const who = actor.isSelf ? "You" : actor.name || "Someone";
  const whom = person?.isSelf ? "you" : person?.name || "someone";
  const photos = count === 1 ? "1 photo" : `${count} photos`;
  const elsewhere = album ? `“${album.title}”` : "another album";
  switch (type) {
    case "photos-added": return `${who} added ${photos}`;
    case "photos-binned": return `${who} moved ${photos} to the recycle bin`;
    case "photos-restored": return `${who} restored ${photos} from the recycle bin`;
    case "photos-moved-out": return `${who} moved ${photos} to ${elsewhere}`;
    case "photos-moved-in": return `${who} moved ${photos} here from ${elsewhere}`;
    case "member-added": return `${who} added ${whom}${role ? ` as ${role}` : ""}`;
    case "member-joined": return `${who} joined the album`;
    case "member-removed": return invited ? `${who} cancelled the invitation for ${whom}` : `${who} removed ${whom}`;
    case "member-role": return `${who} changed ${person?.isSelf ? "your role" : `the role of ${whom}`}` +
      `${previousRole ? ` from ${previousRole}` : ""}${role ? ` to ${role}` : ""}`;
    case "album-renamed": return `${who} renamed the album${previousTitle ? ` from “${previousTitle}”` : ""} to “${title}”`;
    case "album-date": return date ? `${who} changed the album date to ${formatDate(date)}` : `${who} removed the album date`;
    default: return "";
  }
}

type NewEntry = Omit<ActivityEntry, "id" | "at" | "actor" | "count"> & {
  /** How many photos left the album, where they can no longer be counted. */
  readonly moved?: number;
  /** Photos that were added together share the entry of the first one. */
  readonly upload?: string;
};
const together = new Set(["photos-binned", "photos-restored", "photos-moved-out", "photos-moved-in"]);
/** An entry of the demo. It keeps all its photos, because some may be deleted later. */
export type SampleEntry = NewEntry & { readonly at: string; readonly actor: Uploader };

/** The activity of the demo, which exists in memory only and follows the rules of the service. */
export function createActivityLog(self: Uploader) {
  /** Latest first. */
  const albums = new Map<string, readonly (SampleEntry & { readonly id: string })[]>();
  const seen = new Map<string, string>();
  const of = (albumId: string) => albums.get(albumId) ?? [];
  let nextId = 0;

  return {
    add(albumId: string, entry: NewEntry): void {
      const first = entry.upload && of(albumId).find(({ upload }) => upload === entry.upload);
      if (first) {
        const photoIds = [...first.photoIds ?? [], ...entry.photoIds ?? []];
        albums.set(albumId, of(albumId).map((known) => known === first ? { ...first, photoIds } : known));
        return;
      }
      const [last, ...older] = of(albumId);
      const at = new Date(Math.max(Date.now(), last ? Date.parse(last.at) + 1 : 0)).toISOString();
      if (together.has(entry.type) && last?.type === entry.type && last.album?.id === entry.album?.id && last.actor.isSelf &&
          Date.parse(at) - Date.parse(last.at) <= togetherMs) {
        albums.set(albumId, [{
          ...last, at,
          ...(entry.photoIds && { photoIds: [...entry.photoIds, ...last.photoIds ?? []] }),
          ...(entry.moved && { moved: entry.moved + (last.moved ?? 0) }),
        }, ...older]);
      } else albums.set(albumId, [{ ...entry, at, actor: self, id: String(nextId++) }, ...of(albumId)]);
    },

    /** Replaces the activity of an album with prepared entries, given oldest first. */
    replace(albumId: string, entries: readonly SampleEntry[]): void {
      albums.set(albumId, entries.map((entry) => ({ ...entry, id: String(nextId++) })).reverse());
    },

    read(albumId: string, photos: readonly Photo[], binned: readonly Photo[]): AlbumActivity {
      const shown = new Set(photos.map(({ id }) => id));
      const kept = new Set([...shown, ...binned.map(({ id }) => id)]);
      const entries = of(albumId).flatMap(({ photoIds, moved, upload, ...entry }): ActivityEntry[] => {
        if (!photoIds) return [moved ? { ...entry, count: moved } : entry];
        const remaining = photoIds.filter((id) => kept.has(id));
        return remaining.length
          ? [{ ...entry, count: remaining.length, photoIds: remaining.filter((id) => shown.has(id)).slice(0, 4) }] : [];
      });
      return { entries, hasOlder: false };
    },

    isNew: (albumId: string): boolean =>
      of(albumId).some(({ actor, at }) => !actor.isSelf && at > (seen.get(albumId) ?? "")),

    see(albumId: string): void {
      seen.set(albumId, of(albumId)[0]?.at ?? "");
    },

    remove(albumId: string): void {
      albums.delete(albumId);
      seen.delete(albumId);
    },
  };
}
