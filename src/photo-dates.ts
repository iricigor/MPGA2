import { preference } from "./preferences.ts";

/** How full dates are written. Months and years alone keep their usual names. */
export const dateFormat = preference("date-format", ["european", "iso", "browser"], "european");

/** What is known about when a photo was made. Every value is optional. */
export interface PhotoDates {
  /** Chosen by an album editor: yyyy, yyyy-mm or yyyy-mm-dd. */
  readonly date?: string;
  /** Embedded by the camera in its own local time: yyyy-mm-dd hh:mm. */
  readonly captured?: string;
  /** ISO timestamps. */
  readonly fileDate?: string;
  readonly uploadedAt?: string;
}

export interface AlbumDates {
  readonly date: string;
  readonly createdAt?: string;
  readonly coverDates?: PhotoDates;
}

export type DateSource = "assigned" | "captured" | "album" | "file" | "uploaded" | "created";

export interface BestDate {
  /** yyyy, yyyy-mm, yyyy-mm-dd or yyyy-mm-dd hh:mm; these sort correctly as text. */
  readonly value: string;
  readonly source: DateSource;
}

export const dateSources: Record<DateSource, string> = {
  assigned: "Set by an album editor",
  captured: "Recorded by the camera",
  album: "From the album date",
  file: "From the file date",
  uploaded: "From the upload date",
  created: "From when the album was created",
};

/** The calendar day of a timestamp where the viewer is, or nothing when it is unusable. */
export function localDay(timestamp: string | undefined): string {
  const date = new Date(timestamp || "");
  if (Number.isNaN(date.getTime())) return "";
  const two = (value: number) => String(value).padStart(2, "0");
  return `${String(date.getFullYear()).padStart(4, "0")}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

function best(...candidates: (readonly [string | undefined, DateSource])[]): BestDate | undefined {
  for (const [value, source] of candidates) if (value) return { value, source };
  return undefined;
}

/** Prefers what people and cameras recorded, then falls back to what the files and album suggest. */
export function photoDate(photo: PhotoDates, album: AlbumDates): BestDate | undefined {
  return best([photo.date, "assigned"], [photo.captured, "captured"], [album.date, "album"],
    [localDay(photo.fileDate), "file"], [localDay(photo.uploadedAt), "uploaded"], [localDay(album.createdAt), "created"]);
}

/** An undated album takes the date of its cover photo. */
export function albumDate(album: AlbumDates): BestDate | undefined {
  return album.date ? { value: album.date, source: "album" } : photoDate(album.coverDates ?? {}, album);
}

export function formatDate(value: string): string {
  const [year, month, day] = value.slice(0, 10).split("-");
  // Noon UTC names the same day everywhere.
  const date = new Date(`${year}-${month ?? "01"}-${day ?? "01"}T12:00:00Z`);
  if (Number.isNaN(date.getTime())) return value;
  if (day && dateFormat.value !== "browser") {
    return dateFormat.value === "iso" ? `${year}-${month}-${day}` : `${day}.${month}.${year}`;
  }
  return date.toLocaleDateString(undefined, {
    timeZone: "UTC", year: "numeric", ...(month && { month: "long" }), ...(day && { day: "numeric" }),
  });
}

/** The day and time of a timestamp where the viewer is, or nothing when it is unusable. */
export function formatMoment(timestamp: string | Date | undefined, timeStyle: "short" | "long" = "short"): string {
  const time = new Date(timestamp || "");
  if (Number.isNaN(time.getTime())) return "";
  return `${formatDate(localDay(time.toISOString()))}, ${time.toLocaleTimeString(undefined, { timeStyle })}`;
}

/** The month name of a yyyy-mm key, or the year when that is all there is. */
export function formatMonth(key: string): string {
  return key.length < 7 ? key : new Date(`${key}-01T12:00:00Z`).toLocaleDateString(undefined, { timeZone: "UTC", month: "long" });
}

export interface Period<T> {
  /** yyyy-mm, yyyy when only the year is known, or empty when nothing is. */
  readonly key: string;
  readonly label: string;
  readonly items: readonly T[];
}

/** Groups by month or year. Items keep their given order when their dates are equal. */
export function byPeriod<T>(items: readonly T[], dateOf: (item: T) => BestDate | undefined, newestFirst = false,
  unit: "month" | "year" = "month"): Period<T>[] {
  const direction = newestFirst ? -1 : 1;
  const dated = items.map((item) => ({ item, value: dateOf(item)?.value ?? "" }));
  dated.sort((a, b) => !a.value || !b.value
    ? Number(!a.value) - Number(!b.value)
    : a.value === b.value ? 0 : a.value < b.value ? -direction : direction);
  const periods: { key: string; label: string; items: T[] }[] = [];
  for (const { item, value } of dated) {
    const key = value.slice(0, unit === "year" ? 4 : 7);
    const last = periods[periods.length - 1];
    if (last?.key === key) last.items.push(item);
    else periods.push({ key, label: key ? formatDate(key) : "No date yet", items: [item] });
  }
  return periods;
}

/** Accepts what a person types for a year, month or day; undefined when it is not a real past date. */
export function parsePartialDate(year: string, month: string, day: string, now = new Date()): string | undefined {
  if (!/^\d{4}$/.test(year.trim()) || (day && !month)) return undefined;
  const value = [year.trim(), month, day].filter(Boolean).map((part) => part.trim().padStart(2, "0")).join("-");
  const date = new Date(value);
  const valid = !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value) && value >= "1800" &&
    value <= localDay(now.toISOString()).slice(0, value.length);
  return valid ? value : undefined;
}