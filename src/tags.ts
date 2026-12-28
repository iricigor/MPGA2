import type { Photo } from "./store.ts";

/** The limits of the gallery service. */
export const captionLimit = 500;
export const tagLimit = 20;
export const tagLength = 50;

/** Tags are the same when they differ only in letter case or spacing. */
const tagKey = (tag: string): string => tidyTag(tag).normalize("NFC").toLowerCase();

export const tidyTag = (tag: string): string => tag.replace(/\s+/g, " ").trim();

/** Keeps the first spelling of each tag. */
export function uniqueTags(tags: readonly string[]): string[] {
  const known = new Map<string, string>();
  for (const tag of tags) if (!known.has(tagKey(tag))) known.set(tagKey(tag), tag);
  return [...known.values()];
}

export const hasTag = ({ tags }: Pick<Photo, "tags">, tag: string): boolean =>
  tags?.some((other) => tagKey(other) === tagKey(tag)) ?? false;

/** The tags used on these photos, most used first. */
export function tagsOf(photos: readonly Photo[]): string[] {
  const uses = new Map<string, { tag: string; total: number }>();
  for (const { tags } of photos) {
    for (const tag of tags ?? []) {
      const known = uses.get(tagKey(tag));
      if (known) known.total++;
      else uses.set(tagKey(tag), { tag, total: 1 });
    }
  }
  return [...uses.values()].sort((a, b) => b.total - a.total || a.tag.localeCompare(b.tag)).map(({ tag }) => tag);
}

/** Adds typed text, in which commas separate tags. A tag the album already has keeps the spelling it has there. */
export function addTags(chosen: readonly string[], typed: string, known: readonly string[]): string[] {
  const spelling = new Map(known.map((tag) => [tagKey(tag), tag]));
  return uniqueTags([...chosen, ...typed.split(",").map(tidyTag).filter(Boolean).map((tag) => spelling.get(tagKey(tag)) ?? tag)]);
}

/** The tags of one photo after a change to many; undefined when they would be too many. */
export function changeTags(tags: readonly string[], { add, remove }: {
  readonly add: readonly string[]; readonly remove: readonly string[];
}): string[] | undefined {
  const unwanted = new Set(remove.map(tagKey));
  const result = uniqueTags([...tags.filter((tag) => !unwanted.has(tagKey(tag))), ...add]);
  return result.length > tagLimit ? undefined : result;
}

/** Tags of the album that fit what is being typed and are not chosen yet, best first. */
export function suggestTags(known: readonly string[], chosen: readonly string[], typed: string, total = 6): string[] {
  const text = tagKey(typed);
  const used = new Set(chosen.map(tagKey));
  const rank = (tag: string) => {
    const at = tagKey(tag).indexOf(text);
    return at < 0 ? 3 : at === 0 ? 0 : tagKey(tag)[at - 1] === " " ? 1 : 2;
  };
  return known.filter((tag) => !used.has(tagKey(tag)) && rank(tag) < 3).sort((a, b) => rank(a) - rank(b)).slice(0, total);
}
