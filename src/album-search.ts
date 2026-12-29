/** Whether the photos of an album can be found by what they show. An Admin decides that for each album. */
export interface AlbumSearchSetting { readonly on: boolean }

/** How many photos of an album are processed already. The rest is still waiting, except for those that failed. */
export interface AlbumSearchProgress { readonly total: number; readonly done: number; readonly failed: number }

export interface AlbumSearch {
  switch(albumId: string, on: boolean): Promise<{ readonly cleanupPending: boolean }>;
  progress(albumId: string): Promise<AlbumSearchProgress>;
}

/** Absent from services that cannot search by what photos show, or where that is turned off. */
export function albumSearchFrom(value: unknown): AlbumSearchSetting | undefined {
  return typeof value === "object" && value !== null && "on" in value ? { on: value.on === true } : undefined;
}

/** `takeAlbum` gets the album that a change returns. */
export function createAlbumSearch(
  request: (path: string, method?: string, input?: unknown) => Promise<unknown>,
  takeAlbum: (albumId: string, value: unknown) => void,
): AlbumSearch {
  const at = (albumId: string) => `/albums/${encodeURIComponent(albumId)}/photo-search`;
  return {
    async switch(albumId, on) {
      const { album, cleanupPending } = await request(at(albumId), "PUT", { enabled: on }) as { album?: unknown; cleanupPending?: unknown };
      takeAlbum(albumId, album);
      return { cleanupPending: cleanupPending === true };
    },
    async progress(albumId) {
      const { total, done, failed } = await request(at(albumId)) as Record<string, unknown>;
      if (typeof total !== "number" || typeof done !== "number" || typeof failed !== "number") throw new Error("The gallery API returned an invalid response.");
      return { total, done, failed };
    },
  };
}
